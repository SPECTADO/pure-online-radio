import { z } from "zod";
import { PlaybackModeSchema } from "../dto/common.js";
import { NowPlayingSchema } from "../dto/now-playing.js";
import { PresenceSnapshotSchema } from "../dto/presence.js";
import { ListenerCountSchema } from "../dto/listeners.js";
import { StreamOutputModeSchema, StreamPipelineSettingsSchema } from "../dto/stream-settings.js";
import { LiveSessionStateSchema } from "../live-mic/protocol.js";

/** Every command/status/control payload agreed on by api <-> encoder <-> control-panel. */

// --- commands (api -> encoder) ---

export const AdvanceCommandSchema = z.object({
  commandId: z.string(),
  requestedBy: z.string().nullable(),
  reason: z.enum(["skip", "manual-start", "scheduled"]),
});
export type AdvanceCommand = z.infer<typeof AdvanceCommandSchema>;

export const SetModeCommandSchema = z.object({
  commandId: z.string(),
  mode: PlaybackModeSchema,
});
export type SetModeCommand = z.infer<typeof SetModeCommandSchema>;

export const JinglePlayCommandSchema = z.object({
  commandId: z.string(),
  jingleId: z.string(),
  title: z.string(),
  durationMs: z.number().int().positive(),
  url: z.string().url(),
  duckDb: z.number().default(-14),
  fadeInMs: z.number().int().nonnegative().default(300),
  fadeOutMs: z.number().int().nonnegative().default(800),
});
export type JinglePlayCommand = z.infer<typeof JinglePlayCommandSchema>;

export const JingleStopCommandSchema = z.object({ commandId: z.string() });
export type JingleStopCommand = z.infer<typeof JingleStopCommandSchema>;

// Authorizes a mic session on the encoder (state `connecting` until the browser's websocket says hello).
// Several presenters may be on air at once (LIVE_MIC_MAX_SESSIONS, one session per user):
//  - a session of the SAME userId that is still on air is always replaced (ended with reason "replaced by your
//    new session") -- a new tab/device replaces your own;
//  - `replaceSessionId`, when set, names another session to end ("taken over") to make room when the cap is
//    reached -- the api only forwards it after checking ownership / live.manageOthers;
//  - otherwise, with LIVE_MIC_MAX_SESSIONS other sessions on air, the encoder refuses (ack ok:false,
//    LIVE_MIC_START_CAP_REACHED_ERROR).
// `token` is a secret: never log it or store it in an audit payload.
export const LiveStartCommandSchema = z.object({
  commandId: z.string(),
  sessionId: z.string(),
  token: z.string(),
  expiresAt: z.string().datetime(),
  userId: z.string().nullable(),
  userName: z.string(),
  // Station music level under the mic (linear 0..1), applied for this session.
  musicVolume: z.number().min(0).max(1),
  replaceSessionId: z.string().nullable().default(null),
});
export type LiveStartCommand = z.infer<typeof LiveStartCommandSchema>;

export const LiveStopCommandSchema = z.object({
  commandId: z.string(),
  sessionId: z.string(),
});
export type LiveStopCommand = z.infer<typeof LiveStopCommandSchema>;

// Station-wide, not session-scoped -- sets the duck target the mixer ramps the primary
// bus toward while the mic is delivering audio. Takes effect immediately if a mic session
// is active (and is reflected in the next `live.state`); the api also persists it and sends
// it with every LiveStartCommand.
export const LiveMusicVolumeCommandSchema = z.object({
  commandId: z.string(),
  volume: z.number().min(0).max(1),
});
export type LiveMusicVolumeCommand = z.infer<typeof LiveMusicVolumeCommandSchema>;

export const RelayStartCommandSchema = z.object({
  commandId: z.string(),
  relayId: z.string(),
  name: z.string(),
  url: z.string().url(),
  startAt: z.string().datetime(),
  // null = no forced end -- run until the source itself stops (ExternalStreamEndBehavior.NATURAL).
  endAt: z.string().datetime().nullable(),
  onFailure: z.enum(["retry", "fallbackToQueue"]).default("fallbackToQueue"),
});
export type RelayStartCommand = z.infer<typeof RelayStartCommandSchema>;

export const RelayStopCommandSchema = z.object({ commandId: z.string(), relayId: z.string() });
export type RelayStopCommand = z.infer<typeof RelayStopCommandSchema>;

export const RelayCancelCommandSchema = z.object({ commandId: z.string(), relayId: z.string() });
export type RelayCancelCommand = z.infer<typeof RelayCancelCommandSchema>;

