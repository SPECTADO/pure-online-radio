import { describe, expect, it } from "vitest";
import { CLOCK_SYNC_MAX_RTT_MS, measureOffset, offsetFromSample, pickBest } from "./clockSync";

describe("offsetFromSample", () => {
  it("assumes the server answered halfway through the round trip", () => {
    // Sent at 1000, received at 1100, server said 5050 -> server is 4000 ms ahead.
    expect(offsetFromSample(1000, 1100, 5050)).toEqual({ offsetMs: 4000, rttMs: 100 });
  });

  it("handles a server clock behind the local one", () => {
    expect(offsetFromSample(10_000, 10_020, 7_010)).toEqual({ offsetMs: -3000, rttMs: 20 });
  });

  it("never reports a negative RTT", () => {
    expect(offsetFromSample(1000, 990, 1000).rttMs).toBe(0);
  });
});

describe("pickBest", () => {
  it("chooses the lowest-RTT sample", () => {
    const best = pickBest([
      { offsetMs: 10, rttMs: 120 },
      { offsetMs: 12, rttMs: 30 },
      { offsetMs: 9, rttMs: 80 },
    ]);
    expect(best).toEqual({ offsetMs: 12, rttMs: 30 });
  });

  it("rejects samples over the RTT limit", () => {
    expect(pickBest([{ offsetMs: 1, rttMs: CLOCK_SYNC_MAX_RTT_MS + 1 }])).toBeNull();
    expect(pickBest([{ offsetMs: 1, rttMs: CLOCK_SYNC_MAX_RTT_MS }])).toEqual({
      offsetMs: 1,
      rttMs: CLOCK_SYNC_MAX_RTT_MS,
    });
  });

  it("returns null for no samples and ignores non-finite offsets", () => {
    expect(pickBest([])).toBeNull();
    expect(pickBest([{ offsetMs: Number.NaN, rttMs: 5 }])).toBeNull();
  });
});

describe("measureOffset", () => {
  it("returns the best sample with its payload and the latest payload", async () => {
    const responses = [
      { t0: 0, t1: 200, serverMs: 1100, extra: "a" },
      { t0: 300, t1: 320, serverMs: 1310, extra: "b" },
      { t0: 400, t1: 500, serverMs: 1450, extra: "c" },
    ];
    let i = 0;
    const result = await measureOffset(async () => responses[i++]!);
    expect(result?.best).toEqual({ offsetMs: 1000, rttMs: 20 });
    expect(result?.extra).toBe("b");
    expect(result?.latestExtra).toBe("c");
  });

  it("skips failed samples and returns null when nothing is usable", async () => {
    let i = 0;
    const result = await measureOffset(async () => {
      i++;
      if (i < 3) throw new Error("network");
      return { t0: 0, t1: 900, serverMs: 0, extra: null };
    });
    expect(i).toBe(3);
    expect(result).toBeNull();
  });
});
