import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveStateSnapshot } from "@spectado/shared-types";
import { HEARTBEAT_STALE_MS } from "@spectado/shared-types";
import {
  applyCommandAck,
  applyLiveSnapshot,
  awaitLiveStart,
  getLiveSessions,
  getLiveSnapshot,
  getOnAirLiveSessions,
  liveSessionIdsOf,
  liveSessionOwner,
  onNewLiveSession,
  rememberIssuedLiveSession,
  resetLiveMicState,
  waitForOnAirLiveSessions,
} from "./liveMicSessionState.js";

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

type State = "live" | "connecting" | "reconnecting" | "ending";
const session = (id: string, state: State = "live", userId = "u1") => ({
  sessionId: id,
  userId,
  userName: "alice",
  startedAt: "2026-12-05T10:00:00.000Z",
  expiresAt: "2026-12-05T16:00:00.000Z",
  state,
});
const snap = (id: string | null, state: State = "live"): LiveStateSnapshot => ({
  sessions: id ? [session(id, state)] : [],
  musicVolume: 0.3,
});
const getActiveLiveSession = () => getLiveSessions()[0] ?? null;
const getBlockingLiveSession = () => getOnAirLiveSessions()[0] ?? null;

afterEach(() => {
  resetLiveMicState();
  vi.useRealTimers();
});

