import { z } from "zod";
import { PlaybackModeSchema } from "../dto/common.js";
import { RelayUrlSchema } from "../dto/external-stream.js";
import { NowPlayingSchema } from "../dto/now-playing.js";
import { PresenceSnapshotSchema } from "../dto/presence.js";
import { ListenerCountSchema } from "../dto/listeners.js";
import {
  HlsPipelineSettingsSchema,
  IcecastPipelineSettingsSchema,
  OutputReloadResultsSchema,
} from "../dto/stream-settings.js";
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
  // The user's sessionVersion when the api issued this session. The api stops a session whose user's version has
  // moved on since (log out everywhere, a password change or reset), see users/liveMicRevocation.ts. Absent from
  // an older api: unknown, never compared.
  sessionVersion: z.number().int().nonnegative().nullable().optional(),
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
  url: RelayUrlSchema,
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

// "Apply and Restart" (v0.6.0; per output since v0.7.0): the encoder re-reads the saved stream settings
// (GET /internal/stream-settings), compares them with what each output runs (outputPipelineDifferences) and starts,
// stops or restarts only the outputs that differ -- the other output, the mixer, queue, live mic and relay keep
// running. Acked once every changed output is up (ok:true), or with the reason it is not (could not read the
// settings, Icecast refused, an output not healthy in time); the ack's `outputs` carries each output's outcome.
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
  /** The issuing sessionVersion from the LiveStartCommand (absent = unknown, e.g. an older encoder). */
  sessionVersion: z.number().int().nonnegative().nullable().optional(),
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

function encoderOutputStatusSchema<T extends z.ZodTypeAny>(pipeline: T) {
  return z.object({
    // The encoder runs this output: its pipeline is started (and supervised/restarted on failure) because the
    // applied settings have it enabled. False when it is off, or when the encoder refused it (see `error`).
    running: z.boolean(),
    // Running and producing: the HLS muxer is writing, or the Icecast push is making progress. False when not running.
    healthy: z.boolean(),
    // The pipeline settings this output runs; null when it does not run (or, from a 0.5 encoder, unknown).
    runningSettings: pipeline.nullable(),
    // Why this output is not running as asked (e.g. Icecast refused: no ICECAST_SOURCE_PASSWORD) or, while it is
    // unhealthy, the last reason it failed. Null when there is nothing to say.
    error: z.string().nullable(),
  });
}

/** One output in the heartbeat (v0.7.0). */
export const HlsOutputStatusSchema = encoderOutputStatusSchema(HlsPipelineSettingsSchema);
export type HlsOutputStatus = z.infer<typeof HlsOutputStatusSchema>;
export const IcecastOutputStatusSchema = encoderOutputStatusSchema(IcecastPipelineSettingsSchema);
export type IcecastOutputStatus = z.infer<typeof IcecastOutputStatusSchema>;

/** The heartbeat's `outputs`: both outputs, keyed as StreamOutputKey. */
export const HeartbeatOutputsSchema = z.object({ hls: HlsOutputStatusSchema, icecast: IcecastOutputStatusSchema });
export type HeartbeatOutputs = z.infer<typeof HeartbeatOutputsSchema>;

// --- COMPATIBILITY ONLY: the 0.6 heartbeat's single-output fields -----------------------------------------------
// A 0.7 encoder still sends them, derived from `outputs` (legacyHeartbeatFields), so a 0.6 api that is still running
// during a rolling upgrade reads the right output instead of defaulting to HLS. A 0.7 api never reads them: it uses
// `outputs` whenever that is present. Remove once a 0.6 api can no longer meet a current encoder.

/** COMPATIBILITY ONLY: the 0.6 `outputMode`. */
export const LegacyOutputModeSchema = z.enum(["HLS", "ICECAST"]);
/** COMPATIBILITY ONLY: the 0.6 `runningSettings` (the flat pipeline fields without the mode; same shape as HLS's). */
export const LegacyRunningSettingsSchema = HlsPipelineSettingsSchema;

/**
 * COMPATIBILITY ONLY: what an Icecast-only station puts in the 0.6 flat `runningSettings` for the HLS-only fields,
 * which the 0.6 Icecast output did not use either (the 0.6 api ignores them in Icecast mode). The database defaults.
 */
export const LEGACY_ICECAST_HLS_FIELDS = { segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false } as const;

export interface LegacyHeartbeatFields {
  outputMode: z.infer<typeof LegacyOutputModeSchema>;
  runningSettings: z.infer<typeof LegacyRunningSettingsSchema> | null;
  outputError: string | null;
}

/**
 * COMPATIBILITY ONLY: the 0.6 heartbeat fields for these outputs. The 0.6 contract had one output: it is Icecast only
 * when Icecast runs and HLS does not, else HLS (also when nothing runs); `runningSettings` and `outputError` are that
 * output's, in the 0.6 flat shape.
 */
