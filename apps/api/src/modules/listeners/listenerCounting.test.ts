/**
 * The listener-source facade (v0.6.0, ADR-0023): one sampler per source, the active output mode picks what is
 * reported, and a finished minute comes whole from the source active at its last reading -- never a mix.
 */
import { describe, expect, it } from "vitest";
import { IcecastListenerSource } from "./icecastListenerSource.js";
import { ListenerTracker } from "./listenerCollector.js";
import { ListenerCounting } from "./listenerCounting.js";
import { ListenerSampler } from "./listenerSampler.js";
import type { ListenerSource } from "./listenerSource.js";

const MINUTE = Date.UTC(2026, 11, 8, 12, 0, 0);
const hit = (clientIp: string) => ({ clientIp, userAgent: "hls.js" });
const mount = (listeners: number) => ({ connected: true, listeners, listenerPeak: listeners, title: null });
const ok = (low: number, high: number) => ({ state: "ok" as const, stats: { low: mount(low), high: mount(high), serverStart: null } });

/** A scripted source: a fixed live count and fixed minute values. */
class FakeSource implements ListenerSource {
  count = 0;
  readonly minutes = new Map<number, number>();
  activeCount(): number {
    return this.count;
  }
  minutesBefore(minute: number): number[] {
    return [...this.minutes.keys()].filter((m) => m < minute);
  }
  takeMinuteDistinct(minute: number): number {
    const v = this.minutes.get(minute) ?? 0;
    this.minutes.delete(minute);
    return v;
  }
}

describe("ListenerSampler with any ListenerSource", () => {
  it("peak = highest live reading, listeners = the source's minute value", () => {
    const source = new FakeSource();
    const sampler = new ListenerSampler(source);
    source.count = 4;
    expect(sampler.tick(MINUTE + 10_000).listeners).toBe(4);
    source.count = 7;
    sampler.tick(MINUTE + 20_000);
    source.count = 2;
    source.minutes.set(MINUTE, 9);
    const reading = sampler.tick(MINUTE + 60_000);
    expect(reading.listeners).toBe(2);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 9, peak: 7 }]);
  });
});

describe("ListenerCounting (source facade)", () => {
  it("reports the active mode's source and tags every minute with it", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ HLS: hls, ICECAST: icecast });
    hls.count = 5;
    icecast.count = 2;
    expect(counting.tick(MINUTE, "HLS")).toMatchObject({ listeners: 5, source: "HLS" });
    expect(counting.tick(MINUTE + 10_000, "ICECAST")).toMatchObject({ listeners: 2, source: "ICECAST" });
  });

  it("a switch in the middle of a minute: the minute is the new source's own value, listeners and peak alike", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ HLS: hls, ICECAST: icecast });
    // 12:00:00-12:00:30 in HLS with 6 players, then Icecast with 1..3 connections.
    hls.count = 6;
    for (const s of [0, 10, 20, 30]) counting.tick(MINUTE + s * 1000, "HLS");
    icecast.count = 1;
    counting.tick(MINUTE + 40_000, "ICECAST");
    icecast.count = 3;
    counting.tick(MINUTE + 50_000, "ICECAST");
    hls.minutes.set(MINUTE, 8);
    icecast.minutes.set(MINUTE, 3);

    const reading = counting.tick(MINUTE + 60_000, "ICECAST");
    // Not 8 (HLS distinct), not peak 6 (an HLS reading): both come from Icecast.
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 3, peak: 3, source: "ICECAST" }]);
  });

  it("switching back to HLS mid-minute gives a whole HLS minute", () => {
    const tracker = new ListenerTracker();
    const icecast = new IcecastListenerSource();
    const counting = new ListenerCounting({ HLS: tracker, ICECAST: icecast });
    icecast.record(ok(2, 2), MINUTE + 5000);
    counting.tick(MINUTE + 10_000, "ICECAST");
    tracker.record(hit("a"), MINUTE + 12_000);
    tracker.record(hit("b"), MINUTE + 15_000);
    counting.tick(MINUTE + 20_000, "HLS");
    const reading = counting.tick(MINUTE + 60_000, "HLS");
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 2, peak: 2, source: "HLS" }]);
    // The Icecast reading of that minute (4) was dropped with it, not carried into the next one.
    const next = counting.tick(MINUTE + 120_000, "ICECAST");
    expect(next.finished).toEqual([{ at: new Date(MINUTE + 60_000), listeners: 0, peak: 2, source: "HLS" }]);
  });
});

