/**
 * Browser side of the live-mic transport.
 *
 *  - `MicCapture` owns the microphone and the Web Audio graph:
 *      getUserMedia -> MediaStreamSource -> [highpass -> compressor] -> mic gain -> AudioWorklet "mic-capture"
 *    and hands out 20 ms mono PCM frames plus a per-frame peak (for the level meter). It has no idea about the
 *    network, so the same capture serves both "Test microphone" and a real broadcast.
 *  - `LiveMicLink` owns the websocket to the encoder (apps/encoder LiveMicServer): hello/ready handshake, one binary
 *    message per frame, backpressure, stats/ending messages, a graceful `bye`, and automatic reconnects with the
 *    same session id and token (audio captured while reconnecting is queued and sent after the next `ready`).
 *
 * Both are driven by the module-level store in liveMicStore.ts; nothing here touches React.
 */
import {
  LIVE_MIC_BYE_CLOSE_TIMEOUT_MS,
  LIVE_MIC_CLIENT_MAX_BUFFERED_MS,
  LIVE_MIC_CLOSE_CODES,
  LIVE_MIC_FRAME_MS,
  LIVE_MIC_PROTOCOL_VERSION,
  LIVE_MIC_RECONNECT_BACKOFF_MAX_MS,
  LIVE_MIC_RECONNECT_BACKOFF_MIN_MS,
  LIVE_MIC_RECONNECT_GRACE_MS,
  encodeMicFrame,
  isTerminalLiveMicCloseCode,
  micFrameSamples,
  parseLiveMicServerMessage,
  type LiveMicEndingMessage,
  type LiveMicStatsMessage,
} from "@spectado/shared-types";
// `?url` serves/emits the file as-is (no worker wrapper: the dev server would prepend `importScripts`, which
// AudioWorkletGlobalScope lacks); `no-inline` keeps it a real file under the `/manage/` base instead of a data:
// URL, which `audioWorklet.addModule()` does not load reliably in every browser.
import workletUrl from "./micCaptureWorklet.js?url&no-inline";

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | undefined {
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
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

// --- capture -----------------------------------------------------------------------------------------------------

/** Highpass corner that removes rumble/handling noise before the compressor. */
const HIGHPASS_HZ = 80;
/** Time constant (seconds) for gain changes: ~20 ms is click-free and still feels instant. */
const GAIN_TIME_CONSTANT_S = 0.02;
/** Highest mic gain (linear): 4 = +12 dB. */
export const MIC_GAIN_MAX = 4;

export interface MicCaptureOptions {
  /** Preferred input device; falls back to the system default when it has vanished. */
  deviceId?: string;
  voiceProcessing: boolean;
  /** Linear gain (0..4). */
  gain: number;
  /** One 20 ms mono frame (Int16 samples in `pcm`) and its pre-clamp float peak. */
  onFrame: (pcm: ArrayBuffer, peak: number) => void;
  /** The input track ended (device unplugged, permission revoked). */
  onTrackEnded: () => void;
  /** The input track was muted/unmuted by the browser or the OS. */
  onMuteChange: (muted: boolean) => void;
  /** The AudioContext left or re-entered "running" (e.g. the tab was suspended). */
  onContextStateChange: (state: AudioContextState) => void;
}

export class MicCapture {
  /** True when the requested device was gone and the system default was opened instead. */
  deviceFellBack = false;

  private closed = false;

  private constructor(
    readonly sampleRate: number,
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    /** Output level of the highpass + compressor path (1 when voice processing is on, else 0). */
    private readonly wet: GainNode,
    /** Output level of the unprocessed path (the complement of `wet`). */
    private readonly dry: GainNode,
    private readonly gainNode: GainNode,
    private readonly worklet: AudioWorkletNode,
    private readonly sink: GainNode,
  ) {}

  /**
   * Opens the mic and builds the graph. Rejects (releasing everything it opened) on any failure. Call it straight
   * from a click handler: the AudioContext is created synchronously, inside the click's user activation, so
   * autoplay policies let it start; `resume()` is still awaited in case the browser created it suspended.
   */
  static async open(options: MicCaptureOptions): Promise<MicCapture> {
    const Ctor = audioContextCtor();
    if (!Ctor) throw new Error("This browser doesn't support the Web Audio API.");
    // Default sample rate on purpose: forcing one makes some browsers resample the mic in software.
    const context = new Ctor({ latencyHint: "interactive" });
    const resumed = context.resume().catch(() => {});
    let stream: MediaStream | null = null;
    try {
      const acquired = await acquireStream(options.deviceId);
      stream = acquired.stream;
      await resumed;
      await context.audioWorklet.addModule(workletUrl);

      const source = context.createMediaStreamSource(stream);

      const highpass = context.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = HIGHPASS_HZ;

      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 12;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.2;

      // Both paths run all the time and are crossfaded, so toggling voice processing on air never clicks.
      const wet = context.createGain();
      const dry = context.createGain();
      wet.gain.value = options.voiceProcessing ? 1 : 0;
      dry.gain.value = options.voiceProcessing ? 0 : 1;

      const gainNode = context.createGain();
      gainNode.gain.value = clampGain(options.gain);

      const worklet = new AudioWorkletNode(context, "mic-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
        outputChannelCount: [1],
        processorOptions: { frameSamples: micFrameSamples(context.sampleRate) },
      });
      worklet.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; peak: number }>) =>
        options.onFrame(event.data.pcm, event.data.peak);

      // The worklet writes no output; routing it through a muted gain to the destination just keeps the node
      // "pulled" by the audio graph in every browser.
      const sink = context.createGain();
      sink.gain.value = 0;

      source.connect(highpass).connect(compressor).connect(wet).connect(gainNode);
      source.connect(dry).connect(gainNode);
      gainNode.connect(worklet).connect(sink).connect(context.destination);

      const capture = new MicCapture(context.sampleRate, stream, context, source, wet, dry, gainNode, worklet, sink);
      capture.deviceFellBack = acquired.fellBack;

      const track = stream.getAudioTracks()[0];
      if (track) {
        track.onended = () => options.onTrackEnded();
        track.onmute = () => options.onMuteChange(true);
        track.onunmute = () => options.onMuteChange(false);
        if (track.muted) options.onMuteChange(true);
      }
      context.onstatechange = () => {
        options.onContextStateChange(context.state);
        // Browsers suspend/interrupt contexts (OS audio session taken by a call, device change); try to continue.
        if (context.state !== "running" && context.state !== "closed") void context.resume().catch(() => {});
      };
      return capture;
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      void context.close().catch(() => {});
      throw err;
    }
  }

  /** Mic volume: linear gain 0..4, ramped over ~20 ms. */
  setGain(gain: number): void {
    if (!this.closed) rampTo(this.gainNode.gain, clampGain(gain), this.context.currentTime);
  }

  /** Crossfades (~20 ms) between the highpass + compressor chain and the unprocessed signal. */
  setVoiceProcessing(enabled: boolean): void {
    if (this.closed) return;
    rampTo(this.wet.gain, enabled ? 1 : 0, this.context.currentTime);
    rampTo(this.dry.gain, enabled ? 0 : 1, this.context.currentTime);
  }

  /** Releases the microphone and tears the graph down. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const track of this.stream.getAudioTracks()) {
      track.onended = null;
      track.onmute = null;
      track.onunmute = null;
    }
    this.stream.getTracks().forEach((t) => t.stop());
    this.worklet.port.onmessage = null;
    this.context.onstatechange = null;
    this.source.disconnect();
    this.worklet.disconnect();
    this.sink.disconnect();
    void this.context.close().catch(() => {});
  }
}

/** Mic gain is linear 0..MIC_GAIN_MAX; anything else (NaN from a corrupt preference, negatives) is clamped. */
function clampGain(gain: number): number {
  return Number.isFinite(gain) ? Math.min(MIC_GAIN_MAX, Math.max(0, gain)) : 1;
}

