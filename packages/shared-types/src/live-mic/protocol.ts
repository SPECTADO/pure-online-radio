import { z } from "zod";

/**
 * Live mic websocket protocol v3 (control panel browser <-> encoder `LiveMicServer`), ported from the LiveSport
 * HLS uploader: compressed MediaRecorder chunks, one ffmpeg decoder per connection (ADR-0007).
 *
 * Connection: `ws(s)://<page host>/live-mic/<sessionId>` (no credentials in the URL). The first message from the
 * client must be a text `hello` carrying the session token and the container format it will send; the server
 * answers `ready` and only then does the client start its MediaRecorder. After that:
 *
 *  - client -> server, binary: one whole MediaRecorder chunk per message (`LIVE_MIC_TIMESLICE_MS` of Opus audio,
 *    no header of our own). The first chunk of a connection carries the container header and must pass
 *    `firstChunkMatchesFormat`, otherwise the server closes with `badStream` (4400). Every connection starts a
 *    fresh recorder (and so a fresh container stream); the encoder spawns a fresh decoder for it.
 *  - client -> server, text: `bye` (graceful stop; sent after the recorder's last chunk has been flushed)
 *  - server -> client, text: `ready`, `stats` (every LIVE_MIC_STATS_INTERVAL_MS), `ending`
 *
 * Text messages are JSON objects discriminated by `type`; both ends validate them with the schemas below.
 */

/** Protocol version carried in `hello.v`; the server rejects any other value with close code 4001. */
export const LIVE_MIC_PROTOCOL_VERSION = 3;

/**
 * Websocket close codes. `unauthorized`, `sessionEnded`, `replaced` and `badStream` are terminal: the client must
 * not reconnect after receiving one of them (see `isTerminalLiveMicCloseCode`). `encoderError` is retryable (at once
 * when the connection had carried audio, with the normal backoff otherwise).
 */
export const LIVE_MIC_CLOSE_CODES = {
  /** Normal closure, e.g. after a `bye`. */
  normal: 1000,
  /** Bad/missing token, invalid or wrong-version hello, or no hello within LIVE_MIC_HELLO_TIMEOUT_MS. */
  unauthorized: 4001,
  /**
   * The session itself ended: stopped (by its presenter or by someone with live.manageOthers), replaced by the same
   * user's newer session (another tab or device -- one session per user, ending reason `replaced`), kicked to make
   * room under LIVE_MIC_MAX_SESSIONS (`taken over`), timed out or reached its expiresAt. Other presenters' sessions
   * are not affected by any of these.
   */
  sessionEnded: 4008,
  /**
   * A newer CONNECTION for the same session replaced this one (the newer socket wins; e.g. a reconnect raced the old
   * socket's close). This is about sockets, not sessions: a new session of the same user ends the old session with
   * `sessionEnded` instead.
   */
  replaced: 4009,
  /** The first audio message was not binary or failed the container magic check for `hello.format`. Terminal. */
  badStream: 4400,
  /**
   * The encoder's decoder for this connection died (or produced no audio from the chunks it got). Retryable: the
   * client reconnects with a fresh recorder -- immediately if this connection had carried audio, otherwise with its
   * normal backoff. A session whose connections never deliver decodable audio still ends by the reconnect grace.
   */
  encoderError: 4500,
} as const;
export type LiveMicCloseCode = (typeof LIVE_MIC_CLOSE_CODES)[keyof typeof LIVE_MIC_CLOSE_CODES];

export function isTerminalLiveMicCloseCode(code: number): boolean {
  return (
    code === LIVE_MIC_CLOSE_CODES.unauthorized ||
    code === LIVE_MIC_CLOSE_CODES.sessionEnded ||
    code === LIVE_MIC_CLOSE_CODES.replaced ||
    code === LIVE_MIC_CLOSE_CODES.badStream
  );
}

// --- formats ---

/** Container/codec of the binary chunks, announced in `hello.format`. Opus only; there is no PCM fallback. */
export const LiveMicFormatSchema = z.enum(["opus-webm", "opus-ogg"]);
export type LiveMicFormat = z.infer<typeof LiveMicFormatSchema>;

