export interface LimiterOptions {
  /** Absolute output ceiling (linear). */
  ceiling: number;
  /** Look-ahead window in samples per channel; the output is delayed by `lookaheadSamples - 1`. */
  lookaheadSamples: number;
  /** Release time constant (one-pole), ms. */
  releaseMs: number;
  sampleRate: number;
  channels: number;
}

export const DEFAULT_LIMITER_OPTIONS: LimiterOptions = {
  ceiling: 0.98,
  lookaheadSamples: 240, // 5 ms at 48 kHz
  releaseMs: 150,
  sampleRate: 48_000,
  channels: 2,
};

/** Below this distance from unity the released gain snaps to exactly 1 (-0.00009 dB, inaudible). */
const UNITY_SNAP = 1e-5;

/** Largest float32 value that is <= `x`, so a clamp to it stays under `x` after the Float32Array store. */
function float32AtMost(x: number): number {
  const f = Math.fround(x);
  if (f <= x) return f;
  const bits = new Float32Array([f]);
  const asInt = new Int32Array(bits.buffer);
  asInt[0] = asInt[0]! + (f > 0 ? -1 : 1);
  return bits[0]!;
}

/**
 * Channel-linked look-ahead peak limiter for the master bus.
 *
 * For every input sample frame the gain needed to keep it under the ceiling is `g_req = ceiling / peak`
 * (or 1). With look-ahead `L`:
 *   1. `h[k] = min(g_req[k .. k+L-1])` -- a sliding-window minimum (monotonic deque, O(1) amortised);
 *   2. `s[n] = mean(h[n-L+1 .. n])` -- a box filter of length `L`. Every `h` in that box covers sample `n`,
 *      so `s[n] <= g_req[n]`: the delayed sample `x[n]` times `s[n]` never exceeds the ceiling, and the gain
 *      reaches its minimum through a linear ramp across the look-ahead instead of a step;
 *   3. release: the applied gain follows `s` down immediately and recovers toward it with a one-pole of
 *      `releaseMs`, snapping to exactly 1 once within 1e-5.
 * When no sample in the window exceeds the ceiling every stage is exactly 1, so the output is the input
 * delayed by `L - 1` samples, bit for bit. A final clamp guards only against float rounding at the ceiling
 * (the ceiling is taken as the largest float32 not above `options.ceiling`, so stored output never exceeds it).
 *
 * All state is preallocated; `process` allocates nothing and may run in place.
 */
export class LookaheadLimiter {
  readonly options: LimiterOptions;
  private readonly L: number;
  private readonly ch: number;
  private readonly releaseCoef: number;
  private readonly ceiling: number;
  /** Input delay line, `L` sample frames (interleaved). */
  private readonly delay: Float32Array;
  /** Monotonic deque of (index, g_req) for the sliding minimum; circular, capacity L + 1. */
  private readonly dqIndex: Float64Array;
  private readonly dqValue: Float64Array;
  private dqHead = 0;
  private dqSize = 0;
  /** Box filter over h: ring of the last L values, their summed deficit (1 - h), and how many are < 1. */
  private readonly box: Float64Array;
  private boxPos = 0;
  private deficitSum = 0;
  private belowUnity = 0;
  private sampleIndex = 0;
  private gain = 1;
  private minGainSinceRead = 1;

  constructor(options: Partial<LimiterOptions> = {}) {
    this.options = { ...DEFAULT_LIMITER_OPTIONS, ...options };
    const o = this.options;
    this.L = Math.max(1, Math.round(o.lookaheadSamples));
    this.ch = o.channels;
    this.ceiling = float32AtMost(o.ceiling);
    this.releaseCoef = 1 - Math.exp(-1 / ((o.releaseMs / 1000) * o.sampleRate));
    this.delay = new Float32Array(this.L * this.ch);
    this.dqIndex = new Float64Array(this.L + 1);
    this.dqValue = new Float64Array(this.L + 1);
    this.box = new Float64Array(this.L).fill(1);
    this.reset();
  }

  /** Output delay in sample frames. */
  get latencySamples(): number {
    return this.L - 1;
  }

  /** Lowest gain applied since the previous call (1 = untouched), for metering. */
  takeMinGain(): number {
    const g = this.minGainSinceRead;
    this.minGainSinceRead = 1;
    return g;
  }

  reset(): void {
    this.delay.fill(0);
    this.box.fill(1);
    this.boxPos = 0;
    this.deficitSum = 0;
    this.belowUnity = 0;
    // The history before the first sample is silence: g_req = 1 everywhere.
    this.dqHead = 0;
    this.dqSize = 1;
    this.dqIndex[0] = -1;
    this.dqValue[0] = 1;
    this.sampleIndex = 0;
    this.gain = 1;
    this.minGainSinceRead = 1;
  }

  /** Limits interleaved `input` into `output` (same length, a multiple of `channels`; may be the same array). */
  process(input: Float32Array, output: Float32Array): void {
    const ch = this.ch;
    const L = this.L;
    const cap = L + 1;
    const ceiling = this.ceiling;
    const frames = Math.floor(input.length / ch);

    for (let f = 0; f < frames; f++) {
      const i = this.sampleIndex;
      const base = f * ch;

      // 1. required gain for the incoming frame (channel-linked peak)
      let peak = 0;
      for (let c = 0; c < ch; c++) {
        const v = input[base + c]!;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
      }
      const req = peak > ceiling ? ceiling / peak : 1;

      // 2. sliding minimum over g_req[i-L+1 .. i]
      while (this.dqSize > 0) {
        const back = (this.dqHead + this.dqSize - 1) % cap;
        if (this.dqValue[back]! >= req) this.dqSize -= 1;
        else break;
      }
      const slot = (this.dqHead + this.dqSize) % cap;
      this.dqIndex[slot] = i;
      this.dqValue[slot] = req;
      this.dqSize += 1;
      while (this.dqIndex[this.dqHead]! <= i - L) {
        this.dqHead = (this.dqHead + 1) % cap;
        this.dqSize -= 1;
      }
      const h = this.dqValue[this.dqHead]!;

      // 3. box filter of h over the last L values
      const old = this.box[this.boxPos]!;
      if (old < 1) this.belowUnity -= 1;
      if (h < 1) this.belowUnity += 1;
      this.deficitSum += 1 - h - (1 - old);
      this.box[this.boxPos] = h;
      this.boxPos = this.boxPos + 1 === L ? 0 : this.boxPos + 1;
      let s: number;
      if (this.belowUnity === 0) {
        this.deficitSum = 0;
        s = 1;
      } else {
        s = 1 - this.deficitSum / L;
      }

      // 4. release
      let g = this.gain + (1 - this.gain) * this.releaseCoef;
      if (s < g) g = s;
      if (g !== 1 && s === 1 && 1 - g < UNITY_SNAP) g = 1;
      this.gain = g;
      if (g < this.minGainSinceRead) this.minGainSinceRead = g;

      // 5. emit the frame from L-1 samples ago, store the new one
      const readBase = ((i + 1) % L) * ch;
      const writeBase = (i % L) * ch;
      for (let c = 0; c < ch; c++) {
        const delayed = this.delay[readBase + c]!;
        let y = g === 1 ? delayed : delayed * g;
        if (y > ceiling) y = ceiling;
        else if (y < -ceiling) y = -ceiling;
        // In place: read the input sample before it is overwritten by the output.
        this.delay[writeBase + c] = input[base + c]!;
        output[base + c] = y;
      }
      this.sampleIndex = i + 1;
    }
  }
}
