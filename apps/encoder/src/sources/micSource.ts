import { micFrameSamples } from "@spectado/shared-types";
import type { Source } from "../core/types.js";
import { SAMPLES_PER_CHANNEL_PER_FRAME, FRAME_SAMPLES } from "../core/types.js";
import type { Logger } from "../util/logger.js";
import { MicJitterBuffer, type JitterBufferConfig } from "./mic/jitterBuffer.js";
import { PeakMeter } from "./mic/levelMeter.js";

/** Largest accepted audio message, in 20 ms frames (clients send exactly one). */
const MAX_FRAMES_PER_MESSAGE = 2;

export interface MicSourceOptions {
  sessionId: string;
  logger: Logger;
  /** Wall clock for arrival timing (ms). Injected by tests. */
  now?: () => number;
  /** Overrides for the jitter buffer tuning (tests). */
  jitterConfig?: Partial<Omit<JitterBufferConfig, "inputRate">>;
}

export interface MicSourceStats {
  bufferMs: number;
  targetMs: number;
  underruns: number;
}

/**
 * The live-mic overlay source. Fed in-process with s16le mono frames from the browser (ws/liveMicServer.ts),
 * it converts them to float, runs them through the adaptive jitter buffer / Hermite resampler
 * (sources/mic/jitterBuffer.ts) to 48 kHz, and hands the mixer stereo frames (the same signal on both
 * channels, unity gain). The mic level is set in the browser; nothing here scales it.
 *
 * `getFrame()` returns null whenever no mic audio is being delivered (before the first playback, during an
 * underrun, after the end) -- the mixer keys its music duck on non-null frames. The returned array is owned
 * by this source and reused: it is valid until the next `getFrame()` call.
 *
 * Each websocket (re)connection calls `beginStream(sampleRate)`. A changed sample rate (different capture
 * device after a reconnect) cannot share a buffer with the old audio, so the old buffer is faded out within
 * one frame and a fresh one takes over.
 */
export class MicSource implements Source {
  readonly sessionId: string;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly jitterConfig: Partial<Omit<JitterBufferConfig, "inputRate">>;
  private buffer: MicJitterBuffer | null = null;
  /** A buffer being faded out after a sample-rate change; played before `buffer`. */
  private retiring: MicJitterBuffer | null = null;
  private readonly meter = new PeakMeter();
  private readonly mono = new Float32Array(SAMPLES_PER_CHANNEL_PER_FRAME);
  private readonly stereo = new Float32Array(FRAME_SAMPLES);
  private scratch = new Float32Array(SAMPLES_PER_CHANNEL_PER_FRAME);
  private draining = false;
  /** Sources whose tail must finish before this one starts playing (see `playAfter`). */
  private waitFor: MicSource[] = [];
  private onDrained: (() => void) | null = null;
  private drainedNotified = false;
  private destroyed = false;
  private readonly startedAtMs: number;
  private firstAudioAtMs: number | null = null;
  private readonly totals = {
    framesIn: 0,
    rejectedFrames: 0,
    missingFrames: 0,
    duplicateFrames: 0,
    framesOut: 0,
    underruns: 0,
    shedFrames: 0,
    hardTrims: 0,
    hardTrimmedMs: 0,
    maxDepthMs: 0,
    streams: 0,
  };

  constructor(options: MicSourceOptions) {
    this.sessionId = options.sessionId;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
    this.jitterConfig = options.jitterConfig ?? {};
    this.startedAtMs = this.now();
  }

  /** Starts a new input stream (a websocket said hello) at `sampleRate`. */
  beginStream(sampleRate: number): void {
    if (this.destroyed || this.draining) return;
    this.totals.streams += 1;
    if (this.buffer && this.buffer.inputRate === sampleRate) {
      this.buffer.beginStream();
      return;
    }
    if (this.buffer) {
      this.logger.info(
        { sessionId: this.sessionId, from: this.buffer.inputRate, to: sampleRate },
        "mic source: input sample rate changed; fading out the old stream",
      );
      this.accumulate(this.buffer);
      this.retiring?.abort();
      this.retiring = this.buffer;
      this.retiring.abort();
    }
    this.buffer = new MicJitterBuffer({ ...this.jitterConfig, inputRate: sampleRate }, (info) =>
      this.logger.warn({ sessionId: this.sessionId, ...info }, "mic source: backlog far over target; hard-trimmed"),
    );
    this.buffer.beginStream();
  }

  /** Adds one received frame (`seq` + s16 mono PCM at the stream's sample rate). */
  pushFrame(seq: number, pcm: Int16Array): void {
    if (this.destroyed || this.draining || !this.buffer) return;
    // The protocol sends one 20 ms frame per message. Anything empty or far larger is malformed; it is not
    // allowed to inject seconds of audio (or confuse the arrival-jitter estimate) in one message.
    if (pcm.length === 0 || pcm.length > MAX_FRAMES_PER_MESSAGE * micFrameSamples(this.buffer.inputRate)) {
      this.totals.rejectedFrames += 1;
      return;
    }
    this.meter.addInt16(pcm);
    if (this.scratch.length !== pcm.length) this.scratch = new Float32Array(pcm.length);
    const scratch = this.scratch;
    for (let i = 0; i < pcm.length; i++) scratch[i] = pcm[i]! / 32768;
    this.buffer.push(scratch, seq, this.now());
  }

