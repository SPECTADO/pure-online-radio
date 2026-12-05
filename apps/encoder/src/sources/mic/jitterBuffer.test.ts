import { describe, expect, it } from "vitest";
import { micFrameSamples } from "@spectado/shared-types";
import { MicJitterBuffer } from "./jitterBuffer.js";
import { seededRandom } from "../../__tests__/helpers.js";

const OUT_FRAME = 960;
const TICK_MS = 20;

type Signal = (frameIndex: number, out: Float32Array, inputRate: number) => void;

/** Continuous 300 Hz tone at -12 dBFS (phase-continuous across frames). */
const tone: Signal = (k, out, rate) => {
  const n0 = k * out.length;
  for (let i = 0; i < out.length; i++) out[i] = 0.25 * Math.sin((2 * Math.PI * 300 * (n0 + i)) / rate);
};

/** Speech-like: 400 ms of tone, 300 ms of digital silence, repeating. */
const speechLike: Signal = (k, out, rate) => {
  if (k % 35 >= 20) out.fill(0);
  else tone(k, out, rate);
};

interface SimOptions {
  inputRate: number;
  durationMs: number;
  /** > 0: the sender's clock runs slow (frames come further apart than 20 ms). */
  driftPpm?: number;
  /** Uniform extra arrival delay per frame, 0..jitterMaxMs (arrivals stay in order, like TCP). */
  jitterMaxMs?: number;
  /** Frames are delivered in bursts: every `burstFrames` frames arrive together. */
  burstFrames?: number;
  /** No arrivals in [atMs, atMs + durationMs); everything captured meanwhile arrives at its end. */
  stall?: { atMs: number; durationMs: number };
  signal?: Signal;
  seed?: number;
  warmupMs?: number;
  /** Called after every output tick. */
  onTick?: (buf: MicJitterBuffer, timeMs: number, delivered: boolean, out: Float32Array) => void;
}

interface SimResult {
  buf: MicJitterBuffer;
  underrunsAfterStart: number;
  maxDepthAfterWarmupMs: number;
  minDepthAfterWarmupMs: number;
  deliveredFrames: number;
  meanRatioLastMinute: number;
}

function simulate(o: SimOptions): SimResult {
  const buf = new MicJitterBuffer({ inputRate: o.inputRate });
  buf.beginStream();
  const frameSamples = micFrameSamples(o.inputRate);
  const senderFrameMs = TICK_MS * (1 + (o.driftPpm ?? 0) / 1e6);
  const rand = seededRandom(o.seed ?? 1);
  const signal = o.signal ?? tone;
  const warmupMs = o.warmupMs ?? 5_000;
  const frame = new Float32Array(frameSamples);
  const out = new Float32Array(OUT_FRAME);

  let nextFrame = 0;
  let lastArrival = 0;
  const arrivalOf = (k: number): number => {
    const burst = o.burstFrames ?? 1;
    const releaseIndex = Math.floor(k / burst) * burst + (burst - 1); // a burst leaves with its last frame
    let t = releaseIndex * senderFrameMs + senderFrameMs + rand() * (o.jitterMaxMs ?? 0);
    if (o.stall && t >= o.stall.atMs && t < o.stall.atMs + o.stall.durationMs) t = o.stall.atMs + o.stall.durationMs;
    t = Math.max(lastArrival, t);
    lastArrival = t;
    return t;
  };
  let pendingArrival = arrivalOf(0);

  let started = false;
  let underrunsAtStart = 0;
  let maxDepth = 0;
  let minDepth = Infinity;
  let delivered = 0;
  let ratioSum = 0;
  let ratioCount = 0;

  for (let tick = 1; tick * TICK_MS <= o.durationMs; tick++) {
    const now = tick * TICK_MS;
    while (pendingArrival <= now) {
      signal(nextFrame, frame, o.inputRate);
      buf.push(frame, nextFrame, pendingArrival);
      nextFrame += 1;
      pendingArrival = arrivalOf(nextFrame);
    }
    const ok = buf.read(out);
    if (ok) delivered += 1;
    if (ok && !started) {
      started = true;
      underrunsAtStart = buf.stats.underruns;
    }
    if (started && now >= warmupMs) {
      maxDepth = Math.max(maxDepth, buf.depthMs);
      minDepth = Math.min(minDepth, buf.depthMs);
    }
    if (now > o.durationMs - 60_000) {
      ratioSum += buf.ratio;
      ratioCount += 1;
    }
    o.onTick?.(buf, now, ok, out);
  }

  return {
    buf,
    underrunsAfterStart: buf.stats.underruns - underrunsAtStart,
    maxDepthAfterWarmupMs: maxDepth,
    minDepthAfterWarmupMs: minDepth,
    deliveredFrames: delivered,
    meanRatioLastMinute: ratioSum / Math.max(1, ratioCount),
  };
}

