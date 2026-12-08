/**
 * The shared Icecast poll (v0.6.0): one request feeds both the listener source and System Status, concurrent
 * callers share one request, a failure is passed on (never thrown), and a stale cache is not reused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./icecastClient.js", () => ({ pollIcecast: vi.fn() }));
const poller = await import("./icecastPoller.js");
type Poll = Awaited<ReturnType<typeof poller.currentIcecastPoll>>;

const okPoll: Poll = {
  state: "ok",
  stats: {
    low: { connected: true, listeners: 1, listenerPeak: 1, title: null },
    high: { connected: true, listeners: 1, listenerPeak: 1, title: null },
    serverStart: null,
  },
};

let now = 0;
beforeEach(() => {
  now = 1_000_000;
});

describe("icecast poller", () => {
  it("System Status reuses a fresh poll and polls again once it is stale", async () => {
    const impl = vi.fn(async (): Promise<Poll> => okPoll);
    poller.resetIcecastPoller(impl, () => now);
    const seen: Poll[] = [];
    poller.onIcecastPoll((p) => seen.push(p));

    await poller.pollIcecastNow();
    now += 10_000;
    expect(await poller.currentIcecastPoll()).toBe(okPoll);
    expect(impl).toHaveBeenCalledTimes(1);

    now += poller.STATUS_MAX_AGE_MS;
    await poller.currentIcecastPoll();
    expect(impl).toHaveBeenCalledTimes(2);
    expect(seen).toHaveLength(2); // the on-demand poll reached the listener source too
  });

  it("concurrent callers share one request", async () => {
    let release: (p: Poll) => void = () => {};
    const impl = vi.fn(() => new Promise<Poll>((resolve) => (release = resolve)));
    poller.resetIcecastPoller(impl, () => now);
    const a = poller.currentIcecastPoll();
    const b = poller.pollIcecastNow();
    release(okPoll);
    expect(await a).toBe(okPoll);
    expect((await b).poll).toBe(okPoll);
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it("a failed poll is delivered as unreachable, never thrown, and the next poll can succeed", async () => {
    const impl = vi
      .fn<() => Promise<Poll>>()
      .mockResolvedValueOnce({ state: "unreachable", error: "no answer within 3 s" })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(okPoll);
    poller.resetIcecastPoller(impl, () => now);
    const seen: Poll[] = [];
    poller.onIcecastPoll((p) => seen.push(p));
    poller.onIcecastPoll(() => {
      throw new Error("a broken reader");
    });

    expect((await poller.pollIcecastNow()).poll).toEqual({ state: "unreachable", error: "no answer within 3 s" });
    expect((await poller.pollIcecastNow()).poll).toEqual({ state: "unreachable", error: "boom" });
    expect((await poller.pollIcecastNow()).poll).toBe(okPoll);
    expect(seen.map((p) => p.state)).toEqual(["unreachable", "unreachable", "ok"]);
  });
});

describe("icecast poller schedule", () => {
  afterEach(() => {
    poller.stopIcecastPoller();
    vi.useRealTimers();
  });

  it("polls at once, then 5 s after every 10-second boundary, and stops", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T12:00:02.000Z"));
    const at: string[] = [];
    const impl = vi.fn(async (): Promise<Poll> => {
      at.push(new Date().toISOString().slice(17, 19));
      return okPoll;
    });
    poller.resetIcecastPoller(impl, () => Date.now());
    const seen: number[] = [];
    poller.onIcecastPoll((_poll, when) => seen.push(when));

    poller.startIcecastPoller();
    poller.startIcecastPoller(); // a second start changes nothing
    await vi.advanceTimersByTimeAsync(0);
    expect(at).toEqual(["02"]);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(at).toEqual(["02", "05", "15", "25"]);
    expect(seen).toHaveLength(4);

    // System Status between two polls reuses the last one: no extra request.
    expect(await poller.currentIcecastPoll()).toBe(okPoll);
    expect(impl).toHaveBeenCalledTimes(4);

    poller.stopIcecastPoller();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(impl).toHaveBeenCalledTimes(4);
  });

  it("a poll that fails keeps the schedule going", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T12:00:05.000Z"));
    const impl = vi
      .fn<() => Promise<Poll>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ state: "unreachable", error: "no answer within 3 s" })
      .mockResolvedValue(okPoll);
    poller.resetIcecastPoller(impl, () => Date.now());
    const seen: string[] = [];
    poller.onIcecastPoll((p) => seen.push(p.state));

    poller.startIcecastPoller();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen).toEqual(["unreachable", "unreachable", "ok"]);
  });
});
