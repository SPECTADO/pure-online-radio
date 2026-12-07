// State-machine tests for the live-mic store's "Mic ready" (pre-warm) hold and the ON AIR warm-up countdown
// (ADR-0011 amendment). The engine, api, NATS and websocket link are fakes; the engine fake keeps the real engine's
// hold semantics (one capture shared by every holder, closed by the last release -- the real engine's own tests cover
// that) and Safari's warm-up as "capture age < warmupMs".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  type Listener = (detail: unknown) => void;

  class FakeEngine {
    holds = new Set<string>();
    capture: { deviceId: string; openedAt: number } | null = null;
    deviceId = "";
    gumCalls = 0;
    closes = 0;
    listeners = new Map<string, Set<Listener>>();
    constructor(readonly captureWarmupMs: number) {}

    get hasInput() {
      return this.capture !== null;
    }
    get inputMuted() {
      return false;
    }
    get contextState() {
      return this.capture ? "running" : "closed";
    }
    readonly deviceFellBack = false;
    inputError: Error | null = null;
    insertError: Error | null = null;

    on(type: string, listener: Listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(listener);
      return () => this.listeners.get(type)!.delete(listener);
    }
    emit(type: string, detail: unknown) {
      for (const listener of this.listeners.get(type) ?? []) listener(detail);
    }
    private open(deviceId: string) {
      this.gumCalls++;
      this.deviceId = deviceId;
      this.capture = { deviceId, openedAt: Date.now() };
      this.emit("input", { deviceId, active: true, muted: false, error: null });
    }
    async acquireInput(holder: string, deviceId: string = this.deviceId) {
      this.holds.add(holder);
      if (!this.capture || this.capture.deviceId !== deviceId) this.open(deviceId);
      await Promise.resolve();
      return this.holds.has(holder) && this.hasInput;
    }
    async setInputDevice(deviceId: string) {
      if (this.capture?.deviceId !== deviceId) this.open(deviceId);
      return true;
    }
    releaseHold(holder: string) {
      if (!this.holds.delete(holder)) return;
      if (this.holds.size === 0) {
        this.capture = null;
        this.closes++;
      }
    }
    hasHold(holder: string) {
      return this.holds.has(holder);
    }
    captureWarmupRemainingMs(now: number = Date.now()) {
      if (!this.capture || !(this.captureWarmupMs > 0)) return 0;
      return Math.max(0, this.captureWarmupMs - (now - this.capture.openedAt));
    }
    async ensureInsertReady() {
      return true;
    }
    async ensureRunning() {
      return true;
    }
    async resume() {
      return "running";
    }
    createIngestTap() {
      return {};
    }
    setMicVolume() {}
    setVoiceProcessing() {}
  }

  const state = {
    engine: new FakeEngine(0),
    sessionPosts: 0,
    links: [] as Array<{
      closed: boolean;
      options: { onEnding: (message: { reason: string }) => void; onTerminal: (code: number | null) => void };
    }>,
    /** Every POST: path and body. */
    posts: [] as Array<{ path: string; body: unknown }>,
    /** What GET /live-mic/state answers. */
    getResult: { sessions: [], session: null, musicVolume: 0.3 } as unknown,
    /** When set, POST /live-mic/session throws it. */
    sessionError: null as Error | null,
    nats: new Map<string, (data: unknown) => void>(),
  };
  return { FakeEngine, state };
});

