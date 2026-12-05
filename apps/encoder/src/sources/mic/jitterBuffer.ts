import { ArrivalJitterEstimator } from "./arrivalJitter.js";
import { applyFadeIn, applyFadeOut, fadeOutGain } from "./fades.js";
import { HermiteResampler } from "./hermiteResampler.js";
import { rmsDb } from "./levelMeter.js";
import { SampleRing } from "./sampleRing.js";

export interface JitterBufferConfig {
  /** Sender's sample rate (the browser's AudioContext rate). */
  inputRate: number;
  outputRate: number;
  /** Output samples produced per `read()` (one mixer frame). */
  outputFrameSamples: number;
  /** Duration of one input frame on the sender's clock (seq spacing). */
  inputFrameMs: number;
  /** Depth at which the very first playback starts (and the initial target). */
  initialTargetMs: number;
  minTargetMs: number;
  maxTargetMs: number;
  /** target floor = measured arrival jitter x this. */
  jitterMultiplier: number;
  /** Target growth per underrun. */
  underrunStepMs: number;
  /** Target decay per `decayIntervalMs` of clean playback (no underrun). */
  decayStepMs: number;
  decayIntervalMs: number;
  /** After an underrun, playback resumes once max(resumeMinMs, target / 2) is buffered. */
  resumeMinMs: number;
  /** Above target + this, near-silent incoming frames are dropped and the drift ratio may reach `shedMaxRatio`. */
  shedAboveMs: number;
  /** RMS below which a frame counts as near-silent for shedding. */
  shedSilenceDb: number;
  /** Above target + this, the oldest audio is trimmed (crossfaded) back down to the target. */
  hardTrimAboveMs: number;
  /** Normal drift-compensation range: ratio within 1 +- this. */
  maxRatio: number;
  /** Upper ratio bound while shedding a backlog. */
  shedMaxRatio: number;
  /** ratio = 1 + driftGainPerSec x smoothed depth error (seconds). */
  driftGainPerSec: number;
  /** Largest change of the ratio per second of output, so speed changes are gradual glides, never steps. */
  ratioSlewPerSec: number;
  /** Time constant of the depth-error smoothing. */
  driftSmoothingMs: number;
  /** Fade length on every start/resume/underrun/stop edge of the output. */
  fadeMs: number;
  /** Crossfade length when non-contiguous input is spliced (seq gap, shed frame, new stream). */
  spliceMs: number;
  /** Ring capacity. Must exceed maxTargetMs + hardTrimAboveMs by a margin. */
  capacityMs: number;
}

export const DEFAULT_JITTER_BUFFER_CONFIG: Omit<JitterBufferConfig, "inputRate"> = {
  outputRate: 48_000,
  outputFrameSamples: 960,
  inputFrameMs: 20,
  initialTargetMs: 250,
  minTargetMs: 200,
  maxTargetMs: 2_000,
  jitterMultiplier: 2.5,
  underrunStepMs: 100,
  decayStepMs: 20,
  decayIntervalMs: 10_000,
  resumeMinMs: 100,
  shedAboveMs: 500,
  shedSilenceDb: -50,
  hardTrimAboveMs: 4_000,
  maxRatio: 0.01,
  shedMaxRatio: 0.03,
  driftGainPerSec: 0.02,
  ratioSlewPerSec: 0.01,
  driftSmoothingMs: 2_000,
  fadeMs: 8,
  spliceMs: 5,
  capacityMs: 10_000,
};

export interface JitterBufferStats {
  framesIn: number;
  duplicateFrames: number;
  /** Frames the sender skipped (seq gaps), e.g. dropped under its own send backpressure. */
  missingFrames: number;
  streamResets: number;
  framesOut: number;
  underruns: number;
  shedFrames: number;
  hardTrims: number;
  hardTrimmedMs: number;
  maxDepthMs: number;
}

export interface HardTrimInfo {
  droppedMs: number;
  droppedFrames: number;
  depthMs: number;
  targetMs: number;
}

type PlayState = "buffering" | "playing" | "finished";

