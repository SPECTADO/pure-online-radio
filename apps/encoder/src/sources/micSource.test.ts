import { describe, expect, it } from "vitest";
import { micFrameSamples } from "@spectado/shared-types";
import { MicSource } from "./micSource.js";
import { rms, silentLogger, toDb } from "../__tests__/helpers.js";

/** Feeds `frames` 20 ms frames of a 1 kHz tone at `amplitude` (s16) and returns the next seq. */
function feedTone(source: MicSource, rate: number, startSeq: number, frames: number, amplitude: number): number {
  const n = micFrameSamples(rate);
  for (let k = 0; k < frames; k++) {
    const seq = startSeq + k;
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) pcm[i] = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * 1000 * (seq * n + i)) / rate));
    source.pushFrame(seq, pcm);
  }
  return startSeq + frames;
}

describe("MicSource", () => {
  it("turns 44.1 kHz s16 mono into 48 kHz stereo at unity level", () => {
    let now = 0;
    const source = new MicSource({ sessionId: "s", logger: silentLogger(), now: () => now });
    source.beginStream(44_100);
    expect(source.getFrame()).toBeNull(); // nothing buffered yet: the mixer must not duck
    let seq = 0;
    const collected: number[] = [];
    for (let tick = 0; tick < 150; tick++) {
      now = tick * 20;
      seq = feedTone(source, 44_100, seq, 1, 0.5);
      const frame = source.getFrame();
      if (!frame) continue;
      for (let i = 0; i < frame.length; i += 2) {
        expect(frame[i + 1]).toBe(frame[i]); // same signal on both channels
        collected.push(frame[i]!);
      }
    }
    // Skip the fade-in, measure 1 s.
    const level = toDb(rms(collected.slice(4800, 4800 + 48_000)));
    expect(Math.abs(level - toDb(0.5 / Math.SQRT2))).toBeLessThan(0.1);
    expect(source.stats()).toMatchObject({ underruns: 0 });
    source.destroy();
  });

  it("drains the buffer on stop and then reports drained", async () => {
    let now = 0;
    const source = new MicSource({ sessionId: "s", logger: silentLogger(), now: () => now });
    source.beginStream(48_000);
    feedTone(source, 48_000, 0, 20, 0.25);
    expect(source.getFrame()).not.toBeNull();
    let drained = false;
    source.drain(() => (drained = true));
    let frames = 0;
    while (source.getFrame()) frames += 1;
    expect(frames).toBeGreaterThanOrEqual(19);
    await Promise.resolve();
    expect(drained).toBe(true);
    source.destroy();
  });

  it("ignores frames after a drain started and reports drained right away when nothing is buffered", async () => {
    const source = new MicSource({ sessionId: "s", logger: silentLogger() });
    source.beginStream(48_000);
    let drained = false;
    source.drain(() => (drained = true));
    feedTone(source, 48_000, 0, 20, 0.25);
    expect(source.getFrame()).toBeNull();
    await Promise.resolve();
    expect(drained).toBe(true);
  });

  it("fades out the old stream within one frame when a reconnect brings a different sample rate", () => {
    const source = new MicSource({ sessionId: "s", logger: silentLogger() });
    source.beginStream(48_000);
    feedTone(source, 48_000, 0, 20, 0.5);
    expect(source.getFrame()).not.toBeNull();
    source.beginStream(44_100);
    const faded = source.getFrame()!;
    expect(Math.abs(faded[faded.length - 1]!)).toBeLessThan(0.001);
    feedTone(source, 44_100, 0, 20, 0.5);
    expect(source.getFrame()).not.toBeNull(); // the new stream takes over
    source.destroy();
  });

  it("reports the peak input level since the previous call, floored at -100 dBFS", () => {
    const source = new MicSource({ sessionId: "s", logger: silentLogger() });
    source.beginStream(48_000);
    feedTone(source, 48_000, 0, 2, 0.5);
    expect(source.takeLevelDb()).toBeCloseTo(-6.02, 1);
    expect(source.takeLevelDb()).toBe(-100);
    source.destroy();
  });

  it("ignores empty and oversized audio messages", () => {
    const source = new MicSource({ sessionId: "s", logger: silentLogger(), now: () => 0 });
    source.beginStream(48_000);
    source.pushFrame(0, new Int16Array(0));
    source.pushFrame(1, new Int16Array(48_000).fill(1000)); // 1 s in one message
    expect(source.bufferedMs).toBe(0);
    source.pushFrame(2, new Int16Array(960).fill(1000));
    expect(source.bufferedMs).toBe(20);
    source.destroy();
  });
});
