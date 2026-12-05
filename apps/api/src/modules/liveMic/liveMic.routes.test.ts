import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LIVE_MIC_START_ALREADY_ACTIVE_ERROR } from "@spectado/shared-types";

const publishStart = vi.fn();
const publishStop = vi.fn();
const publishVolume = vi.fn();
const settingsUpdate = vi.fn();

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../middleware/auth.js", () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: "u1", username: "alice", role: "MANAGER" };
    next();
  },
  requireRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../../nats/publishers.js", () => ({
  publishLiveStartCommand: (...a: unknown[]) => publishStart(...a),
  publishLiveStopCommand: (...a: unknown[]) => publishStop(...a),
  publishLiveMusicVolumeCommand: (...a: unknown[]) => publishVolume(...a),
}));
vi.mock("@spectado/database", () => ({
  prisma: { stationSettings: { update: (...a: unknown[]) => settingsUpdate(...a) } },
}));
vi.mock("../settings/stationSettings.js", () => ({
  ensureStationSettings: async () => ({ id: "s1", liveMusicVolume: 0.45 }),
}));

const { liveMicRoutes } = await import("./liveMic.routes.js");
const state = await import("./liveMicSessionState.js");

const app = express();
app.use(express.json());
app.use("/live-mic", liveMicRoutes);
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: err.message });
});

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

/** Minimal supertest-style helper: request(app).get/post(path).send(body). */
const request = (_app: unknown) => {
  const call = (method: string, path: string) => {
    let body: unknown;
    const exec = async () => {
      const r = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : {} } as { status: number; body: any };
    };
    const thenable = {
      send(b: unknown) {
        body = b;
        return thenable;
      },
      then: (f: (v: { status: number; body: any }) => unknown, r?: (e: unknown) => unknown) => exec().then(f, r),
    };
    return thenable;
  };
  return { get: (p: string) => call("GET", p), post: (p: string) => call("POST", p) };
};

const info = (id: string, state: "live" | "ending" = "live") => ({
  sessionId: id,
  userId: "u2",
  userName: "bob",
  startedAt: "2026-12-05T10:00:00.000Z",
  expiresAt: "2026-12-05T16:00:00.000Z",
  state,
});
const report = (id: string | null, sessionState: "live" | "ending" = "live") =>
  state.applyLiveSnapshot({ session: id ? info(id, sessionState) : null, musicVolume: 0.3 }, new Date().toISOString());

beforeEach(() => {
  publishStart.mockReset().mockImplementation(async (p: { sessionId: string }) => {
    // Simulate the encoder reporting the session shortly after the command.
    setTimeout(() => report(p.sessionId), 10);
  });
  publishStop.mockReset().mockResolvedValue({});
  publishVolume.mockReset().mockResolvedValue({ commandId: "c1" });
  settingsUpdate.mockReset().mockResolvedValue({});
});
afterEach(() => state.resetLiveMicState());

