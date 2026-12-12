import { describe, expect, it } from "vitest";
import { dayTicks, hourLabel, hourTicks, usableTimeZone } from "./listenerHistory";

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

describe("dayTicks", () => {
  // 30 days of hourly buckets ending 2026-12-12 23:00 UTC.
  const end = Date.UTC(2026, 11, 12, 23);
  const starts = Array.from({ length: 720 }, (_v, i) => new Date(end - (719 - i) * 3_600_000).toISOString());

  it("ticks each local midnight, newest day kept, every n days back", () => {
    const daily = dayTicks(starts, "UTC", 1);
    expect(daily.at(-1)?.label).toBe("12 Dec");
    expect(daily.length).toBe(29); // the first midnight is within the edge
    const weekly = dayTicks(starts, "UTC", 7);
    expect(weekly.map((t) => t.label)).toEqual(["14 Nov", "21 Nov", "28 Nov", "5 Dec", "12 Dec"]);
  });

  it("follows the station's zone, not UTC", () => {
    const prague = dayTicks(starts, "Europe/Prague", 1);
    // Midnight in Prague is 23:00 UTC the day before.
    expect(new Date(starts[prague.at(-1)!.index]!).getUTCHours()).toBe(23);
  });
});