/**
 * Adaptive jitter buffer + drift-compensating resampler for one mic stream. Pure and clock-injected: arrival
 * times are passed to `push()`, and output time advances by one frame per `read()` (the mixer's tick), so it
 * is fully deterministic under test.
 *
 * Input: mono float frames at `inputRate`, tagged with the sender's uint32 `seq`.
 * Output: mono float frames at `outputRate`, `outputFrameSamples` long, or nothing (silence) while buffering.
 *
 * Behaviour:
 *  - The first playback starts once `initialTargetMs` is buffered.
 *  - Target depth = max(current target, clamp(arrival jitter x jitterMultiplier, min, max)); it grows by
 *    `underrunStepMs` per underrun and decays by `decayStepMs` per `decayIntervalMs` of clean playback.
 *  - One frame of lookahead is kept: when the next frame could not be produced after this one, this frame is
 *    faded out and the buffer enters an underrun. Playback resumes, faded in, once max(resumeMinMs, target/2)
 *    is buffered again -- never a full silent re-buffer.
 *  - Drift: the resampling step is (inputRate/outputRate) x (1 + k x smoothed depth error), clamped to
 *    +-maxRatio; while the depth is more than shedAboveMs over target the ratio heads for +shedMaxRatio.
 *    The ratio glides (slew-limited to ratioSlewPerSec) rather than jumping.
 *  - Backlog: above target + shedAboveMs, near-silent incoming frames are dropped (crossfaded splice); only
 *    above target + hardTrimAboveMs is the oldest audio trimmed back to target (crossfaded, reported).
 *  - `endInput()` drains: everything buffered is played (the final partial frame padded with silence), the
 *    end of the audio faded out, then `finished`.
 *    `abort()` fades the current frame out and finishes immediately (<= one frame).
 */
export class MicJitterBuffer {
  readonly config: JitterBufferConfig;
  readonly stats: JitterBufferStats = {
    framesIn: 0,
    duplicateFrames: 0,
    missingFrames: 0,
    streamResets: 0,
    framesOut: 0,
    underruns: 0,
    shedFrames: 0,
    hardTrims: 0,
    hardTrimmedMs: 0,
    maxDepthMs: 0,
  };

  private readonly ring: SampleRing;
  private readonly resampler = new HermiteResampler();
  private readonly jitter: ArrivalJitterEstimator;
  private readonly baseStep: number;
  private readonly outputFrameMs: number;
  private readonly fadeOutSamples: number;
  private readonly spliceSamples: number;
  private readonly driftAlpha: number;
  private readonly ratioSlewPerFrame: number;
  private readonly inputFadeSamples: number;

  private state: PlayState = "buffering";
  private hasPlayed = false;
  private inputEnded = false;
  private aborting = false;
  private fadeInPending = false;
  private spliceNext = false;
  private lastSeq: number | null = null;
  private streamFrameIndex = 0;
  private target: number;
  private depthErrorEma = 0;
  private currentRatio = 1;
  private clockMs = 0;
  private lastAdaptMs = 0;

  constructor(
    config: Partial<JitterBufferConfig> & { inputRate: number },
    private readonly onHardTrim?: (info: HardTrimInfo) => void,
  ) {
    this.config = { ...DEFAULT_JITTER_BUFFER_CONFIG, ...config };
    const c = this.config;
    this.ring = new SampleRing(Math.ceil((c.inputRate * c.capacityMs) / 1000));
    this.jitter = new ArrivalJitterEstimator(c.inputFrameMs);
    this.baseStep = c.inputRate / c.outputRate;
    this.outputFrameMs = (c.outputFrameSamples / c.outputRate) * 1000;
    this.fadeOutSamples = Math.min(c.outputFrameSamples, Math.round((c.outputRate * c.fadeMs) / 1000));
    this.spliceSamples = Math.max(1, Math.round((c.inputRate * c.spliceMs) / 1000));
    this.driftAlpha = Math.min(1, this.outputFrameMs / c.driftSmoothingMs);
    this.ratioSlewPerFrame = (c.ratioSlewPerSec * this.outputFrameMs) / 1000;
    this.inputFadeSamples = Math.max(1, Math.round((c.inputRate * c.fadeMs) / 1000));
    this.target = c.initialTargetMs;
  }

  get inputRate(): number {
    return this.config.inputRate;
  }

  /** Audio currently buffered (not yet resampled), in ms. */
  get depthMs(): number {
    return (this.ring.length / this.config.inputRate) * 1000;
  }

  get targetMs(): number {
    return this.target;
  }

  /** Current drift-compensation factor applied to the resampling step. */
  get ratio(): number {
    return this.currentRatio;
  }

  get playing(): boolean {
    return this.state === "playing";
  }

  get finished(): boolean {
    return this.state === "finished";
  }

  get jitterMs(): number {
    return this.jitter.jitterMs;
  }

  /**
   * Marks the start of a new input stream (a new websocket). Sequence continuity and the arrival-time
   * baseline are reset; the next frame is spliced onto whatever is still buffered. The target is kept.
   */
  beginStream(): void {
    this.lastSeq = null;
    this.jitter.reset();
    this.spliceNext = true;
  }

