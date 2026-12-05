/** One-second buckets with arrivals needed before the estimate is non-zero (>= 3, so two can be ignored). */
const MIN_BUCKETS = 3;

/**
 * Measures how irregularly audio frames arrive, as the spread of their arrival offset over a sliding window.
 *
 * For frame `k` of a stream (its capture time is `k * frameMs` on the sender's clock) arriving at `nowMs`, the
 * offset is `nowMs - k * frameMs`. With a perfect network this is constant; network/browser jitter makes it
 * vary, and the spread (max - min) over the window is how much audio the buffer must hold to bridge the
 * latest arrival. Clock drift between sender and receiver only shifts the offset by a few ms per 10 s window,
 * so it does not inflate the estimate.
 *
 * One-off events are not jitter: the estimate is the spread of the third-worst one-second bucket in the window
 * (the two worst buckets are ignored), so a single stall -- whose catch-up burst lands in one
 * or two buckets -- does not raise the buffer target (with the target only decaying 20 ms per 10 s, a stall
 * counted as jitter used to add ~750 ms of latency for many minutes). Jitter that recurs across the window (bursty
 * delivery, a jittery Wi-Fi link) shows up in most buckets and is measured in full. Stalls themselves are handled
 * by the underrun path (which grows the target directly) and by backlog shedding. Until MIN_BUCKETS seconds of
 * arrivals are known the estimate is 0. Each offset's contribution is also capped at `capMs` above the window
 * minimum.
 *
 * Uses fixed time buckets (min/max per bucket) so the window costs O(buckets) per frame and allocates nothing.
 */
export class ArrivalJitterEstimator {
  private readonly bucketIds: Float64Array;
  private readonly bucketMin: Float64Array;
  private readonly bucketMax: Float64Array;
  private spreadMs = 0;

  constructor(
    private readonly frameMs: number,
    private readonly windowMs = 10_000,
    private readonly bucketMs = 1_000,
    private readonly capMs = 400,
  ) {
    const n = Math.max(1, Math.ceil(windowMs / bucketMs));
    this.bucketIds = new Float64Array(n).fill(Number.NaN);
    this.bucketMin = new Float64Array(n);
    this.bucketMax = new Float64Array(n);
  }

  reset(): void {
    this.bucketIds.fill(Number.NaN);
    this.spreadMs = 0;
  }

  /** Records frame `frameIndex` (0-based within the current stream) arriving at `nowMs`. */
  add(nowMs: number, frameIndex: number): void {
    const offset = nowMs - frameIndex * this.frameMs;
    const n = this.bucketIds.length;
    const id = Math.floor(nowMs / this.bucketMs);
    const slot = ((id % n) + n) % n;
    if (this.bucketIds[slot] !== id) {
      this.bucketIds[slot] = id;
      this.bucketMin[slot] = offset;
      this.bucketMax[slot] = offset;
    } else {
      if (offset < this.bucketMin[slot]!) this.bucketMin[slot] = offset;
      if (offset > this.bucketMax[slot]!) this.bucketMax[slot] = offset;
    }

    let min = Infinity;
    let valid = 0;
    for (let i = 0; i < n; i++) {
      const bucketId = this.bucketIds[i]!;
      if (!(bucketId > id - n)) continue; // empty (NaN) or older than the window
      valid += 1;
      if (this.bucketMin[i]! < min) min = this.bucketMin[i]!;
    }
    if (valid < MIN_BUCKETS) {
      this.spreadMs = 0;
      return;
    }
    // The third-largest bucket maximum (duplicates count separately): the two worst buckets are ignored.
    let first = -Infinity;
    let second = -Infinity;
    let third = -Infinity;
    for (let i = 0; i < n; i++) {
      if (!(this.bucketIds[i]! > id - n)) continue;
      const v = this.bucketMax[i]!;
      if (v > first) {
        third = second;
        second = first;
        first = v;
      } else if (v > second) {
        third = second;
        second = v;
      } else if (v > third) {
        third = v;
      }
    }
    this.spreadMs = Math.min(this.capMs, Math.max(0, third - min));
  }

  /** Arrival-offset spread over the window (two worst buckets ignored), in ms; 0 until MIN_BUCKETS are known. */
  get jitterMs(): number {
    return this.spreadMs;
  }
}
