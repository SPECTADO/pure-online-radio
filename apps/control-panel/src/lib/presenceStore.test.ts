// Presence client (v0.4.0, brief §3 / §4.4): heartbeat cadence and the immediate beat on a Mic ready change,
// goodbye on pagehide/logout, newest-snapshot-wins, and the chip derivation joined with the encoder session.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATS_SUBJECTS, PRESENCE_HEARTBEAT_MS, type PresenceSnapshotDTO } from "@spectado/shared-types";

const api = vi.hoisted(() => ({
  post: vi.fn(async (_path: string, _body?: unknown) => undefined),
  get: vi.fn(async (_path: string): Promise<unknown> => ({ ts: "2026-12-07T12:00:00.000Z", users: [] })),
  delete: vi.fn(async (_path: string) => undefined),
}));
const nats = vi.hoisted(() => ({
  handlers: new Map<string, (data: unknown) => void>(),
  status: null as null | ((s: string) => void),
}));

vi.mock("./apiClient", () => ({ apiClient: api, apiUrl: (p: string) => `/api${p}` }));
vi.mock("./natsClient", () => ({
  natsClient: {
    onMessage: (subject: string, handler: (data: unknown) => void) => {
      nats.handlers.set(subject, handler);
      return () => nats.handlers.delete(subject);
    },
    onStatusChange: (handler: (s: string) => void) => {
      nats.status = handler;
      return () => {
        nats.status = null;
      };
    },
  },
}));

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
const win = new EventTarget();
const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
vi.stubGlobal("window", win);
vi.stubGlobal("document", doc);
vi.stubGlobal("fetch", fetchMock);

const {
  applyPresenceSnapshot,
  leavePresence,
  presenceEntries,
  presenceTabId,
  reportMicReady,
  resetPresenceClient,
  startHeartbeatTicker,
  usePresenceStore,
} = await import("./presenceStore");

const user = (userId: string, micReady: "off" | "warming" | "ready" = "off", canControl = { playout: false, queue: false, live: false }) => ({
  userId,
  username: userId,
  displayName: null,
  role: "MANAGER" as const,
  canControl,
  tabs: 1,
  micReady,
});
const snap = (ts: string, users: PresenceSnapshotDTO["users"]): PresenceSnapshotDTO => ({ ts, users });

let cleanup: (() => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  resetPresenceClient();
  api.post.mockClear();
  api.get.mockClear();
  api.delete.mockClear();
  fetchMock.mockClear();
});
afterEach(() => {
  cleanup?.();
  cleanup = null;
  vi.useRealTimers();
});

const heartbeats = () => api.post.mock.calls.filter(([path]) => path === "/presence/heartbeat").map(([, body]) => body);

