import { beforeAll, describe, expect, it } from "vitest";

interface Processor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  posted: Array<{ peak: number }>;
}

let Processor: new () => Processor;

beforeAll(async () => {
  // The AudioWorkletGlobalScope pieces the processor file relies on (no `sampleRate` global: 48 kHz is assumed).
  class FakeAudioWorkletProcessor {
    posted: Array<{ peak: number }> = [];
    port = { postMessage: (message: { peak: number }) => this.posted.push(message) };
  }
  const scope = globalThis as Record<string, unknown>;
  scope.AudioWorkletProcessor = FakeAudioWorkletProcessor;
  scope.registerProcessor = (name: string, ctor: new () => Processor) => {
    expect(name).toBe("mic-limiter");
    Processor = ctor;
  };
  await import("./micLimiterWorklet.js");
});

/** Runs `quanta` render quanta of 128 samples through `p` and returns everything it wrote to its output. */
function run(p: Processor, quanta: number, fill: () => number): Float32Array {
  const all = new Float32Array(quanta * 128);
  for (let q = 0; q < quanta; q++) {
    const input = Float32Array.from({ length: 128 }, fill);
    const output = new Float32Array(128);
    expect(p.process([[input]], [[output]])).toBe(true);
    all.set(output, q * 128);
  }
  return all;
}

const sine = (amp: number) => {
  let n = 0;
  return () => amp * Math.sin((2 * Math.PI * 1000 * n++) / 48_000);
};

describe("mic-limiter worklet", () => {
  it("passes input below the ceiling through bit-exactly", () => {
    const p = new Processor();
    const values = [0, 0.5, -0.5, 0.25, -0.89];
    let i = 0;
    const out = run(p, 1, () => (i < values.length ? values[i++]! : 0));
    expect(Array.from(out.slice(0, values.length))).toEqual(values.map((v) => Math.fround(v)));
  });

  it("limits an overdriven input to -1 dBFS instead of hard-clipping it, then recovers to unity (regression)", () => {
    // e2e: mic gain 400 % on a -8 dBFS voice used to clip 25 % of the samples at full scale.
    const p = new Processor();
    const loud = run(p, 375, sine(1.6)); // 1 s
    expect(Math.max(...Array.from(loud).map(Math.abs))).toBeLessThanOrEqual(0.892);
    // After the first cycle the limiter holds a steady gain: the waveform stays a clean sine at ~-1 dBFS.
    const crests = Array.from(loud.slice(4_800)).filter((_, i) => i % 48 === 12).map(Math.abs);
    expect(Math.min(...crests)).toBeGreaterThan(0.85);
    expect(p.posted.at(-1)!.peak).toBeCloseTo(1.6, 2); // the meter still sees the overdriven input

    const quiet = run(p, 750, sine(0.25)); // 2 s: gain back to ~1 (10 time constants)
    expect(Math.max(...Array.from(quiet.slice(-4_800)).map(Math.abs))).toBeCloseTo(0.25, 3);
  });

  it("posts the pre-limit peak about every 66 ms and resets it per interval", () => {
    const p = new Processor();
    run(p, 25, () => 0.9); // 3200 samples -> 1 post at 3168 (66 ms at 48 kHz)
    expect(p.posted).toHaveLength(1);
    expect(p.posted[0]!.peak).toBeCloseTo(0.9, 5);
    run(p, 25, () => 0.25);
    expect(p.posted).toHaveLength(2);
    expect(p.posted[1]!.peak).toBeCloseTo(0.9, 5); // the interval still spanned the last 0.9 samples
    run(p, 25, () => 0.25);
    expect(p.posted[2]!.peak).toBeCloseTo(0.25, 5);
  });

  it("processes a missing input as silence so the peak clock and the output keep running", () => {
    const p = new Processor();
    for (let q = 0; q < 25; q++) {
      const output = new Float32Array(128).fill(7);
      expect(p.process([[]], [[output]])).toBe(true);
      expect(output.every((s) => s === 0)).toBe(true);
    }
    expect(p.posted).toEqual([{ peak: 0 }]);
  });
});
