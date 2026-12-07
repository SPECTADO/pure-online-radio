import { LIVE_MIC_PLAYOUT_HOLD_MS } from "@spectado/shared-types";
import { applyFadeIn, applyFadeOut, fadeInGain, fadeOutGain } from "./fades.js";

export interface PlayoutBufferConfig {
  sampleRate: number;
  /** Samples produced per `read()` (one mixer frame, mono). */
  frameSamples: number;
  /**
   * Playback (re)starts this long after the first samples of a hold arrive. Time-based, not depth-based: decoded
   * audio arrives in bursts of a whole MediaRecorder chunk (LIVE_MIC_TIMESLICE_MS, 250 ms), so the depth says
   * nothing about how late the next burst may be; the hold is the margin it may be late by without an underrun.
   * In steady state the depth floor just before each burst is the hold, whatever the chunk length.
   */
  holdMs: number;
  /** Latency bound: when the depth floor stays more than this above the hold for a whole window, trim back to the hold. */
  trimAboveMs: number;
  /** Window over which the depth floor (minimum depth after each read) is measured for the latency bound. */
  trimWindowMs: number;
  /** Fade length on every start/resume/underrun/stop edge of the output. */
  fadeMs: number;
  /** Crossfade length of a trim, and fade length on each side of a splice or overflow drop. */
  spliceMs: number;
  /** Ring capacity; on overflow the oldest audio is dropped. */
  capacityMs: number;
}

export const DEFAULT_PLAYOUT_CONFIG: PlayoutBufferConfig = {
  sampleRate: 48_000,
  frameSamples: 960,
  holdMs: LIVE_MIC_PLAYOUT_HOLD_MS,
  // A stall followed by a burst may leave at most this much extra latency (on top of ~0.85 s) for longer than one
  // window. Was 1.5 s with 2 s chunks; lowered with them so that the mic stays near 1 s after a hiccup.
  trimAboveMs: 1_000,
  trimWindowMs: 10_000,
  fadeMs: 8,
  spliceMs: 5,
  capacityMs: 10_000,
};

export type PlayoutState = "idle" | "holding" | "playing" | "finished";

export interface PlayoutStats {
  samplesIn: number;
  samplesOut: number;
  underruns: number;
  trims: number;
  trimmedMs: number;
  /** Audio dropped because the ring was full (should never happen: the latency bound trims long before). */
  overflowMs: number;
  splices: number;
  maxDepthMs: number;
}

/**
 * The mic's fixed playout buffer: a mono float ring between the per-connection decoder (bursty: a whole 250 ms
 * chunk decodes in a few ms) and the mixer (one 20 ms frame per tick). It stands in for the PulseAudio per-stream buffer
 * of the LiveSport encoder this transport was ported from. Pure and clock-injected (`now`), so it is
 * deterministic under test.
 *
 * States: idle -> holding -> playing -> (underrun) -> idle -> holding ... -> finished.
 *  - `holding` starts with the first samples after idle and ends `holdMs` later (or at once when input ended).
 *    Playback starts faded in.
 *  - Underrun: when the frame just produced leaves less than a frame buffered, that frame is faded out and the
 *    buffer goes idle; the next samples start a new hold. One clean re-hold, no gradual target growth.
 *  - Latency bound: the minimum depth after each read is tracked per `trimWindowMs` window; if it stayed above
 *    `holdMs + trimAboveMs` for the whole window, the excess (floor - hold) is cut out with a `spliceMs`
 *    crossfade. A TCP stall followed by a burst therefore costs latency for at most one window.
 *  - `markSplice()`: the next pushed samples start a new line (a new decoder). The unread tail of the old audio
 *    is faded out and the new audio faded in, so the join has no click and no gap.
 *  - `endInput()`: everything buffered is played (the last frame padded with silence, the end faded out), then
 *    `finished`. `abort()`: the next frame is faded out and the buffer finishes (<= one frame).
 */
export class MicPlayoutBuffer {
  readonly config: PlayoutBufferConfig;
  readonly stats: PlayoutStats = {
    samplesIn: 0,
    samplesOut: 0,
    underruns: 0,
    trims: 0,
    trimmedMs: 0,
    overflowMs: 0,
    splices: 0,
    maxDepthMs: 0,
  };

