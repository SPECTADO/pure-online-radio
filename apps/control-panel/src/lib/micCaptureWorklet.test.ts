import { beforeAll, describe, expect, it } from "vitest";
import { micFrameSamples } from "@spectado/shared-types";

interface Posted {
  pcm: ArrayBuffer;
  peak: number;
  transfer: Transferable[] | undefined;
}

interface Processor {
  process(inputs: Float32Array[][]): boolean;
  posted: Posted[];
}

let Processor: new (options: unknown) => Processor;

beforeAll(async () => {
  // The AudioWorkletGlobalScope pieces the processor file relies on.
  class FakeAudioWorkletProcessor {
    posted: Posted[] = [];
    port = {
      postMessage: (message: { pcm: ArrayBuffer; peak: number }, transfer?: Transferable[]) => {
        this.posted.push({ ...message, transfer });
      },
    };
  }
  const scope = globalThis as Record<string, unknown>;
  scope.AudioWorkletProcessor = FakeAudioWorkletProcessor;
  scope.registerProcessor = (name: string, ctor: new (options: unknown) => Processor) => {
    expect(name).toBe("mic-capture");
    Processor = ctor;
  };
  await import("./micCaptureWorklet.js");
});

function make(sampleRate: number): Processor {
  return new Processor({ processorOptions: { frameSamples: micFrameSamples(sampleRate) } });
}

function quantum(fill: (i: number) => number): Float32Array[][] {
  return [[Float32Array.from({ length: 128 }, (_, i) => fill(i))]];
}

describe("mic-capture worklet", () => {
  it("emits exactly one 20 ms frame per 882 samples at 44.1 kHz, carrying the remainder over", () => {
    const p = make(44_100);
    for (let i = 0; i < 7; i++) p.process(quantum(() => 0.1)); // 896 samples
    expect(p.posted).toHaveLength(1);
    expect(new Int16Array(p.posted[0]!.pcm)).toHaveLength(882);
    for (let i = 0; i < 7; i++) p.process(quantum(() => 0.1)); // 1792 total -> 2 frames, 28 left over
    expect(p.posted).toHaveLength(2);
  });

  it("converts to s16 with full-scale mapping, bit-exact below the limiter ceiling", () => {
    const p = make(48_000);
    const values = [0, 0.5, -0.5, 0.25, -0.89];
    for (let q = 0; q < 8; q++) p.process(quantum((i) => (q === 0 && i < values.length ? values[i]! : 0)));
    expect(p.posted).toHaveLength(1);
    const pcm = new Int16Array(p.posted[0]!.pcm);
    expect(Array.from(pcm.slice(0, values.length))).toEqual([0, 16384, -16384, 8192, -29164]);
    expect(p.posted[0]!.peak).toBeCloseTo(0.89, 6);
  });

  it("limits an overdriven input to -1 dBFS instead of hard-clipping it, then recovers to unity (regression)", () => {
    // e2e: mic gain 400 % on a -8 dBFS voice used to clip 25 % of the samples at full scale.
    const p = make(48_000);
    const sine = (amp: number) => {
      let n = 0;
      return () => amp * Math.sin((2 * Math.PI * 1000 * n++) / 48_000);
    };
    const loud = sine(1.6);
    for (let q = 0; q < 375; q++) p.process(quantum(loud)); // 1 s
    const loudPcm = p.posted.flatMap((f) => Array.from(new Int16Array(f.pcm)));
    const loudPeak = Math.max(...loudPcm.map(Math.abs)) / 32768;
    expect(loudPeak).toBeLessThanOrEqual(0.892);
    expect(loudPcm.filter((v) => Math.abs(v) >= 32767)).toHaveLength(0);
    expect(p.posted.at(-1)!.peak).toBeCloseTo(1.6, 2); // the meter still sees the overdriven input
    // After the first cycle the limiter holds a steady gain: the waveform stays a clean sine at ~-1 dBFS.
    const steadyPeaks = loudPcm.slice(4_800).filter((_, i) => i % 48 === 12).map((v) => Math.abs(v) / 32768); // sine crests
    expect(Math.min(...steadyPeaks)).toBeGreaterThan(0.85);

    const quiet = sine(0.25);
    p.posted.length = 0;
    for (let q = 0; q < 750; q++) p.process(quantum(quiet)); // 2 s: gain back to ~1 (10 time constants)
    const tail = new Int16Array(p.posted.at(-1)!.pcm);
    expect(Math.max(...Array.from(tail).map(Math.abs)) / 32768).toBeCloseTo(0.25, 3);
  });

  it("transfers each frame's buffer and resets the peak per frame", () => {
    const p = new Processor({ processorOptions: { frameSamples: 256 } });
    for (let q = 0; q < 2; q++) p.process(quantum(() => 0.9));
    for (let q = 0; q < 2; q++) p.process(quantum(() => 0.25));
    expect(p.posted).toHaveLength(2);
    expect(p.posted[0]!.transfer).toEqual([p.posted[0]!.pcm]);
    expect(p.posted[0]!.peak).toBeCloseTo(0.9, 5);
    expect(p.posted[1]!.peak).toBeCloseTo(0.25, 5);
    expect(p.posted[0]!.pcm).not.toBe(p.posted[1]!.pcm);
  });

  it("captures a missing input as silence so the frame clock keeps running", () => {
    const p = make(48_000);
    for (let q = 0; q < 8; q++) expect(p.process([[]])).toBe(true);
    expect(p.posted).toHaveLength(1);
    expect(new Int16Array(p.posted[0]!.pcm).every((s) => s === 0)).toBe(true);
    expect(p.posted[0]!.peak).toBe(0);
  });
});
