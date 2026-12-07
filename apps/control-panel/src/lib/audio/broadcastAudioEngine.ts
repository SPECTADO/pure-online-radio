/**
 * BroadcastAudioEngine -- TypeScript port of LiveSport's BroadcastAudioEngine.js (cms/src/audio), extended with the
 * radio's insert (voice processing, 0..4 gain, peak limiter + meter).
 *
 * Single owner of the microphone capture and of the Web Audio graphs used by live mic and the header monitor. The
 * microphone is opened exactly once; the ingest (MediaRecorder -> websocket -> encoder) and the local headphone
 * monitor both read that one track through the same fader, voice processing and volume x mute stages, so the
 * monitor hears what is sent.
 *
 *   ingest context (48 kHz, system default output, never re-routed, never audible):
 *     mic track -> source -> fader -> bus -+-> highpass -> compressor -> wet -+-> micGain -> limiter -> out -+-> tap(s)
 *                         (crossfade)      +-> dry ------------------------+  (vol x mute) (worklet,  |       -> MediaRecorder
 *                                                                                           peak meter) +-> gain 0 -> destination
 *
 *   monitor context (created on first use, routed to the headphones):
 *     mic track -> source -> fader -> bus -> [same voice chain] -> monitorMicGain -> monitorGain -> destination
 *                         (crossfade)                              (mirrors micGain) (monitor volume)
 *
 * The limiter is not mirrored into the monitor (it would need the worklet module in a second context); it only acts
 * above -1 dBFS, so the monitor differs from the broadcast only while the meter shows clipping.
 *
 * Why the monitor has its own AudioContext: it is the lowest-latency path from the microphone to the headphones
 * (tens of milliseconds on wired outputs). A MediaStreamAudioDestinationNode played by a hidden `<audio>` element
 * goes through Chrome's media-element renderer, which keeps whatever audio piled up while its output started
 * (Bluetooth spin-up, setSinkId) and gave LiveSport a constant delay of about a second.
 *
 * Why echo cancellation is OFF: see captureConstraints.ts.
 *
 * Why there are two contexts and the ingest one is never re-routed: a context's clock is the clock of its output
 * device. The ingest context stays on the system default output, so unplugging or switching headphones can never
 * stall the broadcast; only the monitor context follows the selected output (`AudioContext.setSinkId`). Browsers
 * without `AudioContext.setSinkId` but with `HTMLMediaElement.setSinkId` (Firefox) fall back to the media-element
 * route for a non-default output; Safari monitors on the system default. The monitor never falls back to another
 * output than the one selected: a failed routing stops it.
 *
 * Ingest channel layout: the fader is the mono stage; the taps keep the default stereo channel count, so the
 * MediaRecorder records dual-mono. The encoder's decoder downmixes to mono without halving the level (ADR-0007).
 *
 * Several parts of the panel can need the microphone at once (a live-mic test or broadcast, the header monitor's
 * "hear my mic"), so the capture is shared through named holds: `acquireInput(holder)` opens it (or reuses the open
 * one -- never a second getUserMedia), `releaseHold(holder)` drops the hold, and only the last release closes the
 * microphone and both contexts. Get the shared instance with `getBroadcastEngine()`.
 *
 * This class is plain TypeScript (no React) so it can be unit-tested with a fake AudioContext and so components
 * only ever call small, idempotent setters. `close()` releases everything but the instance stays usable: the next
 * call re-creates the context.
 *
 * Events (CustomEvent, `detail` typed in BroadcastEngineEventMap; or use `on()`):
 *   "input"   - capture state changed: { deviceId, active, muted, error, settings, fellBack }
 *   "state"   - ingest AudioContext state changed: { state }
 *   "output"  - monitor output routing applied or failed: { deviceId, error }
 *   "monitor" - the monitor stopped by itself: { active: false, error, reason } with reason "output" (the selected
 *               output could not be applied), "device" (the output failed) or "input" (the monitor cannot play this
 *               microphone); or its output reports a high latency (Bluetooth): { active: true, latency }
 *   "level"   - input peak (linear, before the limiter) about 15 times per second: { peak }
 * `subscribe()`/`getSnapshot()` give the same state as one immutable snapshot (useSyncExternalStore-ready).
 */
import {
  NOISE_SUPPRESSION_DEFAULT,
  PREFERRED_SAMPLE_RATE,
  buildCaptureConstraints,
  captureWarmupMsFor,
} from "./captureConstraints";
import { MIC_GAIN_MAX, loadMicPreferences } from "./micPreferences";
import { canSelectOutputDevice } from "./outputDevices";
// `?url` serves/emits the file as-is (no worker wrapper: the dev server would prepend `importScripts`, which
// AudioWorkletGlobalScope lacks); `no-inline` keeps it a real file under the `/manage/` base instead of a data:
// URL, which `audioWorklet.addModule()` does not load reliably in every browser.
import limiterWorkletUrl from "./micLimiterWorklet.js?url&no-inline";

export { MIC_GAIN_MAX, buildCaptureConstraints };

// Time constant for gain ramps: the ramp reaches 99 % after ~5 tau = 75 ms. Avoids clicks/zipper noise when the
// operator moves a slider or toggles mute while on air.
const GAIN_RAMP_TC = 0.015;
// Crossfade between the old and the new microphone when switching devices.
const CROSSFADE_TC = 0.01;
const CROSSFADE_RELEASE_MS = 80;
// How long we wait for a suspended context to start running (Bluetooth outputs can take more than a second to spin
// up).
const RESUME_TIMEOUT_MS = 1500;
// The monitor's output latency (as reported by the browser) above which the presenter is told that the headphones
// themselves add the delay (Bluetooth). Checked once the output has settled after the monitor starts.
const MONITOR_HIGH_LATENCY_S = 0.15;
const MONITOR_LATENCY_CHECK_MS = 1500;
/** Highpass corner that removes rumble/handling noise before the compressor. */
const HIGHPASS_HZ = 80;
/** Name the limiter worklet registers (micLimiterWorklet.js). */
const LIMITER_PROCESSOR = "mic-limiter";

export type MonitorStopReason = "output" | "device" | "input";
export type MonitorRoute = "context" | "element";
/** What `setMonitorEnabled` resolves with: "running", why not, or the monitor context's state. */
export type MonitorEnableResult = "running" | "superseded" | "unsupported" | "output-failed" | "suspended" | "closed" | string;

export interface InputEventDetail {
  deviceId: string;
  active: boolean;
  muted: boolean;
  error: Error | null;
  settings: MediaTrackSettings | null;
  /** The requested device was gone and the system default was opened instead. */
  fellBack: boolean;
}

export interface BroadcastEngineEventMap {
  input: InputEventDetail;
  state: { state: string };
  output: { deviceId: string; error: Error | null };
  monitor: { active: false; error: Error; reason: MonitorStopReason } | { active: true; latency: number };
  level: { peak: number };
}

