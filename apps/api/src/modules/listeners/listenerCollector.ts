import { createHash, randomBytes } from "node:crypto";
import { LISTENER_WINDOW_MS } from "@spectado/shared-types";

/**
 * Listener counting (v0.5.0 brief §2, ADR-0020): the pure part. Caddy sends the JSON access-log line of every
 * `.m3u8` request to the api over UDP (Caddyfile `log hls_listeners`); this file parses those lines and keeps the
 * set of distinct clients. A client is `sha256(daySalt + client_ip + User-Agent)`, truncated: the IP address and
 * the User-Agent are hashed on arrival and never stored or logged, and the salt lives only in memory and rotates
 * every UTC day, so a key cannot be linked to the same client on another day (or after an api restart).
 * No I/O and an injectable clock, so it is unit-tested directly.
 */

/** Hex characters of the sha256 kept as the client key (64 bits: collisions are irrelevant at radio scale). */
const KEY_HEX_LENGTH = 16;
/** Upper bound on tracked clients, so a flood of invented clients can't grow memory without limit. When the set
 * is full, a hit from a new client is dropped (never a scan on the hit path); expiry runs on the 10 s reading. */
export const MAX_TRACKED_CLIENTS = 200_000;
/** Distinct User-Agents counted per client IP. One address rotating User-Agents could otherwise inflate the
 * count without limit; real households/NATs rarely show more distinct players than this at once. */
export const MAX_CLIENTS_PER_IP = 8;

interface TrackedClient {
  seen: number;
  /** Salted hash of the client IP alone (same salt as the key), for the per-IP cap. */
  ipKey: string;
}

export interface PlaylistHit {
  clientIp: string;
  userAgent: string;
}

/**
 * Parses one Caddy JSON access-log line. Returns the client of a successful (200/304) `*.m3u8` request, or null
 * for anything else: malformed JSON, another path, an error status, no client address. `request.client_ip` is the
 * client as Caddy resolved it (the real client behind a trusted proxy when `trusted_proxies` is set), falling back
 * to `remote_ip`.
 */
export function parsePlaylistHit(line: string): PlaylistHit | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof entry !== "object" || entry === null) return null;
  const { request, status } = entry as { request?: unknown; status?: unknown };
  if (status !== 200 && status !== 304) return null;
  if (typeof request !== "object" || request === null) return null;
  const req = request as { uri?: unknown; client_ip?: unknown; remote_ip?: unknown; headers?: unknown };
  if (typeof req.uri !== "string") return null;
  const path = req.uri.split("?", 1)[0]!;
  if (!path.endsWith(".m3u8")) return null;
  const clientIp =
    typeof req.client_ip === "string" && req.client_ip !== ""
      ? req.client_ip
      : typeof req.remote_ip === "string"
        ? req.remote_ip
        : "";
  if (clientIp === "") return null;
  let userAgent = "";
  if (typeof req.headers === "object" && req.headers !== null) {
    const ua = (req.headers as Record<string, unknown>)["User-Agent"];
    if (Array.isArray(ua) && typeof ua[0] === "string") userAgent = ua[0];
    else if (typeof ua === "string") userAgent = ua;
  }
  return { clientIp, userAgent };
}

export function minuteStart(ms: number): number {
  return ms - (ms % 60_000);
}

function utcDay(ms: number): number {
  return Math.floor(ms / 86_400_000);
}

export interface ListenerTrackerOptions {
  /** Fresh random salt; injectable for tests. */
  newSalt?: () => Buffer;
}

/**
 * The live client set. `record` is called per playlist hit (with the api's receive time, the same clock the
 * sampler uses), `activeCount` answers "distinct clients seen within the last LISTENER_WINDOW_MS", and the
 * per-minute distinct sets feed the ListenerSample `listeners` column.
 */
export class ListenerTracker {
  private readonly newSalt: () => Buffer;
  private salt: Buffer;
  private saltDay: number | null = null;
  /** The previous day's salt, kept for one window after a rotation so a client spanning midnight keeps one key. */
  private previousSalt: Buffer | null = null;
  private previousSaltUntil = 0;
  private readonly lastSeen = new Map<string, TrackedClient>();
  /** ipKey -> number of live entries in `lastSeen` with that ipKey; kept in step by `add`/`remove`. */
  private readonly perIp = new Map<string, number>();
  /** minute start (ms) -> distinct keys seen in that minute. */
  private readonly minuteKeys = new Map<number, Set<string>>();

