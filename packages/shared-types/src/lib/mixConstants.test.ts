import { describe, expect, it } from "vitest";
import {
  MIC_DUCK,
  dbToLinear,
  equalPowerFadeInGain,
  equalPowerFadeOutGain,
  jingleDuckGain,
  jingleGainAt,
} from "./mixConstants.js";

describe("MIC_DUCK", () => {
  it("matches the encoder's default duck timings", () => {
    expect(MIC_DUCK).toEqual({ attackMs: 300, releaseMs: 1000, holdMs: 2000 });
  });
});

describe("equal-power crossfade", () => {
  it("runs sin in and cos out, constant power throughout", () => {
    expect(equalPowerFadeInGain(0, 1000)).toBe(0);
    expect(equalPowerFadeInGain(1000, 1000)).toBe(1);
    expect(equalPowerFadeOutGain(0, 1000)).toBe(1);
    expect(equalPowerFadeOutGain(1000, 1000)).toBeCloseTo(0, 12);
    for (const t of [0, 100, 250, 500, 900, 1000]) {
      expect(equalPowerFadeInGain(t, 1000) ** 2 + equalPowerFadeOutGain(t, 1000) ** 2).toBeCloseTo(1, 12);
    }
    expect(equalPowerFadeInGain(500, 1000)).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it("clamps outside the fade and treats 0 duration as a hard cut", () => {
    expect(equalPowerFadeInGain(-50, 1000)).toBe(0);
    expect(equalPowerFadeInGain(5000, 1000)).toBe(1);
    expect(equalPowerFadeInGain(0, 0)).toBe(1);
    expect(equalPowerFadeOutGain(0, 0)).toBe(0);
  });
});

describe("jingle envelope", () => {
  it("ramps in linearly, holds, ramps out before the end", () => {
    expect(jingleGainAt(0, 4000, 300, 800)).toBe(0);
    expect(jingleGainAt(150, 4000, 300, 800)).toBeCloseTo(0.5, 12);
    expect(jingleGainAt(300, 4000, 300, 800)).toBe(1);
    expect(jingleGainAt(3200, 4000, 300, 800)).toBe(1);
    expect(jingleGainAt(3600, 4000, 300, 800)).toBeCloseTo(0.5, 12);
    expect(jingleGainAt(4000, 4000, 300, 800)).toBe(0);
    expect(jingleGainAt(5000, 4000, 300, 800)).toBe(0);
  });

  it("handles zero-length fades", () => {
    expect(jingleGainAt(0, 4000, 0, 0)).toBe(1);
    expect(jingleGainAt(3999, 4000, 0, 0)).toBe(1);
    expect(jingleGainAt(4001, 4000, 0, 0)).toBe(0);
  });

  it("ducks the music to duckDb at full jingle gain and not at all at zero", () => {
    expect(jingleDuckGain(-14, 0)).toBe(1);
    expect(jingleDuckGain(-14, 1)).toBeCloseTo(dbToLinear(-14), 12);
    expect(jingleDuckGain(-14, 0.5)).toBeCloseTo(1 - (1 - dbToLinear(-14)) * 0.5, 12);
    expect(dbToLinear(-20)).toBeCloseTo(0.1, 12);
  });
});
