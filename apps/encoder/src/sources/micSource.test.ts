import { describe, expect, it } from "vitest";
import { MicSource } from "./micSource.js";
import { f32Chunk, fakeDecoderFactory, toneSamples } from "./mic/__tests__/fakeMicDecoder.js";
import { rms, silentLogger, toDb } from "../__tests__/helpers.js";

/** A MicSource on a virtual clock with fake decoders (each chunk is raw f32 mono samples). */
function setup() {
  let now = 0;
  const { factory, created } = fakeDecoderFactory();
  const source = new MicSource({ sessionId: "s", logger: silentLogger(), now: () => now, createDecoder: factory });
  const collected: number[] = [];
  let failures = 0;
  source.onDecoderFailed = () => (failures += 1);
  return {
    source,
    decoders: created,
    collected,
    get failures() {
      return failures;
    },
    /** Runs `ticks` mixer ticks; returns how many delivered audio. Collects the left channel. */
    tick(ticks = 1): number {
      let delivered = 0;
      for (let t = 0; t < ticks; t++) {
        now += 20;
        const frame = source.getFrame();
        if (!frame) continue;
        delivered += 1;
        for (let i = 0; i < frame.length; i += 2) {
          expect(frame[i + 1]).toBe(frame[i]); // same signal on both channels
          collected.push(frame[i]!);
        }
      }
      return delivered;
    },
  };
}