  private readonly ring: Float32Array;
  private readonly capacity: number;
  /** Absolute sample positions (never wrap; 2^53 samples is millennia at 48 kHz). */
  private readPos = 0;
  private writePos = 0;
  private playState: PlayoutState = "idle";
  private holdStartedAtMs = 0;
  private fadeInPending = false;
  private spliceNext = false;
  /** Samples of the next push still to be faded in (after a splice). */
  private spliceFadeRemaining = 0;
  private inputEnded = false;
  private aborted = false;
  private windowStartMs = 0;
  private windowMin = Infinity;
  private readonly holdSamples: number;
  private readonly trimThresholdSamples: number;
  private readonly fadeSamples: number;
  private readonly spliceSamples: number;
  private readonly now: () => number;

  constructor(config: Partial<PlayoutBufferConfig> = {}, now: () => number = Date.now) {
    this.config = { ...DEFAULT_PLAYOUT_CONFIG, ...config };
    const c = this.config;
    const perMs = c.sampleRate / 1000;
    this.capacity = Math.round(c.capacityMs * perMs);
    this.ring = new Float32Array(this.capacity);
    this.holdSamples = Math.round(c.holdMs * perMs);
    this.trimThresholdSamples = Math.round((c.holdMs + c.trimAboveMs) * perMs);
    this.fadeSamples = Math.max(1, Math.round(c.fadeMs * perMs));
    this.spliceSamples = Math.max(1, Math.round(c.spliceMs * perMs));
    this.now = now;
  }

  get state(): PlayoutState {
    return this.playState;
  }

  get finished(): boolean {
    return this.playState === "finished";
  }

  get depthSamples(): number {
    return this.writePos - this.readPos;
  }

  get depthMs(): number {
    return (this.depthSamples * 1000) / this.config.sampleRate;
  }

  /** While holding: how long until playback starts (0 in any other state). */
  get holdRemainingMs(): number {
    if (this.playState !== "holding" || this.inputEnded) return 0;
    return Math.max(0, this.config.holdMs - (this.now() - this.holdStartedAtMs));
  }

  /** The next pushed samples belong to a new line (decoder); see the class comment. */
  markSplice(): void {
    if (this.writePos > 0) this.spliceNext = true;
  }

  push(samples: Float32Array): void {
    if (this.playState === "finished" || this.inputEnded || this.aborted || samples.length === 0) return;
    if (this.spliceNext) {
      this.spliceNext = false;
      this.stats.splices += 1;
      const tail = Math.min(this.spliceSamples, this.depthSamples);
      for (let i = 0; i < tail; i++) {
        const pos = this.writePos - tail + i;
        this.ring[pos % this.capacity]! *= fadeOutGain(i, tail);
      }
      this.spliceFadeRemaining = this.spliceSamples;
    }

    let input = samples;
    if (input.length > this.capacity) {
      this.stats.overflowMs += this.toMs(input.length - this.capacity);
      input = input.subarray(input.length - this.capacity);
    }
    const overflow = this.depthSamples + input.length - this.capacity;
    if (overflow > 0) {
      // Drop the oldest audio; the playback continues from a later point, so fade it in.
      this.readPos += Math.min(overflow, this.depthSamples);
      this.stats.overflowMs += this.toMs(overflow);
      this.fadeInPending = true;
    }

    const fadeLen = this.spliceFadeRemaining;
    for (let i = 0; i < input.length; i++) {
      let s = input[i]!;
      if (i < fadeLen) s *= fadeInGain(this.spliceSamples - fadeLen + i, this.spliceSamples);
      this.ring[(this.writePos + i) % this.capacity] = s;
    }
    this.spliceFadeRemaining = Math.max(0, fadeLen - input.length);
    this.writePos += input.length;
    this.stats.samplesIn += input.length;
    this.stats.maxDepthMs = Math.max(this.stats.maxDepthMs, this.depthMs);

    if (this.playState === "idle") {
      this.playState = "holding";
      this.holdStartedAtMs = this.now();
    }
  }