describe("live mic state mirror", () => {
  it("tells onNewLiveSession listeners once per new session id", () => {
    const seen: string[] = [];
    const off = onNewLiveSession((s) => seen.push(s.sessionId));
    applyLiveSnapshot(snap("s1", "connecting"), "2026-12-05T10:00:00.000Z");
    applyLiveSnapshot(snap("s1", "live"), "2026-12-05T10:00:01.000Z");
    applyLiveSnapshot(snap(null), "2026-12-05T10:00:02.000Z");
    applyLiveSnapshot(snap("s2"), "2026-12-05T10:00:03.000Z");
    off();
    applyLiveSnapshot(snap("s3"), "2026-12-05T10:00:04.000Z");
    expect(seen).toEqual(["s1", "s2"]);
  });

  it("is unknown until the encoder reports", () => {
    expect(getLiveSnapshot()).toBeNull();
    expect(getActiveLiveSession()).toBeNull();
  });

  it("adopts a session from a snapshot and clears it when the encoder reports none", () => {
    applyLiveSnapshot(snap("a"), "2026-12-05T10:00:01.000Z");
    expect(getActiveLiveSession()?.sessionId).toBe("a");
    applyLiveSnapshot(snap(null), "2026-12-05T10:00:02.000Z");
    expect(getActiveLiveSession()).toBeNull();
  });

  it("ignores snapshots older than the one held", () => {
    applyLiveSnapshot(snap("b"), "2026-12-05T10:00:05.000Z");
    applyLiveSnapshot(snap(null), "2026-12-05T10:00:04.000Z");
    expect(getActiveLiveSession()?.sessionId).toBe("b");
  });

  it("accepts a large step back in encoder time as a clock adjustment, not a reordering", () => {
    applyLiveSnapshot(snap("b"), "2026-12-05T10:05:00.000Z");
    applyLiveSnapshot(snap(null), "2026-12-05T10:00:00.000Z");
    expect(getActiveLiveSession()).toBeNull();
    // ...and later snapshots on the adjusted clock keep flowing.
    applyLiveSnapshot(snap("c"), "2026-12-05T10:00:05.000Z");
    expect(getActiveLiveSession()?.sessionId).toBe("c");
  });

  it("reads as off air once the encoder has been silent longer than the heartbeat staleness window", () => {
    vi.useFakeTimers();
    applyLiveSnapshot(snap("a"), new Date().toISOString());
    vi.advanceTimersByTime(HEARTBEAT_STALE_MS);
    expect(getActiveLiveSession()?.sessionId).toBe("a");
    vi.advanceTimersByTime(1);
    expect(getActiveLiveSession()).toBeNull();
    expect(getLiveSnapshot()).toBeNull();
    // The next heartbeat brings it back.
    applyLiveSnapshot(snap("a"), new Date().toISOString());
    expect(getActiveLiveSession()?.sessionId).toBe("a");
  });

  it("an ending session is active but does not block a new start", () => {
    applyLiveSnapshot(snap("a", "ending"), "2026-12-05T10:00:01.000Z");
    expect(getActiveLiveSession()?.sessionId).toBe("a");
    expect(getBlockingLiveSession()).toBeNull();
    for (const state of ["connecting", "live", "reconnecting"] as const) {
      applyLiveSnapshot(snap("a", state), "2026-12-05T10:00:02.000Z");
      expect(getBlockingLiveSession()?.state).toBe(state);
    }
  });

  it("holds several sessions; new-session listeners fire per new id; on-air excludes ending", () => {
    const seen: string[] = [];
    onNewLiveSession((s) => seen.push(s.sessionId));
    applyLiveSnapshot({ sessions: [session("a")], musicVolume: 0.3 }, "2026-12-05T10:00:00.000Z");
    applyLiveSnapshot({ sessions: [session("a"), session("b", "connecting", "u2")], musicVolume: 0.3 }, "2026-12-05T10:00:01.000Z");
    applyLiveSnapshot({ sessions: [session("a", "ending"), session("b", "live", "u2")], musicVolume: 0.3 }, "2026-12-05T10:00:02.000Z");
    expect(seen).toEqual(["a", "b"]);
    expect(getLiveSessions().map((s) => s.sessionId)).toEqual(["a", "b"]);
    expect(getOnAirLiveSessions().map((s) => s.sessionId)).toEqual(["b"]);
  });

  it("waitForOnAirLiveSessions resolves once enough sessions are reported, else with what is known", async () => {
    const p = waitForOnAirLiveSessions(2, 1000);
    applyLiveSnapshot({ sessions: [session("a")], musicVolume: 0.3 }, "2026-12-05T10:00:00.000Z");
    applyLiveSnapshot({ sessions: [session("a"), session("b")], musicVolume: 0.3 }, "2026-12-05T10:00:01.000Z");
    expect((await p).map((s) => s.sessionId)).toEqual(["a", "b"]);
    vi.useFakeTimers();
    const q = waitForOnAirLiveSessions(5, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await q).toHaveLength(2);
  });

  it("issuance map: owner before the encoder reports, falls back to the mirrored userId, expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-05T10:00:00.000Z"));
    expect(liveSessionOwner("x")).toBeUndefined();
    rememberIssuedLiveSession("x", "u7", Date.now() + 1000);
    expect(liveSessionOwner("x")).toBe("u7");
    expect(liveSessionIdsOf("u7")).toEqual(["x"]);
    applyLiveSnapshot({ sessions: [session("m", "live", "u8")], musicVolume: 0.3 }, new Date().toISOString());
    expect(liveSessionOwner("m")).toBe("u8");
    expect(liveSessionIdsOf("u8")).toEqual(["m"]);
    vi.advanceTimersByTime(1001);
    expect(liveSessionOwner("x")).toBeUndefined();
    expect(liveSessionIdsOf("u7")).toEqual([]);
  });

  it("liveSessionIdsOf skips sessions the encoder reports as ending", () => {
    rememberIssuedLiveSession("e", "u1", Date.now() + 60_000);
    applyLiveSnapshot({ sessions: [session("e", "ending")], musicVolume: 0.3 }, new Date().toISOString());
    expect(liveSessionIdsOf("u1")).toEqual([]);
  });

  describe("awaitLiveStart", () => {
    it("settles as reported when the encoder reports the session", async () => {
      const p = awaitLiveStart("c", "cmd", 3000);
      applyLiveSnapshot(snap("other"), "2026-12-05T10:00:00.000Z");
      applyLiveSnapshot(snap("c", "connecting"), "2026-12-05T10:00:01.000Z");
      await expect(p.outcome).resolves.toEqual({ kind: "reported" });
    });

    it("settles as rejected on a failed ack for its command, ignoring other acks and ok acks", async () => {
      const p = awaitLiveStart("c", "cmd", 3000);
      applyCommandAck({ commandId: "cmd", ok: true, error: null });
      applyCommandAck({ commandId: "other", ok: false, error: "nope" });
      applyCommandAck({ commandId: "cmd", ok: false, error: "a live mic session is already active (x, bob)" });
      await expect(p.outcome).resolves.toEqual({
        kind: "rejected",
        error: "a live mic session is already active (x, bob)",
      });
    });

    it("settles as timeout when nothing arrives, and a late report no longer matters", async () => {
      vi.useFakeTimers();
      const p = awaitLiveStart("e", "cmd", 3000);
      await vi.advanceTimersByTimeAsync(2999);
      applyLiveSnapshot(snap("other"), new Date().toISOString());
      await vi.advanceTimersByTimeAsync(1);
      await expect(p.outcome).resolves.toEqual({ kind: "timeout" });
      applyLiveSnapshot(snap("e"), new Date().toISOString());
      expect(vi.getTimerCount()).toBe(0);
    });

    it("cancel settles at once and clears the timer", async () => {
      vi.useFakeTimers();
      const p = awaitLiveStart("e", "cmd", 3000);
      p.cancel();
      await expect(p.outcome).resolves.toEqual({ kind: "timeout" });
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
