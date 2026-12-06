/**
 * Browser side of the live-mic transport (protocol v3, ported from LiveSport's useAudioStream; ADR-0007).
 *
 *  - The microphone and the Web Audio graph belong to the shared BroadcastAudioEngine (audio/broadcastAudioEngine.ts):
 *    one capture for the mic test, the broadcast and the header monitor.
 *  - `LiveMicLink` owns the websocket to the encoder (apps/encoder LiveMicServer): hello/ready handshake, then a
 *    MediaRecorder on a fresh engine ingest tap, created only after `ready` so its first chunk -- the one carrying
 *    the container header -- reaches the encoder's fresh decoder. One binary message per recorder chunk
 *    (LIVE_MIC_TIMESLICE_MS of Opus). Every connection gets its own recorder: chunks after the first carry no
 *    header, so nothing recorded for one socket is ever sent on another. Stats/ending messages, a graceful `bye`
 *    that flushes the recorder's last chunk first, and automatic reconnects with the same session id and token.
 *
 * Both are driven by the module-level store in liveMicStore.ts; nothing here touches React.
 */
import {
  LIVE_MIC_BYE_CLOSE_TIMEOUT_MS,
  LIVE_MIC_CLIENT_WATERMARK_BYTES,
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_FLUSH_STOP_TIMEOUT_MS,
  LIVE_MIC_FORMATS,
  LIVE_MIC_LEVEL_FLOOR_DB,
  LIVE_MIC_OPUS_BITRATE,
  LIVE_MIC_PROTOCOL_VERSION,
  LIVE_MIC_RECONNECT_BACKOFF_MAX_MS,
  LIVE_MIC_RECONNECT_BACKOFF_MIN_MS,
  LIVE_MIC_RECONNECT_GRACE_MS,
  LIVE_MIC_TIMESLICE_MS,
  isTerminalLiveMicCloseCode,
  liveMicMimeType,
  parseLiveMicServerMessage,
  type LiveMicEndingMessage,
  type LiveMicFormat,
  type LiveMicStatsMessage,
} from "@spectado/shared-types";
import type { IngestTap } from "./audio/broadcastAudioEngine";

export { MIC_GAIN_MAX } from "./audio/micPreferences";

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | undefined {
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
}

/**
 * The first live-mic format (in LIVE_MIC_FORMATS' preference order: WebM Opus, then Ogg Opus) this browser's
 * MediaRecorder can record, or null when it can record none of them.
 */
export function pickLiveMicFormat(
  isTypeSupported: (mimeType: string) => boolean = (mimeType) =>
    typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mimeType),
): { format: LiveMicFormat; mimeType: string } | null {
  for (const entry of LIVE_MIC_FORMATS) {
    try {
      if (isTypeSupported(entry.mimeType)) return { format: entry.format, mimeType: entry.mimeType };
    } catch {
      // Some browsers throw for unknown types instead of answering false.
    }
  }
  return null;
}

/** Short label for the UI ("Opus (WebM)"). */
export function describeLiveMicFormat(format: LiveMicFormat): string {
  return format === "opus-webm" ? "Opus (WebM)" : "Opus (Ogg)";
}

/**
 * Returns a human-readable reason live-mic capture can't work in this page, or null if it can.
 * Checked *before* asking the api for a session, so an impossible broadcast never reserves the
 * encoder's mic slot. The common real-world case: the panel opened over plain `http://` from anything
 * other than localhost -- browsers only expose `navigator.mediaDevices` in a secure context.
 */
export function liveMicUnsupportedReason(): string | null {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "The browser only allows microphone access on HTTPS (or http://localhost). Open the control panel over HTTPS to go on air.";
  }
  const Ctor = audioContextCtor();
  if (!Ctor) return "This browser doesn't support the Web Audio API.";
  if (typeof AudioWorkletNode === "undefined" || !("audioWorklet" in Ctor.prototype)) {
    return "This browser doesn't support AudioWorklet, which live mic capture needs.";
  }
  if (!pickLiveMicFormat()) {
    return "This browser can't record Opus audio (MediaRecorder with WebM or Ogg), which live mic needs. Use a current Chrome, Edge or Firefox.";
  }
  return null;
}