// "Apply and Restart" (v0.6.0): the encoder re-reads the saved stream settings (GET /internal/stream-settings) and swaps its
// output pipeline; the mixer, queue, live mic and relay keep running. Acked once the new output is up (ok:true), or
// with the reason it is not (could not read the settings, Icecast refused, the new output not healthy in time).
export const OutputReloadCommandSchema = z.object({ commandId: z.string() });
export type OutputReloadCommand = z.infer<typeof OutputReloadCommandSchema>;

// --- encoder status (encoder -> api, api -> control-panel via re-broadcast or direct subscribe) ---

// 3x the encoder's default 5s heartbeat interval (HEARTBEAT_INTERVAL_MS) -- enough
// slack for a slow tick without flagging a merely-late heartbeat as down. Shared
// so the api's /status route and the control panel's own on-air badge (which
// re-derives staleness client-side between heartbeats, rather than polling
// /status) can't drift apart on what "stale" means.
export const HEARTBEAT_STALE_MS = 15_000;

/** One mic session on the encoder, as published in `live.state` and embedded in the heartbeat. */
export const LiveSessionInfoSchema = z.object({
  sessionId: z.string(),
  userId: z.string().nullable(),
  userName: z.string(),
  startedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  state: LiveSessionStateSchema,
});
export type LiveSessionInfo = z.infer<typeof LiveSessionInfoSchema>;

/** Live mic snapshot: every session on the encoder and the station music level under the mic (linear 0..1). */
export const LiveStateSnapshotSchema = z.object({
  /** Every session the encoder holds, oldest first, including ones that are `ending` (draining their tail). */
  sessions: z.array(LiveSessionInfoSchema),
  musicVolume: z.number().min(0).max(1),
});
export type LiveStateSnapshot = z.infer<typeof LiveStateSnapshotSchema>;

// `radio.encoder.status.live.state` -- published on every change of a session or of the music volume. The encoder
// is the source of truth; the api mirrors it and the control panel renders "on air" from it.
export const LiveStateStatusSchema = LiveStateSnapshotSchema.extend({ ts: z.string().datetime() });
export type LiveStateStatus = z.infer<typeof LiveStateStatusSchema>;

/** One presenter in `live.levels`. */
export const LiveSessionLevelSchema = z.object({
  sessionId: z.string(),
  userId: z.string().nullable(),
  /** The on-air (played-out) peak reached LIVE_MIC_TALKING_THRESHOLD_DB within the last LIVE_MIC_TALKING_HOLD_MS. */
  talking: z.boolean(),
});
export type LiveSessionLevel = z.infer<typeof LiveSessionLevelSchema>;

// `radio.encoder.status.live.levels` -- who is talking right now, separate from `live.state` so its ~2 Hz cadence
// never churns the session state. Evaluated every LIVE_MIC_LEVELS_INTERVAL_MS but published only when a session's
// flag or the session list changes (and once with an empty list after the last session is gone). Display only.
export const LiveLevelsStatusSchema = z.object({
  ts: z.string().datetime(),
  sessions: z.array(LiveSessionLevelSchema),
});
export type LiveLevelsStatus = z.infer<typeof LiveLevelsStatusSchema>;

export const HeartbeatStatusSchema = z.object({
  ts: z.string().datetime(),
  uptimeSec: z.number().nonnegative(),
  activeSlots: z.object({
    primary: z.enum(["track", "filler", "relay", "none"]),
    jingle: z.boolean(),
    // A mic source is mounted in the mixer: true while ANY presenter's session is on air (or still draining).
    mic: z.boolean(),
    // How many mic sessions are on air (not `ending`).
    micSessions: z.number().int().nonnegative(),
  }),
  mixerUnderruns: z.number().int().nonnegative(),
  // The output the running pipeline produces (v0.6.0). The api treats this as the ACTIVE mode: the saved setting
  // can differ until the encoder applies it. Defaulted for a pre-0.6 encoder, which only knew HLS.
  outputMode: StreamOutputModeSchema.default("HLS"),
  // `updatedAt` of the stream settings the running pipeline was started with; null when it runs on the built-in
  // defaults (the api was unreachable at boot). Optional for a pre-0.6 encoder.
  appliedSettingsUpdatedAt: z.string().datetime().nullable().optional(),
  // The pipeline settings the running output was built from (with `outputMode` above, what is RUNNING). After an
  // Icecast refusal this is HLS from the same settings. Optional: an encoder before "Apply and Restart" does not send it.
  runningSettings: StreamPipelineSettingsSchema.omit({ outputMode: true }).nullable().optional(),
  // Why the running output is not what was asked for (the Icecast refusal), or -- while the output is unhealthy --
  // the last reason it failed. Null when there is nothing to say. Optional for older encoders.
  outputError: z.string().nullable().optional(),
  // "The output is healthy", in either mode (the name predates Icecast and is kept to avoid a contract rename):
  // the HLS muxer is running, or the Icecast push is making progress.
  hlsWriterHealthy: z.boolean(),
  // Filename (not full path) of the most recent complete segment the active
  // HLS muxer (ffmpeg or, in low-latency mode, gpac) has written -- null
  // before the first segment closes, e.g. moments after a fresh spawn, and
  // always null in Icecast mode.
  currentSegment: z.string().nullable(),
  // Same snapshot as the latest `live.state`, so a subscriber that missed it (e.g. after an api restart)
  // converges within one heartbeat.
  live: LiveStateSnapshotSchema,
});
export type HeartbeatStatus = z.infer<typeof HeartbeatStatusSchema>;

