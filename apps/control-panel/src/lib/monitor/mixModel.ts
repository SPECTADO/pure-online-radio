/**
 * Pure model of the encoder's mix for the Realtime monitor: where each file should be right now, which gain curves
 * to schedule, and how to correct drift. Curves and timings come from `@spectado/shared-types` (mixConstants), the
 * same copy the encoder's mixer is kept in step with. Everything here is framework-free and unit-tested; the Web
 * Audio side lives in realtimeEngine.ts.
 */
import {
  HEARTBEAT_STALE_MS,
  MIC_DUCK,
  dbToLinear,
  equalPowerFadeInGain,
  equalPowerFadeOutGain,
  jingleDuckGain,
  jingleGainAt,
  type MonitorMic,
  type MonitorState,
  type MonitorTrack,
} from "@spectado/shared-types";

export { jingleDuckGain, jingleGainAt };

/** ffmpeg needs roughly this long after a mount before the first decoded frame reaches the mixer. */
export const ENCODER_START_LAG_MS = 200;
/** The encoder's duck floor (DUCK_FLOOR_DB = -60): a music volume of 0 ducks to this, not to silence. */
export const MIC_DUCK_FLOOR = dbToLinear(-60);
/** Samples per scheduled equal-power curve (setValueCurveAtTime interpolates linearly between them). */
export const CURVE_POINTS = 64;
/** A Realtime state older than this (no message, not even the heartbeat republish) means the encoder is silent. */
export const MONITOR_STALE_MS = HEARTBEAT_STALE_MS;

/** Identity of one mount of a file: the same file mounted again is a different deck. */
export function trackKey(track: Pick<MonitorTrack, "mediaKind" | "mediaId" | "startedAt">): string {
  return `${track.mediaKind}:${track.mediaId}@${track.startedAt}`;
}

/** Milliseconds since the encoder mounted the track (encoder clock). */
export function trackElapsedMs(track: Pick<MonitorTrack, "startedAt">, encoderNowMs: number): number {
  return encoderNowMs - Date.parse(track.startedAt);
}

/**
 * Where in the file the encoder is now: the mount offset plus the time since the mount, minus ffmpeg's start lag.
 * Never negative (during the first ENCODER_START_LAG_MS the file has not started yet).
 */
export function expectedPositionMs(track: MonitorTrack, encoderNowMs: number): number {
  return Math.max(track.startOffsetMs, track.startOffsetMs + trackElapsedMs(track, encoderNowMs) - ENCODER_START_LAG_MS);
}

/**
 * How long until the encoder's first decoded frame of this mount reaches the mix (ENCODER_START_LAG_MS after the
 * mount); 0 once it has. A deck loaded inside that window must wait this long before it plays: started at once, it
 * would run ahead of the encoder (expectedPositionMs is clamped to the mount offset) and the drift correction would
 * then spend seconds slowing it down by RESYNC.slowRate.
 */
export function msUntilFileStarts(track: Pick<MonitorTrack, "startedAt">, encoderNowMs: number): number {
  return Math.max(0, ENCODER_START_LAG_MS - trackElapsedMs(track, encoderNowMs));
}

/**
 * `fileDurationMs` is no bound on the real file: every podcast episode (the encoder plays it to its natural EOF;
 * itunes:duration is only the feed's claim and dynamic ad insertion makes the real file longer), and any track
 * the encoder flags `durationEstimated`.
 */
export function hasOpenEnd(track: Pick<MonitorTrack, "mediaKind" | "durationEstimated">): boolean {
  return track.durationEstimated === true || track.mediaKind === "PODCAST";
}

/**
 * The encoder has played this file to its end (the deck should stop). Never true for an open-ended track
 * (hasOpenEnd -- a podcast episode): the deck then stops on the `<audio>` element's own `ended` or when the next
 * monitor state replaces the track.
 */
export function isPastEnd(track: MonitorTrack, encoderNowMs: number): boolean {
  if (hasOpenEnd(track)) return false;
  return expectedPositionMs(track, encoderNowMs) >= track.fileDurationMs;
}

function sampleCurve(fromMs: number, toMs: number, points: number, gainAt: (ms: number) => number): Float32Array {
  const n = Math.max(2, Math.floor(points));
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) curve[i] = gainAt(fromMs + ((toMs - fromMs) * i) / (n - 1));
  return curve;
}

/**
 * The remaining part of an equal-power fade-in, from `elapsedMs` to `durationMs`, as `points` samples for
 * `AudioParam.setValueCurveAtTime` over (durationMs - elapsedMs). Null when the fade is already complete (or is a
 * hard cut): the gain is simply 1.
 */
export function fadeInCurve(elapsedMs: number, durationMs: number, points = CURVE_POINTS): Float32Array | null {
  if (durationMs <= 0 || elapsedMs >= durationMs) return null;
  const from = Math.max(0, elapsedMs);
  return sampleCurve(from, durationMs, points, (ms) => equalPowerFadeInGain(ms, durationMs));
}