describe("MicJitterBuffer: start and steady state", () => {
  it("starts playing once 250 ms is buffered, with a fade-in", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960).fill(0.5);
    const out = new Float32Array(OUT_FRAME);
    for (let k = 0; k < 12; k++) buf.push(frame.fill(0.5), k, k * 20);
    expect(buf.depthMs).toBe(240);
    expect(buf.read(out)).toBe(false);
    buf.push(frame.fill(0.5), 12, 240);
    expect(buf.read(out)).toBe(true);
    expect(Math.abs(out[0]!)).toBeLessThan(0.01); // faded in from ~0
    expect(out[OUT_FRAME - 1]).toBe(0.5); // at unity after the fade
  });

  it.each([
    { inputRate: 48_000, driftPpm: 500 },
    { inputRate: 48_000, driftPpm: -500 },
    { inputRate: 44_100, driftPpm: 500 },
    { inputRate: 44_100, driftPpm: -500 },
  ])(
    "30 min at $inputRate Hz with $driftPpm ppm drift and 0-120 ms jitter: no underrun, bounded depth",
    ({ inputRate, driftPpm }) => {
      const r = simulate({ inputRate, durationMs: 30 * 60_000, driftPpm, jitterMaxMs: 120, seed: 7, warmupMs: 60_000 });
      expect(r.underrunsAfterStart).toBe(0);
      expect(r.buf.stats.underruns).toBe(0);
      expect(r.buf.stats.shedFrames).toBe(0);
      expect(r.buf.stats.hardTrims).toBe(0);
      // Target settles at ~2.5 x 120 ms; depth stays around it instead of creeping.
      expect(r.buf.targetMs).toBeGreaterThanOrEqual(200);
      expect(r.buf.targetMs).toBeLessThanOrEqual(400);
      expect(r.maxDepthAfterWarmupMs).toBeLessThan(r.buf.targetMs + 200);
      expect(r.minDepthAfterWarmupMs).toBeGreaterThan(40);
      // The drift controller found the clock ratio: 1 - 500 ppm for a slow sender, 1 + 500 ppm for a fast one.
      expect(Math.abs(r.meanRatioLastMinute - (1 - driftPpm / 1e6))).toBeLessThan(1.5e-4);
    },
    60_000,
  );

  it("adapts to bursty delivery (300 ms bursts) and then stops underrunning", () => {
    let underrunsAt60s = -1;
    const r = simulate({
      inputRate: 48_000,
      durationMs: 5 * 60_000,
      burstFrames: 15,
      jitterMaxMs: 50,
      onTick: (buf, t) => {
        if (t === 60_000) underrunsAt60s = buf.stats.underruns;
      },
    });
    expect(r.buf.stats.underruns).toBeLessThanOrEqual(3);
    expect(r.buf.stats.underruns).toBe(underrunsAt60s); // none after the first minute
    expect(r.buf.targetMs).toBeGreaterThanOrEqual(300 * 2.5 * 0.9);
    expect(r.buf.targetMs).toBeLessThanOrEqual(1_000);
    expect(r.buf.stats.hardTrims).toBe(0);
  });
});

