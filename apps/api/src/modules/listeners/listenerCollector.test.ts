import { describe, expect, it } from "vitest";
import { LISTENER_WINDOW_MS } from "@spectado/shared-types";
import {
  ListenerTracker,
  MAX_CLIENTS_PER_IP,
  MAX_TRACKED_CLIENTS,
  parsePlaylistHit,
} from "./listenerCollector.js";

/** A Caddy JSON access-log line, as `format json` writes it. */
function logLine(overrides: { uri?: string; status?: number; clientIp?: string; ua?: string | null } = {}): string {
  const headers: Record<string, string[]> = { Accept: ["*/*"] };
  if (overrides.ua !== null) headers["User-Agent"] = [overrides.ua ?? "hls.js"];
  return JSON.stringify({
    level: "info",
    ts: 1_765_000_000.123,
    logger: "http.log.access.hls_listeners",
    msg: "handled request",
    request: {
      remote_ip: "172.18.0.1",
      remote_port: "51234",
      client_ip: overrides.clientIp ?? "203.0.113.7",
      proto: "HTTP/1.1",
      method: "GET",
      host: "radio.example",
      uri: overrides.uri ?? "/high/stream.m3u8",
      headers,
    },
    bytes_read: 0,
    duration: 0.0004,
    size: 512,
    status: overrides.status ?? 200,
  });
}

const T0 = Date.UTC(2026, 11, 7, 12, 0, 5);

describe("parsePlaylistHit", () => {
  it("keeps a 200/304 *.m3u8 request with its client IP and User-Agent", () => {
    expect(parsePlaylistHit(logLine())).toEqual({ clientIp: "203.0.113.7", userAgent: "hls.js" });
    expect(parsePlaylistHit(logLine({ status: 304 }))).not.toBeNull();
    // LL-HLS blocking reloads carry a query string.
    expect(parsePlaylistHit(logLine({ uri: "/high/stream.m3u8?_HLS_msn=12&_HLS_part=3" }))).not.toBeNull();
    // No User-Agent header: still a client, keyed on the IP alone.
    expect(parsePlaylistHit(logLine({ ua: null }))).toEqual({ clientIp: "203.0.113.7", userAgent: "" });
  });

  it("falls back to remote_ip when client_ip is missing", () => {
    const line = JSON.parse(logLine()) as { request: Record<string, unknown> };
    delete line.request.client_ip;
    expect(parsePlaylistHit(JSON.stringify(line))?.clientIp).toBe("172.18.0.1");
  });

  it("ignores other paths and error statuses", () => {
    expect(parsePlaylistHit(logLine({ uri: "/high/segment_00000001.ts" }))).toBeNull();
    expect(parsePlaylistHit(logLine({ uri: "/high/part.m4s" }))).toBeNull();
    expect(parsePlaylistHit(logLine({ uri: "/api/status?x=.m3u8" }))).toBeNull();
    expect(parsePlaylistHit(logLine({ status: 404 }))).toBeNull();
    expect(parsePlaylistHit(logLine({ status: 206 }))).toBeNull();
    expect(parsePlaylistHit(logLine({ status: 500 }))).toBeNull();
  });

  it("ignores malformed lines", () => {
    for (const line of ["", "not json", "null", "42", "[]", '{"status":200}', '{"status":200,"request":"x"}',
      '{"status":"200","request":{"uri":"/a.m3u8","client_ip":"1.2.3.4"}}',
      '{"status":200,"request":{"uri":5,"client_ip":"1.2.3.4"}}',
      '{"status":200,"request":{"uri":"/a.m3u8"}}',
      logLine().slice(0, 40)]) {
      expect(parsePlaylistHit(line)).toBeNull();
    }
  });
});

