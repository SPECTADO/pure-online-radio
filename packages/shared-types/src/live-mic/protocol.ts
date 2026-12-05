import { z } from "zod";

/**
 * Live mic websocket protocol (control panel browser <-> encoder `LiveMicServer`).
 *
 * Connection: `ws(s)://<page host>/live-mic/<sessionId>` (no credentials in the URL). The first message from the
 * client must be a text `hello` carrying the session token and the capture sample rate; the server answers `ready`
 * and only then is the connection considered live. After that:
 *
 *  - client -> server, binary: one audio frame per message (see `encodeMicFrame`/`decodeMicFrame`):
 *      bytes 0..3  uint32 little-endian `seq` (increments once per captured frame, including frames the client
 *                  dropped locally under backpressure, so the server can see gaps)
 *      bytes 4..   signed 16-bit little-endian mono PCM at the `hello.sampleRate`
 *  - client -> server, text: `bye` (graceful stop; sent after the last audio frame)
 *  - server -> client, text: `ready`, `stats` (every LIVE_MIC_STATS_INTERVAL_MS), `ending`
 *
 * Text messages are JSON objects discriminated by `type`; both ends validate them with the schemas below.
 */

/** Protocol version carried in `hello.v`; the server rejects any other value with close code 4001. */
export const LIVE_MIC_PROTOCOL_VERSION = 2;

/**
 * Websocket close codes. `unauthorized`, `sessionEnded` and `replaced` are terminal: the client must not
 * reconnect after receiving one of them (see `isTerminalLiveMicCloseCode`).
 */
export const LIVE_MIC_CLOSE_CODES = {
  /** Normal closure, e.g. after a `bye`. */
  normal: 1000,
  /** Bad/missing token, invalid or wrong-version hello, or no hello within LIVE_MIC_HELLO_TIMEOUT_MS. */
  unauthorized: 4001,
  /** The session was stopped, taken over, timed out or reached its expiresAt. */
  sessionEnded: 4008,
  /** A newer connection for the same session replaced this one (the newer socket wins). */
  replaced: 4009,
} as const;
export type LiveMicCloseCode = (typeof LIVE_MIC_CLOSE_CODES)[keyof typeof LIVE_MIC_CLOSE_CODES];

export function isTerminalLiveMicCloseCode(code: number): boolean {
  return (
    code === LIVE_MIC_CLOSE_CODES.unauthorized ||
    code === LIVE_MIC_CLOSE_CODES.sessionEnded ||
    code === LIVE_MIC_CLOSE_CODES.replaced
  );
}

// --- timing (shared by both ends) ---

/** Duration of one audio frame; a frame holds `micFrameSamples(sampleRate)` samples. */
export const LIVE_MIC_FRAME_MS = 20;
/** Server closes with 4001 when no valid hello arrives within this time after the socket opens. */
export const LIVE_MIC_HELLO_TIMEOUT_MS = 5_000;
/** After a dropped connection the session stays `reconnecting` this long before it ends. */
export const LIVE_MIC_RECONNECT_GRACE_MS = 20_000;
/** Server-side websocket ping interval; a socket that misses a pong is terminated. */
export const LIVE_MIC_PING_INTERVAL_MS = 5_000;
/** A connected socket that delivers no audio frame for this long is treated as dropped. */
export const LIVE_MIC_NO_AUDIO_TIMEOUT_MS = 5_000;
/** Interval of server -> client `stats` messages. */
export const LIVE_MIC_STATS_INTERVAL_MS = 500;
/** A session stuck in `connecting` (authorized, no socket ever attached) ends after this long. */
export const LIVE_MIC_CONNECT_TIMEOUT_MS = 30_000;
/** Maximum session length; the session's expiresAt is startedAt + this. */
export const LIVE_MIC_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Client reconnect backoff: the first retry after a drop is immediate, then MIN, doubling per attempt, capped at MAX
 * (gives up after the grace period). Audio captured while reconnecting is queued (up to
 * LIVE_MIC_CLIENT_MAX_BUFFERED_MS) and sent after the next `ready`.
 */
