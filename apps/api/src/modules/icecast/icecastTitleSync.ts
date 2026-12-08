import {
  ICECAST_MOUNTS,
  type IcecastQuality,
  type NowPlayingDTO,
} from "@spectado/shared-types";
import { config } from "../../config/env.js";
import { logger } from "../../logger.js";
import { getNowPlaying } from "../nowPlaying/nowPlayingCache.js";
import { getActiveOutputs } from "../settings/activeOutputs.js";
import { ensureStationSettings } from "../settings/stationSettings.js";
import type { IcecastPoll } from "./icecastClient.js";
import { pushIcecastTitle, songTextFor, titleMatches, type MetadataPushResult } from "./icecastMetadata.js";
import { onIcecastPoll } from "./icecastPoller.js";

/**
 * Keeps both Icecast mounts' track titles in step with now-playing (v0.6.0, README "Track titles").
 * Two triggers, one rule ("a mount should carry the text for the item on air"):
 * - a now-playing status from the encoder: push the new text to both mounts (`onNowPlaying`, called by the NATS
 *   subscriber after it cached the status);
 * - every `/admin/stats` poll (icecastPoller.ts, the same poll the listener count uses): a connected mount whose
 *   title is missing or different gets the wanted text again -- a source reconnect (encoder restart, an Icecast
 *   restart) clears it. The wanted text comes from the cached now-playing, or the station name when none is cached.
 *
 * The poll compares each mount with the text WANTED now, not with what was last sent: now-playing statuses can
 * overtake each other (two arrive together and their station-name reads finish in the other order, or one arrives
 * while a call for the previous one is still running), and a mount left on the older text must not look settled.
 * So the newest status always wins: an overtaken one sends nothing, a text that arrives during a running call goes
 * out right after it, and the wanted text is only trusted for WANTED_TEXT_MAX_AGE_MS before the poll works it out
 * again (which also picks up a renamed station while a jingle or silence is on air).
 *
 * Only while the encoder RUNS the Icecast output (v0.7.0: with or without HLS) and the admin password is configured;
 * with the Icecast output off nothing is called.
 * Failures are logged (short reason, no password, rate-limited), never thrown and never retried on a timer: the
 * next now-playing change or the next poll is the retry, so a broken Icecast costs at most one request per mount per
 * poll. Everything runs fire-and-forget off the NATS handler and the poller, so it can never hold up playback or
 * the now-playing flow.
 */

/** Per-mount minimum gap between two pushes, so bursts of on-demand polls (System Status) cannot hammer Icecast. */
export const MIN_PUSH_GAP_MS = 8000;
/** How long a worked-out wanted text is trusted by the poll before it is read again (cache + station name). */
export const WANTED_TEXT_MAX_AGE_MS = 60_000;
/** The same failure is logged at most this often per mount. */
const WARN_EVERY_MS = 5 * 60_000;

const QUALITIES = Object.keys(ICECAST_MOUNTS) as IcecastQuality[];

export interface TitleSyncDeps {
  push(quality: IcecastQuality, song: string): Promise<MetadataPushResult>;
  /** Whether the encoder runs the Icecast output now (whatever HLS does). */
  icecastRunning(): Promise<boolean>;
  /** The cached now-playing, or null when nothing is cached. */
  nowPlaying(): Promise<Pick<NowPlayingDTO, "type" | "title" | "artist"> | null>;
  /** The station name; throws when it cannot be read (no title is invented then). */
  stationName(): Promise<string>;
  /** Whether the api may call Icecast's admin interface at all. */
  configured(): boolean;
  now(): number;
  log: { warn(obj: object, msg: string): void; debug(obj: object, msg: string): void };
}

interface MountState {
  /** Text last accepted by Icecast for this mount (not a guarantee it is still set: a reconnect clears it). */
  pushedText: string | null;
  lastAttemptAt: number;
  inFlight: boolean;
  /** A newer text that arrived while a call was running; sent as soon as that call returns. */
  queuedText: string | null;
  lastWarnAt: number;
  lastWarnError: string | null;
}

export class IcecastTitleSync {
  private readonly mounts: Record<IcecastQuality, MountState> = {
    low: IcecastTitleSync.freshMount(),
    high: IcecastTitleSync.freshMount(),
  };

  /** Counts now-playing statuses, so work started for an older one can tell it was overtaken. */
  private generation = 0;
  /** The text for the item on air as last worked out; null while unknown (a status is being handled, or failed). */
  private wanted: { text: string; at: number } | null = null;

  constructor(private readonly deps: TitleSyncDeps) {}

  private static freshMount(): MountState {
    return {
      pushedText: null,
      lastAttemptAt: -Infinity,
      inFlight: false,
      queuedText: null,
      lastWarnAt: -Infinity,
      lastWarnError: null,
    };
  }