describe("ListenerTracker", () => {
  const hit = (clientIp: string, userAgent = "hls.js") => ({ clientIp, userAgent });

  it("dedupes repeated fetches of one client, and tells clients apart by IP and User-Agent", () => {
    const tracker = new ListenerTracker();
    for (let i = 0; i < 5; i++) tracker.record(hit("203.0.113.7"), T0 + i * 2000);
    expect(tracker.activeCount(T0 + 10_000)).toBe(1);
    tracker.record(hit("203.0.113.7", "Safari"), T0 + 10_000); // same NAT, other device
    tracker.record(hit("198.51.100.1"), T0 + 10_000);
    expect(tracker.activeCount(T0 + 10_000)).toBe(3);
  });

  it("a client counts for LISTENER_WINDOW_MS after its last fetch", () => {
    const tracker = new ListenerTracker();
    tracker.record(hit("203.0.113.7"), T0);
    tracker.record(hit("198.51.100.1"), T0 + 30_000);
    expect(tracker.activeCount(T0 + LISTENER_WINDOW_MS - 1)).toBe(2);
    expect(tracker.activeCount(T0 + LISTENER_WINDOW_MS)).toBe(1);
    // A later fetch refreshes it.
    tracker.record(hit("198.51.100.1"), T0 + 80_000);
    expect(tracker.activeCount(T0 + 30_000 + LISTENER_WINDOW_MS)).toBe(1);
    expect(tracker.activeCount(T0 + 80_000 + LISTENER_WINDOW_MS)).toBe(0);
  });

  it("counts distinct clients per minute", () => {
    const tracker = new ListenerTracker();
    const minute = T0 - (T0 % 60_000);
    tracker.record(hit("203.0.113.7"), T0);
    tracker.record(hit("203.0.113.7"), T0 + 2000);
    tracker.record(hit("198.51.100.1"), T0 + 4000);
    tracker.record(hit("203.0.113.7"), minute + 60_000); // next minute
    expect(tracker.minutesBefore(minute + 60_000)).toEqual([minute]);
    expect(tracker.takeMinuteDistinct(minute)).toBe(2);
    expect(tracker.takeMinuteDistinct(minute)).toBe(0); // taken
    expect(tracker.takeMinuteDistinct(minute + 60_000)).toBe(1);
  });

  it("counts at most MAX_CLIENTS_PER_IP User-Agents per IP, and frees the slots as they expire", () => {
    const tracker = new ListenerTracker();
    for (let i = 0; i < 100; i++) tracker.record(hit("203.0.113.7", `ua-${i}`), T0 + i);
    tracker.record(hit("198.51.100.1"), T0 + 200); // another IP is unaffected
    expect(tracker.activeCount(T0 + 1000)).toBe(MAX_CLIENTS_PER_IP + 1);
    expect(tracker.trackedIpCount()).toBe(2);
    // A capped client that already holds a slot keeps refreshing it.
    tracker.record(hit("203.0.113.7", "ua-0"), T0 + 30_000);
    expect(tracker.activeCount(T0 + LISTENER_WINDOW_MS + 500)).toBe(1);
    expect(tracker.trackedIpCount()).toBe(1);
    // The expired slots are free again for new User-Agents from that IP.
    for (let i = 100; i < 120; i++) tracker.record(hit("203.0.113.7", `ua-${i}`), T0 + LISTENER_WINDOW_MS + 1000);
    expect(tracker.activeCount(T0 + LISTENER_WINDOW_MS + 1000)).toBe(MAX_CLIENTS_PER_IP);
    expect(tracker.activeCount(T0 + 2 * LISTENER_WINDOW_MS + 2000)).toBe(0);
    expect(tracker.trackedIpCount()).toBe(0);
  });

  it("keeps the per-IP count consistent across a salt rotation", () => {
    let n = 0;
    const tracker = new ListenerTracker({ newSalt: () => Buffer.alloc(32, ++n) });
    const midnight = Date.UTC(2026, 11, 8);
    for (let i = 0; i < MAX_CLIENTS_PER_IP; i++) tracker.record(hit("203.0.113.7", `ua-${i}`), midnight - 5000);
    expect(tracker.trackedIpCount()).toBe(1);
    // After midnight each client moves to its new-salt key; the old IP slot is released as its entries move.
    for (let i = 0; i < MAX_CLIENTS_PER_IP; i++) tracker.record(hit("203.0.113.7", `ua-${i}`), midnight + 1000);
    expect(tracker.activeCount(midnight + 1000)).toBe(MAX_CLIENTS_PER_IP);
    expect(tracker.trackedIpCount()).toBe(1);
    tracker.record(hit("203.0.113.7", "one-too-many"), midnight + 1000);
    expect(tracker.activeCount(midnight + 1000)).toBe(MAX_CLIENTS_PER_IP);
  });

  it("when full, drops new clients without scanning the set on each hit", () => {
    const tracker = new ListenerTracker();
    // Fill to the cap with one client per IP (the per-IP cap is not what stops them).
    for (let i = 0; i < MAX_TRACKED_CLIENTS; i++) {
      tracker.record(hit(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`), T0);
    }
    expect(tracker.activeCount(T0)).toBe(MAX_TRACKED_CLIENTS);
    // A flood of new clients while everyone is still live: dropped, with a flat per-hit cost (a scan of 200k
    // entries per hit, as before, would take several seconds for 5k hits).
    const started = performance.now();
    for (let i = 0; i < 5000; i++) tracker.record(hit(`192.0.2.${i & 255}`, `flood-${i}`), T0 + 1000);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(tracker.activeCount(T0 + 1000)).toBe(MAX_TRACKED_CLIENTS);
    // Hits don't expire anything; the reading (activeCount) does, and new clients are accepted again.
    const later = T0 + LISTENER_WINDOW_MS + 1000;
    tracker.record(hit("198.51.100.2"), later);
    expect((tracker as unknown as { lastSeen: Map<string, unknown> }).lastSeen.size).toBe(MAX_TRACKED_CLIENTS);
    expect(tracker.activeCount(later)).toBe(0);
    expect(tracker.trackedIpCount()).toBe(0);
    tracker.record(hit("198.51.100.1"), later + 1);
    expect(tracker.activeCount(later + 1)).toBe(1);
  });

  it("rotates the salt at UTC midnight without counting a client twice", () => {
    let n = 0;
    const salts: Buffer[] = [];
    const tracker = new ListenerTracker({
      newSalt: () => {
        const salt = Buffer.alloc(32, ++n);
        salts.push(salt);
        return salt;
      },
    });
    const midnight = Date.UTC(2026, 11, 8);
    tracker.record(hit("203.0.113.7"), midnight - 4000);
    tracker.record(hit("198.51.100.1"), midnight - 3000);
    expect(salts).toHaveLength(1);
    expect(tracker.activeCount(midnight - 1)).toBe(2);

    // First fetch of the new day: a new salt, and the client's old-salt entry is moved, not duplicated.
    tracker.record(hit("203.0.113.7"), midnight + 1000);
    expect(salts).toHaveLength(2);
    expect(tracker.activeCount(midnight + 1000)).toBe(2);
    tracker.record(hit("198.51.100.1"), midnight + 2000);
    expect(tracker.activeCount(midnight + 2000)).toBe(2);
    // The new day's keys differ from yesterday's: the same client in a fresh tracker with day-1 salt is unrelated.
    expect(tracker.activeCount(midnight + 2000 + LISTENER_WINDOW_MS)).toBe(0);
  });

  it("a key depends on the salt, so a new tracker (restart) cannot link clients to the old one", () => {
    const a = new ListenerTracker({ newSalt: () => Buffer.alloc(32, 1) });
    const b = new ListenerTracker({ newSalt: () => Buffer.alloc(32, 2) });
    const keyOf = (t: ListenerTracker) => (t as unknown as { keyOf(s: Buffer, h: unknown): string }).keyOf(
      (t as unknown as { salt: Buffer }).salt,
      hit("203.0.113.7"),
    );
    expect(keyOf(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(keyOf(a)).not.toBe(keyOf(b));
    expect(keyOf(a)).not.toContain("203");
  });
});