/**
 * MediaRecorder mime type per format, in the client's preference order (LiveSport's order without mp3): the client
 * picks the first entry whose `mimeType` passes `MediaRecorder.isTypeSupported`. A browser with none of them is
 * unsupported.
 */
export const LIVE_MIC_FORMATS: readonly { readonly format: LiveMicFormat; readonly mimeType: string }[] = [
  { format: "opus-webm", mimeType: "audio/webm;codecs=opus" },
  { format: "opus-ogg", mimeType: "audio/ogg;codecs=opus" },
];

/** MediaRecorder mime type of a format (the inverse lookup of LIVE_MIC_FORMATS). */
export function liveMicMimeType(format: LiveMicFormat): string {
  return LIVE_MIC_FORMATS.find((f) => f.format === format)!.mimeType;
}

/** EBML magic (WebM/Matroska header) and Ogg capture pattern "OggS". */
const WEBM_MAGIC = [0x1a, 0x45, 0xdf, 0xa3] as const;
const OGG_MAGIC = [0x4f, 0x67, 0x67, 0x53] as const;

/**
 * Whether the first binary message of a connection starts with the container magic of `format` (EBML
 * `1a 45 df a3` for opus-webm, `OggS` for opus-ogg). The server closes with `badStream` when it does not. Takes
 * any Uint8Array, so a Node Buffer can be passed as-is.
 */
export function firstChunkMatchesFormat(format: LiveMicFormat, bytes: Uint8Array): boolean {
  const magic = format === "opus-webm" ? WEBM_MAGIC : OGG_MAGIC;
  if (bytes.length < magic.length) return false;
  return magic.every((b, i) => bytes[i] === b);
}

// --- timing and sizes (shared by both ends) ---

/**
 * MediaRecorder timeslice: one binary message carries about this much audio. A chunk cannot be decoded before it
 * arrives, so this is the biggest part of the mic latency (latency ~ chunk interval + LIVE_MIC_PLAYOUT_HOLD_MS).
 * Measured 2026-12-07: WebKit (Safari 27.2) emits exactly 250 ms chunks; Chrome rounds up to whole 60 ms Opus
 * packets (300 ms chunks, ~60 ms behind). Both stay regular to a few ms, also in a hidden tab (WebKit), and the
 * encoder's ffmpeg decodes each chunk within ~2-8 ms of the write. Was 2 s (LiveSport's value) until then.
 */
export const LIVE_MIC_TIMESLICE_MS = 250;
/** MediaRecorder `audioBitsPerSecond` (Opus, radio voice). */
export const LIVE_MIC_OPUS_BITRATE = 96_000;
/** Server closes with 4001 when no valid hello arrives within this time after the socket opens. */
export const LIVE_MIC_HELLO_TIMEOUT_MS = 5_000;
/** After a dropped connection the session stays `reconnecting` this long before it ends. */
export const LIVE_MIC_RECONNECT_GRACE_MS = 20_000;
/** Server-side websocket ping interval; a socket that misses a pong is terminated. */
export const LIVE_MIC_PING_INTERVAL_MS = 5_000;
/** A connected socket that delivers no audio chunk for this long is treated as dropped (many timeslices). */
export const LIVE_MIC_NO_AUDIO_TIMEOUT_MS = 5_000;
/** Interval of server -> client `stats` messages. */
export const LIVE_MIC_STATS_INTERVAL_MS = 500;
/** A session stuck in `connecting` (authorized, no socket ever attached) ends after this long. */
export const LIVE_MIC_CONNECT_TIMEOUT_MS = 30_000;
/** Maximum session length; the session's expiresAt is startedAt + this. */
export const LIVE_MIC_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Client reconnect backoff: the first retry after a drop is immediate, then MIN, doubling per attempt, capped at MAX
 * (gives up after the grace period). Each reconnect starts a fresh MediaRecorder after the next `ready`; audio
 * captured while disconnected is not queued.
 */