/** Everything a UI needs to render the engine, as one immutable value (a new object whenever something changed). */
export interface BroadcastEngineSnapshot {
  /** A live microphone track is attached. */
  hasInput: boolean;
  /** The browser/OS muted the input track. */
  inputMuted: boolean;
  /** Last capture failure (cleared by the next successful open). */
  inputError: Error | null;
  /** Requested input device ("" = system default). */
  deviceId: string;
  /** Ingest AudioContext state ("closed" when there is none). */
  contextState: string;
  /** Who holds the capture open (e.g. "live-mic", "monitor"). */
  holders: readonly string[];
  /** Linear 0..MIC_GAIN_MAX. */
  micVolume: number;
  muted: boolean;
  voiceProcessing: boolean;
  monitorEnabled: boolean;
  /** Monitor AudioContext state ("closed" before the monitor was first used). */
  monitorState: string;
  /** 0..1. */
  monitorVolume: number;
  /** Selected monitor output ("" = system default). */
  outputDeviceId: string;
}

export interface IngestTap {
  /** A fresh post-limiter stream for one MediaRecorder. Never stop its tracks yourself; call `release()`. */
  stream: MediaStream;
  /** Idempotent. */
  release: () => void;
}

interface MonitorSource {
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  fader: GainNode;
}

/** @internal The current capture. */
export interface EngineCapture {
  stream: MediaStream;
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  fader: GainNode;
  deviceId: string;
  monitor: MonitorSource | null;
  /** performance.now() when getUserMedia delivered this capture (see captureWarmupRemainingMs). */
  openedAt: number;
}

/** Highpass + compressor ("wet") crossfaded with the unprocessed signal ("dry"); both always run. */
interface VoiceInsert {
  input: GainNode;
  wet: GainNode;
  dry: GainNode;
  nodes: AudioNode[];
}

/** The parts of AudioContext output routing that not every browser (or TS lib) has. */
interface SinkApi {
  setSinkId?: (id: string) => Promise<void>;
  sinkId?: unknown;
}
type ContextWithEvents = AudioContext & { onerror?: ((event: { error?: Error }) => void) | null };
type MediaElementWithSink = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };

const clamp = (v: unknown, max: number): number =>
  typeof v !== "number" || Number.isNaN(v) ? 0 : Math.max(0, Math.min(max, v));
const clamp01 = (v: unknown): number => clamp(v, 1);

const toError = (err: unknown): Error =>
  err instanceof Error ? err : new Error(typeof err === "string" ? err : "Unknown audio error");

type AudioContextCtor = new (options?: AudioContextOptions & { sinkId?: string }) => AudioContext;

const getAudioContextCtor = (): AudioContextCtor | null =>
  (window.AudioContext as AudioContextCtor | undefined) ??
  (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext ??
  null;

const sinkApi = (ctx: AudioContext): SinkApi => ctx as unknown as SinkApi;

const withTimeout = (promise: Promise<unknown>, ms: number): Promise<"done" | "error" | "timeout"> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve("done");
      },
      () => {
        clearTimeout(timer);
        resolve("error");
      },
    );
  });

function buildVoiceInsert(ctx: AudioContext, output: AudioNode, enabled: boolean): VoiceInsert {
  const input = ctx.createGain();
  input.channelCount = 1;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";

  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = HIGHPASS_HZ;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 12;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.2;

  // Crossfaded, so toggling voice processing on air never clicks.
  const wet = ctx.createGain();
  const dry = ctx.createGain();
  wet.gain.value = enabled ? 1 : 0;
  dry.gain.value = enabled ? 0 : 1;

  input.connect(highpass);
  highpass.connect(compressor);
  compressor.connect(wet);
  wet.connect(output);
  input.connect(dry);
  dry.connect(output);
  return { input, wet, dry, nodes: [input, highpass, compressor, wet, dry] };
}

function disconnectAll(nodes: Array<AudioNode | null | undefined>): void {
  for (const node of nodes) {
    try {
      node?.disconnect();
    } catch {
      // Already disconnected.
    }
  }
}

export interface BroadcastAudioEngineOptions {
  debug?: boolean;
  /** URL of micLimiterWorklet.js; injectable for tests. */
  limiterUrl?: string;
  /** Initial input device ("" = system default), gain and voice processing. */
  preferences?: { deviceId?: string; micVolume?: number; voiceProcessing?: boolean };
  /**
   * How long a fresh capture needs before its audio is usable on air; defaults to the browser's
   * (`captureWarmupMsFor(navigator.userAgent)`: 5.5 s in WebKit, 0 elsewhere).
   */
  captureWarmupMs?: number;
}

export class BroadcastAudioEngine extends EventTarget {
  debug: boolean;
  private readonly limiterUrl: string;

  /** @internal */ ctx: AudioContext | null = null;
  /** @internal Volume x mute stage of the ingest graph. */ micGain: GainNode | null = null;
  /** @internal */ voice: VoiceInsert | null = null;
  /** @internal Post-limiter output the taps read. */ ingestOut: GainNode | null = null;
  /** @internal Keeps the graph pulled in every browser (gain 0 to the destination). */ ingestSink: GainNode | null =
    null;
  /** @internal */ limiter: AudioWorkletNode | null = null;
  /** @internal */ taps = new Set<IngestTap>();
  private insertReady: Promise<boolean> = Promise.resolve(false);
  /** Why the limiter worklet could not be inserted (see `ensureInsertReady`). */
  insertError: Error | null = null;

  /** @internal Current capture. */ capture: EngineCapture | null = null;
  /** Requested input device ("" = system default). */
  deviceId = "";
  /** The last open had to fall back to the system default because the requested device was gone. */
  deviceFellBack = false;
  /** @internal */ noiseSuppression = NOISE_SUPPRESSION_DEFAULT;
  inputError: Error | null = null;
  // Every setInputDevice()/close() bumps this; a getUserMedia result that belongs to an older request is discarded
  // (and its tracks stopped).
  private generation = 0;
  private pendingInput: { deviceId: string; promise: Promise<boolean> } | null = null;
  private readonly holds = new Set<string>();

  /** See BroadcastAudioEngineOptions.captureWarmupMs. */
  readonly captureWarmupMs: number;
  micVolume = 1;
  muted = false;
  voiceProcessing = true;
  /** @internal */ monitorEnabled = false;
  monitorVolume = 0.25;
  outputDeviceId = "";

  // Headphone monitor: its own context, created on first use and kept until close() (a running context can be
  // re-used without a new user gesture).
  /** @internal */ monitorCtx: AudioContext | null = null;
  /** @internal */ monitorVoice: VoiceInsert | null = null;
  /** @internal Mirrors micGain (volume x mute). */ monitorMicGain: GainNode | null = null;
  /** @internal Monitor volume x enabled. */ monitorGain: GainNode | null = null;
  /** @internal "context" (destination) | "element" (fallback). */ monitorRoute: MonitorRoute | null = null;
  // True once the current sink was routed to `outputDeviceId`.
  private monitorRouted = false;
  private monitorDest: MediaStreamAudioDestinationNode | null = null; // element route only
  /** @internal element route only */ monitorElement: MediaElementWithSink | null = null;
  // Output routing calls run one after another (the last one wins).
  private monitorOutputQueue: Promise<unknown> = Promise.resolve();
  // Every setMonitorEnabled()/teardown bumps this; a late result is ignored.
  private monitorToken = 0;
  private monitorLatencyTimer: ReturnType<typeof setTimeout> | undefined;
  private monitorElementSinkId = "";
  // Output devices already reported as slow (one hint per device and page).
  private readonly monitorLatencyWarned = new Set<string>();