/**
 * The remaining part of an equal-power fade-out, scaled by `startGain` (the deck's gain when the fade begins, which
 * is below 1 if its own fade-in was cut short by a skip). Null when the fade is already over: the gain is 0.
 */
export function fadeOutCurve(
  elapsedMs: number,
  durationMs: number,
  points = CURVE_POINTS,
  startGain = 1,
): Float32Array | null {
  if (durationMs <= 0 || elapsedMs >= durationMs) return null;
  const from = Math.max(0, elapsedMs);
  return sampleCurve(from, durationMs, points, (ms) => startGain * equalPowerFadeOutGain(ms, durationMs));
}

export interface EnvelopePoint {
  /** Milliseconds from now. */
  atMs: number;
  gain: number;
}

/**
 * The jingle's linear envelope from `elapsedMs` on, as breakpoints for setValueAtTime (first point, at 0) followed
 * by linearRampToValueAtTime (the rest). The envelope is piecewise linear, so its corners describe it exactly.
 */
export function jingleEnvelope(
  elapsedMs: number,
  durationMs: number,
  fadeInMs: number,
  fadeOutMs: number,
): EnvelopePoint[] {
  const corners = [fadeInMs, durationMs - fadeOutMs, durationMs].filter((ms) => ms > elapsedMs && ms <= durationMs);
  const points: EnvelopePoint[] = [{ atMs: 0, gain: jingleGainAt(Math.max(0, elapsedMs), durationMs, fadeInMs, fadeOutMs) }];
  for (const ms of [...new Set(corners)].sort((a, b) => a - b)) {
    points.push({ atMs: ms - elapsedMs, gain: jingleGainAt(ms, durationMs, fadeInMs, fadeOutMs) });
  }
  return points;
}

/** The music duck that follows a jingle envelope (linear in the jingle gain, so the same corners describe it). */
export function jingleDuckEnvelope(points: readonly EnvelopePoint[], duckDb: number): EnvelopePoint[] {
  return points.map((p) => ({ atMs: p.atMs, gain: jingleDuckGain(duckDb, p.gain) }));
}

/** Music gain under a live mic (the encoder ducks to the music volume, never below its -60 dB floor). */
export function micDuckTarget(musicVolume: number): number {
  return Math.max(MIC_DUCK_FLOOR, Math.min(1, musicVolume));
}

/** How the music gain under the mic should move for a new state: to `target`, over `rampMs` (0 = set at once). */
export interface MicDuckRamp {
  target: number;
  rampMs: number;
}

/**
 * The mic duck follows the encoder mixer's own duck flag (`mic.ducked`), which already contains the encoder's hold
 * (it stays true through a buffered tail, an underrun or a reconnect, and turns false when the encoder starts its
 * release). So the panel only ramps on the transitions: attack on true, release on false, never a hold of its own.
 * A music-volume change while ducked moves to the new depth (down at the attack rate, up at the release rate, like
 * the encoder). Null = nothing to schedule. `prev` null = the first state: set, don't ramp.
 */
export function micDuckRamp(
  prev: Pick<MonitorMic, "ducked" | "musicVolume"> | null,
  next: Pick<MonitorMic, "ducked" | "musicVolume">,
): MicDuckRamp | null {
  const target = next.ducked ? micDuckTarget(next.musicVolume) : 1;
  if (!prev) return { target, rampMs: 0 };
  if (prev.ducked !== next.ducked) return { target, rampMs: next.ducked ? MIC_DUCK.attackMs : MIC_DUCK.releaseMs };
  if (!next.ducked || prev.musicVolume === next.musicVolume) return null;
  return { target, rampMs: next.musicVolume > prev.musicVolume ? MIC_DUCK.releaseMs : MIC_DUCK.attackMs };
}

// --- Deck upkeep -----------------------------------------------------------------------------------------------

/**
 * What the periodic check does with a loaded deck:
 *  - `drop`     the encoder has played the file to its end;
 *  - `finished` the element reached the end of its file a little before the encoder's clock says so (the deck runs
 *               up to a seek lead + tolerance ahead, and the real file may be shorter than the library's duration).
 *               It must be left alone: `play()` on an ended element restarts the file from 0:00, at full gain;
 *  - `play`     the element is paused for another reason (the browser paused it, a stall): resume, then resync;
 *  - `resync`   playing (or still loading): drift correction only.
 */
export type DeckCheckAction = "drop" | "finished" | "play" | "resync";

export function deckCheckAction(input: {
  pastEnd: boolean;
  ended: boolean;
  paused: boolean;
  firstPlayingPending: boolean;
}): DeckCheckAction {
  if (input.pastEnd) return "drop";
  if (input.ended) return "finished";
  if (input.paused && !input.firstPlayingPending) return "play";
  return "resync";
}

// --- Notices ---------------------------------------------------------------------------------------------------