export const LIVE_MIC_RECONNECT_BACKOFF_MIN_MS = 250;
export const LIVE_MIC_RECONNECT_BACKOFF_MAX_MS = 2_000;
/** After sending `bye` the client waits at most this long for the server to close the socket. */
export const LIVE_MIC_BYE_CLOSE_TIMEOUT_MS = 2_000;
/**
 * When `socket.bufferedAmount` exceeds this, the client does not drop a mid-stream chunk (that would corrupt the
 * container stream): it closes the socket and reconnects with a fresh recorder.
 */
export const LIVE_MIC_CLIENT_WATERMARK_BYTES = 64 * 1024;
/** Largest binary message the server accepts (websocket `maxPayload`). */
export const LIVE_MIC_MAX_MESSAGE_BYTES = 512 * 1024;
/**
 * Encoder playout buffer hold: playback starts this long after the first decoded samples arrive (also after an
 * underrun). It is the margin by which a chunk may arrive late without an underrun, independent of the timeslice
 * (the buffer's depth floor in steady state is the hold, measured 540-560 ms with 2 s chunks), so it was kept when
 * the timeslice went from 2 s to 250 ms.
 */
export const LIVE_MIC_PLAYOUT_HOLD_MS = 600;
/**
 * Output watchdog of the encoder's per-connection decoder: a chunk was written and no PCM came out for this long ->
 * the decoder is failed (4500). Fixed, not a multiple of the timeslice: a healthy ffmpeg answers a chunk within
 * milliseconds, and this still sits well inside LIVE_MIC_RECONNECT_GRACE_MS.
 */
export const LIVE_MIC_DECODER_STALL_MS = 6_000;
/** On stop, the client waits at most this long for the recorder's final chunk before sending `bye`. */
export const LIVE_MIC_FLUSH_STOP_TIMEOUT_MS = 1_500;
/** Client clears its "weak connection" flag after this long without a backpressure reconnect. */
export const LIVE_MIC_WEAK_CONNECTION_CLEAR_MS = 3_000;

/** Station default for the music level under the mic (linear gain 0..1), used until a value is stored. */
export const LIVE_MIC_DEFAULT_MUSIC_VOLUME = 0.3;

/** Floor for reported levels (`stats.levelDb`): silence is reported as this value, never -Infinity. */
export const LIVE_MIC_LEVEL_FLOOR_DB = -100;

// --- session state ---

/**
 * Encoder-side session state, shared by the NATS `live.state` status and the websocket `stats` message.
 *  - connecting:   authorized, no socket attached yet (music is not ducked)
 *  - live:         socket attached and authenticated
 *  - reconnecting: socket dropped, waiting up to LIVE_MIC_RECONNECT_GRACE_MS for a new one
 *  - ending:       stopping; buffered audio is draining
 */
export const LiveSessionStateSchema = z.enum(["connecting", "live", "reconnecting", "ending"]);
export type LiveSessionState = z.infer<typeof LiveSessionStateSchema>;

// --- control messages: client -> server ---

export const LiveMicHelloMessageSchema = z.object({
  type: z.literal("hello"),
  v: z.literal(LIVE_MIC_PROTOCOL_VERSION),
  token: z.string().min(1),
  format: LiveMicFormatSchema,
});
export type LiveMicHelloMessage = z.infer<typeof LiveMicHelloMessageSchema>;

export const LiveMicByeMessageSchema = z.object({
  type: z.literal("bye"),
});
export type LiveMicByeMessage = z.infer<typeof LiveMicByeMessageSchema>;

export const LiveMicClientMessageSchema = z.discriminatedUnion("type", [
  LiveMicHelloMessageSchema,
  LiveMicByeMessageSchema,
]);
export type LiveMicClientMessage = z.infer<typeof LiveMicClientMessageSchema>;

// --- control messages: server -> client ---

export const LiveMicReadyMessageSchema = z.object({
  type: z.literal("ready"),
});
export type LiveMicReadyMessage = z.infer<typeof LiveMicReadyMessageSchema>;

