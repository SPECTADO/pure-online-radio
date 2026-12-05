import { describe, expect, it } from "vitest";
import { MicDuck, dbToGain, gainToDb } from "./duck.js";

const FRAME = 20;

/** Advances `frames` frames with the same inputs; returns the dB after each. */
function run(duck: MicDuck, frames: number, delivering: boolean, mounted = true): number[] {
  const out: number[] = [];
  for (let i = 0; i < frames; i++) out.push(duck.advance(delivering, mounted, FRAME));
  return out;
}

describe("MicDuck", () => {
  const depthDb = gainToDb(0.3); // -10.46 dB

  it("does not duck while a mic is mounted but not delivering (session connecting / buffering)", () => {
    const duck = new MicDuck(0.3);
    const db = run(duck, 100, false, true); // 2 s
    expect(db.every((v) => v === 0)).toBe(true);
    expect(duck.engaged).toBe(false);
  });

  it("ducks once audio is delivered, reaching the music volume in ~300 ms along a linear dB ramp", () => {
    const duck = new MicDuck(0.3);
    const db = run(duck, 20, true);
    // 300 ms = 15 frames; each frame moves depth/15 dB.
    expect(db[0]).toBeCloseTo(depthDb / 15, 9);
    expect(db[6]).toBeCloseTo((depthDb * 7) / 15, 9);
    expect(db[13]).toBeGreaterThan(depthDb);
    expect(db[14]).toBeCloseTo(depthDb, 9);
    expect(db[19]).toBeCloseTo(depthDb, 9);
    expect(dbToGain(db[19]!)).toBeCloseTo(0.3, 9);
  });

  it("holds the duck through a gap of up to 2 s without audio, then releases over ~1 s", () => {
    const duck = new MicDuck(0.3);
    run(duck, 20, true);
    const gap = run(duck, 99, false); // 1.98 s: still holding
    expect(gap.every((v) => Math.abs(v - depthDb) < 1e-9)).toBe(true);
    expect(duck.engaged).toBe(true);
    const release = run(duck, 60, false); // hold expires on the first of these, then a 1 s ramp (50 frames)
    expect(duck.engaged).toBe(false);
    expect(release[0]).toBeCloseTo(depthDb - depthDb / 50, 9);
    expect(release[48]).toBeLessThan(0);
    expect(release[49]).toBeCloseTo(0, 9);
    expect(release[59]).toBe(0);
  });

  it("re-ducks as soon as audio resumes during a release", () => {
    const duck = new MicDuck(0.3);
    run(duck, 20, true);
    run(duck, 100, false);
    const partial = run(duck, 10, false).at(-1)!;
    expect(partial).toBeGreaterThan(depthDb);
    const resumed = duck.advance(true, true, FRAME);
    expect(resumed).toBeLessThan(partial);
  });

  it("releases immediately (no hold) once no mic source is mounted any more", () => {
    const duck = new MicDuck(0.3);
    run(duck, 20, true);
    const db = run(duck, 51, false, false);
    expect(db[0]).toBeGreaterThan(depthDb);
    expect(db[49]).toBeCloseTo(0, 9);
    expect(db[50]).toBe(0);
  });

  it("follows a music-volume change while ducked, ramped", () => {
    const duck = new MicDuck(0.3);
    run(duck, 20, true);
    duck.setMusicVolume(0.6);
    const db = run(duck, 100, true);
    expect(db[0]).toBeGreaterThan(depthDb);
    expect(db.at(-1)).toBeCloseTo(gainToDb(0.6), 9);
  });

  it.each([
    { from: 0, to: 0.6 },
    { from: 0.6, to: 1 },
    { from: 1, to: 0 },
    { from: 0.3, to: 0.05 },
  ])(
    "a music-volume change while ducked ($from -> $to) completes within the attack/release time (regression)",
    ({ from, to }) => {
      // e2e: 0 % -> 60 % used to rise at 4.4 dB/s (the new depth) and took ~13 s; 60 % -> 100 % took ~4 s at 1 dB/s.
      const duck = new MicDuck(from);
      run(duck, 50, true);
      duck.setMusicVolume(to);
      const limitMs = to > from ? 1_000 : 300;
      const db = run(duck, limitMs / FRAME + 1, true);
      expect(db.at(-1)).toBeCloseTo(gainToDb(to), 9);
    },
  );

  it("keeps the normal duck rate for partial ramps (release starting mid-attack)", () => {
    const duck = new MicDuck(0.3);
    run(duck, 7, true); // part of the way down
    const mid = duck.gainDb;
    expect(mid).toBeLessThan(0);
    expect(mid).toBeGreaterThan(depthDb);
    const released = run(duck, 200, false, false);
    const framesToZero = released.findIndex((v) => v === 0) + 1;
    // rate = full depth per 1 s, so the remaining distance takes proportionally less
    expect(framesToZero * FRAME).toBeLessThanOrEqual(Math.ceil((-mid / -depthDb) * 1_000) + FRAME);
  });

  it("treats music volume 0 as silence (-60 dB floor, gain exactly 0)", () => {
    const duck = new MicDuck(0);
    const db = run(duck, 40, true);
    expect(db.at(-1)).toBe(-60);
    expect(dbToGain(db.at(-1)!)).toBe(0);
  });
});