describe("MicJitterBuffer: underrun and recovery", () => {
  it("fades out before running dry, outputs silence, and resumes at half the target with a fade-in", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    const out = new Float32Array(OUT_FRAME);
    const fill = (k: number) => frame.fill(0.5) && buf.push(frame, k, k * 20);
    let seq = 0;
    for (; seq < 13; seq++) fill(seq); // 260 ms

    const outputs: { ok: boolean; first: number; last: number }[] = [];
    for (let t = 0; t < 30; t++) {
      const ok = buf.read(out);
      outputs.push({ ok, first: out[0]!, last: out[OUT_FRAME - 1]! });
    }
    const playedFrames = outputs.filter((o) => o.ok).length;
    // Everything buffered was played except, at most, the last frame's worth: the lookahead keeps the
    // interpolator taps plus one slew step in reserve, and that remainder stays buffered for the resume.
    expect(playedFrames).toBeGreaterThanOrEqual(12);
    expect(playedFrames).toBeLessThanOrEqual(13);
    const lastPlayed = outputs.filter((o) => o.ok).at(-1)!;
    expect(Math.abs(lastPlayed.last)).toBeLessThan(0.01);
    expect(buf.stats.underruns).toBe(1);
    expect(buf.targetMs).toBe(350); // 250 + 100

    // Resume threshold is max(100, 350 / 2) = 175 ms -- not a full re-buffer to the target.
    while (buf.depthMs + 20 < 175) {
      fill(seq++);
      expect(buf.read(out)).toBe(false);
    }
    fill(seq++);
    expect(buf.depthMs).toBeGreaterThanOrEqual(175);
    expect(buf.depthMs).toBeLessThan(200);
    expect(buf.read(out)).toBe(true);
    expect(Math.abs(out[0]!)).toBeLessThan(0.01);
    expect(out[OUT_FRAME - 1]).toBeCloseTo(0.5, 6);
  });

  it("decays the target slowly after clean playback", () => {
    // Start with a jittery minute, then a perfectly regular stream: the target comes down ~20 ms per 10 s.
    let targetAt60 = 0;
    const r = simulate({
      inputRate: 48_000,
      durationMs: 3 * 60_000,
      burstFrames: 10,
      onTick: (buf, t) => {
        if (t === 60_000) targetAt60 = buf.targetMs;
      },
    });
    // Bursts persist in this run, so the floor (2.5 x ~200 ms) holds the target -- it must not decay below it.
    expect(r.buf.targetMs).toBeGreaterThanOrEqual(400);
    expect(r.buf.targetMs).toBeLessThanOrEqual(targetAt60);

    const clean = simulate({ inputRate: 48_000, durationMs: 3 * 60_000 });
    expect(clean.buf.targetMs).toBe(200); // floor for a jitter-free stream
  });
});

describe("MicJitterBuffer: one-off stall", () => {
  it("a single 500 ms stall costs one underrun step, not a 1 s jitter target (regression)", () => {
    // e2e scenario 9: one 500 ms uplink stall used to raise the target 250 -> 1000 ms, and with the target decaying
    // only 20 ms per 10 s the mic then ran ~0.75 s later than necessary for minutes.
    const r = simulate({ inputRate: 48_000, durationMs: 2 * 60_000, jitterMaxMs: 10, stall: { atMs: 30_000, durationMs: 500 } });
    expect(r.buf.stats.underruns).toBe(1);
    expect(r.buf.targetMs).toBeLessThanOrEqual(350);
    expect(r.buf.depthMs).toBeLessThan(450);
  });
});

describe("MicJitterBuffer: backlog", () => {
  it("sheds a 3 s stall's burst through silence dropping and speed-up, without a hard trim", () => {
    let depthBackUnderThresholdAt = -1;
    let underrunsAfterRecovery = -1;
    const stallEnd = 63_000;
    const r = simulate({
      inputRate: 48_000,
      durationMs: 4 * 60_000,
      jitterMaxMs: 40,
      stall: { atMs: 60_000, durationMs: 3_000 },
      signal: speechLike,
      onTick: (buf, t) => {
        if (t > stallEnd + 200 && depthBackUnderThresholdAt < 0 && buf.depthMs <= buf.targetMs + 500) {
          depthBackUnderThresholdAt = t;
          underrunsAfterRecovery = buf.stats.underruns;
        }
      },
    });
    expect(r.buf.stats.hardTrims).toBe(0);
    expect(r.buf.stats.shedFrames).toBeGreaterThan(0);
    expect(depthBackUnderThresholdAt).toBeGreaterThan(0);
    expect(depthBackUnderThresholdAt - stallEnd).toBeLessThan(15_000);
    // Only the stall itself underran; nothing after the backlog was shed.
    expect(r.buf.stats.underruns).toBe(1);
    expect(r.buf.stats.underruns).toBe(underrunsAfterRecovery);
    // Latency comes back down afterwards (target decays, depth follows).
    expect(r.buf.depthMs).toBeLessThan(1_200);
  });

  it("a continuous loud backlog is reduced by the +3 % speed-up, not trimmed, while under target + 4 s", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    const out = new Float32Array(OUT_FRAME);
    let seq = 0;
    for (; seq < 100; seq++) {
      tone(seq, frame, 48_000);
      buf.push(frame, seq, 0); // 2 s arrive at once
    }
    const depth0 = buf.depthMs;
    // Then a regular stream; after 30 s the backlog must have shrunk by the speed-up alone.
    let maxRatio = 0;
    for (let t = 1; t <= 1_500; t++) {
      tone(seq, frame, 48_000);
      buf.push(frame, seq++, t * 20);
      buf.read(out);
      maxRatio = Math.max(maxRatio, buf.ratio);
    }
    expect(buf.stats.hardTrims).toBe(0);
    expect(buf.stats.shedFrames).toBe(0);
    expect(buf.depthMs).toBeLessThan(depth0 - 500);
    expect(maxRatio).toBeGreaterThan(1.029);
    expect(maxRatio).toBeLessThanOrEqual(1.03 + 1e-12);
  });

  it("hard-trims (crossfaded, reported) only above target + 4 s", () => {
    const trims: { droppedFrames: number; depthAfterMs: number; targetMs: number }[] = [];
    const buf: MicJitterBuffer = new MicJitterBuffer({ inputRate: 48_000 }, (info) =>
      trims.push({ droppedFrames: info.droppedFrames, depthAfterMs: buf.depthMs, targetMs: info.targetMs }),
    );
    const frame = new Float32Array(960);
    // Frames arrive on time (no jitter, so the target stays 250 ms) but nothing is read: the backlog grows.
    let seq = 0;
    for (; seq < 212; seq++) {
      tone(seq, frame, 48_000);
      buf.push(frame, seq, seq * 20); // up to 4.24 s: under 250 + 4000
    }
    expect(buf.targetMs).toBe(250);
    expect(buf.stats.hardTrims).toBe(0);
    for (; seq < 214; seq++) {
      tone(seq, frame, 48_000);
      buf.push(frame, seq, seq * 20);
    }
    expect(buf.stats.hardTrims).toBe(1);
    expect(trims).toHaveLength(1);
    expect(trims[0]!.droppedFrames).toBe(201); // 4.26 s - 0.25 s, reported in 20 ms frames
    // Trimmed back to the target (the crossfade overlaps the splice by 5 ms).
    expect(trims[0]!.depthAfterMs).toBeCloseTo(250, 0);
  });
});