  private readonly listeners = new Set<() => void>();
  private snapshot: BroadcastEngineSnapshot;

  constructor({
    debug = false,
    limiterUrl = limiterWorkletUrl,
    preferences = {},
    captureWarmupMs = typeof navigator === "undefined" ? 0 : captureWarmupMsFor(navigator.userAgent ?? ""),
  }: BroadcastAudioEngineOptions = {}) {
    super();
    this.debug = debug;
    this.captureWarmupMs = captureWarmupMs;
    this.limiterUrl = limiterUrl;
    this.deviceId = preferences.deviceId ?? "";
    this.micVolume = clamp(preferences.micVolume ?? 1, MIC_GAIN_MAX);
    this.voiceProcessing = preferences.voiceProcessing ?? true;
    this.snapshot = this.buildSnapshot();
  }

  // ---------------------------------------------------------------- helpers
  private log(...args: unknown[]): void {
    if (this.debug) console.log("[AudioEngine]", ...args);
  }

  private emit<K extends keyof BroadcastEngineEventMap>(type: K, detail: BroadcastEngineEventMap[K]): void {
    this.dispatchEvent(new CustomEvent(type, { detail }));
    if (type !== "level") this.notify();
  }

  /** Typed addEventListener; returns the unsubscribe function. */
  on<K extends keyof BroadcastEngineEventMap>(type: K, listener: (detail: BroadcastEngineEventMap[K]) => void): () => void {
    const handler = (event: Event) => listener((event as CustomEvent<BroadcastEngineEventMap[K]>).detail);
    this.addEventListener(type, handler);
    return () => this.removeEventListener(type, handler);
  }

  /** Calls `listener` whenever `getSnapshot()` changes. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): BroadcastEngineSnapshot {
    return this.snapshot;
  }

  private buildSnapshot(): BroadcastEngineSnapshot {
    return {
      hasInput: this.hasInput,
      inputMuted: this.inputMuted,
      inputError: this.inputError,
      deviceId: this.deviceId,
      contextState: this.contextState,
      holders: Array.from(this.holds),
      micVolume: this.micVolume,
      muted: this.muted,
      voiceProcessing: this.voiceProcessing,
      monitorEnabled: this.monitorEnabled,
      monitorState: this.monitorState,
      monitorVolume: this.monitorVolume,
      outputDeviceId: this.outputDeviceId,
    };
  }

  private notify(): void {
    const next = this.buildSnapshot();
    const prev = this.snapshot;
    const same = (Object.keys(next) as Array<keyof BroadcastEngineSnapshot>).every((key) =>
      key === "holders" ? next.holders.join("\n") === prev.holders.join("\n") : next[key] === prev[key],
    );
    if (same) return;
    this.snapshot = next;
    for (const listener of Array.from(this.listeners)) listener();
  }

  get hasInput(): boolean {
    const track = this.capture?.track;
    return !!track && track.readyState === "live";
  }

  /**
   * How long until the current capture is past the browser's warm-up (WEBKIT_CAPTURE_WARMUP_MS in Safari: the
   * microphone is ~25-30 dB too quiet for its first ~4.9 s), so its audio can go on air; 0 when it is warm or there
   * is no capture. Counted from the capture's own getUserMedia, so a capture opened earlier by the mic test or the
   * header monitor is already warm.
   */
  captureWarmupRemainingMs(now: number = performance.now()): number {
    const capture = this.capture;
    if (!capture || !(this.captureWarmupMs > 0)) return 0;
    return Math.max(0, this.captureWarmupMs - (now - capture.openedAt));
  }