export const LIVE_MIC_RECONNECT_BACKOFF_MIN_MS = 250;
export const LIVE_MIC_RECONNECT_BACKOFF_MAX_MS = 2_000;
/** After sending `bye` the client waits at most this long for the server to close the socket. */
export const LIVE_MIC_BYE_CLOSE_TIMEOUT_MS = 2_000;
/**
 * Client drops a captured frame (seq still increments) while socket.bufferedAmount exceeds this much audio; also the
 * most audio the client queues while (re)connecting. Note: Chrome hands websocket data to its network process at
 * once, so bufferedAmount stays ~0 even while TCP is stalled -- the encoder's jitter buffer handles that backlog.
 */
export const LIVE_MIC_CLIENT_MAX_BUFFERED_MS = 1_000;
/** Client clears its "weak connection" flag after this long without a dropped frame. */
export const LIVE_MIC_WEAK_CONNECTION_CLEAR_MS = 3_000;

/** Station default for the music level under the mic (linear gain 0..1), used until a value is stored. */
export const LIVE_MIC_DEFAULT_MUSIC_VOLUME = 0.3;

/** Floor for reported levels (`stats.levelDb`): silence is reported as this value, never -Infinity. */
export const LIVE_MIC_LEVEL_FLOOR_DB = -100;

// --- sample rate ---

/** Accepted range for `hello.sampleRate` (the browser's default AudioContext rate, never forced). */
export const LIVE_MIC_MIN_SAMPLE_RATE = 8_000;
export const LIVE_MIC_MAX_SAMPLE_RATE = 192_000;

export const LiveMicSampleRateSchema = z
  .number()
  .int()
  .min(LIVE_MIC_MIN_SAMPLE_RATE)
  .max(LIVE_MIC_MAX_SAMPLE_RATE);

/** Number of samples in one LIVE_MIC_FRAME_MS frame at the given rate (e.g. 960 at 48 kHz, 882 at 44.1 kHz). */
export function micFrameSamples(sampleRate: number): number {
  return Math.round((sampleRate * LIVE_MIC_FRAME_MS) / 1000);
}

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
  sampleRate: LiveMicSampleRateSchema,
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
  /** Audio currently buffered in the encoder's jitter buffer. */
  bufferMs: z.number().nonnegative(),
  /** Jitter buffer target depth. */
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
  takenOver: "taken over",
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

// --- binary audio frame ---

/** Size of the `seq` header in front of the PCM payload. */
export const LIVE_MIC_FRAME_HEADER_BYTES = 4;

export interface DecodedMicFrame {
  /** Frame sequence number (uint32, wraps at 2^32). */
  seq: number;
  /** Mono samples, owned by the caller (copied out of the message buffer). */
  pcm: Int16Array;
}

/**
 * Builds one binary websocket message: uint32 LE `seq` followed by `pcm` as s16le. `seq` is reduced modulo 2^32.
 * Works in browsers and Node (no Buffer).
 */
export function encodeMicFrame(seq: number, pcm: Int16Array): ArrayBuffer {
  const out = new ArrayBuffer(LIVE_MIC_FRAME_HEADER_BYTES + pcm.length * 2);
  const view = new DataView(out);
  view.setUint32(0, seq >>> 0, true);
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(LIVE_MIC_FRAME_HEADER_BYTES + i * 2, pcm[i]!, true);
  }
  return out;
}

/**
 * Parses one binary websocket message. Accepts an ArrayBuffer or any view over one (a Node Buffer is a
 * Uint8Array, so it can be passed as-is, whatever its byteOffset). Returns null when the message is shorter
 * than the header or the payload is not a whole number of 16-bit samples. An empty payload is valid.
 */
export function decodeMicFrame(data: ArrayBuffer | ArrayBufferView): DecodedMicFrame | null {
  const view = ArrayBuffer.isView(data)
    ? new DataView(data.buffer, data.byteOffset, data.byteLength)
    : new DataView(data);
  const payloadBytes = view.byteLength - LIVE_MIC_FRAME_HEADER_BYTES;
  if (payloadBytes < 0 || payloadBytes % 2 !== 0) return null;
  const seq = view.getUint32(0, true);
  const pcm = new Int16Array(payloadBytes / 2);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = view.getInt16(LIVE_MIC_FRAME_HEADER_BYTES + i * 2, true);
  }
  return { seq, pcm };
}
