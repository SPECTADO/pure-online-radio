/** The System Status listener chart's aggregation (GET /status/listeners/history). */
import { describe, expect, it } from "vitest";
import { ListenerHistoryQuerySchema } from "@spectado/shared-types";
import { bucketMinutesFor, buildListenerHistory, historyWindow } from "./listenerHistory.js";

const at = (iso: string) => new Date(iso);

describe("historyWindow", () => {
  it("ends at the end of the bucket in progress and spans exactly `hours`", () => {
    const { from, to } = historyWindow(24, 5, Date.parse("2026-12-08T12:07:30Z"));
    expect(to.toISOString()).toBe("2026-12-08T12:10:00.000Z");
    expect(from.toISOString()).toBe("2026-12-07T12:10:00.000Z");
  });

  it("uses 5-minute buckets up to a day and 10-minute ones above", () => {
    expect(bucketMinutesFor(1)).toBe(5);
    expect(bucketMinutesFor(24)).toBe(5);
    expect(bucketMinutesFor(25)).toBe(10);
    expect(bucketMinutesFor(48)).toBe(10);
    expect(bucketMinutesFor(49)).toBe(60);
    expect(bucketMinutesFor(720)).toBe(60);
  });
});

describe("ListenerHistoryQuerySchema", () => {
  it("defaults to 24 h, clamps to 30 days and rejects nonsense", () => {
    expect(ListenerHistoryQuerySchema.parse({}).hours).toBe(24);
    expect(ListenerHistoryQuerySchema.parse({ hours: "6" }).hours).toBe(6);
    expect(ListenerHistoryQuerySchema.parse({ hours: "720" }).hours).toBe(720);
    expect(ListenerHistoryQuerySchema.parse({ hours: "5000" }).hours).toBe(720);
    expect(ListenerHistoryQuerySchema.safeParse({ hours: "0" }).success).toBe(false);
    expect(ListenerHistoryQuerySchema.safeParse({ hours: "abc" }).success).toBe(false);
    expect(ListenerHistoryQuerySchema.safeParse({ hours: "1.5" }).success).toBe(false);
  });
});

describe("buildListenerHistory", () => {
  const from = at("2026-12-08T10:00:00Z");
  const to = at("2026-12-08T10:20:00Z");

  it("averages listeners and takes the highest peak per bucket; empty buckets are null", () => {
    const result = buildListenerHistory(
      [
        { at: at("2026-12-08T10:00:00Z"), listeners: 2, peak: 3, hlsListeners: 2, icecastListeners: 0 },
        { at: at("2026-12-08T10:01:00Z"), listeners: 4, peak: 5, hlsListeners: 4, icecastListeners: 0 },
        { at: at("2026-12-08T10:04:00Z"), listeners: 3, peak: 4, hlsListeners: 3, icecastListeners: 0 },
        // 10:05-10:10 empty (api down)
        { at: at("2026-12-08T10:10:00Z"), listeners: 0, peak: 0, hlsListeners: 0, icecastListeners: 0 },
        { at: at("2026-12-08T10:19:00Z"), listeners: 7, peak: 9, hlsListeners: 7, icecastListeners: 0 },
        // Outside the window: ignored.
        { at: at("2026-12-08T09:59:00Z"), listeners: 100, peak: 100, hlsListeners: 100, icecastListeners: 0 },
        { at: at("2026-12-08T10:20:00Z"), listeners: 100, peak: 100, hlsListeners: 100, icecastListeners: 0 },
      ],
      from,
      to,
      5,
    );
    expect(result.buckets).toEqual([
      { start: "2026-12-08T10:00:00.000Z", avg: 3, max: 5, avgHls: 3, avgIcecast: 0 },
      { start: "2026-12-08T10:05:00.000Z", avg: null, max: null, avgHls: null, avgIcecast: null },
      { start: "2026-12-08T10:10:00.000Z", avg: 0, max: 0, avgHls: 0, avgIcecast: 0 },
      { start: "2026-12-08T10:15:00.000Z", avg: 7, max: 9, avgHls: 7, avgIcecast: 0 },
    ]);
    expect(result.average).toBe(3.2);
    expect(result.peak).toBe(9);
    expect(result.peakAt).toBe("2026-12-08T10:19:00.000Z");
  });

  it("splits the means per output (they add up to the total)", () => {
    const result = buildListenerHistory(
      [
        { at: at("2026-12-08T10:00:00Z"), listeners: 10, peak: 12, hlsListeners: 6, icecastListeners: 4 },
        { at: at("2026-12-08T10:01:00Z"), listeners: 4, peak: 5, hlsListeners: 0, icecastListeners: 4 },
      ],
      from,
      to,
      5,
    );
    expect(result.buckets[0]).toMatchObject({ avg: 7, avgHls: 3, avgIcecast: 4 });
    expect(result).toMatchObject({ average: 7, averageHls: 3, averageIcecast: 4 });
  });

  it("reports no average or peak without samples", () => {
    const result = buildListenerHistory([], from, to, 10);
    expect(result.buckets).toHaveLength(2);
    expect(result.buckets.every((b) => b.avg === null && b.max === null)).toBe(true);
    expect(result).toMatchObject({ average: null, peak: null, peakAt: null });
  });

  it("keeps the earliest minute on a tied peak", () => {
    const result = buildListenerHistory(
      [
        { at: at("2026-12-08T10:12:00Z"), listeners: 1, peak: 4, hlsListeners: 1, icecastListeners: 0 },
        { at: at("2026-12-08T10:02:00Z"), listeners: 1, peak: 4, hlsListeners: 1, icecastListeners: 0 },
      ],
      from,
      to,
      5,
    );
    expect(result.peakAt).toBe("2026-12-08T10:02:00.000Z");
  });
});