/** Who raised a notice: a deck's load failure, the browser's autoplay block, or the relay. */
export type NoticeSource = "deck:A" | "deck:B" | "deck:J" | "blocked" | "relay";

/**
 * The Realtime engine's user-facing notices, one slot per source, so each is cleared by the event that makes it
 * untrue (the failed deck is reloaded or unloaded, a deck plays again, the relay stops) and an old one can never
 * outlive its cause and mask later status. The most recently raised one is shown.
 */
export class RealtimeNotices {
  private readonly slots = new Map<NoticeSource, string>();

  /** Returns whether the shown notice changed. */
  set(source: NoticeSource, text: string): boolean {
    const before = this.current;
    this.slots.delete(source);
    this.slots.set(source, text);
    return this.current !== before;
  }

  /** Returns whether the shown notice changed. */
  clear(source: NoticeSource): boolean {
    const before = this.current;
    this.slots.delete(source);
    return this.current !== before;
  }

  get current(): string | null {
    let last: string | null = null;
    for (const text of this.slots.values()) last = text;
    return last;
  }
}

// --- Drift correction ------------------------------------------------------------------------------------------

export const RESYNC = {
  /** Below this the deck is "in sync": nothing to do (and a running rate nudge stops once under `settleMs`). */
  toleranceMs: 150,
  /** A rate nudge runs until the drift is under this. */
  settleMs: 40,
  /** Above this a rate nudge would take too long: hard seek. */
  seekAboveMs: 1_000,
  /** Hard seeks are rate-limited so a VBR file whose seeks land off-target cannot loop audibly. */
  minSeekIntervalMs: 5_000,
  /** Seek this far ahead of the expected position: the element needs time to resume after a seek. */
  seekLeadMs: 100,
  /** Gain dip around a seek. */
  seekDipMs: 60,
  fastRate: 1.03,
  slowRate: 0.97,
  /** Periodic drift check. */
  checkIntervalMs: 2_000,
} as const;

/**
 * Why the check runs: the periodic `tick`, the deck's `firstPlaying` after a load (one corrective seek, not
 * rate-limited), or `recovered` after the tab was hidden or the element stalled (seek if out of tolerance).
 */
export type ResyncTrigger = "tick" | "firstPlaying" | "recovered";

export type ResyncAction = { kind: "none" } | { kind: "rate"; rate: number } | { kind: "seek" };

/**
 * The resync rules table. `driftMs` is actual minus expected position (positive = the deck is ahead, so it slows
 * down). `currentRate` is the element's playbackRate, so a running nudge continues until it has settled.
 */
export function resyncAction(input: {
  driftMs: number;
  currentRate: number;
  msSinceLastSeek: number;
  trigger: ResyncTrigger;
}): ResyncAction {
  const abs = Math.abs(input.driftMs);
  const seekAllowed = input.msSinceLastSeek >= RESYNC.minSeekIntervalMs;

  if (input.trigger === "firstPlaying") {
    return abs > RESYNC.toleranceMs ? { kind: "seek" } : rateReset(input.currentRate);
  }
  if (input.trigger === "recovered" && abs > RESYNC.toleranceMs) {
    return seekAllowed ? { kind: "seek" } : { kind: "none" };
  }
  if (abs > RESYNC.seekAboveMs) {
    // Out of reach for a nudge; wait for the rate limit rather than nudging pointlessly.
    return seekAllowed ? { kind: "seek" } : rateReset(input.currentRate);
  }
  const nudging = input.currentRate !== 1;
  if (abs > RESYNC.toleranceMs || (nudging && abs > RESYNC.settleMs)) {
    return { kind: "rate", rate: input.driftMs > 0 ? RESYNC.slowRate : RESYNC.fastRate };
  }
  return rateReset(input.currentRate);
}

function rateReset(currentRate: number): ResyncAction {
  return currentRate !== 1 ? { kind: "rate", rate: 1 } : { kind: "none" };
}

// --- State ordering --------------------------------------------------------------------------------------------

/**
 * Whether `next` should replace `prev`: `seq` is monotonic per encoder process, so a lower `seq` is a stale
 * (reordered or cached) message -- unless its `ts` is newer, which means the encoder restarted and its `seq` began
 * again. An equal `seq` is the heartbeat republish of the same state and is accepted (applying it is idempotent).
 */
export function isNewerState(prev: Pick<MonitorState, "seq" | "ts"> | null, next: Pick<MonitorState, "seq" | "ts">): boolean {
  if (!prev) return true;
  if (next.seq >= prev.seq) return true;
  return Date.parse(next.ts) > Date.parse(prev.ts);
}

/** No state (not even the 5 s heartbeat republish) has arrived for MONITOR_STALE_MS. */
export function isStale(lastReceivedLocalMs: number | null, nowMs: number): boolean {
  return lastReceivedLocalMs === null || nowMs - lastReceivedLocalMs > MONITOR_STALE_MS;
}
