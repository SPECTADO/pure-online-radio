// GET /status/played: the Listeners page's "what played" list (last 6 h by default, at most 24 h, newest first).
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayedHistorySchema } from "@spectado/shared-types";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("../../redis/client.js", () => ({ redis: {}, getRedisUptimeSec: async () => null }));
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
vi.mock("@spectado/database", () => ({ prisma: { playbackHistoryEntry: { findMany } } }));
vi.mock("../../lib/storage.js", () => ({ getStorageStats: vi.fn(), isStorageHealthy: vi.fn() }));
vi.mock("../../nats/client.js", () => ({ getNatsUptimeSec: vi.fn(), isNatsConnected: vi.fn() }));
vi.mock("../icecast/icecastClient.js", () => ({ pollIcecast: vi.fn() }));
vi.mock("../settings/activeOutputs.js", () => ({ getActiveOutputs: vi.fn() }));
vi.mock("../settings/stationSettings.js", () => ({ ensureStationSettings: async () => ({ timeZone: "Europe/Prague" }) }));
vi.mock("../listeners/listenerService.js", () => ({ currentListeners: vi.fn() }));

const { statusRoutes } = await import("./status.routes.js");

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
beforeEach(() => findMany.mockReset());

const row = {
  id: "h1",
  mediaKind: "SONG",
  source: "CLOCK_WHEEL",
  titleSnapshot: "Song",
  artistSnapshot: "Artist",
  startedAt: new Date("2026-12-12T10:00:00.000Z"),
  endedAt: null,
  durationMs: 180_000,
  listenersAtStart: 4,
};

describe("GET /status/played", () => {
  it("returns the entries of the last 6 hours, newest first, with the snapshots as title and artist", async () => {
    findMany.mockResolvedValue([row]);
    const before = Date.now();
    const res = await fetch(`${base}/status/played`);
    expect(res.status).toBe(200);
    const body = PlayedHistorySchema.parse(await res.json());
    expect(body.hours).toBe(6);
    expect(body.timeZone).toBe("Europe/Prague");
    expect(body.items).toEqual([
      {
        id: "h1",
        mediaKind: "SONG",
        source: "CLOCK_WHEEL",
        title: "Song",
        artist: "Artist",
        startedAt: "2026-12-12T10:00:00.000Z",
        endedAt: null,
        durationMs: 180_000,
        listenersAtStart: 4,
      },
    ]);
    const args = findMany.mock.calls[0]![0] as { where: { startedAt: { gte: Date } }; orderBy: unknown };
    const from = args.where.startedAt.gte.getTime();
    expect(from).toBeGreaterThanOrEqual(before - 6 * 3_600_000 - 1000);
    expect(from).toBeLessThanOrEqual(Date.now() - 6 * 3_600_000);
    expect(args.orderBy).toEqual([{ startedAt: "desc" }, { id: "desc" }]);
  });

  it("clamps the window to 24 hours and refuses nonsense", async () => {
    findMany.mockResolvedValue([]);
    expect(((await (await fetch(`${base}/status/played?hours=100`)).json()) as { hours: number }).hours).toBe(24);
    expect((await fetch(`${base}/status/played?hours=0`)).status).toBe(400);
  });
});