  /**
   * Fills `out` (frameSamples long) with the next frame. Returns false (and leaves `out` untouched) when nothing
   * is being played: idle, holding, or finished.
   */
  read(out: Float32Array): boolean {
    const n = out.length;
    if (this.playState === "finished") return false;

    if (this.aborted) {
      const played = this.playState === "playing" && this.depthSamples > 0;
      if (played) {
        const take = this.copyOut(out, Math.min(n, this.depthSamples));
        applyFadeOut(out, 0, take);
      }
      this.finish();
      return played;
    }

    if (this.playState === "idle") {
      if (this.inputEnded) this.finish();
      return false;
    }

    if (this.playState === "holding") {
      if (!this.inputEnded && this.now() - this.holdStartedAtMs < this.config.holdMs) return false;
      this.playState = "playing";
      this.fadeInPending = true;
      this.resetWindow();
    }

    const depth = this.depthSamples;
    if (depth === 0) {
      // Only reachable after a trim/overflow edge case or at the end of input.
      if (this.inputEnded) this.finish();
      else this.enterUnderrun();
      return false;
    }

    if (this.inputEnded && depth <= n) {
      // Last frame: everything left, padded with silence, the end faded out.
      const take = this.copyOut(out, depth);
      this.applyPendingFadeIn(out, take);
      applyFadeOut(out, Math.max(0, take - this.fadeSamples), Math.min(this.fadeSamples, take));
      this.finish();
      return true;
    }

    if (depth < n) {
      const take = this.copyOut(out, depth);
      this.applyPendingFadeIn(out, take);
      applyFadeOut(out, Math.max(0, take - this.fadeSamples), Math.min(this.fadeSamples, take));
      this.enterUnderrun();
      return true;
    }

    this.copyOut(out, n);
    this.applyPendingFadeIn(out, n);
    const remaining = this.depthSamples;
    if (!this.inputEnded && remaining < n) {
      // The next frame could not be produced: end this one faded, wait for a fresh hold.
      applyFadeOut(out, n - this.fadeSamples, this.fadeSamples);
      this.enterUnderrun();
      return true;
    }

    this.checkLatencyBound(remaining);
    return true;
  }

  /** No more input: play out what is buffered, then finish. */
  endInput(): void {
    this.inputEnded = true;
    this.spliceNext = false;
    // Nothing left to play (or only an underrun's sub-frame leftover): finished right away.
    if (this.playState !== "finished" && (this.playState === "idle" || this.depthSamples === 0)) this.finish();
  }

  /** Fades the next frame out and finishes (<= one frame). */
  abort(): void {
    this.aborted = true;
    this.inputEnded = true;
  }

  private checkLatencyBound(remaining: number): void {
    if (remaining < this.windowMin) this.windowMin = remaining;
    if (this.now() - this.windowStartMs < this.config.trimWindowMs) return;
    const floor = this.windowMin;
    this.resetWindow();
    if (floor <= this.trimThresholdSamples) return;
    const drop = floor - this.holdSamples;
    const len = this.spliceSamples;
    if (remaining < drop + len) return;
    // Crossfade the audio at the read position into the audio `drop` samples later, then skip ahead.
    for (let i = 0; i < len; i++) {
      const from = (this.readPos + i) % this.capacity;
      const to = (this.readPos + drop + i) % this.capacity;
      this.ring[to] = this.ring[from]! * fadeOutGain(i, len) + this.ring[to]! * fadeInGain(i, len);
    }
    this.readPos += drop;
    this.stats.trims += 1;
    this.stats.trimmedMs += this.toMs(drop);
  }

  private resetWindow(): void {
    this.windowStartMs = this.now();
    this.windowMin = Infinity;
  }

  private enterUnderrun(): void {
    this.stats.underruns += 1;
    // Leftover samples (< one frame) are kept and played (faded in) after the next hold, which the next push starts.
    this.playState = "idle";
  }

  private finish(): void {
    this.playState = "finished";
    this.readPos = this.writePos;
  }

  private applyPendingFadeIn(out: Float32Array, len: number): void {
    if (!this.fadeInPending) return;
    this.fadeInPending = false;
    applyFadeIn(out, 0, Math.min(this.fadeSamples, len));
  }

  /** Copies `count` samples from the read position into `out[0..count)`, zero-fills the rest, advances. */
  private copyOut(out: Float32Array, count: number): number {
    const start = this.readPos % this.capacity;
    const first = Math.min(count, this.capacity - start);
    out.set(this.ring.subarray(start, start + first), 0);
    if (count > first) out.set(this.ring.subarray(0, count - first), first);
    if (count < out.length) out.fill(0, count);
    this.readPos += count;
    this.stats.samplesOut += count;
    return count;
  }

  private toMs(samples: number): number {
    return (samples * 1000) / this.config.sampleRate;
  }
}