  get inputMuted(): boolean {
    return !!this.capture?.track?.muted;
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  get contextState(): string {
    return this.ctx ? this.ctx.state : "closed";
  }

  get sampleRate(): number | null {
    return this.ctx ? this.ctx.sampleRate : null;
  }

  /** State of the monitor context ("closed" before the monitor was first used). */
  get monitorState(): string {
    return this.monitorCtx ? this.monitorCtx.state : "closed";
  }

  /** Current capture settings as reported by the browser (for diagnostics). */
  getInputSettings(): MediaTrackSettings | null {
    const track = this.capture?.track;
    if (!track || track.readyState !== "live") return null;
    try {
      return track.getSettings();
    } catch {
      return null;
    }
  }

  /** Latency figures for diagnostics (seconds; null when unknown). */
  getLatencyInfo() {
    const settings = this.getInputSettings() as (MediaTrackSettings & { latency?: number }) | null;
    const monitor = this.monitorCtx;
    return {
      contextSampleRate: this.sampleRate,
      baseLatency: this.ctx?.baseLatency ?? null,
      outputLatency: this.ctx?.outputLatency ?? null,
      captureLatency: settings?.latency ?? null,
      monitorRoute: monitor ? this.monitorRoute : null,
      monitorSampleRate: monitor?.sampleRate ?? null,
      monitorBaseLatency: monitor?.baseLatency ?? null,
      monitorOutputLatency: monitor?.outputLatency ?? null,
    };
  }

  private emitInput(error: Error | null = null): void {
    this.emit("input", {
      deviceId: this.capture?.deviceId ?? this.deviceId,
      active: this.hasInput,
      muted: this.inputMuted,
      error,
      settings: this.getInputSettings(),
      fellBack: this.deviceFellBack,
    });
  }

  // ----------------------------------------------------------------- holds
  /**
   * Opens the microphone for `holder` (or joins the capture that is already open or opening -- never a second
   * getUserMedia) and keeps it open until `releaseHold(holder)`. `deviceId` defaults to the current/preferred input
   * ("" = system default); a different device than the open one switches the capture for every holder (crossfade).
   * Resolves true when the input is live; on false, `inputError` says why (the hold is kept either way, so a retry
   * or a later device change re-opens it). Call it from a user gesture where possible.
   */
  async acquireInput(holder: string, deviceId: string = this.deviceId): Promise<boolean> {
    if (!this.holds.has(holder)) {
      this.holds.add(holder);
      this.notify();
    }
    const pending = this.pendingInput;
    let promise = pending && pending.deviceId === deviceId ? pending.promise : this.setInputDevice(deviceId);
    let ok = await promise;
    // Superseded by a newer open (e.g. a device change meanwhile): its outcome is the one that counts.
    while (!ok && this.holds.has(holder) && this.pendingInput && this.pendingInput.promise !== promise) {
      promise = this.pendingInput.promise;
      ok = await promise;
    }
    return ok && this.holds.has(holder) && this.hasInput;
  }

  /**
   * Drops `holder`'s hold. The last release closes the microphone and both contexts (`close()`), so e.g. stopping a
   * broadcast keeps a capture the header monitor still holds, and closing the monitor keeps one that is on air.
   */
  releaseHold(holder: string): void {
    if (!this.holds.delete(holder)) return;
    this.notify();
    if (this.holds.size === 0) void this.close();
  }

  hasHold(holder: string): boolean {
    return this.holds.has(holder);
  }

  // --------------------------------------------------------------- context
  private createContext(sampleRate?: number | null): AudioContext {
    const Ctor = getAudioContextCtor();
    if (!Ctor) throw new Error("Web Audio API is not supported in this browser");
    const options: AudioContextOptions = { latencyHint: "interactive" };
    if (sampleRate) options.sampleRate = sampleRate;
    try {
      return new Ctor(options);
    } catch {
      // Older WebKit rejects the options object.
      return new Ctor();
    }
  }

  /**
   * Create the ingest AudioContext and the static part of its graph (idempotent). It stays on the system default
   * output (see the header comment); nothing in it is audible. The limiter worklet is inserted as soon as its
   * module has loaded (`ensureInsertReady()`).
   */
  ensureContext(sampleRate: number | null = PREFERRED_SAMPLE_RATE): AudioContext {
    if (this.ctx) return this.ctx;

    const ctx = this.createContext(sampleRate);
    this.ctx = ctx;
    ctx.onstatechange = () => {
      if (this.ctx === ctx) this.emit("state", { state: ctx.state });
    };

    this.micGain = ctx.createGain();
    this.micGain.gain.value = this.muted ? 0 : clamp(this.micVolume, MIC_GAIN_MAX);
    this.voice = buildVoiceInsert(ctx, this.micGain, this.voiceProcessing);
    this.ingestOut = ctx.createGain();
    this.micGain.connect(this.ingestOut); // replaced by micGain -> limiter -> ingestOut once the worklet loaded
    this.ingestSink = ctx.createGain();
    this.ingestSink.gain.value = 0;
    this.ingestOut.connect(this.ingestSink);
    this.ingestSink.connect(ctx.destination);
    this.insertReady = this.loadLimiter(ctx);

    this.log("context created", { sampleRate: ctx.sampleRate, state: ctx.state, baseLatency: ctx.baseLatency });

    this.emit("state", { state: ctx.state });
    return ctx;
  }

  private async loadLimiter(ctx: AudioContext): Promise<boolean> {
    try {
      if (!ctx.audioWorklet) throw new Error("This browser doesn't support AudioWorklet.");
      await ctx.audioWorklet.addModule(this.limiterUrl);
      if (this.ctx !== ctx || !this.micGain || !this.ingestOut) return false;
      const limiter = new AudioWorkletNode(ctx, LIMITER_PROCESSOR, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
        outputChannelCount: [1],
      });
      limiter.port.onmessage = (event: MessageEvent<{ peak: number }>) => {
        if (this.limiter === limiter) this.emit("level", { peak: event.data.peak });
      };
      // Swapped within one task, so no render quantum sees the graph without either path.
      this.micGain.disconnect(this.ingestOut);
      this.micGain.connect(limiter);
      limiter.connect(this.ingestOut);
      this.limiter = limiter;
      return true;
    } catch (err) {
      this.log("limiter worklet failed", err);
      if (this.ctx === ctx) this.insertError = toError(err);
      return false;
    }
  }

  /**
   * Resolves true once the limiter (and with it the level meter) is in the ingest graph. Never go on air when it is
   * false: the broadcast would be unlimited and unmetered.
   */
  async ensureInsertReady(): Promise<boolean> {
    try {
      this.ensureContext();
    } catch {
      return false;
    }
    return this.insertReady;
  }

  /** Resume a context, raced against a timeout (never rejects, never hangs). */
  private async resumeContext(ctx: AudioContext): Promise<string> {
    if (ctx.state === "running") return "running";
    const outcome = await withTimeout(ctx.resume(), RESUME_TIMEOUT_MS);
    if (outcome !== "done") this.log("resume did not complete:", outcome, ctx.state);
    return ctx.state;
  }

  /**
   * Resume a suspended context. Call it from a user gesture whenever possible. Resolves with the ingest context
   * state; never rejects and never hangs (a resume() without user activation stays pending in browsers, so it is
   * raced against a timeout). An existing monitor context is resumed too.
   */
  async resume(): Promise<string> {
    const monitor = this.monitorCtx;
    if (monitor && monitor.state !== "running") monitor.resume().catch(() => {});
    let ctx: AudioContext;
    try {
      ctx = this.ensureContext();
    } catch (err) {
      this.log("ensureContext failed", err);
      return "closed";
    }
    const state = await this.resumeContext(ctx);
    return this.ctx === ctx ? state : "closed";
  }

  /** True when the graph is processing audio (the ingest must not start otherwise: it would send silence). */
  async ensureRunning(): Promise<boolean> {
    return (await this.resume()) === "running";
  }

  // ----------------------------------------------------------------- input
  /**
   * Switch the microphone ("" = system default; null releases it). Acquires the new device first, crossfades to it
   * and only then releases the previous one, so a failed switch keeps the old microphone running (and a switch
   * while on air has no gap). A remembered device that has vanished falls back to the system default
   * (`deviceFellBack`). Resolves true when an input is live. Prefer `acquireInput()` outside the engine.
   */
  setInputDevice(deviceId: string | null, { noiseSuppression = this.noiseSuppression } = {}): Promise<boolean> {
    const promise = this.openInput(deviceId, noiseSuppression);
    if (deviceId !== null) {
      const entry = { deviceId, promise };
      this.pendingInput = entry;
      void promise.then(() => {
        if (this.pendingInput === entry) this.pendingInput = null;
      });
    } else {
      this.pendingInput = null;
    }
    return promise;
  }

  /**
   * A switch failed while a microphone is still live: the selection goes back to that microphone, so whoever joins
   * the capture next (`acquireInput()` with the default argument, a go-live) gets the live device instead of
   * retrying the failed one -- a retry that fails again would make the caller release the working microphone.
   */
  private revertToLiveDevice(): void {
    if (this.capture && this.hasInput) this.deviceId = this.capture.deviceId;
  }

