import { describe, expect, it } from "vitest";
import { hourLabel, hourTicks, usableTimeZone } from "./listenerHistory";

/** 5-minute bucket starts from `fromIso`, `count` of them. */
function starts(fromIso: string, count: number, minutes = 5): string[] {
  const from = Date.parse(fromIso);
  return Array.from({ length: count }, (_, i) => new Date(from + i * minutes * 60_000).toISOString());
}

describe("hourTicks", () => {
  it("ticks local full hours in the station time zone", () => {
    // 12 h of 5-minute buckets from 10:00 UTC = 11:00 in Prague (CET, UTC+1 in December).
    const ticks = hourTicks(starts("2026-12-08T10:00:00Z", 144), 5, "Europe/Prague", 3, "24h");
    expect(ticks.map((t) => t.label)).toEqual(["12:00", "15:00", "18:00", "21:00"]);
    expect(ticks[0]!.index).toBe(12);
  });

  it("finds the hour inside 10-minute buckets of a half-hour-offset zone", () => {
    // Asia/Kolkata is UTC+5:30: the bucket starting 06:30 UTC holds local 12:00.
    const ticks = hourTicks(starts("2026-12-08T06:00:00Z", 24, 10), 10, "Asia/Kolkata", 1, "24h", 0);
    expect(ticks[0]).toEqual({ index: 3, label: "12:00" });
  });

  it("drops ticks at the edges", () => {
    const all = starts("2026-12-08T00:00:00Z", 13);
    expect(hourTicks(all, 5, "UTC", 1, "24h")).toEqual([]);
    expect(hourTicks(all, 5, "UTC", 1, "24h", 0).map((t) => t.index)).toEqual([0, 12]);
  });
});

describe("hourLabel / usableTimeZone", () => {
  it("formats 12h and 24h hours", () => {
    expect(hourLabel(0, "12h")).toBe("12 AM");
    expect(hourLabel(12, "12h")).toBe("12 PM");
    expect(hourLabel(15, "12h")).toBe("3 PM");
    expect(hourLabel(7, "24h")).toBe("07:00");
  });

  it("falls back to the browser zone for an unknown zone", () => {
    expect(usableTimeZone("Europe/Prague")).toBe("Europe/Prague");
    expect(usableTimeZone("Not/AZone")).toBeUndefined();
    expect(usableTimeZone(null)).toBeUndefined();
  });
});
