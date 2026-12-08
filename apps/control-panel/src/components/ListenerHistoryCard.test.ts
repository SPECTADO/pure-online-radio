import { describe, expect, it } from "vitest";
import { averageSplit } from "./ListenerHistoryCard";

describe("averageSplit", () => {
  it("shows each output's share of the average to one decimal", () => {
    expect(averageSplit({ averageHls: 3.24, averageIcecast: 1.06 })).toBe("HLS 3.2 · Icecast 1.1");
  });

  it("is null without samples", () => {
    expect(averageSplit({ averageHls: null, averageIcecast: null })).toBeNull();
  });
});
