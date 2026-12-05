/**
 * Fixed-capacity FIFO of mono float samples, preallocated once. Index 0 is the oldest unconsumed sample.
 *
 * Besides plain push/peek/discard it supports the two in-place splice operations the jitter buffer needs:
 * crossfading new audio into the buffered tail (a gap or a dropped frame on the input side) and dropping
 * the oldest samples with a crossfade (hard backlog trim), so neither ever produces a waveform step.
 */
export class SampleRing {
  private readonly data: Float32Array;
  private head = 0;
  private count = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error(`SampleRing: capacity must be a positive integer, got ${capacity}`);
    }
    this.data = new Float32Array(capacity);
  }

  get length(): number {
    return this.count;
  }

  get free(): number {
    return this.capacity - this.count;
  }

  private index(i: number): number {
    const idx = this.head + i;
    return idx >= this.capacity ? idx - this.capacity : idx;
  }

  /** Sample `i` positions after the oldest one. The caller guarantees `0 <= i < length`. */
  at(i: number): number {
    return this.data[this.index(i)]!;
  }

  private set(i: number, value: number): void {
    this.data[this.index(i)] = value;
  }

  /** Appends `src[start..end)`; returns how many samples fit (the rest is not written). */
  push(src: ArrayLike<number>, start = 0, end = src.length): number {
    const n = Math.min(end - start, this.free);
    let tail = this.index(this.count);
    for (let i = 0; i < n; i++) {
      this.data[tail] = src[start + i]!;
      tail += 1;
      if (tail === this.capacity) tail = 0;
    }
    this.count += n;
    return n;
  }

  /** Removes the `n` oldest samples. */
  discard(n: number): void {
    const k = Math.min(Math.max(0, n), this.count);
    this.head = this.index(k);
    this.count -= k;
    if (this.count === 0) this.head = 0;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  /** Appends `n` zero samples (as many as fit); returns how many were written. */
  pushSilence(n: number): number {
    const k = Math.min(Math.max(0, n), this.free);
    let tail = this.index(this.count);
    for (let i = 0; i < k; i++) {
      this.data[tail] = 0;
      tail += 1;
      if (tail === this.capacity) tail = 0;
    }
    this.count += k;
    return k;
  }

  /** Multiplies the newest `n` samples by `gain(i, n)` (i = 0 is the oldest of them). */
  scaleTail(n: number, gain: (i: number, n: number) => number): void {
    const k = Math.min(Math.max(0, n), this.count);
    const base = this.count - k;
    for (let i = 0; i < k; i++) this.set(base + i, this.at(base + i) * gain(i, k));
  }

  /**
   * Crossfades the first `n` samples of `src` into the last `n` buffered samples (equal-gain linear blend),
   * so a splice between non-contiguous audio is a short blend instead of a jump. The caller appends
   * `src` from index `n` on afterwards. `n` must not exceed `length` or `src.length`.
   */
  crossfadeTail(src: ArrayLike<number>, n: number): void {
    const base = this.count - n;
    for (let i = 0; i < n; i++) {
      const w = (i + 1) / (n + 1);
      this.set(base + i, this.at(base + i) * (1 - w) + src[i]! * w);
    }
  }

  /**
   * Drops the `drop` oldest samples, blending the old head into the new head over `fade` samples so the
   * reader sees a crossfade rather than a discontinuity. Returns the number of samples actually dropped.
   */
  dropOldestCrossfaded(drop: number, fade: number): number {
    const d = Math.min(Math.max(0, drop), this.count);
    const f = Math.min(fade, this.count - d);
    for (let i = 0; i < f; i++) {
      const w = (i + 1) / (f + 1);
      this.set(d + i, this.at(i) * (1 - w) + this.at(d + i) * w);
    }
    this.discard(d);
    return d;
  }
}