vi.mock("./audio/broadcastAudioEngine", () => ({ getBroadcastEngine: () => h.state.engine }));
vi.mock("./useAudioInputDevices", () => ({ notifyAudioPermissionGranted: () => {} }));
const presenceReports = vi.hoisted(() => [] as string[]);
vi.mock("./presenceStore", () => ({ reportMicReady: (state: string) => presenceReports.push(state) }));
vi.mock("./natsClient", () => ({
  natsClient: {
    onMessage: (subject: string, handler: (data: unknown) => void) => {
      h.state.nats.set(subject, handler);
      return () => h.state.nats.delete(subject);
    },
    onStatusChange: () => () => {},
  },
}));
vi.mock("./apiClient", () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message = "error",
      public status = 500,
      public body: unknown = null,
    ) {
      super(message);
    }
  },
  apiUrl: (path: string) => path,
  apiClient: {
    get: async () => h.state.getResult,
    post: async (path: string, body?: unknown) => {
      h.state.posts.push({ path, body });
      if (path === "/live-mic/session") {
        if (h.state.sessionError) throw h.state.sessionError;
        h.state.sessionPosts++;
        return { sessionId: `s${h.state.sessionPosts}`, token: "t", wsPath: "/ws" };
      }
      return {};
    },
  },
}));
vi.mock("./liveMicBroadcast", () => ({
  liveMicUnsupportedReason: () => null,
  pickLiveMicFormat: () => ({ format: "webm-opus" }),
  liveMicSocketUrl: (path: string) => path,
  describeCaptureError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  LiveMicLink: class {
    isReady = false;
    closed = false;
    constructor(
      readonly options: {
        onReady: () => void;
        onEnding: (message: { reason: string }) => void;
        onTerminal: (code: number | null, error?: Error) => void;
      },
    ) {
      h.state.links.push(this);
    }
    connect() {
      this.isReady = true;
      queueMicrotask(() => this.options.onReady());
    }
    async bye() {
      return true;
    }
    byeNow() {
      return true;
    }
    close() {
      this.closed = true;
    }
  },
}));

type Store = typeof import("./liveMicStore");
let mod: Store;
const store = () => mod.useLiveMicStore.getState();
const holders = () => Array.from(h.state.engine.holds).sort();