describe("live mic routes", () => {
  it("GET /state returns the mirrored session and persisted volume", async () => {
    report("x");
    const res = await request(app).get("/live-mic/state");
    expect(res.status).toBe(200);
    expect(res.body.session.sessionId).toBe("x");
    expect(res.body.musicVolume).toBe(0.45);
  });

  it("POST /session returns 201 with ws path (no token in it) once the encoder reports", async () => {
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(201);
    expect(res.body.wsPath).toBe(`/live-mic/${res.body.sessionId}`);
    expect(res.body.token).toMatch(/^[0-9a-f]{48}$/);
    expect(res.body.musicVolume).toBe(0.45);
    expect(publishStart).toHaveBeenCalledWith(
      expect.objectContaining({ userName: "alice", musicVolume: 0.45, takeOver: false }),
    );
  });

  it("POST /session answers 409 with the active session when someone is on air", async () => {
    report("busy");
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(409);
    expect(res.body.active).toEqual({ sessionId: "busy", userName: "bob", startedAt: info("busy").startedAt });
    expect(publishStart).not.toHaveBeenCalled();
  });

  it("POST /session with takeOver publishes despite an active session", async () => {
    report("busy");
    const res = await request(app).post("/live-mic/session").send({ takeOver: true });
    expect(res.status).toBe(201);
    expect(publishStart).toHaveBeenCalledWith(expect.objectContaining({ takeOver: true }));
  });

  it("POST /session answers 503 and sends a stop when the encoder never reports", { timeout: 10_000 }, async () => {
    publishStart.mockResolvedValue({});
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(503);
    expect(publishStop).toHaveBeenCalledTimes(1);
    const started = publishStart.mock.calls[0]![0] as { sessionId: string };
    expect(publishStop).toHaveBeenCalledWith({ sessionId: started.sessionId, userId: "u1" });
  });

  it("POST /session is not blocked by a session that is only ending (draining)", async () => {
    report("old", "ending");
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(201);
    expect(publishStart).toHaveBeenCalledWith(expect.objectContaining({ takeOver: false }));
  });

  it("POST /session answers 409 at once when the encoder refuses because someone the api had not seen is on air", async () => {
    // Mirror empty (e.g. just after an api restart). The encoder publishes its live.state and then acks the
    // refusal; on separate subjects the state can still be delivered after the ack, which is the case here.
    publishStart.mockImplementation(async (p: { commandId: string }) => {
      // Ack delivered while the publish is still being audited -- the wait must already be registered.
      state.applyCommandAck({
        commandId: p.commandId,
        ok: false,
        error: `${LIVE_MIC_START_ALREADY_ACTIVE_ERROR} (busy, bob)`,
      });
      setTimeout(() => report("busy"), 30);
    });
    const t0 = Date.now();
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(409);
    expect(res.body.active.sessionId).toBe("busy");
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(publishStop).not.toHaveBeenCalled();
  });

  it("POST /session answers a plain 409 (not 503 with the raw refusal) if the busy encoder's state never arrives", async () => {
    publishStart.mockImplementation(async (p: { commandId: string }) => {
      state.applyCommandAck({ commandId: p.commandId, ok: false, error: `${LIVE_MIC_START_ALREADY_ACTIVE_ERROR} (busy, bob)` });
    });
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(409);
    expect(res.body.error).not.toContain("refused");
  });

  it("POST /session answers 503 at once when the encoder refuses for another reason", async () => {
    publishStart.mockImplementation(async (p: { commandId: string }) => {
      setTimeout(() => state.applyCommandAck({ commandId: p.commandId, ok: false, error: "live mic session already expired" }), 5);
    });
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("already expired");
    expect(publishStop).not.toHaveBeenCalled();
  });

  it("POST /session answers 500 when the publish itself fails, without waiting for the encoder", async () => {
    publishStart.mockRejectedValue(new Error("nats down"));
    const t0 = Date.now();
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(500);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("POST /stop stops the active session, 404 when none", async () => {
    expect((await request(app).post("/live-mic/stop")).status).toBe(404);
    report("s1");
    const res = await request(app).post("/live-mic/stop");
    expect(res.status).toBe(200);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s1", userId: "u1" });
  });

  it("POST /session/:id/stop is 409 when :id is not the active session", async () => {
    report("s1");
    expect((await request(app).post("/live-mic/session/other/stop")).status).toBe(409);
    expect(publishStop).not.toHaveBeenCalled();
    expect((await request(app).post("/live-mic/session/s1/stop")).status).toBe(200);
    expect(publishStop).toHaveBeenCalledTimes(1);
  });

  it("POST /music-volume persists and publishes; rejects out-of-range", async () => {
    const ok = await request(app).post("/live-mic/music-volume").send({ volume: 0.2 });
    expect(ok.status).toBe(200);
    expect(settingsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ liveMusicVolume: 0.2 }) }),
    );
    expect(publishVolume).toHaveBeenCalledWith({ volume: 0.2, userId: "u1" });
    expect((await request(app).post("/live-mic/music-volume").send({ volume: 2 })).status).toBe(400);
  });
});
