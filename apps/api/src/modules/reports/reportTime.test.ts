import { describe, expect, it } from "vitest";
import { LocalClock, monthRange, previousMonth, zoneOffsetMs } from "./reportTime.js";

const hours = (r: { from: Date; to: Date }) => (r.to.getTime() - r.from.getTime()) / 3_600_000;

describe("monthRange", () => {
  it("UTC: plain calendar months", () => {
    const r = monthRange("2026-12", "UTC");
    expect(r.from.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(r.to.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(hours(monthRange("2026-02", "UTC"))).toBe(28 * 24);
  });

  it("Europe/Prague in winter: local midnight is 23:00 UTC the day before", () => {
    const r = monthRange("2026-12", "Europe/Prague");
    expect(r.from.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });

  it("Europe/Prague in summer: 22:00 UTC", () => {
    const r = monthRange("2026-07", "Europe/Prague");
    expect(r.from.toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-07-31T22:00:00.000Z");
  });

  it("Europe/Prague March (DST starts 29 Mar): starts on CET, ends on CEST, one hour short", () => {
    const r = monthRange("2026-03", "Europe/Prague");
    expect(r.from.toISOString()).toBe("2026-02-28T23:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-03-31T22:00:00.000Z");
    expect(hours(r)).toBe(31 * 24 - 1);
  });

  it("Europe/Prague October (DST ends 25 Oct): one hour long", () => {
    const r = monthRange("2026-10", "Europe/Prague");
    expect(r.from.toISOString()).toBe("2026-09-30T22:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-10-31T23:00:00.000Z");
    expect(hours(r)).toBe(31 * 24 + 1);
  });

  it("December rolls into January of the next year; a half-hour zone works too", () => {
    expect(monthRange("2026-12", "Asia/Kolkata").to.toISOString()).toBe("2026-12-31T18:30:00.000Z");
  });
});

describe("zoneOffsetMs / previousMonth / LocalClock", () => {
  it("offsets come from Intl, not a constant", () => {
    expect(zoneOffsetMs(Date.UTC(2026, 0, 15), "Europe/Prague")).toBe(3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15), "Europe/Prague")).toBe(7_200_000);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15), "UTC")).toBe(0);
  });

  it("previousMonth uses the station's local date", () => {
    expect(previousMonth(new Date("2026-12-07T12:00:00Z"), "Europe/Prague")).toBe("2026-11");
    expect(previousMonth(new Date("2027-01-15T12:00:00Z"), "UTC")).toBe("2026-12");
    // 23:30 UTC on 31 Dec is already 1 Jan in Prague -> previous month is December.
    expect(previousMonth(new Date("2026-12-31T23:30:00Z"), "Europe/Prague")).toBe("2026-12");
  });

  it("formats local date/time and keeps the repeated autumn hour as two buckets", () => {
    const clock = new LocalClock("Europe/Prague");
    const t = Date.parse("2026-11-30T23:15:30Z");
    expect(clock.date(t)).toBe("2026-12-01");
    expect(clock.time(t)).toBe("00:15:30");
    const firstTwoAm = Date.parse("2026-10-25T00:30:00Z"); // 02:30 CEST
    const secondTwoAm = Date.parse("2026-10-25T01:30:00Z"); // 02:30 CET
    expect(clock.hourLabel(firstTwoAm)).toBe("2026-10-25 02:00");
    expect(clock.hourLabel(secondTwoAm)).toBe("2026-10-25 02:00");
    expect(clock.localHourStart(firstTwoAm)).not.toBe(clock.localHourStart(secondTwoAm));
  });
});
