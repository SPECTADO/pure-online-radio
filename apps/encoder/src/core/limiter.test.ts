import { describe, expect, it } from "vitest";
import { LookaheadLimiter } from "./limiter.js";
import { seededRandom } from "../__tests__/helpers.js";

const RATE = 48_000;
const BLOCK = 1920; // one 20 ms stereo frame

/** Runs `input` (interleaved stereo) through the limiter in mixer-sized blocks. */
function run(limiter: LookaheadLimiter, input: Float32Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let off = 0; off < input.length; off += BLOCK) {
    const end = Math.min(input.length, off + BLOCK);
    limiter.process(input.subarray(off, end), out.subarray(off, end));
  }
  return out;
}

function stereoSine(seconds: number, freq: number, amp: (n: number) => number, phaseR = 0): Float32Array {
  const frames = Math.round(seconds * RATE);
  const buf = new Float32Array(frames * 2);
  for (let n = 0; n < frames; n++) {
    const a = amp(n);
    buf[2 * n] = a * Math.sin((2 * Math.PI * freq * n) / RATE);
    buf[2 * n + 1] = a * Math.sin((2 * Math.PI * freq * n) / RATE + phaseR);
  }
  return buf;
}

describe("LookaheadLimiter", () => {
  it("is exactly transparent below the ceiling: the output is the input delayed by L-1 samples, bit for bit", () => {
    const limiter = new LookaheadLimiter();
    const delay = limiter.latencySamples;
    expect(delay).toBe(239); // 5 ms look-ahead at 48 kHz
    const rand = seededRandom(3);
    const input = new Float32Array(RATE * 2 * 2); // 2 s of random stereo audio peaking just under 0.98
    for (let i = 0; i < input.length; i++) input[i] = (rand() * 2 - 1) * 0.9799;
    const out = run(limiter, input);
    for (let i = 0; i < delay * 2; i++) expect(out[i]).toBe(0);
    for (let i = delay * 2; i < out.length; i++) {
      if (out[i] !== input[i - delay * 2]) throw new Error(`sample ${i} differs: ${out[i]} vs ${input[i - delay * 2]}`);
    }
    expect(limiter.takeMinGain()).toBe(1);
  });

  it("never exceeds the ceiling, whatever the input", () => {
    const limiter = new LookaheadLimiter();
    const rand = seededRandom(11);
    // 10 s: loud noise bursts, isolated single-sample spikes up to +20 dBFS, square-ish blocks, and quiet gaps.
    const input = new Float32Array(RATE * 10 * 2);
    for (let i = 0; i < input.length; i++) {
      const segment = Math.floor(i / 9_600) % 4;
      if (segment === 0) input[i] = (rand() * 2 - 1) * 3;
      else if (segment === 1) input[i] = rand() < 0.001 ? (rand() < 0.5 ? -10 : 10) : (rand() * 2 - 1) * 0.1;
      else if (segment === 2) input[i] = Math.floor(i / 50) % 2 === 0 ? 1.7 : -1.7;
      else input[i] = 0;
    }
    const out = run(limiter, input);
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThanOrEqual(0.98);
    expect(peak).toBeGreaterThan(0.95); // it limits, it does not just attenuate everything
  });

  it("reaches the ceiling through a smooth gain ramp: no step at the onset of a loud passage", () => {
    const limiter = new LookaheadLimiter();
    // 0.5 s at -12 dBFS, then 0.5 s at +6 dBFS (1 kHz): the gain must ramp across the look-ahead.
    const input = stereoSine(1, 1000, (n) => (n < RATE / 2 ? 0.25 : 2));
    const out = run(limiter, input);
    // Envelope ratio out/in per sample (delay-compensated) shows the applied gain.
    const delay = limiter.latencySamples;
    let maxGainStep = 0;
    let prevGain = 1;
    for (let n = delay; n < RATE; n++) {
      const x = input[2 * (n - delay)]!;
      if (Math.abs(x) < 0.05) continue; // gain is ill-defined near zero crossings
      const g = out[2 * n]! / x;
      maxGainStep = Math.max(maxGainStep, Math.abs(g - prevGain));
      prevGain = g;
    }
    // The full reduction is 0.98/2 -> about 0.51; a step would show up as ~0.5 in one sample.
    expect(maxGainStep).toBeLessThan(0.02);
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThanOrEqual(0.98);
  });

  it("is channel-linked: a peak on one channel reduces both by the same gain (no image shift)", () => {
    const limiter = new LookaheadLimiter();
    const input = new Float32Array(RATE * 2);
    for (let n = 0; n < RATE; n++) {
      input[2 * n] = 1.5 * Math.sin((2 * Math.PI * 200 * n) / RATE);
      input[2 * n + 1] = 0.3 * Math.sin((2 * Math.PI * 200 * n) / RATE);
    }
    const out = run(limiter, input);
    const delay = limiter.latencySamples;
    for (let n = delay + 4_800; n < RATE; n++) {
      const l = out[2 * n]!;
      const r = out[2 * n + 1]!;
      if (Math.abs(r) > 0.05) expect(l / r).toBeCloseTo(5, 3);
    }
  });

  it("releases back to exactly unity (~150 ms time constant) after the loud passage ends", () => {
    const limiter = new LookaheadLimiter();
    const input = stereoSine(3, 1000, (n) => (n < RATE / 2 ? 2 : 0.25));
    const out = run(limiter, input);
    const delay = limiter.latencySamples;
    // 2 s after the drop the output is the delayed input again, bit for bit.
    for (let n = Math.round(2.5 * RATE); n < 3 * RATE; n++) {
      expect(out[2 * n]).toBe(input[2 * (n - delay)]);
    }
    // ...and the recovery is a release, not an instant jump: 20 ms after the drop the gain is still reduced.
    const n = RATE / 2 + delay + 960 + 12; // near a peak of the 1 kHz tone
    expect(Math.abs(out[2 * n]!)).toBeLessThan(0.25 * 0.95);
  });

  it("works in place (output === input)", () => {
    const expected = run(new LookaheadLimiter(), stereoSine(0.2, 440, () => 1.4));
    const c = new LookaheadLimiter();
    const inPlace = stereoSine(0.2, 440, () => 1.4);
    for (let off = 0; off < inPlace.length; off += BLOCK) {
      const view = inPlace.subarray(off, Math.min(inPlace.length, off + BLOCK));
      c.process(view, view);
    }
    expect(Array.from(inPlace)).toEqual(Array.from(expected));
  });
});