/** Glides `param` to `target` over ~GAIN_TIME_CONSTANT_S, starting from wherever a previous glide has got to. */
function rampTo(param: AudioParam, target: number, now: number): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.setTargetAtTime(target, now, GAIN_TIME_CONSTANT_S);
}

async function acquireStream(deviceId: string | undefined): Promise<{ stream: MediaStream; fellBack: boolean }> {
  const base: MediaTrackConstraints = {
    // Broadcast mic, not a video call: the browser's WebRTC voice processing treats anything steady as noise and
    // pulls it down to near-silence, and AGC "pumps" against the ducked music bed. Level control is the
    // mic-volume slider's and the optional voice-processing chain's job.
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 1 },
  };
  if (deviceId) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } } });
      return { stream, fellBack: false };
    } catch (err) {
      // A remembered device that has been unplugged since: use the default input instead of failing.
      if (!(err instanceof DOMException) || (err.name !== "OverconstrainedError" && err.name !== "NotFoundError")) {
        throw err;
      }
    }
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: base }), fellBack: true };
  }
  return { stream: await navigator.mediaDevices.getUserMedia({ audio: base }), fellBack: false };
}

// --- websocket link ----------------------------------------------------------------------------------------------

/**
 * A socket that has not received anything from the server for this long is treated as dropped and replaced. Covers a
 * connect/handshake that hangs and a half-open connection: once ready, the server sends `stats` every
 * LIVE_MIC_STATS_INTERVAL_MS, so several seconds of silence means the path is dead even if the browser hasn't noticed.
 */
export const LIVE_MIC_LINK_SILENCE_TIMEOUT_MS = 6_000;

/** The subset of the browser WebSocket the link uses; injectable for tests. */
export type LiveMicSocketFactory = (url: string) => WebSocket;

export interface LiveMicLinkOptions {
  url: string;
  token: string;
  sampleRate: number;
  /** The server accepted the hello (first connect and every reconnect). */
  onReady: () => void;
  /** The connection dropped after having been ready; the link is retrying. */
  onReconnecting: () => void;
  onStats: (stats: LiveMicStatsMessage) => void;
  onEnding: (message: LiveMicEndingMessage) => void;
  /** A frame was dropped because the socket's send buffer was over its limit. */
  onBackpressure: () => void;
  /** The link gave up (terminal close code, or no connection within the reconnect grace). `code` is null for the
   * latter. Never called after `bye()`/`byeNow()`/`close()`. */
  onTerminal: (code: number | null) => void;
  /** Defaults to `new WebSocket(url)`. */
  createSocket?: LiveMicSocketFactory;
}