  /**
   * Adds one input frame that arrived at `nowMs`. `samples` may be modified in place (splice fades) and is not
   * retained.
   */
  push(samples: Float32Array, seq: number, nowMs: number): void {
    if (this.inputEnded || this.state === "finished") return;
    this.stats.framesIn += 1;

    if (this.lastSeq === null) {
      this.streamFrameIndex = 0;
    } else {
      const delta = (seq - this.lastSeq) >>> 0;
      if (delta === 0) {
        this.stats.duplicateFrames += 1;
        return;
      }
      if (delta >= 0x80000000) {
        // seq went backwards: the sender restarted its counter. Treat it as a new stream.
        this.stats.streamResets += 1;
        this.jitter.reset();
        this.streamFrameIndex = 0;
        this.spliceNext = true;
      } else {
        if (delta > 1) {
          this.stats.missingFrames += delta - 1;
          this.spliceNext = true;
        }
        this.streamFrameIndex += delta;
      }
    }
    this.lastSeq = seq;

    this.jitter.add(nowMs, this.streamFrameIndex);
    this.raiseTargetToJitterFloor();

    if (this.depthMs > this.target + this.config.shedAboveMs && rmsDb(samples) < this.config.shedSilenceDb) {
      this.stats.shedFrames += 1;
      this.spliceNext = true;
      return;
    }

    this.write(samples);

    if (this.depthMs > this.target + this.config.hardTrimAboveMs) this.hardTrim();
    const depth = this.depthMs;
    if (depth > this.stats.maxDepthMs) this.stats.maxDepthMs = depth;
  }

  /**
   * Produces the next output frame into `out` (length `outputFrameSamples`). Returns false (and leaves `out`
   * untouched) when there is nothing to play this tick. Call exactly once per output frame period.
   */
  read(out: Float32Array): boolean {
    this.clockMs += this.outputFrameMs;
    if (this.state === "finished") return false;

    if (this.state === "buffering") {
      if (!this.readyToPlay()) return false;
      this.state = "playing";
      this.fadeInPending = true;
      this.resampler.reset();
      this.depthErrorEma = 0;
      if (!this.hasPlayed) this.lastAdaptMs = this.clockMs;
      this.hasPlayed = true;
    }

    if (this.clockMs - this.lastAdaptMs >= this.config.decayIntervalMs) {
      this.lastAdaptMs = this.clockMs;
      this.target = Math.max(this.jitterFloorMs(), this.target - this.config.decayStepMs);
    }

    const n = this.config.outputFrameSamples;
    const step = this.baseStep * this.updateRatio();
    if (this.ring.length < this.resampler.inputNeeded(n, step)) {
      // Not even one frame left (only reachable at the very end of a drain/abort, or after a large ratio change).
      if (this.inputEnded || this.aborting) this.finish();
      else this.enterUnderrun();
      return false;
    }

    this.resampler.process(this.ring, out, 0, n, step);
    this.stats.framesOut += 1;
    if (this.fadeInPending) {
      applyFadeIn(out, 0, this.fadeOutSamples);
      this.fadeInPending = false;
    }

    if (this.aborting) {
      applyFadeOut(out, 0, n);
      this.finish();
      return true;
    }

    // One-frame lookahead: if the next frame cannot be produced, fade this one out now. The next frame's step
    // can be up to one slew increment larger than this one's, so the check uses that worst case.
    if (this.ring.length < this.resampler.inputNeeded(n, this.maxNextStep())) {
      applyFadeOut(out, n - this.fadeOutSamples, this.fadeOutSamples);
      if (this.inputEnded) this.finish();
      else this.enterUnderrun();
    }
    return true;
  }

  /** No more input will arrive: play out what is buffered, fade its end, then finish. */
  endInput(): void {
    if (this.inputEnded || this.state === "finished") return;
    this.inputEnded = true;
    this.padFinalFrame();
    if (this.state === "buffering" && this.ring.length < this.resampler.inputNeeded(this.config.outputFrameSamples, this.maxNextStep())) {
      this.finish();
    }
  }

  /** Stop within one frame: the next output frame (if playing) is faded out completely, then finish. */
  abort(): void {
    if (this.state === "finished") return;
    this.inputEnded = true;
    this.aborting = true;
    if (this.state !== "playing") {
      this.finish();
      return;
    }
    // Guarantee the fade-out frame can be produced even if the buffer is nearly empty.
    const n = this.config.outputFrameSamples;
    this.ring.pushSilence(this.resampler.inputNeeded(n, this.maxNextStep()) - this.ring.length);
  }

