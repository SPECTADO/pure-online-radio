import { describe, expect, it } from "vitest";
import { HermiteResampler, hermite } from "./hermiteResampler.js";
import { SampleRing } from "./sampleRing.js";
import { rms, toDb } from "../../__tests__/helpers.js";

/** Resamples a whole signal through the streaming API in 960-sample output blocks. */
function resampleAll(input: Float32Array, inRate: number, outRate: number): Float32Array {
  const ring = new SampleRing(input.length + 16);
  ring.push(input);
  const r = new HermiteResampler();
  const step = inRate / outRate;
  const blocks: Float32Array[] = [];
  const block = 960;
  while (ring.length >= r.inputNeeded(block, step)) {
    const out = new Float32Array(block);
    r.process(ring, out, 0, block, step);
    blocks.push(out);
  }
  const result = new Float32Array(blocks.length * block);
  blocks.forEach((b, i) => result.set(b, i * block));
  return result;
}

/** Frequency from linearly interpolated rising zero crossings. */
function measureFrequency(signal: Float32Array, rate: number): number {
  const crossings: number[] = [];
  for (let i = 1; i < signal.length; i++) {
    const a = signal[i - 1]!;
    const b = signal[i]!;
    if (a < 0 && b >= 0) crossings.push(i - 1 + a / (a - b));
  }
  const first = crossings[0]!;
  const last = crossings[crossings.length - 1]!;
  return ((crossings.length - 1) * rate) / (last - first);
}

describe("hermite", () => {
  it("passes through the sample points exactly and is exact for linear ramps", () => {
    expect(hermite(1, 2, 3, 4, 0)).toBe(2);
    expect(hermite(1, 2, 3, 4, 1)).toBe(3);
    expect(hermite(1, 2, 3, 4, 0.25)).toBeCloseTo(2.25, 12);
  });
});

describe("HermiteResampler", () => {
  it("is sample-exact at a 1:1 ratio", () => {
    const input = new Float32Array(48_000);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i * 0.37) * 0.8;
    const out = resampleAll(input, 48_000, 48_000);
    expect(out.length).toBeGreaterThan(40_000);
    for (let i = 0; i < out.length; i++) expect(out[i]).toBe(input[i]);
  });

  it("resamples a 1 kHz tone from 44.1 kHz to 48 kHz with the right frequency and level", () => {
    const inRate = 44_100;
    const amplitude = 0.5;
    const input = new Float32Array(inRate * 3);
    for (let i = 0; i < input.length; i++) input[i] = amplitude * Math.sin((2 * Math.PI * 1000 * i) / inRate);

    const out = resampleAll(input, inRate, 48_000);
    // Analyse exactly 2 s (2000 whole periods) after a short warm-up.
    const segment = out.subarray(4800, 4800 + 96_000);

    const freq = measureFrequency(segment, 48_000);
    expect(Math.abs(freq - 1000)).toBeLessThan(0.1);

    const levelDb = toDb(rms(segment));
    const expectedDb = toDb(amplitude / Math.SQRT2);
    expect(Math.abs(levelDb - expectedDb)).toBeLessThan(0.1);

    // And it is the same waveform, not just the same pitch: compare against the ideal 48 kHz sine.
    let errSum = 0;
    for (let j = 0; j < segment.length; j++) {
      const n = 4800 + j;
      const ideal = amplitude * Math.sin((2 * Math.PI * 1000 * n) / 48_000);
      errSum += (segment[j]! - ideal) ** 2;
    }
    const snrDb = toDb(rms(segment) / Math.sqrt(errSum / segment.length));
    expect(snrDb).toBeGreaterThan(50);
  });

  it("carries phase across blocks and ratio changes without a discontinuity", () => {
    const inRate = 48_000;
    const input = new Float32Array(inRate);
    for (let i = 0; i < input.length; i++) input[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / inRate);
    const ring = new SampleRing(input.length);
    ring.push(input);
    const r = new HermiteResampler();
    const out = new Float32Array(960 * 20);
    for (let b = 0; b < 20; b++) {
      const step = b % 2 === 0 ? 1.01 : 0.99;
      r.process(ring, out, b * 960, 960, step);
    }
    // Largest sample-to-sample change of a 440 Hz, 0.5 sine at 48 kHz is ~0.029; a splice would show up far above it.
    let maxDelta = 0;
    for (let i = 1; i < out.length; i++) maxDelta = Math.max(maxDelta, Math.abs(out[i]! - out[i - 1]!));
    expect(maxDelta).toBeLessThan(0.032);
  });
});