  private async openInput(deviceId: string | null, noiseSuppression: boolean): Promise<boolean> {
    const generation = ++this.generation;
    this.noiseSuppression = !!noiseSuppression;

    if (deviceId === null) {
      this.releaseInput();
      this.inputError = null;
      this.emitInput(null);
      return false;
    }
    this.deviceId = deviceId;

    // Already live on that device with the wanted processing: nothing to do (a reverted failed switch must not
    // re-open the microphone that is on air).
    const liveNs = this.getInputSettings()?.noiseSuppression;
    if (
      this.capture?.deviceId === deviceId &&
      this.hasInput &&
      (liveNs === undefined || liveNs === this.noiseSuppression)
    ) {
      this.inputError = null;
      this.emitInput(null);
      return true;
    }

    let stream: MediaStream;
    let openedId = deviceId;
    let fellBack = false;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia(
          buildCaptureConstraints(deviceId, { noiseSuppression: this.noiseSuppression }),
        );
      } catch (err) {
        // A remembered device that has been unplugged since: use the default input instead of failing.
        const name = (err as { name?: string } | null)?.name;
        if (!deviceId || (name !== "OverconstrainedError" && name !== "NotFoundError")) throw err;
        if (generation !== this.generation) throw err;
        this.log("device gone, falling back to the default input", deviceId);
        stream = await navigator.mediaDevices.getUserMedia(
          buildCaptureConstraints("", { noiseSuppression: this.noiseSuppression }),
        );
        openedId = "";
        fellBack = true;
      }
    } catch (err) {
      if (generation !== this.generation) return false; // superseded meanwhile
      this.inputError = toError(err);
      this.log("getUserMedia failed", err);
      // Keep whatever microphone was running; the UI decides what to do.
      this.revertToLiveDevice();
      this.emit("input", {
        deviceId,
        active: this.hasInput,
        muted: this.inputMuted,
        error: this.inputError,
        settings: this.getInputSettings(),
        fellBack: false,
      });
      return false;
    }

    if (generation !== this.generation) {
      // A newer request (or close()) won while we were waiting.
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }

    try {
      this.attachCapture(stream, openedId);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      this.inputError = toError(err);
      this.log("attaching capture failed", err);
      this.revertToLiveDevice();
      this.emit("input", {
        deviceId,
        active: this.hasInput,
        muted: this.inputMuted,
        error: this.inputError,
        settings: this.getInputSettings(),
        fellBack: false,
      });
      return false;
    }
    if (fellBack) this.deviceId = "";
    this.deviceFellBack = fellBack;

    this.inputError = null;
    await this.reconcileNoiseSuppression(generation);
    if (generation !== this.generation) return false;
    // The reconcile may have had to re-open the device and failed: report that instead of a success that would
    // hide the lost microphone.
    this.emitInput(this.inputError);
    return this.hasInput && !this.inputError;
  }

  /** Connect a new stream to the graph with a crossfade from the old one. */
  private attachCapture(stream: MediaStream, deviceId: string): void {
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error("Microphone stream has no audio track");

    let ctx = this.ensureContext();
    let source: MediaStreamAudioSourceNode;
    try {
      source = ctx.createMediaStreamSource(stream);
    } catch (err) {
      // Firefox refuses a track whose rate differs from the context's rate and ignores the sampleRate constraint.
      // Rebuild the context at the device rate -- only possible while nothing records from the graph.
      if ((err as { name?: string } | null)?.name === "NotSupportedError" && this.taps.size === 0) {
        this.log("rebuilding the context at the device sample rate", err);
        this.teardownContext();
        ctx = this.ensureContext(null);
        source = ctx.createMediaStreamSource(stream);
      } else {
        throw err;
      }
    }

    const fader = ctx.createGain();
    // The fader is also the mono stage: a stereo capture (some interfaces, or Chromium with all processing off) is
    // downmixed here, so the monitor is centred and the ingest tap carries dual-mono.
    fader.channelCount = 1;
    fader.channelCountMode = "explicit";
    fader.channelInterpretation = "speakers";
    const old = this.capture;
    fader.gain.value = old ? 0 : 1;
    source.connect(fader);
    fader.connect(this.voice!.input);

    const capture: EngineCapture = { stream, track, source, fader, deviceId, monitor: null, openedAt: performance.now() };
    this.capture = capture;

    if (old) {
      const now = ctx.currentTime;
      fader.gain.setTargetAtTime(1, now, CROSSFADE_TC);
      old.fader.gain.setTargetAtTime(0, now, CROSSFADE_TC);
      if (old.monitor) {
        old.monitor.fader.gain.setTargetAtTime(0, old.monitor.ctx.currentTime, CROSSFADE_TC);
      }
      setTimeout(() => this.disposeCapture(old), CROSSFADE_RELEASE_MS);
    }
    if (this.monitorCtx && !this.attachMonitorSource(capture, !!old)) {
      // The monitor context cannot take this track (Firefox: other sample rate). Stop the monitor; switching it on
      // again builds a new context.
      this.stopMonitor(new Error("The headphone monitor cannot play this microphone"), "input");
    }

    const settings = this.getInputSettings();
    this.log("input ready", track.label, settings);
    if (settings && (settings.echoCancellation === true || settings.autoGainControl === true)) {
      console.warn(
        "[AudioEngine] Browser kept audio processing on the microphone:",
        settings,
        "- the broadcast may be degraded by echo cancellation / AGC.",
      );
    }

    track.onended = () => {
      if (this.capture !== capture) return;
      this.log("input track ended", track.label);
      this.releaseInput();
      const error = new Error("Microphone track ended");
      error.name = "TrackEndedError";
      this.inputError = error;
      this.emitInput(error);
    };
    track.onmute = () => {
      if (this.capture === capture) this.emitInput(null);
    };
    track.onunmute = () => {
      if (this.capture === capture) this.emitInput(null);
    };
  }

  private disposeCapture(capture: EngineCapture | null): void {
    if (!capture) return;
    disconnectAll([capture.source, capture.fader]);
    this.detachMonitorSource(capture);
    capture.track.onended = null;
    capture.track.onmute = null;
    capture.track.onunmute = null;
    capture.stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // Already stopped.
      }
    });
  }

  /** Stop the microphone and detach it from the graph. */
  private releaseInput(): void {
    const capture = this.capture;
    this.capture = null;
    this.disposeCapture(capture);
  }

  /**
   * Make the live track's noise suppression match `this.noiseSuppression`. Chromium usually cannot change audio
   * processing on a live track (the constraint is accepted but nothing changes) and hands a second capture of an
   * already open device the existing processing, so when the in-place change is not effective the device is
   * released and re-opened (a short gap).
   */
  private async reconcileNoiseSuppression(generation = this.generation, allowReacquire = true): Promise<void> {
    const capture = this.capture;
    const track = capture?.track;
    if (!capture || !track || track.readyState !== "live") return;
    const wanted = this.noiseSuppression;
    const current = () => this.getInputSettings()?.noiseSuppression;
    if (current() === undefined || current() === wanted) return;

    try {
      // The whole set is re-stated: applyConstraints replaces the track's constraints, and a lone noiseSuppression
      // would let AEC/AGC default back on.
      const full = buildCaptureConstraints(capture.deviceId, { noiseSuppression: wanted }).audio;
      await track.applyConstraints({ ...full, noiseSuppression: { exact: wanted } });
    } catch (err) {
      this.log("applyConstraints(noiseSuppression) rejected", (err as { name?: string } | null)?.name);
    }
    if (generation !== this.generation || this.capture !== capture) return; // superseded
    if (current() === wanted) {
      this.log("noiseSuppression applied in place:", wanted);
      // Toggled again while applyConstraints was pending: settle on the latest.
      if (this.noiseSuppression !== wanted) return this.reconcileNoiseSuppression(generation, allowReacquire);
      return;
    }
    if (!allowReacquire) {
      this.log("noiseSuppression could not be applied; keeping", current());
      return;
    }

    // Re-open the same device with the new processing. The old capture must be released first: while it is open
    // the browser would hand us its settings.
    this.log("re-opening the microphone for noiseSuppression =", wanted);
    const deviceId = capture.deviceId;
    this.releaseInput();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(buildCaptureConstraints(deviceId, { noiseSuppression: wanted }));
    } catch (err) {
      if (generation !== this.generation) return;
      this.inputError = toError(err);
      this.log("re-open failed", err);
      this.emitInput(this.inputError);
      return;
    }
    if (generation !== this.generation || this.capture) {
      // A device switch happened meanwhile: it owns the microphone now.
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    try {
      this.attachCapture(stream, deviceId);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      this.inputError = toError(err);
      this.emitInput(this.inputError);
      return;
    }
    if (current() !== wanted) {
      this.log("noiseSuppression still", current(), "after re-opening; the browser does not support it");
      return;
    }
    // The switch may have been toggled again while the device was re-opening.
    if (this.noiseSuppression !== wanted) return this.reconcileNoiseSuppression(generation, allowReacquire);
  }

  /** Change noise suppression; the live track is updated (or re-opened). */
  async setNoiseSuppression(enabled: boolean): Promise<void> {
    this.noiseSuppression = !!enabled;
    if (!this.hasInput) return;
    const generation = this.generation;
    await this.reconcileNoiseSuppression(generation);
    // A failed re-open must stay visible (the microphone is gone then).
    if (generation === this.generation) this.emitInput(this.inputError);
  }

  // ------------------------------------------------------------------ gains
  private rampGain(param: AudioParam | undefined, value: number, ctx: AudioContext | null = this.ctx, max = 1): void {
    if (!param || !ctx) return;
    const now = ctx.currentTime;
    try {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(clamp(value, max), now, GAIN_RAMP_TC);
    } catch {
      param.value = clamp(value, max);
    }
  }

  private applyMicGain(): void {
    const value = this.muted ? 0 : this.micVolume;
    this.rampGain(this.micGain?.gain, value, this.ctx, MIC_GAIN_MAX);
    this.rampGain(this.monitorMicGain?.gain, value, this.monitorCtx, MIC_GAIN_MAX);
  }

  /** Microphone gain, linear 0..MIC_GAIN_MAX (applies to the ingest and the monitor alike). */
  setMicVolume(volume: number): void {
    this.micVolume = clamp(volume, MIC_GAIN_MAX);
    this.applyMicGain();
    this.notify();
  }

  setMuted(muted: boolean): void {
    this.muted = !!muted;
    this.applyMicGain();
    this.notify();
  }

  /** Crossfades (~75 ms) between the highpass + compressor chain and the unprocessed signal, ingest and monitor. */
  setVoiceProcessing(enabled: boolean): void {
    this.voiceProcessing = !!enabled;
    for (const [voice, ctx] of [
      [this.voice, this.ctx],
      [this.monitorVoice, this.monitorCtx],
    ] as const) {
      this.rampGain(voice?.wet.gain, enabled ? 1 : 0, ctx);
      this.rampGain(voice?.dry.gain, enabled ? 0 : 1, ctx);
    }
    this.notify();
  }

  private applyMonitorGain(): void {
    // The monitor is audible only while it is enabled AND routed: a gain that opens before setSinkId resolved would
    // play the voice on whatever output the context started on (often loudspeakers, which feed back).
    const open = this.monitorEnabled && this.monitorRouted;
    this.rampGain(this.monitorGain?.gain, open ? this.monitorVolume : 0, this.monitorCtx);
  }

  // --------------------------------------------------------------- monitor
  /**
   * Create the monitor context and its static graph (idempotent). Where the browser allows it, the context is
   * opened directly on the selected output and without a sample rate, so it runs at the headphones' own rate
   * (nothing resampled) and needs no device switch at start. A later output change while the monitor is off drops
   * the context; the next use builds a new one.
   */
  private ensureMonitorContext(): AudioContext {
    if (this.monitorCtx) return this.monitorCtx;
    try {
      return this.buildMonitorGraph(this.createMonitorContext());
    } catch (err) {
      // Firefox refuses a track whose rate differs from the context's rate: retry once at the microphone's rate.
      const rate = this.getInputSettings()?.sampleRate;
      if ((err as { name?: string } | null)?.name !== "NotSupportedError" || !rate) throw err;
      this.log("rebuilding the monitor context at the device sample rate", rate);
      return this.buildMonitorGraph(this.createMonitorContext(rate));
    }
  }

  private createMonitorContext(sampleRate?: number): AudioContext {
    const Ctor = getAudioContextCtor();
    const sinkId = this.outputDeviceId;
    if (sinkId && Ctor && typeof (Ctor.prototype as SinkApi).setSinkId === "function") {
      const options: AudioContextOptions & { sinkId?: string } = { latencyHint: "interactive", sinkId };
      if (sampleRate) options.sampleRate = sampleRate;
      try {
        return new Ctor(options);
      } catch (err) {
        // Unknown device: start on the default output, silent; setSinkId then reports the failure and the monitor
        // does not start.
        this.log("monitor context on the selected output failed", (err as { name?: string } | null)?.name);
      }
    }
    return this.createContext(sampleRate);
  }

  private buildMonitorGraph(ctx: AudioContext): AudioContext {
    const micGain = ctx.createGain();
    micGain.gain.value = this.muted ? 0 : clamp(this.micVolume, MIC_GAIN_MAX);
    const voice = buildVoiceInsert(ctx, micGain, this.voiceProcessing);
    const monitorGain = ctx.createGain();
    monitorGain.gain.value = 0; // opened once the output is routed
    micGain.connect(monitorGain);

    this.monitorCtx = ctx;
    this.monitorVoice = voice;
    this.monitorMicGain = micGain;
    this.monitorGain = monitorGain;
    this.monitorRoute = null;
    this.monitorRouted = false;
    // Silent (gain 0) until applyMonitorOutput() confirms the output.
    this.setMonitorSink("context");
    try {
      this.attachMonitorSource(this.capture, false, true);
    } catch (err) {
      this.monitorCtx = null;
      this.monitorVoice = null;
      this.monitorMicGain = null;
      this.monitorGain = null;
      ctx.close().catch(() => {});
      throw err;
    }
    (ctx as ContextWithEvents).onerror = (event) => {
      // Chromium: the output device failed or vanished.
      if (this.monitorCtx !== ctx) return;
      this.log("monitor context error", event?.error ?? event);
      this.stopMonitor(event?.error ?? new Error("The headphone output failed"), "device");
    };
    ctx.onstatechange = () => {
      if (this.monitorCtx !== ctx) return;
      // Back from a suspension (interruption, device spin-up): start from a fresh source so the delay that piled up
      // meanwhile is not kept.
      if (ctx.state === "running" && this.monitorEnabled) this.refreshMonitorSource();
      this.notify();
    };
    this.log("monitor context created", {
      sampleRate: ctx.sampleRate,
      state: ctx.state,
      baseLatency: ctx.baseLatency,
      contextSinkId: typeof sinkApi(ctx).setSinkId === "function",
    });
    return ctx;
  }

  /** Feed a capture into the monitor graph. Returns false when the monitor context cannot take the track (`rethrow`
   * makes it throw instead). */
  private attachMonitorSource(capture: EngineCapture | null, crossfade = false, rethrow = false): boolean {
    const ctx = this.monitorCtx;
    if (!ctx || !capture || capture.monitor || !this.monitorVoice) return true;
    let source: MediaStreamAudioSourceNode;
    try {
      source = ctx.createMediaStreamSource(capture.stream);
    } catch (err) {
      if (rethrow) throw err;
      this.log("monitor source failed", (err as { name?: string } | null)?.name);
      return false;
    }
    const fader = ctx.createGain();
    fader.channelCount = 1; // mono stage, as in the ingest graph
    fader.channelCountMode = "explicit";
    fader.channelInterpretation = "speakers";
    fader.gain.value = crossfade ? 0 : 1;
    source.connect(fader);
    fader.connect(this.monitorVoice.input);
    if (crossfade) fader.gain.setTargetAtTime(1, ctx.currentTime, CROSSFADE_TC);
    capture.monitor = { ctx, source, fader };
    return true;
  }

  private detachMonitorSource(capture: EngineCapture | null): void {
    const monitor = capture?.monitor;
    if (!capture || !monitor) return;
    capture.monitor = null;
    disconnectAll([monitor.source, monitor.fader]);
  }

  /**
   * Replace the monitor's source node with a new one. Chromium buffers a MediaStream source in a FIFO (up to ~60 ms)
   * that never drains: audio that piled up while the output stalled (start, device switch, suspension) would stay
   * as extra delay. A new node starts with an empty FIFO.
   */
  private refreshMonitorSource(): void {
    const capture = this.capture;
    if (!capture || !this.monitorCtx) return;
    this.detachMonitorSource(capture);
    if (!this.attachMonitorSource(capture)) {
      this.stopMonitor(new Error("The headphone monitor cannot play this microphone"), "input");
    }
  }

  /** Connect the monitor to the context destination or, as a fallback, to a media element that can be routed. */
  private setMonitorSink(route: MonitorRoute): void {
    if (this.monitorRoute === route) return;
    const ctx = this.monitorCtx!;
    const gain = this.monitorGain!;
    try {
      gain.disconnect();
    } catch {
      // Not connected yet.
    }
    this.releaseMonitorElement();
    if (route === "element") {
      const dest = ctx.createMediaStreamDestination();
      gain.connect(dest);
      const el = document.createElement("audio") as MediaElementWithSink;
      // Started by playMonitorElement() once routed, never on the default output first.
      el.autoplay = false;
      (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      el.volume = 1;
      el.srcObject = dest.stream;
      this.monitorDest = dest;
      this.monitorElement = el;
      this.monitorElementSinkId = "";
    } else {
      gain.connect(ctx.destination);
    }
    this.monitorRoute = route;
  }

  private releaseMonitorElement(): void {
    const el = this.monitorElement;
    if (el) {
      try {
        el.pause();
        el.srcObject = null;
      } catch {
        // Already released.
      }
    }
    this.monitorElement = null;
    this.monitorDest = null;
  }

  private playMonitorElement(): void {
    const el = this.monitorElement;
    if (el && el.paused) {
      el.play().catch((err: { name?: string }) => this.log("monitor element play() rejected", err?.name));
    }
  }

  private monitorRouteFor(deviceId: string): MonitorRoute {
    if (!deviceId || (this.monitorCtx && typeof sinkApi(this.monitorCtx).setSinkId === "function")) return "context";
    // No AudioContext.setSinkId: a routable media element (Firefox), or the system default (Safari, nothing can be
    // routed there).
    return canSelectOutputDevice() ? "element" : "context";
  }

  /** Whether the monitor already plays on `deviceId` (or cannot be routed at all). */
  private monitorSinkMatches(deviceId: string): boolean {
    const ctx = this.monitorCtx;
    const route = this.monitorRouteFor(deviceId);
    if (!ctx || route !== this.monitorRoute) return false;
    if (route === "element") return this.monitorElementSinkId === deviceId;
    // Nothing can be routed (Safari, or Firefox on the default output).
    const api = sinkApi(ctx);
    if (typeof api.setSinkId !== "function") return true;
    return typeof api.sinkId === "string" && api.sinkId === deviceId;
  }

  /** Apply `outputDeviceId` to the monitor (no-op before its first use). */
  private async applyMonitorOutput(): Promise<void> {
    const ctx = this.monitorCtx;
    if (!ctx) return;
    const deviceId = this.outputDeviceId;
    if (this.monitorSinkMatches(deviceId)) {
      this.monitorRouted = true;
      this.applyMonitorGain();
      return;
    }
    if (!this.monitorEnabled) {
      // Not in use: drop the context; the next use opens one directly on the new output (its own sample rate, no
      // switch).
      this.teardownMonitorContext();
      this.notify();
      return;
    }
    const route = this.monitorRouteFor(deviceId);
    if (route !== this.monitorRoute) {
      // A new sink starts on the system default output: silent until routed.
      this.monitorRouted = false;
      this.applyMonitorGain();
      this.setMonitorSink(route);
    }
    try {
      if (route === "element") {
        await this.monitorElement!.setSinkId!(deviceId);
        this.monitorElementSinkId = deviceId;
      } else {
        const api = sinkApi(ctx);
        if (typeof api.setSinkId === "function") await api.setSinkId.call(ctx, deviceId);
      }
    } catch (err) {
      if (this.monitorCtx !== ctx) return;
      this.log("monitor setSinkId failed", (err as { name?: string } | null)?.name);
      if (this.monitorEnabled) {
        // Never keep playing on an output other than the one selected: the monitor stops and the UI is told.
        this.stopMonitor(toError(err), "output");
      } else {
        this.emit("output", { deviceId, error: toError(err) });
      }
      throw err;
    }
    if (this.monitorCtx !== ctx) return;
    this.monitorRouted = true;
    if (this.monitorEnabled) {
      this.refreshMonitorSource();
      this.playMonitorElement();
      this.scheduleMonitorLatencyCheck();
    }
    this.applyMonitorGain();
    this.log("monitor output set", deviceId || "(default)", route);
    this.emit("output", { deviceId, error: null });
  }

  /**
   * Tell the presenter when the output itself is slow (Bluetooth), once the output has settled. Skipped on the
   * media-element route: the context's figures do not describe the element's output there.
   */
  private scheduleMonitorLatencyCheck(): void {
    clearTimeout(this.monitorLatencyTimer);
    const ctx = this.monitorCtx;
    const token = this.monitorToken;
    const deviceId = this.outputDeviceId;
    if (!ctx || this.monitorRoute === "element") return;
    this.monitorLatencyTimer = setTimeout(() => {
      if (this.monitorCtx !== ctx || this.monitorToken !== token || !this.monitorEnabled) return;
      const latency = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
      this.log("monitor output latency", latency);
      if (latency <= MONITOR_HIGH_LATENCY_S || this.monitorLatencyWarned.has(deviceId)) return;
      this.monitorLatencyWarned.add(deviceId);
      this.emit("monitor", { active: true, latency });
    }, MONITOR_LATENCY_CHECK_MS);
  }

  /**
   * Headphone monitor of the microphone on/off. Resolves with "running" when the monitor plays, otherwise with why
   * it does not: "superseded" (a newer call, or the monitor stopped meanwhile and said so with a "monitor" event),
   * "unsupported" (no monitor context could be built), "output-failed" (the selected output could not be applied;
   * the voice is never played elsewhere instead) or the context state ("suspended": no user gesture). It plays the
   * capture that is open (see `acquireInput`); without one it is silent until a capture is attached.
   */
  async setMonitorEnabled(enabled: boolean): Promise<MonitorEnableResult> {
    this.monitorEnabled = !!enabled;
    const token = ++this.monitorToken;
    clearTimeout(this.monitorLatencyTimer);
    this.notify();
    if (!this.monitorEnabled) {
      this.applyMonitorGain();
      return this.monitorState;
    }

    let ctx: AudioContext;
    try {
      ctx = this.ensureMonitorContext();
    } catch (err) {
      this.log("monitor context failed", err);
      this.monitorEnabled = false;
      this.notify();
      return "unsupported";
    }
    const superseded = () => token !== this.monitorToken || this.monitorCtx !== ctx;
    const fail = (result: MonitorEnableResult) => {
      this.monitorEnabled = false;
      this.applyMonitorGain();
      this.notify();
      return result;
    };

    // Route first; the gain opens only on the wanted output.
    let routed = true;
    try {
      await this.setOutputDevice(this.outputDeviceId);
    } catch {
      routed = false;
    }
    if (superseded()) return "superseded";
    if (!routed || !this.monitorRouted) return fail("output-failed");

    const state = await this.resumeContext(ctx);
    if (superseded()) return "superseded";
    // Not started: closed again, so a later resume cannot make it audible behind the UI's back.
    if (state !== "running") return fail(state);
    // A fresh source: nothing that piled up before the output ran is kept.
    this.refreshMonitorSource();
    if (superseded()) return "superseded";
    this.applyMonitorGain();
    this.playMonitorElement();
    this.scheduleMonitorLatencyCheck();
    this.notify();
    return state;
  }

  /** Headphone monitor volume 0..1. */
  setMonitorVolume(volume: number): void {
    this.monitorVolume = clamp01(volume);
    this.applyMonitorGain();
    this.notify();
  }

  /** The monitor stopped by itself: release its context and tell the UI. */
  private stopMonitor(error: Error, reason: MonitorStopReason): void {
    const wasEnabled = this.monitorEnabled;
    this.monitorEnabled = false;
    this.teardownMonitorContext();
    if (wasEnabled) this.emit("monitor", { active: false, error, reason });
    else this.notify();
  }

  private teardownMonitorContext(): void {
    this.monitorToken++;
    clearTimeout(this.monitorLatencyTimer);
    const ctx = this.monitorCtx;
    if (!ctx) return;
    this.detachMonitorSource(this.capture);
    this.releaseMonitorElement();
    disconnectAll([...(this.monitorVoice?.nodes ?? []), this.monitorMicGain, this.monitorGain]);
    this.monitorCtx = null;
    this.monitorVoice = null;
    this.monitorMicGain = null;
    this.monitorGain = null;
    this.monitorRoute = null;
    this.monitorRouted = false;
    this.monitorElementSinkId = "";
    (ctx as ContextWithEvents).onerror = null;
    ctx.onstatechange = null;
    ctx.close().catch(() => {});
  }

  // ----------------------------------------------------------------- output
  /**
   * Route the monitor to an output device ("" = system default). Calls are applied in order; rejects when the
   * device could not be applied (a monitor that is on then stops with a "monitor" event, reason "output").
   */
  setOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId || "";
    this.notify();
    const run = () => this.applyMonitorOutput();
    const result = this.monitorOutputQueue.then(run, run);
    this.monitorOutputQueue = result.catch(() => {});
    return result;
  }

  // ----------------------------------------------------------------- ingest
  /**
   * A fresh post-limiter MediaStream for one MediaRecorder session. Release it when the session ends; never stop
   * its tracks yourself.
   */
  createIngestTap(): IngestTap {
    this.ensureContext();
    const out = this.ingestOut!;
    const dest = this.ctx!.createMediaStreamDestination();
    out.connect(dest);
    const tap: IngestTap = {
      stream: dest.stream,
      release: () => {
        if (!this.taps.has(tap)) return;
        this.taps.delete(tap);
        try {
          out.disconnect(dest);
        } catch {
          // The context was torn down already.
        }
        dest.stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // Already stopped.
          }
        });
      },
    };
    this.taps.add(tap);
    return tap;
  }

  // ------------------------------------------------------------------ close
  /** Release the ingest context (the monitor context is separate). */
  private teardownContext(): void {
    for (const tap of Array.from(this.taps)) tap.release();
    const ctx = this.ctx;
    if (this.limiter) this.limiter.port.onmessage = null;
    disconnectAll([...(this.voice?.nodes ?? []), this.micGain, this.limiter, this.ingestOut, this.ingestSink]);
    this.ctx = null;
    this.micGain = null;
    this.voice = null;
    this.limiter = null;
    this.ingestOut = null;
    this.ingestSink = null;
    this.insertReady = Promise.resolve(false);
    if (ctx) {
      ctx.onstatechange = null;
      ctx.close().catch(() => {});
    }
  }

  /**
   * Release the microphone and both AudioContexts, whoever holds them (holds are cleared). The instance stays
   * usable: the next call re-creates the graph. Outside the engine, prefer `releaseHold()`.
   */
  async close(): Promise<void> {
    this.generation++;
    this.pendingInput = null;
    this.holds.clear();
    this.releaseInput();
    this.teardownContext();
    this.monitorEnabled = false;
    this.teardownMonitorContext();
    this.emit("state", { state: "closed" });
    this.emitInput(null);
  }
}

// ---------------------------------------------------------------- singleton

let sharedEngine: BroadcastAudioEngine | null = null;

/**
 * The panel's one engine (created on first use with the persisted mic preferences). Live mic and the header
 * monitor share it, so the microphone is opened once and going on air reuses a capture the monitor opened.
 */
export function getBroadcastEngine(): BroadcastAudioEngine {
  if (!sharedEngine) {
    const prefs = loadMicPreferences();
    sharedEngine = new BroadcastAudioEngine({
      preferences: { deviceId: prefs.deviceId ?? "", micVolume: prefs.micGain, voiceProcessing: prefs.voiceProcessing },
    });
  }
  return sharedEngine;
}