export const LiveMicStatsMessageSchema = z.object({
  type: z.literal("stats"),
  state: LiveSessionStateSchema,
  /** Audio currently queued in the encoder's playout buffer (about the hold plus up to one chunk). */
  bufferMs: z.number().nonnegative(),
  /** Playout hold (LIVE_MIC_PLAYOUT_HOLD_MS). */
  targetMs: z.number().nonnegative(),
  /** Peak input level since the previous stats message, dBFS, floored at LIVE_MIC_LEVEL_FLOOR_DB. */
  levelDb: z.number(),
  /** Underruns since the session started. */
  underruns: z.number().int().nonnegative(),
});
export type LiveMicStatsMessage = z.infer<typeof LiveMicStatsMessageSchema>;

/** Common `ending.reason` values; the field itself is free text shown to the user. */
export const LIVE_MIC_ENDING_REASONS = {
  stopped: "stopped",
  /** Someone with live.manageOthers ended this session to make room for theirs (cap reached). */
  takenOver: "taken over",
  /** The same user started a new session (another tab or device): one session per user. */
  replaced: "replaced by your new session",
  expired: "expired",
  connectTimeout: "connect timeout",
  reconnectTimeout: "reconnect timeout",
} as const;

/**
 * Prefix of the CommandAck `error` with which the encoder refuses a `live.start` because another session is
 * active. The encoder publishes its current `live.state` right before that ack, so the api can answer 409 with
 * the active session instead of a generic 503 even when its mirror had not heard of that session yet.
 */
export const LIVE_MIC_START_ALREADY_ACTIVE_ERROR = "a live mic session is already active";

/**
 * Several presenters can be on air at once (v0.4.0, brief amendment 13): at most this many sessions that are not
 * `ending`, one per user. A code constant on purpose -- not an env var or a stream setting. Every presenter is one
 * small ffmpeg Opus decoder and ~96 kbit/s of uplink.
 */
export const LIVE_MIC_MAX_SESSIONS = 4;

/**
 * Prefix of the CommandAck `error` with which a multi-session encoder refuses a `live.start` because
 * LIVE_MIC_MAX_SESSIONS sessions are already on air (none of them the caller's own, and no `replaceSessionId` was
 * given). Like the legacy busy refusal, the encoder publishes its `live.state` right before the ack. (The legacy
 * LIVE_MIC_START_ALREADY_ACTIVE_ERROR above is only sent by a pre-0.4.0 single-session encoder.)
 */
export const LIVE_MIC_START_CAP_REACHED_ERROR = "the live mic session limit is reached";

/** `radio.encoder.status.live.levels` cadence: the encoder re-evaluates every presenter's talking flag this often. */
export const LIVE_MIC_LEVELS_INTERVAL_MS = 500;
/** A presenter counts as talking while the on-air (played-out) peak is at or above this level ... */
export const LIVE_MIC_TALKING_THRESHOLD_DB = -40;
/** ... and for this long after it last was, so pauses between words do not flicker the indicator. */
export const LIVE_MIC_TALKING_HOLD_MS = 1_000;

export const LiveMicEndingMessageSchema = z.object({
  type: z.literal("ending"),
  reason: z.string(),
});
export type LiveMicEndingMessage = z.infer<typeof LiveMicEndingMessageSchema>;

export const LiveMicServerMessageSchema = z.discriminatedUnion("type", [
  LiveMicReadyMessageSchema,
  LiveMicStatsMessageSchema,
  LiveMicEndingMessageSchema,
]);
export type LiveMicServerMessage = z.infer<typeof LiveMicServerMessageSchema>;

function parseJsonMessage<T>(schema: z.ZodType<T>, text: string): T | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Parses a text frame received by the server; null when it is not valid JSON or not a known client message. */
export function parseLiveMicClientMessage(text: string): LiveMicClientMessage | null {
  return parseJsonMessage(LiveMicClientMessageSchema, text);
}

/** Parses a text frame received by the client; null when it is not valid JSON or not a known server message. */
export function parseLiveMicServerMessage(text: string): LiveMicServerMessage | null {
  return parseJsonMessage(LiveMicServerMessageSchema, text);
}
