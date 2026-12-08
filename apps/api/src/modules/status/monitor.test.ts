import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MonitorSnapshotResponseSchema, type MonitorState } from "@spectado/shared-types";

/** In-memory stand-in for the two Redis calls the cache makes. */
const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../../redis/client.js", () => ({
  redis: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    },
  },
  getRedisUptimeSec: async () => null,
}));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../middleware/auth.js", () => {
  const pass = () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next();
  return {
    requireAuth: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    requirePermission: pass,
    requireAnyPermission: pass,
  };
});
vi.mock("../../middleware/internalOnly.js", () => ({ internalOnly: vi.fn() }));
vi.mock("@spectado/database", () => ({ prisma: {} }));
vi.mock("../../lib/storage.js", () => ({ getStorageStats: vi.fn(), isStorageHealthy: vi.fn() }));
vi.mock("../../nats/client.js", () => ({ getNatsUptimeSec: vi.fn(), isNatsConnected: vi.fn() }));
vi.mock("../icecast/icecastClient.js", () => ({ pollIcecast: vi.fn() }));
vi.mock("../settings/activeOutputs.js", () => ({ getActiveOutputs: vi.fn(async () => ({ hls: null, icecast: null })) }));
vi.mock("../listeners/listenerService.js", () => ({
  currentListeners: () => ({ listeners: 4, hls: 3, icecast: 1, at: "2026-12-07T12:00:10.000Z" }),
}));

const { statusRoutes } = await import("./status.routes.js");
const { getMonitorState, setMonitorState } = await import("./monitorCache.js");

const state: MonitorState = {
  ts: "2026-12-06T10:00:05.000Z",
  seq: 7,
  primary: {
    kind: "track",
    track: {
      mediaKind: "SONG",
      mediaId: "song-1",
      title: "Song",
      startedAt: "2026-12-06T10:00:00.000Z",
      startOffsetMs: 1_000,
      fileDurationMs: 180_000,
      fadeInMs: 0,
    },
    outgoing: null,
  },
  jingle: null,
  mic: { active: false, ducked: false, musicVolume: 0.3 },
};

const app = express();
app.use("/status", statusRoutes);

let server: Server;
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => {
  server.close(() => resolve());
}));
beforeEach(() => store.clear());

describe("monitorCache", () => {
  it("round-trips the state with its receive time", async () => {
    await setMonitorState(state, new Date("2026-12-06T10:00:05.010Z"));
    expect(await getMonitorState()).toEqual({ state, receivedAt: "2026-12-06T10:00:05.010Z" });
  });

  it("returns null when empty or malformed", async () => {
    expect(await getMonitorState()).toBeNull();
    store.set("monitor:current", "not json");
    expect(await getMonitorState()).toBeNull();
    store.set("monitor:current", JSON.stringify({ state: { ...state, seq: -1 }, receivedAt: "2026-12-06T10:00:05.010Z" }));
    expect(await getMonitorState()).toBeNull();
    store.set("monitor:current", JSON.stringify({ state }));
    expect(await getMonitorState()).toBeNull();
  });
});

describe("GET /status/monitor", () => {
  it("returns serverTime and nulls before the first message, uncached", async () => {
    const before = Date.now();
    const r = await fetch(`${base}/status/monitor`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = MonitorSnapshotResponseSchema.parse(await r.json());
    expect(body.state).toBeNull();
    expect(body.receivedAt).toBeNull();
    const serverMs = Date.parse(body.serverTime);
    expect(serverMs).toBeGreaterThanOrEqual(before);
    expect(serverMs).toBeLessThanOrEqual(Date.now());
  });

  it("returns the cached state", async () => {
    await setMonitorState(state, new Date("2026-12-06T10:00:05.010Z"));
    const body = MonitorSnapshotResponseSchema.parse(await (await fetch(`${base}/status/monitor`)).json());
    expect(body.state).toEqual(state);
    expect(body.receivedAt).toBe("2026-12-06T10:00:05.010Z");
  });
});

describe("GET /status/listeners", () => {
  it("returns the live count, uncached", async () => {
    const r = await fetch(`${base}/status/listeners`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ listeners: 4, hls: 3, icecast: 1, at: "2026-12-07T12:00:10.000Z" });
  });
});

describe("encoderOutputHealth", () => {
  const off = { running: false, healthy: false, runningSettings: null, error: null };
  const hls = { running: true, healthy: true, runningSettings: null, error: null };
  const outputs = (o: Record<string, unknown>) => ({ outputs: { hls: off, icecast: off, ...o } }) as never;

  it("is ok when every running output is healthy without an error", async () => {
    const { encoderOutputHealth } = await import("./status.routes.js");
    expect(encoderOutputHealth(outputs({ hls }))).toEqual({ health: "ok", message: null });
    expect(encoderOutputHealth(outputs({ icecast: hls }))).toEqual({ health: "ok", message: null });
  });

  it("warns (not an outage) when no output runs", async () => {
    const { encoderOutputHealth } = await import("./status.routes.js");
    expect(encoderOutputHealth(outputs({}))).toEqual({
      health: "degraded",
      message: "No output enabled: the station is not broadcasting",
    });
    // Enabled but refused: "No output enabled" would contradict the reason that follows.
    const refused = { ...off, error: "ICECAST_SOURCE_PASSWORD is not set" };
    expect(encoderOutputHealth(outputs({ icecast: refused })).message).toBe(
      "No output is running: the station is not broadcasting; ICECAST_SOURCE_PASSWORD is not set",
    );
  });

  it("is degraded with the refusal while Icecast does not run", async () => {
    const { encoderOutputHealth } = await import("./status.routes.js");
    const refused = { ...off, error: "ICECAST_SOURCE_PASSWORD is not set" };
    expect(encoderOutputHealth(outputs({ hls, icecast: refused }))).toEqual({
      health: "degraded",
      message: "ICECAST_SOURCE_PASSWORD is not set",
    });
  });

  it("names the output and the encoder's reason when a running output is unhealthy", async () => {
    const { encoderOutputHealth } = await import("./status.routes.js");
    const icecast = { running: true, healthy: false, runningSettings: null, error: "Icecast push failed, retrying: 401" };
    expect(encoderOutputHealth(outputs({ hls, icecast }))).toEqual({
      health: "degraded",
      message: "Icecast push unhealthy (no progress, reconnecting): Icecast push failed, retrying: 401",
    });
    expect(encoderOutputHealth(outputs({ hls: { ...hls, healthy: false } })).message).toBe("HLS writer unhealthy");
  });
});