export const NowPlayingStatusSchema = NowPlayingSchema.extend({
  ts: z.string().datetime(),
  trackId: z.string().nullable(),
});
export type NowPlayingStatus = z.infer<typeof NowPlayingStatusSchema>;

export const QueueAdvancedStatusSchema = z.object({
  ts: z.string().datetime(),
  previousTrackId: z.string().nullable(),
  currentTrackId: z.string().nullable(),
  reason: z.enum(["auto", "manual-start", "skip", "scheduled"]),
});
export type QueueAdvancedStatus = z.infer<typeof QueueAdvancedStatusSchema>;

export const JingleStartedStatusSchema = z.object({
  ts: z.string().datetime(),
  jingleId: z.string(),
  title: z.string(),
  durationMs: z.number().int().positive(),
});
export type JingleStartedStatus = z.infer<typeof JingleStartedStatusSchema>;

export const JingleEndedStatusSchema = z.object({
  ts: z.string().datetime(),
  jingleId: z.string(),
});
export type JingleEndedStatus = z.infer<typeof JingleEndedStatusSchema>;

export const RelayStartedStatusSchema = z.object({
  ts: z.string().datetime(),
  relayId: z.string(),
});
export type RelayStartedStatus = z.infer<typeof RelayStartedStatusSchema>;

export const RelayEndedStatusSchema = z.object({
  ts: z.string().datetime(),
  relayId: z.string(),
  // "failed" = never connected before RelayStartCommand.onFailure's connect timeout elapsed;
  // "stopped" covers both a clean/natural end and an explicit relay.stop/cancel.
  reason: z.enum(["stopped", "failed"]).default("stopped"),
});
export type RelayEndedStatus = z.infer<typeof RelayEndedStatusSchema>;

export const ErrorStatusSchema = z.object({
  ts: z.string().datetime(),
  severity: z.enum(["warning", "critical"]),
  component: z.string(),
  message: z.string(),
  willRetry: z.boolean(),
});
export type ErrorStatus = z.infer<typeof ErrorStatusSchema>;

export const CommandAckStatusSchema = z.object({
  commandId: z.string(),
  ok: z.boolean(),
  error: z.string().nullable(),
});
export type CommandAckStatus = z.infer<typeof CommandAckStatusSchema>;

// --- control broadcasts (api -> control-panel, not encoder-originated) ---

export const ModeControlBroadcastSchema = z.object({
  ts: z.string().datetime(),
  mode: PlaybackModeSchema,
});
export type ModeControlBroadcast = z.infer<typeof ModeControlBroadcastSchema>;

export const QueueUpdatedBroadcastSchema = z.object({
  ts: z.string().datetime(),
  reason: z.string(),
});
export type QueueUpdatedBroadcast = z.infer<typeof QueueUpdatedBroadcastSchema>;

export const AlertBroadcastSchema = z.object({
  ts: z.string().datetime(),
  level: z.enum(["info", "warning", "error"]),
  code: z.string(),
  message: z.string(),
});
export type AlertBroadcast = z.infer<typeof AlertBroadcastSchema>;

// `radio.control.presence` -- the api's presence snapshot (same shape as GET /presence), re-sent in full on
// every change (join, leave/expiry, Mic ready, a user's abilities or name).
export const PresenceControlBroadcastSchema = PresenceSnapshotSchema;
export type PresenceControlBroadcast = z.infer<typeof PresenceControlBroadcastSchema>;

// `radio.control.listeners` -- the api's live listener count (same shape as GET /status/listeners, `source` = the
// active output mode it was counted from), published every LISTENER_READING_INTERVAL_MS (10 s) whether or not it
// changed. See dto/listeners.ts, ADR-0020 (HLS) and ADR-0023 (Icecast).
export const ListenersControlBroadcastSchema = ListenerCountSchema;
export type ListenersControlBroadcast = z.infer<typeof ListenersControlBroadcastSchema>;