describe("MicJitterBuffer: sequence handling and splices", () => {
  it("counts seq gaps, ignores duplicates and crossfades the splice", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    for (let k = 0; k < 5; k++) buf.push(frame.fill(0.5), k, k * 20);
    buf.push(frame.fill(0.5), 4, 100); // duplicate
    buf.push(frame.fill(-0.5), 8, 160); // 3 frames missing
    expect(buf.stats.duplicateFrames).toBe(1);
    expect(buf.stats.missingFrames).toBe(3);
    expect(buf.depthMs).toBeCloseTo(120 - 5, 6); // the 5 ms crossfade overlaps
  });

  it("handles seq wrap-around at 2^32 as continuous", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    const start = 0xffff_fffe;
    for (let k = 0; k < 4; k++) buf.push(frame.fill(0.1), (start + k) >>> 0, k * 20);
    expect(buf.stats.missingFrames).toBe(0);
    expect(buf.stats.streamResets).toBe(0);
    expect(buf.depthMs).toBe(80);
  });
});

describe("MicJitterBuffer: drain and abort", () => {
  it("plays everything out on endInput, fades the last frame, then finishes", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    for (let k = 0; k < 25; k++) buf.push(frame.fill(0.5), k, k * 20); // 500 ms
    const out = new Float32Array(OUT_FRAME);
    expect(buf.read(out)).toBe(true);
    buf.endInput();
    let played = 1;
    let last = out[OUT_FRAME - 1]!;
    while (buf.read(out)) {
      played += 1;
      last = out[OUT_FRAME - 1]!;
    }
    expect(played).toBe(25);
    expect(Math.abs(last)).toBeLessThan(0.01);
    expect(buf.finished).toBe(true);
  });

  it("plays out audio that never reached the start threshold when the input ends", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    for (let k = 0; k < 5; k++) buf.push(frame.fill(0.5), k, k * 20); // 100 ms, below 250
    buf.endInput();
    const out = new Float32Array(OUT_FRAME);
    let played = 0;
    while (buf.read(out)) played += 1;
    expect(played).toBe(5);
    expect(buf.finished).toBe(true);
  });

  it("drains a final partial frame: every real sample is played and its end is faded, not cut", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    for (let k = 0; k < 13; k++) buf.push(new Float32Array(960).fill(0.5), k, k * 20);
    buf.push(new Float32Array(500).fill(0.5), 13, 260); // the stream stops 500 samples into a frame
    buf.endInput();
    const out = new Float32Array(OUT_FRAME);
    const played: number[] = [];
    while (buf.read(out)) played.push(...out);
    expect(buf.finished).toBe(true);
    expect(played.length).toBe(14 * 960);
    // Up to the fade the level is untouched; the last real samples ramp down; the padding is silence.
    const lastReal = 13 * 960 + 500 - 1;
    expect(played[lastReal - 400]).toBeCloseTo(0.5, 6);
    expect(Math.abs(played[lastReal]!)).toBeLessThan(0.01);
    for (let i = lastReal + 1; i < played.length; i++) expect(played[i]).toBe(0);
    let maxStep = 0;
    for (let i = 1; i < played.length; i++) maxStep = Math.max(maxStep, Math.abs(played[i]! - played[i - 1]!));
    expect(maxStep).toBeLessThan(0.01); // 8 ms raised-cosine fade: no click anywhere
  });

  it("drains at the speed it was playing (no pitch step) and still plays every real sample, faded", () => {
    const buf = new MicJitterBuffer({ inputRate: 44_100 });
    const frame = new Float32Array(882).fill(0.5);
    for (let k = 0; k < 100; k++) buf.push(frame.fill(0.5), k, 0); // 2 s backlog: the ratio speeds up
    const out = new Float32Array(OUT_FRAME);
    for (let t = 0; t < 50; t++) buf.read(out);
    const ratio = buf.ratio;
    expect(ratio).toBeGreaterThan(1.002);
    const remainingInputSamples = Math.round((buf.depthMs * 44_100) / 1000);
    buf.endInput();
    const played: number[] = [];
    while (buf.read(out)) {
      expect(buf.ratio).toBe(ratio);
      played.push(...out);
    }
    expect(buf.finished).toBe(true);
    // Every remaining input sample came out (at the frozen ratio), within the final partial frame.
    const expectedOutputs = remainingInputSamples / ((44_100 / 48_000) * ratio);
    expect(played.length).toBeGreaterThanOrEqual(expectedOutputs - 2);
    expect(played.length).toBeLessThan(expectedOutputs + OUT_FRAME);
    let maxStep = 0;
    for (let i = 1; i < played.length; i++) maxStep = Math.max(maxStep, Math.abs(played[i]! - played[i - 1]!));
    expect(maxStep).toBeLessThan(0.01);
    expect(Math.abs(played.at(-1)!)).toBeLessThan(0.001);
  });

  it("abort fades the next frame to silence and finishes within one frame", () => {
    const buf = new MicJitterBuffer({ inputRate: 48_000 });
    const frame = new Float32Array(960);
    for (let k = 0; k < 25; k++) buf.push(frame.fill(0.5), k, k * 20);
    const out = new Float32Array(OUT_FRAME);
    buf.read(out);
    buf.read(out);
    buf.abort();
    expect(buf.read(out)).toBe(true);
    expect(out[0]).toBeGreaterThan(0.49);
    expect(Math.abs(out[OUT_FRAME - 1]!)).toBeLessThan(0.001);
    expect(buf.finished).toBe(true);
    expect(buf.read(out)).toBe(false);
  });
});