  /**
   * Prepares the buffered tail for a drain: fades out its last `fadeMs` (the audio may stop mid-word) and
   * appends just enough silence that the final partial output frame -- and the interpolator's two taps past
   * the last real sample -- can be produced. The ratio is frozen for the drain (see `updateRatio`).
   */
  private padFinalFrame(): void {
    const length = this.ring.length;
    if (length === 0) return;
    this.ring.scaleTail(this.inputFadeSamples, fadeOutGain);
    const n = this.config.outputFrameSamples;
    const step = this.maxNextStep();
    // A buffering -> playing transition resets the resampler, so the phase only carries over while playing.
    const phase = this.state === "playing" ? this.resampler.fractionalPhase : 0;
    const outputs = Math.max(1, Math.ceil((length - phase) / step));
    const frames = Math.ceil(outputs / n);
    // +1: the resampler accumulates its position sample by sample, which can round across an integer
    // boundary differently from this closed form.
    const required = Math.floor(phase + (frames * n - 1) * step) + 3 + 1;
    this.ring.pushSilence(required - length);
  }

  private readyToPlay(): boolean {
    if (this.aborting) {
      this.finish();
      return false;
    }
    const needed = this.resampler.inputNeeded(this.config.outputFrameSamples, this.maxNextStep());
    if (this.inputEnded) {
      if (this.ring.length >= needed) return true;
      this.finish();
      return false;
    }
    const threshold = this.hasPlayed
      ? Math.max(this.config.resumeMinMs, this.target / 2)
      : this.config.initialTargetMs;
    return this.depthMs >= threshold && this.ring.length >= needed;
  }

  /**
   * Largest resampling step the next `read()` can use. Once the input has ended the ratio is frozen, so it is
   * exactly the current step.
   */
  private maxNextStep(): number {
    if (this.inputEnded) return this.baseStep * this.currentRatio;
    return this.baseStep * (this.currentRatio + this.ratioSlewPerFrame);
  }

  private enterUnderrun(): void {
    this.state = "buffering";
    this.stats.underruns += 1;
    this.target = Math.min(this.config.maxTargetMs, this.target + this.config.underrunStepMs);
    this.lastAdaptMs = this.clockMs;
  }

  private finish(): void {
    this.state = "finished";
    this.ring.clear();
  }

  private jitterFloorMs(): number {
    const c = this.config;
    return Math.min(c.maxTargetMs, Math.max(c.minTargetMs, this.jitter.jitterMs * c.jitterMultiplier));
  }

  private raiseTargetToJitterFloor(): void {
    const floor = this.jitterFloorMs();
    if (floor > this.target) this.target = floor;
  }

  private updateRatio(): number {
    const c = this.config;
    // Draining/aborting: keep the speed the audio is playing at (no pitch step at the end of a session); the
    // drain padding was sized for exactly this step.
    if (this.inputEnded) return this.currentRatio;
    const depth = this.depthMs;
    const errorSec = (depth - this.target) / 1000;
    this.depthErrorEma += this.driftAlpha * (errorSec - this.depthErrorEma);
    const desired =
      depth > this.target + c.shedAboveMs
        ? 1 + c.shedMaxRatio
        : Math.min(1 + c.maxRatio, Math.max(1 - c.maxRatio, 1 + c.driftGainPerSec * this.depthErrorEma));
    const delta = Math.min(this.ratioSlewPerFrame, Math.max(-this.ratioSlewPerFrame, desired - this.currentRatio));
    this.currentRatio += delta;
    return this.currentRatio;
  }

  private write(samples: Float32Array): void {
    let start = 0;
    if (this.spliceNext) {
      this.spliceNext = false;
      const n = Math.min(this.spliceSamples, samples.length, this.ring.length);
      if (n > 0) {
        this.ring.crossfadeTail(samples, n);
        start = n;
      } else {
        applyFadeIn(samples, 0, Math.min(this.spliceSamples, samples.length));
      }
    }
    const remaining = samples.length - start;
    if (remaining > this.ring.free) {
      // Only reachable if the backlog outgrew the ring before the hard-trim threshold (misconfiguration).
      this.hardTrim(remaining - this.ring.free);
    }
    this.ring.push(samples, start);
  }

  private hardTrim(minDrop = 0): void {
    const c = this.config;
    const keep = Math.round((this.target / 1000) * c.inputRate);
    const drop = Math.max(minDrop, this.ring.length - keep);
    if (drop <= 0) return;
    const depthBefore = this.depthMs;
    const dropped = this.ring.dropOldestCrossfaded(drop, this.spliceSamples);
    const droppedMs = (dropped / c.inputRate) * 1000;
    this.stats.hardTrims += 1;
    this.stats.hardTrimmedMs += droppedMs;
    this.onHardTrim?.({
      droppedMs,
      droppedFrames: Math.round(droppedMs / c.inputFrameMs),
      depthMs: depthBefore,
      targetMs: this.target,
    });
  }
}