  constructor(options: ListenerTrackerOptions = {}) {
    this.newSalt = options.newSalt ?? (() => randomBytes(32));
    this.salt = this.newSalt();
  }

  private keyOf(salt: Buffer, hit: PlaylistHit): string {
    // NUL separators: neither an IP nor a header value can contain one, so field boundaries are unambiguous.
    return createHash("sha256")
      .update(salt)
      .update("\0")
      .update(hit.clientIp)
      .update("\0")
      .update(hit.userAgent)
      .digest("hex")
      .slice(0, KEY_HEX_LENGTH);
  }

  private ipKeyOf(salt: Buffer, clientIp: string): string {
    // A different field layout (single NUL, then a tag) from keyOf, so an IP key never equals a client key.
    return createHash("sha256").update(salt).update("\0ip\0").update(clientIp).digest("hex").slice(0, KEY_HEX_LENGTH);
  }

  private remove(key: string): void {
    const entry = this.lastSeen.get(key);
    if (!entry) return;
    this.lastSeen.delete(key);
    const n = (this.perIp.get(entry.ipKey) ?? 1) - 1;
    if (n <= 0) this.perIp.delete(entry.ipKey);
    else this.perIp.set(entry.ipKey, n);
  }

  /** Rotates the salt on the first use of a new UTC day. */
  private rotateSaltIfNeeded(now: number): void {
    const day = utcDay(now);
    if (this.saltDay === null) {
      this.saltDay = day;
      return;
    }
    if (day === this.saltDay) return;
    this.saltDay = day;
    this.previousSalt = this.salt;
    this.previousSaltUntil = now + LISTENER_WINDOW_MS;
    this.salt = this.newSalt();
  }

  /** O(1) per hit (a couple of hashes and map lookups): it never scans the client set, so a flood of hits can't
   * stall the event loop the api's other work (the encoder's queue claims) runs on. */
  record(hit: PlaylistHit, now: number): void {
    this.rotateSaltIfNeeded(now);
    const key = this.keyOf(this.salt, hit);
    if (this.previousSalt !== null) {
      if (now < this.previousSaltUntil) {
        // Same client under yesterday's salt: move it over instead of counting it twice for the next minute.
        this.remove(this.keyOf(this.previousSalt, hit));
      } else {
        this.previousSalt = null;
      }
    }
    const existing = this.lastSeen.get(key);
    if (existing) {
      existing.seen = now;
    } else {
      // Full: drop the new client rather than scan for expired ones here. The 10 s reading expires them.
      if (this.lastSeen.size >= MAX_TRACKED_CLIENTS) return;
      const ipKey = this.ipKeyOf(this.salt, hit.clientIp);
      const perIp = this.perIp.get(ipKey) ?? 0;
      if (perIp >= MAX_CLIENTS_PER_IP) return;
      this.lastSeen.set(key, { seen: now, ipKey });
      this.perIp.set(ipKey, perIp + 1);
    }
    const minute = minuteStart(now);
    let keys = this.minuteKeys.get(minute);
    if (!keys) {
      keys = new Set();
      this.minuteKeys.set(minute, keys);
    }
    if (keys.size < MAX_TRACKED_CLIENTS) keys.add(key);
  }

  private expire(now: number): void {
    for (const [key, entry] of this.lastSeen) {
      if (now - entry.seen >= LISTENER_WINDOW_MS) this.remove(key);
    }
  }

  /** Test/diagnostic view: number of IP keys with a live entry (must match `lastSeen`'s distinct ipKeys). */
  trackedIpCount(): number {
    return this.perIp.size;
  }

  /** Distinct clients seen within the last LISTENER_WINDOW_MS (drops the expired ones as it goes). */
  activeCount(now: number): number {
    this.expire(now);
    return this.lastSeen.size;
  }

  /** Forgets the live client set (the per-minute sets stay): HLS is off, nobody can be listening. */
  clearLive(): void {
    this.lastSeen.clear();
    this.perIp.clear();
  }

  /** Distinct clients seen during the minute starting at `minute` (ms); removes that minute's set. */
  takeMinuteDistinct(minute: number): number {
    const size = this.minuteKeys.get(minute)?.size ?? 0;
    this.minuteKeys.delete(minute);
    return size;
  }

  /** Minutes (ms) holding a distinct set strictly before `minute`. */
  minutesBefore(minute: number): number[] {
    return [...this.minuteKeys.keys()].filter((m) => m < minute);
  }
}