describe("ListenerCounting: an Icecast minute's peak", () => {
  it("is never below the minute value: a listener first seen by the :55 poll is in both", () => {
    const tracker = new ListenerTracker();
    const icecast = new IcecastListenerSource();
    const counting = new ListenerCounting({ HLS: tracker, ICECAST: icecast });
    // Nobody until 12:00:52; the :55 poll sees 2, but no tick of this minute reads it (the next one is 12:01:00).
    for (const s of [0, 10, 20, 30, 40, 50]) {
      icecast.record(ok(0, 0), MINUTE + s * 1000 - 5000);
      counting.tick(MINUTE + s * 1000, "ICECAST");
    }
    icecast.record(ok(1, 1), MINUTE + 55_000);
    const reading = counting.tick(MINUTE + 60_000, "ICECAST");
    expect(reading.listeners).toBe(2);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 2, peak: 2, source: "ICECAST" }]);

    // They leave before the next poll: the 12:01:00 reading (2) is that minute's peak, its polls all read 0.
    for (const s of [65, 75, 85, 95, 105, 115]) icecast.record(ok(0, 0), MINUTE + s * 1000);
    const next = counting.tick(MINUTE + 120_000, "ICECAST");
    expect(next.finished).toEqual([{ at: new Date(MINUTE + 60_000), listeners: 0, peak: 2, source: "ICECAST" }]);
  });

  it("an HLS minute keeps its own peak, even below the distinct count", () => {
    const hls = new FakeSource();
    const counting = new ListenerCounting({ HLS: hls, ICECAST: new FakeSource() });
    hls.count = 1;
    counting.tick(MINUTE + 50_000, "HLS");
    hls.minutes.set(MINUTE, 4);
    const reading = counting.tick(MINUTE + 60_000, "HLS");
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 4, peak: 1, source: "HLS" }]);
  });
});

describe("IcecastListenerSource", () => {
  it("sums both mounts; the minute value is the highest reading", () => {
    const source = new IcecastListenerSource();
    source.record(ok(1, 1), MINUTE + 5000);
    source.record(ok(2, 3), MINUTE + 15_000);
    source.record(ok(0, 1), MINUTE + 25_000);
    expect(source.activeCount(MINUTE + 30_000)).toBe(1);
    expect(source.minutesBefore(MINUTE + 60_000)).toEqual([MINUTE]);
    expect(source.takeMinuteDistinct(MINUTE)).toBe(5);
    expect(source.takeMinuteDistinct(MINUTE)).toBe(0);
  });

  it("is unavailable before any poll, after a failed poll, when not configured, and on a stale reading", () => {
    const source = new IcecastListenerSource();
    expect(source.isAvailable(MINUTE)).toBe(false);
    source.record(ok(1, 0), MINUTE);
    expect(source.isAvailable(MINUTE + 10_000)).toBe(true);
    expect(source.isAvailable(MINUTE + 26_000)).toBe(false);
    expect(source.activeCount(MINUTE + 26_000)).toBe(0);
    source.record(ok(1, 0), MINUTE + 30_000);
    source.record({ state: "unreachable", error: "Icecast answered HTTP 500" }, MINUTE + 40_000);
    expect(source.isAvailable(MINUTE + 41_000)).toBe(false);
    expect(source.activeCount(MINUTE + 41_000)).toBe(0);
    source.record({ state: "not-configured" }, MINUTE + 50_000);
    expect(source.isAvailable(MINUTE + 51_000)).toBe(false);
    // The good reading earlier in the minute still counts for the minute.
    expect(source.takeMinuteDistinct(MINUTE)).toBe(1);
  });
});
