import type { SampleRing } from "./sampleRing.js";

/** 4-point, 3rd-order Hermite (Catmull-Rom) interpolation between `x0` (t = 0) and `x1` (t = 1). */
export function hermite(xm1: number, x0: number, x1: number, x2: number, t: number): number {
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

/**
 * Streaming variable-ratio resampler reading from a `SampleRing`. `step` is the number of input samples
 * advanced per output sample (inputRate / outputRate, optionally scaled by a drift factor), and may change
 * from one call to the next without a discontinuity: the fractional read position carries over.
 *
 * At `step === 1` with no fractional phase the output is the input, sample-exact.
 */
export class HermiteResampler {
  /** Fractional position of the next output sample, relative to the ring's oldest sample. Always in [0, 1). */
  private phase = 0;
  /** The last consumed input sample (the `x[-1]` tap for the ring's oldest sample). */
  private prev = 0;
  private primed = false;

  /** Fractional read position of the next output sample, in [0, 1). */
  get fractionalPhase(): number {
    return this.phase;
  }

  /** Forgets history; the next output starts exactly at the ring's oldest sample. */
  reset(): void {
    this.phase = 0;
    this.prev = 0;
    this.primed = false;
  }

  /** Input samples that must be buffered to produce `n` outputs at `step`. */
  inputNeeded(n: number, step: number): number {
    return Math.floor(this.phase + (n - 1) * step) + 3;
  }

  /**
   * Writes `n` resampled samples into `out[offset..offset+n)` and consumes the input they used. The caller
   * guarantees `ring.length >= inputNeeded(n, step)`.
   */
  process(ring: SampleRing, out: Float32Array, offset: number, n: number, step: number): void {
    let pos = this.phase;
    for (let j = 0; j < n; j++) {
      const i = Math.floor(pos);
      const t = pos - i;
      const x0 = ring.at(i);
      const xm1 = i > 0 ? ring.at(i - 1) : this.primed ? this.prev : x0;
      out[offset + j] = hermite(xm1, x0, ring.at(i + 1), ring.at(i + 2), t);
      pos += step;
    }
    const consumed = Math.floor(pos);
    this.phase = pos - consumed;
    if (consumed > 0) {
      this.prev = ring.at(consumed - 1);
      this.primed = true;
      ring.discard(consumed);
    }
  }
}
