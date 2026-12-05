import { describe, expect, it } from "vitest";
import { ArrivalJitterEstimator } from "./arrivalJitter.js";

/** Feeds `seconds` of 20 ms frames; `arrival(k)` gives frame k's arrival time. Returns the estimator. */
function feed(seconds: number, arrival: (k: number) => number): ArrivalJitterEstimator {
  const est = new ArrivalJitterEstimator(20);
  const frames = (seconds * 1000) / 20;
  for (let k = 0; k < frames; k++) est.add(arrival(k), k);
  return est;
}

describe("ArrivalJitterEstimator", () => {
  it("reads 0 for a perfectly regular stream", () => {
    expect(feed(30, (k) => 1_000 + k * 20).jitterMs).toBe(0);
  });

  it("measures jitter that recurs across the window (300 ms bursts)", () => {
    // every 15 frames arrive together with the last one of the group
    const est = feed(30, (k) => 1_000 + (Math.floor(k / 15) * 15 + 14) * 20);
    expect(est.jitterMs).toBeGreaterThanOrEqual(270);
    expect(est.jitterMs).toBeLessThanOrEqual(300);
  });

  it("ignores a one-off stall (regression: a single 500 ms stall used to read as 400 ms of jitter)", () => {
    // regular arrivals with one 500 ms stall at 20 s; the frames captured meanwhile arrive together at its end
    const stallAt = 21_000;
    const est = new ArrivalJitterEstimator(20);
    const readings: number[] = [];
    for (let k = 0; k < 1_500; k++) {
      let t = 1_000 + k * 20;
      if (t >= stallAt && t < stallAt + 500) t = stallAt + 500;
      est.add(t, k);
      readings.push(est.jitterMs);
    }
    expect(Math.max(...readings)).toBeLessThanOrEqual(20);
  });

  it("still sees stalls that keep happening (one every 2 s)", () => {
    const est = feed(30, (k) => {
      const t = 1_000 + k * 20;
      const phase = t % 2_000;
      return phase < 300 ? t - phase + 300 : t; // the first 300 ms of every 2 s arrive late, together
    });
    expect(est.jitterMs).toBeGreaterThanOrEqual(250);
  });

  it("reads 0 until three seconds of arrivals are known (a start-up burst does not count)", () => {
    const est = new ArrivalJitterEstimator(20);
    for (let k = 0; k < 10; k++) est.add(1_000, k); // 200 ms that queued up before the socket was ready
    for (let k = 10; k < 100; k++) est.add(1_000 + (k - 9) * 20, k);
    expect(est.jitterMs).toBe(0);
  });
});