export function legacyHeartbeatFields(outputs: HeartbeatOutputs): LegacyHeartbeatFields {
  if (outputs.icecast.running && !outputs.hls.running) {
    const running = outputs.icecast.runningSettings;
    return {
      outputMode: "ICECAST",
      runningSettings: running ? { ...running, ...LEGACY_ICECAST_HLS_FIELDS } : null,
      outputError: outputs.icecast.error,
    };
  }
  return { outputMode: "HLS", runningSettings: outputs.hls.runningSettings, outputError: outputs.hls.error };
}

const HeartbeatStatusObjectSchema = z.object({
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
  // `updatedAt` of the stream settings the running outputs were last (re)started from; null when they run on the
  // built-in defaults (the api was unreachable at boot). Optional for a pre-0.6 encoder.
  appliedSettingsUpdatedAt: z.string().datetime().nullable().optional(),
  // Each output's state (v0.7.0). The api treats this as what is ON AIR: the saved settings can differ until the
  // encoder applies them. A 0.6 heartbeat (`outputMode` + `runningSettings` + `outputError`) is converted by
  // upgradeLegacyHeartbeat below.
  outputs: HeartbeatOutputsSchema,
  // COMPATIBILITY ONLY (0.6 fields, see legacyHeartbeatFields): optional, sent by a 0.7 encoder for a 0.6 api and
  // never read by a 0.7 api, which uses `outputs`.
  outputMode: LegacyOutputModeSchema.optional(),
  runningSettings: LegacyRunningSettingsSchema.nullable().optional(),
  outputError: z.string().nullable().optional(),
  // Every RUNNING output is healthy (true with no output running: that is the saved choice, not a fault). Kept from
  // 0.5/0.6, where it meant "the one output is healthy", so an older api still reads a sensible value.
  hlsWriterHealthy: z.boolean(),
  // Filename (not full path) of the most recent complete segment the active
  // HLS muxer (ffmpeg or, in low-latency mode, gpac) has written -- null
  // before the first segment closes, e.g. moments after a fresh spawn, and
  // always null while HLS is not running.
  currentSegment: z.string().nullable(),
  // Same snapshot as the latest `live.state`, so a subscriber that missed it (e.g. after an api restart)
  // converges within one heartbeat.
  live: LiveStateSnapshotSchema,
});

/**
 * A 0.5/0.6 heartbeat in the 0.7 shape: its single output (`outputMode`, default HLS) becomes the only running one,
 * with its `runningSettings` (null from an encoder before "Apply and Restart"; for Icecast the codec/bitrates only),
 * `outputError` and `hlsWriterHealthy`; the other output is off. A heartbeat that has `outputs` is unchanged.
 */
export function upgradeLegacyHeartbeat(value: unknown): unknown {
  if (typeof value !== "object" || value === null || "outputs" in value) return value;
  const { outputMode, runningSettings, outputError, ...rest } = value as Record<string, unknown>;
  const healthy = rest.hlsWriterHealthy === true;
  const error = typeof outputError === "string" ? outputError : null;
  const settings = typeof runningSettings === "object" && runningSettings !== null ? (runningSettings as Record<string, unknown>) : null;
  const off = { running: false, healthy: false, runningSettings: null, error: null };
  const on = { running: true, healthy, error };
  if (outputMode === "ICECAST") {
    const icecastSettings = settings
      ? { codec: settings.codec, lowBitrateKbps: settings.lowBitrateKbps, highBitrateKbps: settings.highBitrateKbps }
      : null;
    return { ...rest, outputs: { hls: off, icecast: { ...on, runningSettings: icecastSettings } } };
  }
  return { ...rest, outputs: { hls: { ...on, runningSettings: settings }, icecast: off } };
}

export const HeartbeatStatusSchema = z.preprocess(upgradeLegacyHeartbeat, HeartbeatStatusObjectSchema);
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
  // Only on the ack of `output.reload` (v0.7.0): what the reload did to each output. `ok` is true only when every
  // output reached its saved state. Absent from every other ack and from a 0.6 encoder.
  outputs: OutputReloadResultsSchema.optional(),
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

// `radio.control.listeners` -- the api's live listener count (same shape as GET /status/listeners, the running outputs
// summed, `hls` / `icecast` = the split), published every LISTENER_READING_INTERVAL_MS (10 s) whether or not it
// changed. See dto/listeners.ts, ADR-0020 (HLS) and ADR-0030 (Icecast).
export const ListenersControlBroadcastSchema = ListenerCountSchema;
export type ListenersControlBroadcast = z.infer<typeof ListenersControlBroadcastSchema>;