const SOCKET_OPEN = 1;

export class LiveMicLink {
  private socket: WebSocket | null = null;
  private ready = false;
  private closing = false;
  private seq = 0;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the connection was lost (or the first attempt began); the reconnect grace counts from here. */
  private unreachableSince: number | null = null;
  private readonly maxBufferedBytes: number;
  /** Frames captured while not ready, sent after the next `ready` (see pushFrame). */
  private pending: ArrayBuffer[] = [];
  private readonly maxPendingFrames = Math.ceil(LIVE_MIC_CLIENT_MAX_BUFFERED_MS / LIVE_MIC_FRAME_MS);
  private readonly createSocket: LiveMicSocketFactory;

  constructor(private readonly options: LiveMicLinkOptions) {
    // Payload is 16-bit mono: sampleRate * 2 bytes per second of audio.
    this.maxBufferedBytes = Math.round((options.sampleRate * 2 * LIVE_MIC_CLIENT_MAX_BUFFERED_MS) / 1000);
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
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
   * Sends one captured frame. The sequence number advances for every frame -- including ones dropped here -- so
   * the server can see gaps. Frames captured while the link is not ready (the first handshake, or a reconnect
   * after a network blip) are queued, up to LIVE_MIC_CLIENT_MAX_BUFFERED_MS of audio (oldest dropped first), and
   * sent in order right after the next `ready`: a short blip then loses no audio -- the encoder's jitter buffer
   * absorbs the catch-up burst -- instead of the words spoken while reconnecting.
   */
  pushFrame(pcm: Int16Array): void {
    const seq = this.seq;
    this.seq = (this.seq + 1) >>> 0;
    if (this.closing) return;
    const socket = this.socket;
    if (!this.ready || !socket || socket.readyState !== SOCKET_OPEN) {
      this.pending.push(encodeMicFrame(seq, pcm));
      if (this.pending.length > this.maxPendingFrames) this.pending.shift();
      return;
    }
    if (socket.bufferedAmount > this.maxBufferedBytes) {
      this.options.onBackpressure();
      return;
    }
    socket.send(encodeMicFrame(seq, pcm));
  }

  /**
   * Graceful stop: sends `bye` (callers must have pushed their last frame already) and waits up to
   * LIVE_MIC_BYE_CLOSE_TIMEOUT_MS for the server to close. Resolves true if the server closed in time; either way
   * the link is closed afterwards and never reconnects.
   */
  bye(): Promise<boolean> {
    if (this.closing) return Promise.resolve(false);
    this.closing = true;
    this.clearTimers();
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN || !this.ready) {
      this.close();
      return Promise.resolve(false);
    }
    this.ready = false;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.close();
        resolve(false);
      }, LIVE_MIC_BYE_CLOSE_TIMEOUT_MS);
      socket.onclose = () => {
        clearTimeout(timer);
        if (this.socket === socket) this.socket = null;
        resolve(true);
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
   * Page-unload variant of `bye()`: queues `bye` and a normal close without waiting for anything. Returns true if
   * the `bye` was queued on a ready socket (the encoder will end the session itself); false means the caller has to
   * end the session another way.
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
    this.pending = [];
    this.clearTimers();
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
          sampleRate: this.options.sampleRate,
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
          if (this.ready) return;
          this.ready = true;
          this.attempt = 0;
          this.unreachableSince = null;
          // Audio captured while (re)connecting first, in capture order.
          const queued = this.pending;
          this.pending = [];
          for (const message of queued) socket.send(message);
          this.options.onReady();
          break;
        }
        case "stats":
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

  private armSilenceTimer(socket: WebSocket): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null;
      if (this.socket !== socket) return;
      // Dead path: abandon this socket (its own close event is ignored) and retry like any other drop.
      this.socket = null;
      detachAndClose(socket);
      this.handleDrop(null);
    }, LIVE_MIC_LINK_SILENCE_TIMEOUT_MS);
  }

  private handleDrop(code: number | null): void {
    const wasReady = this.ready;
    this.ready = false;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    if (this.closing) return;
    if (code !== null && isTerminalLiveMicCloseCode(code)) {
      this.closing = true;
      this.options.onTerminal(code);
      return;
    }
    if (this.unreachableSince === null) this.unreachableSince = Date.now();
    if (Date.now() - this.unreachableSince >= LIVE_MIC_RECONNECT_GRACE_MS) {
      this.closing = true;
      this.options.onTerminal(null);
      return;
    }
    if (wasReady) this.options.onReconnecting();
    // The first retry is immediate (a dropped TCP connection or a restarted proxy is usually reachable again at
    // once, and every 20 ms of delay is a frame to catch up); then MIN, 2 x MIN, ... capped at MAX.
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