/** Absolute ws(s):// URL for the session's relative `wsPath`, against the page's own origin -- so it is right
 * however the panel was reached (LAN IP, domain, HTTPS -> wss, the Vite dev server's /live-mic proxy). */
export function liveMicSocketUrl(wsPath: string): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}${wsPath}`;
}

/** Turns a getUserMedia / audio setup failure into something a manager can act on. */
export function describeCaptureError(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone access was denied. Allow it for this site in the browser's address bar or site settings.";
      case "NotFoundError":
        return "No microphone was found. Plug one in or pick another input.";
      case "NotReadableError":
      case "AbortError":
        return "The microphone couldn't be opened -- it may be in use by another application.";
      case "OverconstrainedError":
        return "The selected microphone isn't available any more.";
    }
  }
  return err instanceof Error ? err.message : "Couldn't access the microphone.";
}


// --- websocket link ----------------------------------------------------------------------------------------------

/**
 * A socket that has not received anything from the server for this long is treated as dropped and replaced. Covers a
 * connect/handshake that hangs and a half-open connection: once ready, the server sends `stats` every
 * LIVE_MIC_STATS_INTERVAL_MS, so several seconds of silence means the path is dead even if the browser hasn't noticed.
 */
export const LIVE_MIC_LINK_SILENCE_TIMEOUT_MS = 6_000;
/** After the recorder's final chunk was sent, `bye` waits at most this long for the socket's send buffer to drain. */
const BYE_DRAIN_TIMEOUT_MS = 1_000;
const BYE_DRAIN_POLL_MS = 50;

/** The subset of the browser WebSocket the link uses; injectable for tests. */
export type LiveMicSocketFactory = (url: string) => WebSocket;

/** The subset of MediaRecorder the link uses; injectable for tests. */
export interface LiveMicRecorder {
  readonly state: "inactive" | "recording" | "paused";
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
}
export type LiveMicRecorderFactory = (stream: MediaStream, options: MediaRecorderOptions) => LiveMicRecorder;

export interface LiveMicLinkOptions {
  url: string;
  token: string;
  /** Container announced in `hello` and recorded by every connection's MediaRecorder. */
  format: LiveMicFormat;
  /** A fresh post-limiter stream for one recorder (BroadcastAudioEngine.createIngestTap). */
  createTap: () => IngestTap;
  /** The server accepted the hello (first connect and every reconnect); the recorder is running. */
  onReady: () => void;
  /** The connection dropped after having been ready; the link is retrying. */
  onReconnecting: () => void;
  onStats: (stats: LiveMicStatsMessage) => void;
  onEnding: (message: LiveMicEndingMessage) => void;
  /** The uplink fell behind (send buffer over LIVE_MIC_CLIENT_WATERMARK_BYTES); the link reconnects. */
  onBackpressure: () => void;
  /** The link gave up: terminal close code, no working connection within the reconnect grace (`code` null -- or
   * 4500 when the encoder's decoder kept failing for this browser's audio), or the recorder could not be started
   * (`code` null, `error` set). Never called after `bye()`/`byeNow()`/`close()`. */
  onTerminal: (code: number | null, error?: Error) => void;
  /** Defaults to `new WebSocket(url)`. */
  createSocket?: LiveMicSocketFactory;
  /** Defaults to `new MediaRecorder(stream, options)`. */
  createRecorder?: LiveMicRecorderFactory;
}

const SOCKET_OPEN = 1;

export class LiveMicLink {
  private socket: WebSocket | null = null;
  private ready = false;
  private closing = false;
  /** `bye()` is waiting for the recorder's final chunk: it is still sent although the link is closing. */
  private flushing = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * When the link last stopped carrying audio (the first attempt began, or a working connection was lost); the
   * reconnect grace counts from here. Cleared only once the encoder reports audio from this link (`stats`), not by
   * `ready`: a connection that is accepted again and again but never gets audio through (its decoder keeps dying,
   * close code 4500) must still run out of grace.
   */
  private unreachableSince: number | null = null;
  /** The last drop was the encoder's decoder failing (4500). */
  private lastDropEncoderError = false;
  /** The current connection's recorder and the tap it records (both belong to `socket`). */
  private recorder: LiveMicRecorder | null = null;
  private tap: IngestTap | null = null;
  /** Chunks are converted (Blob -> ArrayBuffer) and sent strictly in recording order. */
  private sendChain: Promise<void> = Promise.resolve();
  private readonly mimeType: string;
  private readonly createSocket: LiveMicSocketFactory;
  private readonly createRecorder: LiveMicRecorderFactory;
  /** Binary chunks sent over the link's lifetime (for diagnostics/tests). */
  chunksSent = 0;

  constructor(private readonly options: LiveMicLinkOptions) {
    this.mimeType = liveMicMimeType(options.format);
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.createRecorder =
      options.createRecorder ??
      // MediaRecorder's handlers take a full BlobEvent; the link only reads `data`.
      ((stream, recorderOptions) => new MediaRecorder(stream, recorderOptions) as unknown as LiveMicRecorder);
  }

  get isReady(): boolean {
    return this.ready;
  }

  connect(): void {
    if (this.closing || this.socket || this.reconnectTimer) return;
    this.unreachableSince = Date.now();
    this.open();
  }

  /**
   * Graceful stop: stops the recorder, waits for its final chunk (at most LIVE_MIC_FLUSH_STOP_TIMEOUT_MS) and for the
   * socket to send it, then sends `bye` and waits up to LIVE_MIC_BYE_CLOSE_TIMEOUT_MS for the server to close. So the
   * words spoken up to the click are on air. Resolves true if the server closed in time; either way the link is
   * closed afterwards and never reconnects. Keep the capture open until this resolves.
   */
  async bye(): Promise<boolean> {
    if (this.closing) return false;
    this.closing = true;
    this.clearTimers();
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN || !this.ready) {
      this.close();
      return false;
    }
    this.ready = false;
    await this.flushRecorder(socket);
    if (this.socket !== socket || socket.readyState !== SOCKET_OPEN) {
      this.close();
      return false;
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.close();
        resolve(false);
      }, LIVE_MIC_BYE_CLOSE_TIMEOUT_MS);
      socket.onclose = (event: CloseEvent) => {
        clearTimeout(timer);
        if (this.socket === socket) this.socket = null;
        // Only the encoder's own close proves it got the `bye` (1000) or had ended the session already (4008). Any
        // other close (1006: the connection broke first) leaves the session in its reconnect grace, so the caller
        // must end it through the api.
        resolve(event.code === LIVE_MIC_CLOSE_CODES.normal || event.code === LIVE_MIC_CLOSE_CODES.sessionEnded);
      };
      try {
        socket.send(JSON.stringify({ type: "bye" }));
      } catch {
        clearTimeout(timer);
        this.close();
        resolve(false);
      }
    });
  }

  /**
   * Page-unload variant of `bye()`: queues `bye` and a normal close without waiting for anything (the recorder's
   * unsent last chunk is lost). Returns true if the `bye` was queued on a ready socket (the encoder will end the
   * session itself); false means the caller has to end the session another way.
   */
  byeNow(): boolean {
    if (this.closing) return false;
    const socket = this.socket;
    const sent = !!socket && socket.readyState === SOCKET_OPEN && this.ready;
    if (sent) {
      try {
        // WebSocket.close() still flushes data queued before it, so the server sees `bye` and then the close.
        socket.send(JSON.stringify({ type: "bye" }));
      } catch {
        this.close();
        return false;
      }
    }
    this.close(sent ? LIVE_MIC_CLOSE_CODES.normal : undefined);
    return sent;
  }

  /** Drops the connection immediately, without `bye` and without retrying. Idempotent. */
  close(code?: number): void {
    this.closing = true;
    this.flushing = false;
    this.clearTimers();
    this.stopRecorder();
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    if (socket) detachAndClose(socket, code);
  }

  private open(): void {
    if (this.closing) return;
    this.ready = false;
    let socket: WebSocket;
    try {
      socket = this.createSocket(this.options.url);
    } catch {
      this.handleDrop(null);
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.armSilenceTimer(socket);

    socket.onopen = () => {
      if (this.socket !== socket) return;
      socket.send(
        JSON.stringify({
          type: "hello",
          v: LIVE_MIC_PROTOCOL_VERSION,
          token: this.options.token,
          format: this.options.format,
        }),
      );
    };
    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) return;
      if (!this.closing) this.armSilenceTimer(socket);
      if (typeof event.data !== "string") return;
      const message = parseLiveMicServerMessage(event.data);
      if (!message) return;
      switch (message.type) {
        case "ready": {
          if (this.ready || this.closing) return;
          // The recorder starts only now: its first chunk carries the container header the encoder's fresh decoder
          // needs (LiveSport lost it when the recorder started before the socket was ready).
          try {
            this.startRecorder(socket);
          } catch (err) {
            this.close();
            this.options.onTerminal(null, err instanceof Error ? err : new Error("Couldn't start recording the microphone."));
            return;
          }
          // `attempt` and `unreachableSince` are not reset here but when audio is confirmed (see "stats").
          this.ready = true;
          this.options.onReady();
          break;
        }
        case "stats":
          // The encoder has decoded audio of this session buffered or arriving: the link works. Only this resets the
          // backoff and the grace -- being accepted (`ready`) is not enough.
          if (this.ready && (message.bufferMs > 0 || message.levelDb > LIVE_MIC_LEVEL_FLOOR_DB)) {
            this.attempt = 0;
            this.unreachableSince = null;
          }
          this.options.onStats(message);
          break;
        case "ending":
          this.options.onEnding(message);
          break;
      }
    };
    // `error` is always followed by `close`; the close handler does the work.
    socket.onerror = null;
    socket.onclose = (event: CloseEvent) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.handleDrop(event.code);
    };
  }

  private startRecorder(socket: WebSocket): void {
    this.stopRecorder();
    const tap = this.options.createTap();
    let recorder: LiveMicRecorder;
    try {
      recorder = this.createRecorder(tap.stream, { mimeType: this.mimeType, audioBitsPerSecond: LIVE_MIC_OPUS_BITRATE });
    } catch (err) {
      tap.release();
      throw err;
    }
    this.tap = tap;
    this.recorder = recorder;
    recorder.ondataavailable = (event) => this.queueChunk(recorder, socket, event.data);
    recorder.onerror = () => {
      // The recorder died (e.g. the tap's track ended): replace the connection, which starts a fresh recorder.
      if (this.recorder === recorder && this.socket === socket && !this.closing) this.abandonSocket(socket);
    };
    try {
      recorder.start(LIVE_MIC_TIMESLICE_MS);
    } catch {
      // Some platforms reject a timeslice; one chunk per requestData/stop is still better than nothing.
      recorder.start();
    }
  }

  private queueChunk(recorder: LiveMicRecorder, socket: WebSocket, data: Blob): void {
    if (!data || data.size === 0) return;
    this.sendChain = this.sendChain
      .then(async () => {
        const bytes = await data.arrayBuffer();
        // A chunk of an older connection's recorder must never reach another socket (it has no container header).
        if (this.recorder !== recorder || this.socket !== socket || socket.readyState !== SOCKET_OPEN) return;
        if (!this.flushing && socket.bufferedAmount > LIVE_MIC_CLIENT_WATERMARK_BYTES) {
          // The uplink fell behind. Dropping a mid-stream chunk would corrupt the container stream, and queueing
          // more turns into ever-growing delay: start over on a fresh connection and recorder instead.
          this.options.onBackpressure();
          this.abandonSocket(socket);
          return;
        }
        socket.send(bytes);
        this.chunksSent++;
      })
      .catch(() => {
        // A failed conversion/send loses this chunk only; a broken socket surfaces through its close event.
      });
  }

  /** Stops the current recorder (its pending chunks are discarded) and releases its tap. Idempotent. */
  private stopRecorder(): void {
    const recorder = this.recorder;
    const tap = this.tap;
    this.recorder = null;
    this.tap = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Already stopped.
        }
      }
    }
    tap?.release();
  }

  /** Stops the recorder so it emits its final chunk, sends that chunk and lets the socket drain (all bounded). */
  private async flushRecorder(socket: WebSocket): Promise<void> {
    const recorder = this.recorder;
    if (recorder && recorder.state !== "inactive") {
      this.flushing = true;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LIVE_MIC_FLUSH_STOP_TIMEOUT_MS);
        recorder.onstop = () => {
          clearTimeout(timer);
          resolve();
        };
        try {
          recorder.stop();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
      // `dataavailable` (the final chunk) fires before `stop`, so the chain already holds it.
      await this.sendChain;
      const started = Date.now();
      while (
        this.socket === socket &&
        socket.readyState === SOCKET_OPEN &&
        socket.bufferedAmount > 0 &&
        Date.now() - started < BYE_DRAIN_TIMEOUT_MS
      ) {
        await new Promise((resolve) => setTimeout(resolve, BYE_DRAIN_POLL_MS));
      }
      this.flushing = false;
    }
    this.stopRecorder();
  }

  /** Gives up on `socket` (its own close event is ignored) and retries like any other drop. */
  private abandonSocket(socket: WebSocket): void {
    if (this.socket !== socket) return;
    this.socket = null;
    detachAndClose(socket);
    this.handleDrop(null);
  }

  private armSilenceTimer(socket: WebSocket): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null;
      // Dead path: replace it.
      this.abandonSocket(socket);
    }, LIVE_MIC_LINK_SILENCE_TIMEOUT_MS);
  }

  private handleDrop(code: number | null): void {
    const wasReady = this.ready;
    this.ready = false;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    if (this.closing) return;
    // The next connection records with a fresh recorder (and so a fresh container stream).
    this.stopRecorder();
    if (code !== null && isTerminalLiveMicCloseCode(code)) {
      this.closing = true;
      this.options.onTerminal(code);
      return;
    }
    if (code !== null) this.lastDropEncoderError = code === LIVE_MIC_CLOSE_CODES.encoderError;
    if (this.unreachableSince === null) this.unreachableSince = Date.now();
    if (Date.now() - this.unreachableSince >= LIVE_MIC_RECONNECT_GRACE_MS) {
      this.closing = true;
      // Accepted every time but never any audio through, and the decoder failed last: say so, not "unreachable".
      this.options.onTerminal(this.lastDropEncoderError ? LIVE_MIC_CLOSE_CODES.encoderError : null);
      return;
    }
    if (wasReady) this.options.onReconnecting();
    // The first retry after a working connection is immediate (a dropped TCP connection, a restarted proxy or a
    // crashed decoder is usually ready again at once); then MIN, 2 x MIN, ... capped at MAX. A connection that never
    // carried audio does not reset the backoff -- also not when it ended with 4500: a decoder that dies on every
    // attempt would otherwise be respawned in a zero-delay loop.
    const delay =
      this.attempt === 0
        ? 0
        : Math.min(LIVE_MIC_RECONNECT_BACKOFF_MIN_MS * 2 ** (this.attempt - 1), LIVE_MIC_RECONNECT_BACKOFF_MAX_MS);
    this.attempt = Math.min(this.attempt + 1, 16);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.reconnectTimer = null;
    this.silenceTimer = null;
  }
}

function detachAndClose(socket: WebSocket, code?: number): void {
  socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
  try {
    socket.close(code);
  } catch {
    // Already closed.
  }
}
