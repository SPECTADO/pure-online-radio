import { z } from "zod";
import { MediaKindSchema } from "../dto/common.js";

/**
 * `radio.encoder.status.monitor` -- what the encoder's mixer is playing right now, in enough detail for the
 * control panel's Realtime monitor to rebuild the mix locally (load the same files, seek to the encoder's position,
 * replay its fades and ducks). All timestamps are encoder-clock ISO datetimes; the panel corrects them with its own
 * clock offset against `MonitorSnapshotResponse.serverTime`.
 *
 * The encoder publishes on every change and again on each heartbeat tick, so a late joiner (or a restarted api)
 * converges within one heartbeat. `seq` is monotonic per encoder process: a consumer ignores a lower `seq` unless
 * `ts` is newer (the encoder restarted).
 */

/**
 * One file playing on the primary bus. Media URL is derived by the panel from `mediaKind` + `mediaId`
 * (PODCAST -> the API's authenticated proxy `/podcasts/episodes/{mediaId}/audio`, since the publisher URL
 * itself usually has no CORS).
 */
export const MonitorTrackSchema = z.object({
  mediaKind: MediaKindSchema,
  mediaId: z.string(),
  title: z.string(),
  /** Encoder clock when the track was mounted in the mixer. */
  startedAt: z.string().datetime(),
  /** File offset at `startedAt` (the directive's mixInPointMs, or 0). */
  startOffsetMs: z.number().int().nonnegative(),
  fileDurationMs: z.number().int().positive(),
  /** true when `fileDurationMs` is an estimate (PODCAST without itunes:duration). The panel never stops a PODCAST deck
   * at `fileDurationMs` either way (itunes:duration is only the feed's claim) -- only on the media element's own end
   * or the next state. Absent = false. */
  durationEstimated: z.boolean().optional(),
  /** 0 = hard cut; otherwise an equal-power (sin) fade-in from `startedAt` over this long. */
  fadeInMs: z.number().int().nonnegative(),
});
export type MonitorTrack = z.infer<typeof MonitorTrackSchema>;

/** The previous track while a crossfade is in progress: equal-power (cos) fade-out from `fadeStartedAt`. */
export const MonitorOutgoingSchema = z.object({
  track: MonitorTrackSchema,
  fadeStartedAt: z.string().datetime(),
  fadeOutMs: z.number().int().nonnegative(),
});
export type MonitorOutgoing = z.infer<typeof MonitorOutgoingSchema>;

export const MonitorPrimaryTrackSchema = z.object({
  kind: z.literal("track"),
  track: MonitorTrackSchema,
  /** Only the newest outgoing track is reported (a second skip mid-fade replaces it). */
  outgoing: MonitorOutgoingSchema.nullable(),
});
export type MonitorPrimaryTrack = z.infer<typeof MonitorPrimaryTrackSchema>;

export const MonitorPrimaryRelaySchema = z.object({
  kind: z.literal("relay"),
  relayId: z.string(),
  name: z.string(),
  startedAt: z.string().datetime(),
});
export type MonitorPrimaryRelay = z.infer<typeof MonitorPrimaryRelaySchema>;

export const MonitorPrimarySilenceSchema = z.object({
  kind: z.literal("silence"),
});
export type MonitorPrimarySilence = z.infer<typeof MonitorPrimarySilenceSchema>;

export const MonitorPrimarySchema = z.discriminatedUnion("kind", [
  MonitorPrimaryTrackSchema,
  MonitorPrimaryRelaySchema,
  MonitorPrimarySilenceSchema,
]);
export type MonitorPrimary = z.infer<typeof MonitorPrimarySchema>;

/** The jingle overlay: its own fade envelope (see `jingleGainAt`) also drives the music duck (`jingleDuckGain`). */
export const MonitorJingleSchema = z.object({
  jingleId: z.string(),
  title: z.string(),
  startedAt: z.string().datetime(),
  durationMs: z.number().int().positive(),
  /** Music duck depth when the jingle is fully faded in (dB, typically negative). */
  duckDb: z.number(),
  fadeInMs: z.number().int().nonnegative(),
  fadeOutMs: z.number().int().nonnegative(),
});
export type MonitorJingle = z.infer<typeof MonitorJingleSchema>;

export const MonitorMicSchema = z.object({
  /** A mic session is live (informational: who is on air is in `live.state`). */
  active: z.boolean(),
  /**
   * The encoder's music duck for the mic is engaged right now (the mic is delivering audio, or the duck is holding
   * after it stopped). Republished when it flips; the panel ramps on the transitions with MIC_DUCK's attack and
   * release times -- the hold is already contained in this flag.
   */
  ducked: z.boolean(),
  /** Music level under the mic (linear 0..1). */
  musicVolume: z.number().min(0).max(1),
});
export type MonitorMic = z.infer<typeof MonitorMicSchema>;

export const MonitorStateSchema = z.object({
  ts: z.string().datetime(),
  seq: z.number().int().nonnegative(),
  primary: MonitorPrimarySchema,
  jingle: MonitorJingleSchema.nullable(),
  mic: MonitorMicSchema,
});
export type MonitorState = z.infer<typeof MonitorStateSchema>;