  /** A now-playing status arrived (already cached): push its text to both mounts. Never throws. */
  async onNowPlaying(nowPlaying: Pick<NowPlayingDTO, "type" | "title" | "artist">): Promise<void> {
    const generation = ++this.generation;
    // Until this status is worked out the wanted text is unknown, so the poll reads it instead of trusting an old one.
    this.wanted = null;
    try {
      if (!(await this.shouldRun())) {
        // Not our turn (the Icecast output is off): what was pushed earlier is no longer known to be on the mounts.
        for (const q of QUALITIES) this.mounts[q].pushedText = null;
        return;
      }
      const text = songTextFor(nowPlaying, await this.deps.stationName());
      // A newer status arrived while this one was being worked out: it carries the title, this one would be stale.
      if (generation !== this.generation) return;
      this.wanted = { text, at: this.deps.now() };
      // A track change goes out at once (no gap check); only an unchanged text is skipped -- the encoder republishes
      // the same item when the playback mode changes.
      await Promise.all(
        QUALITIES.filter((q) => this.mounts[q].pushedText !== text).map((q) => this.pushTo(q, text)),
      );
    } catch (err) {
      this.deps.log.debug({ err: err instanceof Error ? err.message : String(err) }, "[icecast] title update skipped");
    }
  }

  /** One stats poll: re-push to connected mounts whose title is missing or not the wanted one. Never throws. */
  async onPoll(poll: IcecastPoll): Promise<void> {
    try {
      if (poll.state !== "ok") return;
      const stale = QUALITIES.filter((q) => poll.stats[q].connected && !this.hasWantedTitle(poll.stats[q].title));
      if (stale.length === 0 || !(await this.shouldRun())) return;
      const generation = this.generation;
      const text = songTextFor(await this.deps.nowPlaying(), await this.deps.stationName());
      // A now-playing status arrived meanwhile: what was read here may be the previous item, and that status pushes.
      if (generation !== this.generation) return;
      this.wanted = { text, at: this.deps.now() };
      await Promise.all(
        stale
          .filter((q) => !titleMatches(poll.stats[q].title, text))
          .filter((q) => this.deps.now() - this.mounts[q].lastAttemptAt >= MIN_PUSH_GAP_MS)
          .map((q) => this.pushTo(q, text)),
      );
    } catch (err) {
      this.deps.log.debug({ err: err instanceof Error ? err.message : String(err) }, "[icecast] title re-push skipped");
    }
  }

  /** Cheap pre-check before any I/O: a mount carrying the recently worked-out wanted text needs nothing. */
  private hasWantedTitle(title: string | null): boolean {
    const wanted = this.wanted;
    return wanted !== null && this.deps.now() - wanted.at < WANTED_TEXT_MAX_AGE_MS && titleMatches(title, wanted.text);
  }

  private async shouldRun(): Promise<boolean> {
    return this.deps.configured() && (await this.deps.icecastRunning());
  }

  private async pushTo(quality: IcecastQuality, text: string): Promise<void> {
    const mount = this.mounts[quality];
    if (mount.inFlight) {
      // One call per mount at a time. The newest text waits and goes out when the running call returns, so a track
      // change during a slow call is not lost.
      mount.queuedText = text;
      return;
    }
    mount.inFlight = true;
    mount.lastAttemptAt = this.deps.now();
    try {
      const result = await this.deps.push(quality, text);
      if (result.ok) {
        mount.pushedText = text;
        mount.lastWarnError = null;
        this.deps.log.debug({ mount: ICECAST_MOUNTS[quality], text }, "[icecast] title updated");
        return;
      }
      // Forget what was pushed: whatever the mount shows now, the next poll should compare against the real stats.
      mount.pushedText = null;
      if (result.noSource) {
        // The source is reconnecting (or the encoder has just stopped the Icecast output): the next poll sees the mount
        // again and pushes then. Not worth a warning.
        this.deps.log.debug({ mount: ICECAST_MOUNTS[quality], error: result.error }, "[icecast] title not set, mount has no source");
        return;
      }
      const now = this.deps.now();
      if (result.error !== mount.lastWarnError || now - mount.lastWarnAt >= WARN_EVERY_MS) {
        mount.lastWarnAt = now;
        mount.lastWarnError = result.error;
        this.deps.log.warn({ mount: ICECAST_MOUNTS[quality], error: result.error }, "[icecast] could not update the track title");
      }
    } finally {
      mount.inFlight = false;
      const queued = mount.queuedText;
      mount.queuedText = null;
      // At most one follow-up per text that arrived meanwhile; the same text again would only repeat the result.
      if (queued !== null && queued !== text) await this.pushTo(quality, queued);
    }
  }
}

const sync = new IcecastTitleSync({
  push: (quality, song) => pushIcecastTitle(quality, song),
  icecastRunning: async () => (await getActiveOutputs()).icecast !== null,
  nowPlaying: getNowPlaying,
  stationName: async () => (await ensureStationSettings()).name,
  configured: () => Boolean(config.icecast.adminPassword),
  now: () => Date.now(),
  log: logger,
});

/** The NATS subscriber calls this after caching a now-playing status. Fire and forget: it never throws. */
export function notifyIcecastNowPlaying(nowPlaying: NowPlayingDTO): void {
  void sync.onNowPlaying(nowPlaying);
}

let unsubscribe: (() => void) | null = null;

/** Hooks the title re-push onto the shared stats poll. Call once at bootstrap, before the poller starts. */
export function startIcecastTitleSync(): void {
  if (unsubscribe) return;
  unsubscribe = onIcecastPoll((poll) => void sync.onPoll(poll));
}

export function stopIcecastTitleSync(): void {
  unsubscribe?.();
  unsubscribe = null;
}