/** Lets the store's promise chains run (the fakes resolve in microtasks). */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function setup(warmupMs: number): Promise<void> {
  h.state.engine = new h.FakeEngine(warmupMs);
  h.state.sessionPosts = 0;
  h.state.links = [];
  h.state.posts = [];
  h.state.getResult = { sessions: [], session: null, musicVolume: 0.3 };
  h.state.sessionError = null;
  h.state.nats = new Map();
  vi.resetModules();
  mod = await import("./liveMicStore");
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const SAFARI_WARMUP = 5_500;

describe("warmupCountdownSeconds", () => {
  it("rounds up and never shows 0 while still warming", async () => {
    await setup(0);
    expect(mod.warmupCountdownSeconds(5_500)).toBe(6);
    expect(mod.warmupCountdownSeconds(4_000)).toBe(4);
    expect(mod.warmupCountdownSeconds(1)).toBe(1);
    expect(mod.warmupCountdownSeconds(0)).toBe(0);
  });
});

describe("Mic ready", () => {
  it("reports its presence state: warming while opening and warming up, then ready, then off", async () => {
    await setup(SAFARI_WARMUP);
    presenceReports.length = 0;
    await store().startMicReady();
    await vi.advanceTimersByTimeAsync(SAFARI_WARMUP);
    store().releaseMicReady();
    // reportMicReady itself drops repeats; the distinct sequence is what presence sees.
    const distinct = presenceReports.filter((s, i) => i === 0 || presenceReports[i - 1] !== s);
    expect(distinct).toEqual(["warming", "ready", "off"]);
    expect(mod.presenceMicReadyOf({ micReady: "on", warmupRemainingMs: 0 })).toBe("ready");
    expect(mod.presenceMicReadyOf({ micReady: "opening", warmupRemainingMs: 0 })).toBe("warming");
  });

  it("takes its own hold without going on air; in Chrome it is ready at once; Release closes the mic", async () => {
    await setup(0);
    const ready = store().startMicReady();
    expect(store().micReady).toBe("opening");
    await ready;
    expect(store().micReady).toBe("on");
    expect(store().warmupRemainingMs).toBe(0);
    expect(store().phase).toBe("idle");
    expect(holders()).toEqual([mod.READY_HOLDER]);
    expect(h.state.sessionPosts).toBe(0);

    store().releaseMicReady();
    expect(store().micReady).toBe("off");
    expect(h.state.engine.hasInput).toBe(false);
    expect(h.state.engine.closes).toBe(1);
  });

  it("Safari: counts the warm-up down, then ON AIR is instant (no countdown)", async () => {
    await setup(SAFARI_WARMUP);
    await store().startMicReady();
    expect(store().micReady).toBe("on");
    expect(store().warmupRemainingMs).toBe(SAFARI_WARMUP);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store().warmupRemainingMs).toBe(3_500);
    expect(mod.warmupCountdownSeconds(store().warmupRemainingMs)).toBe(4);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(store().warmupRemainingMs).toBe(0);
    expect(vi.getTimerCount()).toBe(0); // the countdown ticker stopped

    const warmingFlags: boolean[] = [];
    const unsub = mod.useLiveMicStore.subscribe((s) => warmingFlags.push(s.warmingUp));
    await store().goLive();
    await flush();
    unsub();
    expect(store().phase).toBe("live");
    expect(warmingFlags).not.toContain(true);
    expect(h.state.engine.gumCalls).toBe(1); // joined the warm capture
    expect(holders()).toEqual([mod.MIC_HOLDER, mod.READY_HOLDER]);
  });

  it("a device switch re-warms with a new countdown", async () => {
    await setup(SAFARI_WARMUP);
    await store().startMicReady();
    await vi.advanceTimersByTimeAsync(SAFARI_WARMUP);
    expect(store().warmupRemainingMs).toBe(0);
    store().setDeviceId("dev-2");
    await flush();
    expect(store().micReady).toBe("on");
    expect(store().warmupRemainingMs).toBe(SAFARI_WARMUP);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store().warmupRemainingMs).toBe(4_500);
  });

  it("releasing while it is still opening cancels it", async () => {
    await setup(0);
    const ready = store().startMicReady();
    store().releaseMicReady();
    await ready;
    expect(store().micReady).toBe("off");
    expect(h.state.engine.hasInput).toBe(false);
  });

  it("leaving the page releases it", async () => {
    const handlers: Record<string, (event: unknown) => void> = {};
    vi.stubGlobal("window", {
      addEventListener: (type: string, handler: (event: unknown) => void) => (handlers[type] = handler),
      removeEventListener: () => {},
    });
    try {
      await setup(0);
      const dispose = store().init();
      await store().startMicReady();
      handlers.pagehide!({});
      expect(store().micReady).toBe("off");
      expect(h.state.engine.hasInput).toBe(false);
      dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("ON AIR without Mic ready", () => {
  it("Chrome: no warm-up, straight on air", async () => {
    await setup(0);
    await store().goLive();
    await flush();
    expect(store().phase).toBe("live");
    expect(store().warmingUp).toBe(false);
    expect(h.state.sessionPosts).toBe(1);
  });

  it("Safari: counts down at least every 0.5 s, then goes on air by itself", async () => {
    await setup(SAFARI_WARMUP);
    void store().goLive();
    await flush();
    expect(store().phase).toBe("acquiring");
    expect(store().warmingUp).toBe(true);
    const seconds: number[] = [mod.warmupCountdownSeconds(store().warmupRemainingMs)];
    for (let t = 0; t < SAFARI_WARMUP - 500; t += 500) {
      await vi.advanceTimersByTimeAsync(500);
      expect(store().phase).toBe("acquiring");
      const s = mod.warmupCountdownSeconds(store().warmupRemainingMs);
      if (s !== seconds.at(-1)) seconds.push(s);
    }
    expect(seconds).toEqual([6, 5, 4, 3, 2, 1]);
    expect(h.state.sessionPosts).toBe(0); // no session while warming up
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(store().warmingUp).toBe(false);
    expect(store().phase).toBe("live");
    expect(h.state.sessionPosts).toBe(1);
  });

  it("cancel during the countdown: nothing goes on air and the open mic stays ready (still warming)", async () => {
    await setup(SAFARI_WARMUP);
    void store().goLive();
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    await store().stopLocal();
    expect(store().phase).toBe("idle");
    expect(store().warmingUp).toBe(false);
    expect(store().micReady).toBe("on");
    expect(holders()).toEqual([mod.READY_HOLDER]);
    expect(store().warmupRemainingMs).toBe(4_500);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.state.sessionPosts).toBe(0);
    expect(store().warmupRemainingMs).toBe(0);
  });

  it("after OFF AIR the capture stays warm, so the next ON AIR is instant", async () => {
    await setup(SAFARI_WARMUP);
    void store().goLive();
    await vi.advanceTimersByTimeAsync(SAFARI_WARMUP);
    await flush();
    expect(store().phase).toBe("live");
    expect(store().micReady).toBe("off"); // going on air does not by itself show Mic ready

    await store().stopLocal();
    expect(store().phase).toBe("idle");
    expect(store().micReady).toBe("on");
    expect(holders()).toEqual([mod.READY_HOLDER]);
    expect(h.state.engine.hasInput).toBe(true);

    await store().goLive();
    await flush();
    expect(store().phase).toBe("live");
    expect(store().warmingUp).toBe(false);
    expect(h.state.engine.gumCalls).toBe(1);
  });
});

describe("holds interplay", () => {
  it("Release closes the capture only when no other hold remains", async () => {
    await setup(0);
    const engine = h.state.engine;
    // The header monitor's "hear my mic" holds it too.
    await engine.acquireInput("monitor");
    await store().startMicReady();
    store().releaseMicReady();
    expect(engine.hasInput).toBe(true);
    engine.releaseHold("monitor");
    expect(engine.hasInput).toBe(false);

    // Mic ready + Test microphone: stopping the test keeps the ready mic; Release then closes it.
    await store().startMicReady();
    await store().startTest();
    expect(holders()).toEqual([mod.MIC_HOLDER, mod.READY_HOLDER]);
    store().stopTest();
    expect(engine.hasInput).toBe(true);
    store().releaseMicReady();
    expect(engine.hasInput).toBe(false);

    // Mic ready + on air: Release (not offered in the UI while on air) never takes the mic off air.
    await store().startMicReady();
    await store().goLive();
    await flush();
    store().releaseMicReady();
    expect(store().phase).toBe("live");
    expect(engine.hasInput).toBe(true);
    expect(holders()).toEqual([mod.MIC_HOLDER]);
  });

  it("a mic test alone still closes the mic when it stops (no Mic ready)", async () => {
    await setup(0);
    await store().startTest();
    store().stopTest();
    expect(store().micReady).toBe("off");
    expect(h.state.engine.hasInput).toBe(false);
  });
});

describe("several presenters", () => {
  const TS = "2026-12-07T12:00:00.000Z";
  beforeEach(() => {
    vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const info = (sessionId: string, userId: string, state: "live" | "ending" = "live") => ({
    sessionId,
    userId,
    userName: userId,
    startedAt: TS,
    expiresAt: TS,
    state,
  });

  it("keeps every session from live.state (no deprecated `session` kept) and upgrades a legacy GET body", async () => {
    await setup(0);
    h.state.getResult = { session: info("legacy", "u9"), musicVolume: 0.3 };
    const off = store().init();
    await flush();
    expect(store().server).toEqual({ sessions: [info("legacy", "u9")], musicVolume: 0.3 });
    h.state.nats.get("radio.encoder.status.live.state")!({
      ts: TS,
      sessions: [info("a", "u1"), info("b", "u2")],
      session: info("a", "u1"),
      musicVolume: 0.4,
    });
    expect(store().server).toEqual({ sessions: [info("a", "u1"), info("b", "u2")], musicVolume: 0.4 });
    off();
  });

  it("follows live.levels talking flags and drops them for sessions that are gone", async () => {
    await setup(0);
    const off = store().init();
    await flush();
    const state = h.state.nats.get("radio.encoder.status.live.state")!;
    state({ ts: TS, sessions: [info("a", "u1"), info("b", "u2")], musicVolume: 0.3 });
    h.state.nats.get("radio.encoder.status.live.levels")!({
      ts: TS,
      sessions: [
        { sessionId: "a", userId: "u1", talking: false },
        { sessionId: "b", userId: "u2", talking: true },
      ],
    });
    expect(store().talking).toEqual({ a: false, b: true });
    state({ ts: TS, sessions: [info("a", "u1")], musicVolume: 0.3 });
    expect(store().talking).toEqual({ a: false });
    off();
  });

  it("stopMine stops only the user's own sessions (other tabs); stopSession stops exactly one", async () => {
    await setup(0);
    mod.useLiveMicStore.setState({
      server: { sessions: [info("mine", "u1"), info("theirs", "u2"), info("old", "u1", "ending")], musicVolume: 0.3 },
    });
    await store().stopMine("u1");
    expect(h.state.posts.map((p) => p.path)).toEqual(["/live-mic/session/mine/stop"]);
    await store().stopSession("theirs");
    expect(h.state.posts.map((p) => p.path)).toEqual(["/live-mic/session/mine/stop", "/live-mic/session/theirs/stop"]);
    // Never the old "stop whatever is on air" endpoint.
    expect(h.state.posts.some((p) => p.path === "/live-mic/stop")).toBe(false);
  });

  it("goLive sends replaceSessionId; a 409 capReached keeps the conflict for the Replace buttons", async () => {
    await setup(0);
    const { ApiError } = await import("./apiClient");
    const body = {
      error: "full",
      reason: "capReached",
      max: 4,
      sessions: ["A", "B", "C", "D"].map((n, i) => ({ sessionId: `s${i}`, userId: `u${i}`, userName: n, startedAt: TS })),
    };
    h.state.sessionError = new (ApiError as unknown as new (m: string, s: number, b: unknown) => Error)("full", 409, body);
    await store().goLive();
    await flush();
    expect(store().phase).toBe("error");
    expect(store().error).toContain("A, B, C, D are on air (at most 4 presenters at once)");
    expect(store().conflict?.sessions).toHaveLength(4);

    h.state.sessionError = null;
    await store().goLive({ replaceSessionId: "s2" });
    await flush();
    expect(h.state.posts.filter((p) => p.path === "/live-mic/session").at(-1)!.body).toEqual({ replaceSessionId: "s2" });
    expect(store().conflict).toBeNull();
    expect(store().phase).toBe("live");
  });

  it.each([
    ["replaced by your new session", "Your broadcast continues in your other tab or device."],
    ["stopped", "The broadcast was stopped elsewhere (another user, or your other tab or device)."],
  ])("a 4008 close after ending %j tells the presenter why, without stopping the session again", async (reason, text) => {
    await setup(0);
    await store().goLive();
    await flush();
    expect(store().phase).toBe("live");
    const link = h.state.links.at(-1)!;
    link.options.onEnding({ reason });
    link.options.onTerminal(4008);
    await flush();
    expect(store().phase).not.toBe("live");
    expect(store().error).toBe(text);
    expect(h.state.posts.some((p) => p.path.endsWith("/stop"))).toBe(false);
  });

  it("describeConflict handles replaceGone and a legacy `active`-only body", async () => {
    await setup(0);
    expect(mod.describeConflict({ error: "x", reason: "replaceGone" })).toContain("no longer on air");
    expect(mod.describeConflict({ error: "x", active: { sessionId: "s", userName: "Bob", startedAt: TS } })).toContain("Bob is on air");
  });
});