  /**
   * Holds this source's playback until every source in `previous` has finished (drained or been destroyed), so
   * a new session never plays over the tail of the one before it. Input is still buffered meanwhile; the
   * jitter buffer's drift compensation absorbs the extra depth afterwards.
   */
  playAfter(previous: readonly MicSource[]): void {
    this.waitFor = previous.filter((p) => !p.done);
  }

  /** True once nothing more will ever be played (drained, faded out, or destroyed). */
  get done(): boolean {
    return this.destroyed || (this.draining && this.isFinished());
  }

  getFrame(): Float32Array | null {
    if (this.destroyed) return null;
    if (this.waitFor.length) {
      this.waitFor = this.waitFor.filter((p) => !p.done);
      if (this.waitFor.length) return null;
    }
    let delivered = false;
    if (this.retiring) {
      delivered = this.retiring.read(this.mono);
      if (this.retiring.finished) this.retiring = null;
    }
    // While the old stream's last frame fades out, the new stream waits one tick.
    if (!delivered && this.buffer) delivered = this.buffer.read(this.mono);

    if (this.draining && this.isFinished()) this.notifyDrained();
    if (!delivered) return null;

    if (this.firstAudioAtMs === null) {
      this.firstAudioAtMs = this.now();
      this.logger.info(
        { sessionId: this.sessionId, msSinceStart: this.firstAudioAtMs - this.startedAtMs, targetMs: this.buffer?.targetMs },
        "mic source: first audio on air",
      );
    }
    const mono = this.mono;
    const stereo = this.stereo;
    for (let i = 0, j = 0; i < mono.length; i++, j += 2) {
      const s = mono[i]!;
      stereo[j] = s;
      stereo[j + 1] = s;
    }
    return stereo;
  }

  /**
   * Stops accepting input and plays out what is buffered (the last frame faded), then calls `onDrained`
   * (asynchronously, outside the mixer tick). Calls it right away when nothing is buffered.
   */
  drain(onDrained: () => void): void {
    if (this.destroyed) {
      queueMicrotask(onDrained);
      return;
    }
    this.draining = true;
    this.onDrained = onDrained;
    this.buffer?.endInput();
    if (this.isFinished()) this.notifyDrained();
  }

  /** Fades out within one frame (<= 20 ms) instead of playing the buffer out; still ends via `onDrained`. */
  fadeOutNow(): void {
    this.retiring?.abort();
    this.buffer?.abort();
    if (this.draining && this.isFinished()) this.notifyDrained();
  }

  /** Audio buffered right now, in ms (bounds how long a drain can take). */
  get bufferedMs(): number {
    return (this.buffer?.depthMs ?? 0) + (this.retiring?.depthMs ?? 0);
  }

  stats(): MicSourceStats {
    const b = this.buffer;
    return {
      bufferMs: Math.round(b?.depthMs ?? 0),
      targetMs: Math.round(b?.targetMs ?? 0),
      underruns: this.totals.underruns + (b?.stats.underruns ?? 0),
    };
  }

  /** Peak input level (dBFS, floored) since the previous call. */
  takeLevelDb(): number {
    return this.meter.takeDb();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.onDrained = null;
    if (this.buffer) this.accumulate(this.buffer);
    const t = this.totals;
    this.logger.info(
      {
        sessionId: this.sessionId,
        durationSec: Math.round((this.now() - this.startedAtMs) / 100) / 10,
        sampleRate: this.buffer?.inputRate ?? null,
        streams: t.streams,
        framesIn: t.framesIn,
        rejectedFrames: t.rejectedFrames,
        missingFrames: t.missingFrames,
        duplicateFrames: t.duplicateFrames,
        framesOut: t.framesOut,
        underruns: t.underruns,
        shedFrames: t.shedFrames,
        hardTrims: t.hardTrims,
        hardTrimmedMs: Math.round(t.hardTrimmedMs),
        maxDepthMs: Math.round(t.maxDepthMs),
        finalTargetMs: this.buffer ? Math.round(this.buffer.targetMs) : null,
        peakDb: Math.round(this.meter.maxDb * 10) / 10,
      },
      "mic source session summary",
    );
    this.buffer = null;
    this.retiring = null;
  }

  private isFinished(): boolean {
    return (!this.buffer || this.buffer.finished) && !this.retiring;
  }

  private notifyDrained(): void {
    if (this.drainedNotified || !this.onDrained) return;
    this.drainedNotified = true;
    const callback = this.onDrained;
    this.onDrained = null;
    queueMicrotask(callback);
  }

  private accumulate(buffer: MicJitterBuffer): void {
    const s = buffer.stats;
    const t = this.totals;
    t.framesIn += s.framesIn;
    t.missingFrames += s.missingFrames;
    t.duplicateFrames += s.duplicateFrames;
    t.framesOut += s.framesOut;
    t.underruns += s.underruns;
    t.shedFrames += s.shedFrames;
    t.hardTrims += s.hardTrims;
    t.hardTrimmedMs += s.hardTrimmedMs;
    t.maxDepthMs = Math.max(t.maxDepthMs, s.maxDepthMs);
  }
}