describe("MicSource", () => {
  it("plays decoded mono as stereo at unity level after the 600 ms hold", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    expect(h.decoders[0]!.options.format).toBe("opus-webm");
    expect(h.source.getFrame()).toBeNull(); // nothing decoded yet: the mixer must not duck
    let offset = 0;
    for (let chunk = 0; chunk < 3; chunk++) {
      h.source.pushChunk(f32Chunk(toneSamples(2_000, 0.5, offset)));
      offset += 96_000;
      const delivered = h.tick(100);
      if (chunk === 0) expect(delivered).toBe(100 - 29); // silent until the tick at t = 600 ms, then plays
      else expect(delivered).toBe(100);
    }
    const level = toDb(rms(h.collected.slice(4_800, 4_800 + 96_000)));
    expect(Math.abs(level - toDb(0.5 / Math.SQRT2))).toBeLessThan(0.05);
    expect(h.source.stats()).toEqual({ bufferMs: 580, targetMs: 600, underruns: 0 }); // the floor sits at about the hold
    h.source.destroy();
  });

  it("splices a reconnect's new line onto the old one without a gap; the old decoder's tail plays first", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.pushChunk(f32Chunk(toneSamples(2_000, 0.5)));
    h.tick(40);
    const old = h.decoders[0]!;
    old.hold(); // the old decoder still has a chunk in flight when the socket drops
    h.source.pushChunk(f32Chunk(toneSamples(1_000, 0.5, 96_000)));
    h.source.endStream();
    expect(old.ended).toBe(true);
    h.source.beginStream("opus-ogg");
    const next = h.decoders[1]!;
    old.finish(); // its tail arrives after the new line started, but before the new line delivered anything
    h.source.pushChunk(f32Chunk(toneSamples(2_000, 0.5, 7_777)));
    expect(next.stats.chunksIn).toBe(1);
    const start = h.collected.length;
    expect(h.tick(140)).toBe(140); // 2.8 s of the remaining ~4.2 s, no silent tick
    let maxStep = 0;
    for (let i = start + 1; i < h.collected.length; i++) maxStep = Math.max(maxStep, Math.abs(h.collected[i]! - h.collected[i - 1]!));
    expect(maxStep).toBeLessThan(0.1); // no click at the splice
    expect(h.source.stats().underruns).toBe(0);
    h.source.destroy();
  });

  it("drops an old decoder's late output once the new line delivered", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.endStream();
    h.source.beginStream("opus-webm");
    const [old, next] = h.decoders;
    expect(old!.closed).toBe(true); // fake decoders close on end()
    next!.emit(toneSamples(100, 0.5));
    old!.emit(toneSamples(100, 0.5)); // ignored: not feeding any more
    expect(h.source.bufferedMs).toBe(100);
    h.source.destroy();
  });

  it("drain waits for the decoder to finish what it received, plays everything, then reports drained", async () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.pushChunk(f32Chunk(toneSamples(1_000, 0.25)));
    h.tick(31);
    const d = h.decoders[0]!;
    d.hold();
    h.source.pushChunk(f32Chunk(toneSamples(2_000, 0.25, 48_000))); // the last chunk, still decoding
    let drained = false;
    h.source.drain(() => (drained = true));
    expect(d.ended).toBe(true);
    expect(h.source.decoding).toBe(true);
    h.tick(10);
    d.finish(); // decoder flushes and exits
    let frames = 0;
    while (h.source.getFrame()) frames += 1;
    expect(frames).toBeGreaterThanOrEqual(Math.floor((3_000 - 41 * 20) / 20) - 1);
    await Promise.resolve();
    expect(drained).toBe(true);
    expect(h.source.done).toBe(true);
    h.source.destroy();
  });

  it("ignores chunks after a drain started and reports drained right away when nothing is buffered", async () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    let drained = false;
    h.source.drain(() => (drained = true));
    h.source.pushChunk(f32Chunk(toneSamples(500, 0.25)));
    expect(h.source.getFrame()).toBeNull();
    await Promise.resolve();
    expect(drained).toBe(true);
  });

  it("calls onDecoderFailed when the current decoder dies, not when an ended one exits", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.decoders[0]!.crash();
    expect(h.failures).toBe(1);
    h.source.pushChunk(f32Chunk(toneSamples(100, 0.5))); // no decoder until the next line
    expect(h.source.bufferedMs).toBe(0);
    h.source.beginStream("opus-webm");
    h.source.endStream();
    h.decoders[1]!.crash(); // already ended (closed) on endStream: nothing more to report
    expect(h.failures).toBe(1);
    h.source.destroy();
  });

  it("fadeOutNow ends within one frame and aborts the decoders", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.pushChunk(f32Chunk(toneSamples(2_000, 0.5)));
    h.tick(31);
    h.source.fadeOutNow();
    expect(h.decoders[0]!.aborted).toBe(true);
    const last = h.source.getFrame()!;
    expect(Math.abs(last[last.length - 1]!)).toBeLessThan(0.001);
    expect(h.source.getFrame()).toBeNull();
    h.source.destroy();
  });

  it("reports the peak decoded level since the previous call, floored at -100 dBFS", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.pushChunk(f32Chunk(toneSamples(40, 0.5)));
    expect(h.source.takeLevelDb()).toBeCloseTo(-6.02, 1);
    expect(h.source.takeLevelDb()).toBe(-100);
    h.source.destroy();
  });

  it("destroy aborts every decoder", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.destroy();
    expect(h.decoders[0]!.aborted).toBe(true);
    expect(h.source.done).toBe(true);
  });

  it("playoutLagMs: in steady state it is the capture-to-mix latency (chunk interval + hold), whatever the tick phase", () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    expect(h.source.playoutLagMs()).toBe(0); // nothing received yet
    // 240 ms chunks every 12 ticks (Chrome-like), for 10 s.
    const lags: number[] = [];
    for (let chunk = 0; chunk < 42; chunk++) {
      h.source.pushChunk(f32Chunk(toneSamples(240, 0.5, chunk * 240 * 48)));
      for (let t = 0; t < 12; t++) {
        h.tick();
        if (chunk >= 5) lags.push(h.source.playoutLagMs());
      }
    }
    expect(h.source.stats().underruns).toBe(0);
    for (const lag of lags) {
      expect(lag).toBeGreaterThanOrEqual(820);
      expect(lag).toBeLessThanOrEqual(860);
    }
    // During the hold the lag counts the hold still to run.
    const fresh = setup();
    fresh.source.beginStream("opus-webm");
    fresh.source.pushChunk(f32Chunk(toneSamples(240, 0.5)));
    expect(fresh.source.playoutLagMs()).toBe(600 + 240);
    h.source.destroy();
    fresh.source.destroy();
    // 10 s of audio mixed in one synchronous loop: over the default 5 s on a CI runner with coverage on.
  }, 30_000);

  it("playoutLagMs: after the socket dropped only what is buffered counts; in-flight time is capped; 0 when drained", async () => {
    const h = setup();
    h.source.beginStream("opus-webm");
    h.source.pushChunk(f32Chunk(toneSamples(2_000, 0.5)));
    h.tick(30); // hold done, first frame played
    h.tick(50); // a stalled link: 1.6 s since the last audio arrived
    expect(h.source.bufferedMs).toBeCloseTo(2_000 - 51 * 20, 5);
    // The in-flight part is capped at 1 s.
    expect(h.source.playoutLagMs()).toBeCloseTo(980 + 1_000, 5);
    h.source.endStream(); // the socket dropped: nothing more is coming on this line
    expect(h.source.playoutLagMs()).toBeCloseTo(980, 5);
    let drained = false;
    h.source.drain(() => (drained = true));
    h.decoders[0]!.finish();
    h.tick(200);
    await Promise.resolve();
    expect(drained).toBe(true);
    expect(h.source.playoutLagMs()).toBe(0);
  });
});
