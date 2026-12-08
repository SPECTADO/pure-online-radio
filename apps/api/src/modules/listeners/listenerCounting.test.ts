/**
 * The listener-source facade (v0.7.0): one sampler per source; the live count and every finished minute are the sum
 * of the outputs the encoder was running, with the split kept.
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
  clearLive(): void {
    this.count = 0;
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

const BOTH = { hls: true, icecast: true };
const HLS_ONLY = { hls: true, icecast: false };
const ICECAST_ONLY = { hls: false, icecast: true };
const NONE = { hls: false, icecast: false };

describe("ListenerCounting (summed outputs)", () => {
  it("the live count is the sum of the running outputs, with the split", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ hls, icecast });
    hls.count = 5;
    icecast.count = 2;
    expect(counting.tick(MINUTE, BOTH)).toMatchObject({ listeners: 7, hls: 5, icecast: 2 });
  });

  it("an output that is off reads 0 and its live set is cleared, so nothing stale comes back", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ hls, icecast });
    hls.count = 5;
    icecast.count = 2;
    expect(counting.tick(MINUTE, HLS_ONLY)).toMatchObject({ listeners: 5, hls: 5, icecast: 0 });
    expect(icecast.count).toBe(0);
    expect(counting.tick(MINUTE + 10_000, ICECAST_ONLY)).toMatchObject({ listeners: 0, hls: 0, icecast: 0 });
    expect(counting.tick(MINUTE + 20_000, NONE)).toMatchObject({ listeners: 0, hls: 0, icecast: 0 });
    // HLS is back: the 5 from before it was turned off are gone.
    expect(counting.tick(MINUTE + 30_000, HLS_ONLY)).toMatchObject({ listeners: 0, hls: 0 });
  });

  it("a finished minute is hls + icecast, each the output's own minute value; peak is the highest SUMMED reading", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ hls, icecast });
    // HLS peaks at 6 early, Icecast at 4 late: the sum never exceeds 7 (6 + 1 and 3 + 4 are not simultaneous).
    hls.count = 6;
    icecast.count = 1;
    counting.tick(MINUTE + 10_000, BOTH);
    hls.count = 3;
    icecast.count = 4;
    counting.tick(MINUTE + 20_000, BOTH);
    hls.minutes.set(MINUTE, 8);
    icecast.minutes.set(MINUTE, 4);
    const reading = counting.tick(MINUTE + 60_000, BOTH);
    expect(reading.finished).toEqual([
      { at: new Date(MINUTE), listeners: 12, peak: 7, hlsListeners: 8, icecastListeners: 4 },
    ]);
  });

  it("an output that was off for the whole minute contributes 0 even if its source holds a value", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ hls, icecast });
    hls.count = 2;
    counting.tick(MINUTE + 10_000, HLS_ONLY);
    hls.minutes.set(MINUTE, 3);
    icecast.minutes.set(MINUTE, 9); // e.g. left over from a connection that was cut when Icecast stopped
    const reading = counting.tick(MINUTE + 60_000, HLS_ONLY);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 3, peak: 2, hlsListeners: 3, icecastListeners: 0 }]);
  });

  it("an output turned off mid-minute still counts for the part it ran", () => {
    const hls = new FakeSource();
    const icecast = new FakeSource();
    const counting = new ListenerCounting({ hls, icecast });
    icecast.count = 3;
    counting.tick(MINUTE + 10_000, BOTH);
    counting.tick(MINUTE + 30_000, HLS_ONLY);
    icecast.minutes.set(MINUTE, 3);
    const reading = counting.tick(MINUTE + 60_000, HLS_ONLY);
    expect(reading.finished[0]).toMatchObject({ listeners: 3, hlsListeners: 0, icecastListeners: 3 });
  });

  it("no output running: every minute is 0 / 0 / 0", () => {
    const counting = new ListenerCounting({ hls: new FakeSource(), icecast: new FakeSource() });
    counting.tick(MINUTE + 10_000, NONE);
    const reading = counting.tick(MINUTE + 60_000, NONE);
    expect(reading.listeners).toBe(0);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 0, peak: 0, hlsListeners: 0, icecastListeners: 0 }]);
  });

  it("HLS clients left in the tracker are not counted after HLS was turned off", () => {
    const tracker = new ListenerTracker();
    const icecast = new IcecastListenerSource();
    const counting = new ListenerCounting({ hls: tracker, icecast });
    tracker.record(hit("a"), MINUTE + 1000);
    tracker.record(hit("b"), MINUTE + 2000);
    expect(counting.tick(MINUTE + 10_000, HLS_ONLY).hls).toBe(2);
    expect(counting.tick(MINUTE + 20_000, ICECAST_ONLY).hls).toBe(0);
    expect(tracker.activeCount(MINUTE + 21_000)).toBe(0);
    // Back on within the 60 s window: still 0, the old clients were forgotten.
    expect(counting.tick(MINUTE + 30_000, HLS_ONLY).hls).toBe(0);
  });

  it("an Icecast reading left from before Icecast was turned off is not reported when it is turned on again", () => {
    const icecast = new IcecastListenerSource();
    const counting = new ListenerCounting({ hls: new FakeSource(), icecast });
    icecast.record(ok(2, 1), MINUTE + 5000);
    expect(counting.tick(MINUTE + 10_000, ICECAST_ONLY).icecast).toBe(3);
    counting.tick(MINUTE + 20_000, HLS_ONLY);
    expect(counting.tick(MINUTE + 30_000, ICECAST_ONLY).icecast).toBe(0);
  });
});

describe("ListenerCounting: the Icecast share and the peak", () => {
  it("peak is never below the Icecast minute value: a listener first seen by the :55 poll is in both", () => {
    const tracker = new ListenerTracker();
    const icecast = new IcecastListenerSource();
    const counting = new ListenerCounting({ hls: tracker, icecast });
    // Nobody until 12:00:52; the :55 poll sees 2, but no tick of this minute reads it (the next one is 12:01:00).
    for (const s of [0, 10, 20, 30, 40, 50]) {
      icecast.record(ok(0, 0), MINUTE + s * 1000 - 5000);
      counting.tick(MINUTE + s * 1000, ICECAST_ONLY);
    }
    icecast.record(ok(1, 1), MINUTE + 55_000);
    const reading = counting.tick(MINUTE + 60_000, ICECAST_ONLY);
    expect(reading.listeners).toBe(2);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 2, peak: 2, hlsListeners: 0, icecastListeners: 2 }]);

    // They leave before the next poll: the 12:01:00 reading (2) is that minute's peak, its polls all read 0.
    for (const s of [65, 75, 85, 95, 105, 115]) icecast.record(ok(0, 0), MINUTE + s * 1000);
    const next = counting.tick(MINUTE + 120_000, ICECAST_ONLY);
    expect(next.finished).toEqual([{ at: new Date(MINUTE + 60_000), listeners: 0, peak: 2, hlsListeners: 0, icecastListeners: 0 }]);
  });

  it("an HLS-only minute keeps its own peak, even below the distinct count", () => {
    const hls = new FakeSource();
    const counting = new ListenerCounting({ hls, icecast: new FakeSource() });
    hls.count = 1;
    counting.tick(MINUTE + 50_000, HLS_ONLY);
    hls.minutes.set(MINUTE, 4);
    const reading = counting.tick(MINUTE + 60_000, HLS_ONLY);
    expect(reading.finished).toEqual([{ at: new Date(MINUTE), listeners: 4, peak: 1, hlsListeners: 4, icecastListeners: 0 }]);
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
