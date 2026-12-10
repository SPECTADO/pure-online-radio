import { describe, expect, it } from "vitest";
import { MicPlayoutBuffer } from "./playoutBuffer.js";
import { toneSamples } from "./__tests__/fakeMicDecoder.js";
import { rms, seededRandom, toDb } from "../../__tests__/helpers.js";

const FRAME = 960;

/** A playout buffer on a virtual clock, read like the mixer does (one frame per 20 ms tick). */
function harness(config: ConstructorParameters<typeof MicPlayoutBuffer>[0] = {}) {
  let now = 0;
  const buffer = new MicPlayoutBuffer(config, () => now);
  const out = new Float32Array(FRAME);
  const played: number[] = [];
  let silentTicks = 0;
  return {
    buffer,
    get now() {
      return now;
    },
    /** Advances `ticks` mixer ticks; returns how many of them delivered audio. */
    tick(ticks = 1): number {
      let delivered = 0;
      for (let t = 0; t < ticks; t++) {
        now += 20;
        if (buffer.read(out)) {
          delivered += 1;
          for (let i = 0; i < FRAME; i++) played.push(out[i]!);
        } else silentTicks += 1;
      }
      return delivered;
    },
    played,
    get silentTicks() {
      return silentTicks;
    },
  };
}

describe("MicPlayoutBuffer", () => {
  it("holds 600 ms after the first samples of a 2 s burst, then plays it faded in at unity", () => {
    const h = harness();
    h.buffer.push(toneSamples(2_000, 0.5));
    expect(h.buffer.state).toBe("holding");
    expect(h.tick(29)).toBe(0); // 580 ms: still holding
    expect(h.tick(1)).toBe(1); // 600 ms: playing
    expect(Math.abs(h.played[0]!)).toBeLessThan(0.01); // faded in
    h.tick(60);
    expect(Math.abs(toDb(rms(h.played, 4_800, 48_000)) - toDb(0.5 / Math.SQRT2))).toBeLessThan(0.05);
  });

  it("settles at a depth floor of about the hold with 2 s bursts, without underruns or trims", () => {
    const h = harness();
    let offset = 0;
    const minDepths: number[] = [];
    for (let burst = 0; burst < 30; burst++) {
      h.buffer.push(toneSamples(2_000, 0.3, offset));
      offset += 96_000;
      let min = Infinity;
      for (let t = 0; t < 100; t++) {
        h.tick();
        min = Math.min(min, h.buffer.depthMs);
      }
      if (burst > 0) minDepths.push(min);
    }
    for (const m of minDepths) {
      expect(m).toBeGreaterThanOrEqual(560);
      expect(m).toBeLessThanOrEqual(620);
    }
    expect(h.buffer.stats.underruns).toBe(0);
    expect(h.buffer.stats.trims).toBe(0);
  });

  it("settles at the same depth floor (about the hold) with 250 ms bursts: the hold, not the chunk, is the margin", () => {
    const h = harness();
    let offset = 0;
    const minDepths: number[] = [];
    const maxDepths: number[] = [];
    // 240 ms every 12 ticks (whole frames; WebKit's 250 ms chunks interleave the same way over two chunks).
    for (let burst = 0; burst < 250; burst++) {
      h.buffer.push(toneSamples(240, 0.3, offset));
      offset += 240 * 48;
      let min = Infinity;
      maxDepths.push(h.buffer.depthMs);
      for (let t = 0; t < 12; t++) {
        h.tick();
        min = Math.min(min, h.buffer.depthMs);
      }
      if (burst > 3) minDepths.push(min);
    }
    for (const m of minDepths) {
      expect(m).toBeGreaterThanOrEqual(560);
      expect(m).toBeLessThanOrEqual(620);
    }
    expect(Math.max(...maxDepths)).toBeLessThanOrEqual(600 + 240 + 20);
    expect(h.buffer.stats.underruns).toBe(0);
    expect(h.buffer.stats.trims).toBe(0);
  });

  it("fades out on an underrun and re-holds the next burst, then fades back in", () => {
    const h = harness();
    h.buffer.push(toneSamples(200, 0.5));
    h.tick(30 + 10); // hold 600 ms, then the 200 ms play out
    expect(h.buffer.stats.underruns).toBe(1);
    expect(h.buffer.state).toBe("idle");
    // The frame that ended the audio is faded out to silence.
    expect(Math.abs(h.played[h.played.length - 1]!)).toBeLessThan(0.01);
    const playedBefore = h.played.length;

    h.buffer.push(toneSamples(1_000, 0.5));
    expect(h.buffer.state).toBe("holding");
    expect(h.tick(29)).toBe(0);
    expect(h.tick(1)).toBe(1);
    expect(Math.abs(h.played[playedBefore]!)).toBeLessThan(0.01); // faded back in
  });

  it("trims a backlog that stays more than 1 s above the hold for a whole window, with a crossfade", () => {
    const h = harness();
    h.buffer.push(toneSamples(1_000, 0.5));
    h.tick(30);
    // A stall released as one burst: ~5 s of backlog on top.
    let offset = 48_000;
    h.buffer.push(toneSamples(5_000, 0.5, offset));
    offset += 240_000;
    const before = h.buffer.depthMs;
    expect(before).toBeGreaterThan(4_000);
    // Keep feeding in real time so the backlog persists. The first window (which saw the pre-stall ~1 s floor)
    // does not trim; the second one, entirely above hold + 1 s, does.
    for (let s = 0; s < 11; s++) {
      if (s === 5) expect(h.buffer.stats.trims).toBe(0);
      h.buffer.push(toneSamples(2_000, 0.5, offset));
      offset += 96_000;
      h.tick(100);
    }
    expect(h.buffer.stats.trims).toBe(1);
    expect(h.buffer.depthMs).toBeLessThan(2_700);
    expect(h.buffer.stats.underruns).toBe(0);
    // No click: no sample-to-sample jump larger than a 1 kHz sine at 0.5 can make (2*pi*1000/48000*0.5 ~ 0.065).
    let maxStep = 0;
    for (let i = 1; i < h.played.length; i++) maxStep = Math.max(maxStep, Math.abs(h.played[i]! - h.played[i - 1]!));
    expect(maxStep).toBeLessThan(0.2);
  });

  it("drains everything on endInput, fading the end out, then finishes", () => {
    const h = harness();
    h.buffer.push(toneSamples(1_010, 0.5)); // not a whole number of frames
    h.tick(30);
    h.buffer.endInput();
    let ticks = 0;
    while (!h.buffer.finished && ticks < 200) {
      h.tick();
      ticks += 1;
    }
    expect(h.buffer.finished).toBe(true);
    expect(h.buffer.stats.samplesOut).toBe(Math.round(1_010 * 48));
    expect(Math.abs(h.played[h.played.length - 1]!)).toBeLessThan(0.01);
    expect(h.tick()).toBe(0);
  });

  it("plays at once when input ends during a hold", () => {
    const h = harness();
    h.buffer.push(toneSamples(100, 0.5));
    h.buffer.endInput();
    expect(h.tick()).toBe(1);
  });

  it("aborts within one frame (faded) and finishes", () => {
    const h = harness();
    h.buffer.push(toneSamples(2_000, 0.5));
    h.tick(31);
    h.buffer.abort();
    expect(h.tick()).toBe(1);
    expect(Math.abs(h.played[h.played.length - 1]!)).toBeLessThan(0.01);
    expect(h.buffer.finished).toBe(true);
    expect(h.tick()).toBe(0);
  });

  it("splices a new line onto the unread tail without a gap or a click", () => {
    const h = harness();
    h.buffer.push(toneSamples(1_000, 0.5));
    h.tick(31);
    h.buffer.markSplice();
    h.buffer.push(toneSamples(1_000, 0.5, 12_345)); // a different phase: a hard cut would click
    expect(h.buffer.stats.splices).toBe(1);
    const start = h.played.length;
    h.tick(110);
    expect(h.buffer.stats.underruns).toBe(1); // only at the very end of the audio
    let maxStep = 0;
    for (let i = start + 1; i < h.played.length; i++) maxStep = Math.max(maxStep, Math.abs(h.played[i]! - h.played[i - 1]!));
    expect(maxStep).toBeLessThan(0.1);
    expect(h.played.length - start).toBeGreaterThanOrEqual(Math.floor((1_980 * 48) / FRAME) * FRAME - 2 * FRAME);
  });

  it("holdRemainingMs counts down while holding and is 0 otherwise", () => {
    const h = harness();
    expect(h.buffer.holdRemainingMs).toBe(0);
    h.buffer.push(toneSamples(250, 0.5));
    expect(h.buffer.holdRemainingMs).toBe(600);
    h.tick(10);
    expect(h.buffer.holdRemainingMs).toBe(400);
    h.tick(20);
    expect(h.buffer.state).toBe("playing");
    expect(h.buffer.holdRemainingMs).toBe(0);
  });

  it("drops the oldest audio when the ring overflows", () => {
    const h = harness({ capacityMs: 1_000 });
    h.buffer.push(toneSamples(1_500, 0.5));
    expect(h.buffer.depthMs).toBe(1_000);
    expect(h.buffer.stats.overflowMs).toBe(500);
  });

  it("stays within one trim or underrun over 30 minutes with +-100 ppm clock drift and arrival jitter", () => {
    for (const [ppm, chunkPeriodMs] of [[100, 2_000], [-100, 2_000], [100, 250], [-100, 250]] as const) {
      const h = harness();
      const rand = seededRandom(ppm > 0 ? 1 : 2);
      // Chunks of `chunkPeriodMs` on the sender's clock, which runs `ppm` fast or slow against the mixer's.
      const chunkSamples = Math.round(chunkPeriodMs * 48 * (1 + ppm * 1e-6));
      let nextArrival = 0;
      let sent = 0;
      const chunk = new Float32Array(chunkSamples).fill(0.1);
      for (let tick = 0; tick < 90_000; tick++) {
        // Arrivals jitter by up to +-250 ms around the sender's schedule.
        while (h.now >= nextArrival) {
          h.buffer.push(chunk);
          sent += 1;
          nextArrival = Math.max(nextArrival, sent * chunkPeriodMs + (rand() - 0.5) * 500);
        }
        h.tick();
      }
      const s = h.buffer.stats;
      expect(s.trims + s.underruns).toBeLessThanOrEqual(1);
      expect(s.overflowMs).toBe(0);
    }
    // 4 x 90 000 simulated ticks: a few seconds on a busy machine or under coverage, more than the 5 s default.
  }, 30_000);
});