describe("presence client", () => {
  it("beats on start and every PRESENCE_HEARTBEAT_MS, and loads the snapshot", () => {
    cleanup = usePresenceStore.getState().init();
    expect(heartbeats()).toEqual([{ tabId: presenceTabId, micReady: "off" }]);
    expect(api.get).toHaveBeenCalledWith("/presence");
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    expect(heartbeats()).toHaveLength(3);
  });

  it("a Mic ready change beats at once; repeats don't", () => {
    cleanup = usePresenceStore.getState().init();
    reportMicReady("warming");
    reportMicReady("warming");
    reportMicReady("ready");
    expect(heartbeats().map((b) => (b as { micReady: string }).micReady)).toEqual(["off", "warming", "ready"]);
  });

  it("reports nothing before init or after logout", async () => {
    reportMicReady("ready");
    expect(heartbeats()).toHaveLength(0);
    cleanup = usePresenceStore.getState().init();
    await leavePresence();
    expect(api.delete).toHaveBeenCalledWith(`/presence/${presenceTabId}`);
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    expect(heartbeats()).toHaveLength(1); // only the initial one
  });

  it("pagehide says goodbye with a keepalive DELETE", () => {
    cleanup = usePresenceStore.getState().init();
    win.dispatchEvent(new Event("pagehide"));
    expect(fetchMock).toHaveBeenCalledWith(`/api/presence/${presenceTabId}`, expect.objectContaining({ method: "DELETE", keepalive: true }));
  });

  it("with Mic ready on, pagehide sends no heartbeat after the DELETE (no ghost tab)", () => {
    cleanup = usePresenceStore.getState().init();
    reportMicReady("ready");
    const beatsBefore = heartbeats().length;
    // Like liveMicStore: a pagehide handler registered before presence's own one ends Mic ready.
    const micHandler = () => reportMicReady("off");
    win.addEventListener("pagehide", micHandler);
    try {
      win.dispatchEvent(new Event("pagehide"));
      reportMicReady("warming"); // anything later in the teardown
      vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    } finally {
      win.removeEventListener("pagehide", micHandler);
    }
    expect(fetchMock).toHaveBeenCalledWith(`/api/presence/${presenceTabId}`, expect.objectContaining({ method: "DELETE" }));
    expect(heartbeats()).toHaveLength(beatsBefore);

    // Restored from the back/forward cache: beating again.
    const shown = Object.assign(new Event("pageshow"), { persisted: true });
    win.dispatchEvent(shown);
    expect(heartbeats().length).toBeGreaterThan(beatsBefore);
  });

  it("the heartbeat ticks from a worker when one is available (not throttled like a hidden tab's timers)", () => {
    const posted: unknown[] = [];
    const terminated = vi.fn();
    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      constructor(public url: string) {
        workers.push(this);
      }
      postMessage(data: unknown) {
        posted.push(data);
      }
      terminate() {
        terminated();
      }
    }
    const workers: FakeWorker[] = [];
    vi.stubGlobal("Worker", FakeWorker);
    try {
      const onTick = vi.fn();
      const stop = startHeartbeatTicker(onTick, PRESENCE_HEARTBEAT_MS);
      expect(workers).toHaveLength(1);
      expect(posted).toEqual([PRESENCE_HEARTBEAT_MS]);
      vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 3);
      expect(onTick).not.toHaveBeenCalled(); // no main-thread interval
      workers[0]!.onmessage?.(new MessageEvent("message", { data: 0 }));
      expect(onTick).toHaveBeenCalledTimes(1);
      stop();
      expect(terminated).toHaveBeenCalled();

      // A worker that fails to load falls back to the main-thread timer.
      const onTick2 = vi.fn();
      const stop2 = startHeartbeatTicker(onTick2, PRESENCE_HEARTBEAT_MS);
      workers[1]!.onerror?.(new Event("error"));
      vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
      expect(onTick2).toHaveBeenCalledTimes(2);
      stop2();
      vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
      expect(onTick2).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal("window", win);
      vi.stubGlobal("document", doc);
      vi.stubGlobal("fetch", fetchMock);
    }
  });

  it("applies NATS snapshots, keeps the newest, reloads after a reconnect", () => {
    cleanup = usePresenceStore.getState().init();
    nats.handlers.get(NATS_SUBJECTS.control.presence)!(snap("2026-12-07T12:00:05.000Z", [user("a")]));
    expect(usePresenceStore.getState().snapshot?.users.map((u) => u.userId)).toEqual(["a"]);
    applyPresenceSnapshot(snap("2026-12-07T12:00:01.000Z", [])); // older: ignored
    expect(usePresenceStore.getState().snapshot?.users).toHaveLength(1);
    nats.handlers.get(NATS_SUBJECTS.control.presence)!({ ts: "nope" }); // invalid: ignored
    expect(usePresenceStore.getState().snapshot?.users).toHaveLength(1);
    api.get.mockClear();
    nats.status!("connected");
    expect(api.get).toHaveBeenCalledWith("/presence");
  });
});

describe("presenceEntries (brief §4.4)", () => {
  const s = snap("2026-12-07T12:00:00.000Z", [
    user("a"),
    user("b", "warming"),
    user("c", "ready", { playout: false, queue: false, live: true }),
  ]);

  it("maps Mic ready to chips and flags who can control the broadcast", () => {
    const entries = presenceEntries(s, []);
    expect(entries.map((e) => e.chip)).toEqual(["online", "warming", "ready"]);
    expect(entries.map((e) => e.canControlBroadcast)).toEqual([false, false, true]);
  });

  it("the encoder session wins on userId: live/connecting is ON AIR, reconnecting keeps its own state", () => {
    const one = (userId: string | null, state: "live" | "connecting" | "reconnecting" | "ending") => [
      { sessionId: "x", userId, state },
    ];
    expect(presenceEntries(s, one("c", "live"))[2]!.chip).toBe("onAir");
    expect(presenceEntries(s, one("a", "connecting"))[0]!.chip).toBe("onAir");
    expect(presenceEntries(s, one("c", "reconnecting"))[2]!.chip).toBe("reconnecting");
    expect(presenceEntries(s, one("c", "ending"))[2]!.chip).toBe("ready");
    expect(presenceEntries(s, one(null, "live")).map((e) => e.chip)).toEqual(["online", "warming", "ready"]);
  });

  it("several presenters: every user with a live session is ON AIR; talking comes from live.levels per session", () => {
    const sessions = [
      { sessionId: "sa", userId: "a", state: "live" as const },
      { sessionId: "sc", userId: "c", state: "live" as const },
      { sessionId: "sc-old", userId: "c", state: "ending" as const },
    ];
    const entries = presenceEntries(s, sessions, { sc: true, "sc-old": true });
    expect(entries.map((e) => e.chip)).toEqual(["onAir", "warming", "onAir"]);
    expect(entries.map((e) => e.talking)).toEqual([false, false, true]);
    // A newer live session wins over the same user's reconnecting/ending one.
    expect(presenceEntries(s, [{ sessionId: "1", userId: "a", state: "reconnecting" }, { sessionId: "2", userId: "a", state: "live" }])[0]!.chip).toBe("onAir");
  });
});