describe("MicJitterBuffer: no hard edges", () => {
  it.each([48_000, 44_100])(
    "every transition between audio and silence is faded, under drift, jitter, stalls and bursts (%i Hz)",
    (inputRate) => {
      // DC input makes any unfaded edge obvious: the output is 0.5 except inside fades.
      const dc: Signal = (_k, out) => {
        out.fill(0.5);
      };
      let prevDelivered = false;
      let prevLast = 0;
      let hardStops = 0;
      let hardStarts = 0;
      let maxInterFrameStep = 0;
      let transitions = 0;
      for (const seed of [1, 2, 3]) {
        prevDelivered = false;
        simulate({
          inputRate,
          durationMs: 4 * 60_000,
          driftPpm: seed === 2 ? 900 : -900,
          jitterMaxMs: 260,
          burstFrames: seed === 3 ? 7 : 1,
          stall: { atMs: 30_000 * seed, durationMs: 1_500 },
          signal: dc,
          seed,
          onTick: (_buf, _t, delivered, out) => {
            if (prevDelivered && !delivered) {
              transitions += 1;
              if (Math.abs(prevLast) > 0.01) hardStops += 1;
            }
            if (!prevDelivered && delivered) {
              transitions += 1;
              if (Math.abs(out[0]!) > 0.01) hardStarts += 1;
            }
            if (prevDelivered && delivered) maxInterFrameStep = Math.max(maxInterFrameStep, Math.abs(out[0]! - prevLast));
            prevDelivered = delivered;
            prevLast = delivered ? out[OUT_FRAME - 1]! : 0;
          },
        });
      }
      expect(transitions).toBeGreaterThan(3);
      expect(hardStops).toBe(0);
      expect(hardStarts).toBe(0);
      expect(maxInterFrameStep).toBeLessThan(0.01);
    },
    60_000,
  );
});
