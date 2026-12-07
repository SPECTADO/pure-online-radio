import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ALL_PERMISSIONS,
  LIVE_MIC_MAX_SESSIONS,
  LIVE_MIC_START_ALREADY_ACTIVE_ERROR,
  LIVE_MIC_START_CAP_REACHED_ERROR,
  type LiveSessionInfo,
  type Permission,
} from "@spectado/shared-types";

const publishStart = vi.fn();
const publishStop = vi.fn();
const publishVolume = vi.fn();
const settingsUpdate = vi.fn();

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
// Who the request runs as; tests narrow it to check the ownership rules (ADR-0014).
let currentPermissions: string[] = [...ALL_PERMISSIONS];
vi.mock("../../config/env.js", () => ({ config: { encoderCallbackToken: "t", jwt: { secret: "s", accessTtl: "15m", refreshTtl: "7d" } } }));
vi.mock("../../middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../middleware/auth.js")>()),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = {
      id: "u1",
      username: "alice",
      displayName: null,
      role: "MANAGER",
      permissions: currentPermissions as Permission[],
      sessionVersion: 0,
    };
    next();
  },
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

type S = "connecting" | "live" | "reconnecting" | "ending";
const info = (id: string, sessionState: S = "live", userId: string | null = "u2", userName = "bob"): LiveSessionInfo => ({
  sessionId: id,
  userId,
  userName,
  startedAt: "2026-12-05T10:00:00.000Z",
  expiresAt: "2026-12-05T16:00:00.000Z",
  state: sessionState,
});

/** What the fake encoder holds; every change is "published" into the api's mirror. */
let encoder: LiveSessionInfo[] = [];
const publishEncoder = () => state.applyLiveSnapshot({ sessions: [...encoder], musicVolume: 0.3 }, new Date().toISOString());
/** Puts sessions on the fake encoder and reports them. */
const onAir = (...sessions: LiveSessionInfo[]) => {
  encoder = sessions;
  publishEncoder();
};

beforeEach(() => {
  encoder = [];
  publishStart.mockReset().mockImplementation(
    async (p: { sessionId: string; userId: string | null; replaceSessionId: string | null }) => {
      // Simulate the multi-session encoder reporting the session shortly after the command: the same user's
      // session and the replaced one go away.
      setTimeout(() => {
        encoder = encoder.filter((s) => s.userId !== p.userId && s.sessionId !== p.replaceSessionId);
        encoder.push(info(p.sessionId, "connecting", p.userId, "alice"));
        publishEncoder();
      }, 10);
    },
  );
  publishStop.mockReset().mockResolvedValue({});
  publishVolume.mockReset().mockResolvedValue({ commandId: "c1" });
  settingsUpdate.mockReset().mockResolvedValue({});
});
afterEach(() => {
  state.resetLiveMicState();
  currentPermissions = [...ALL_PERMISSIONS];
});

const others = (n: number) => Array.from({ length: n }, (_, i) => info(`o${i}`, "live", `other${i}`, `user${i}`));

describe("live mic routes", () => {
  it("GET /state returns every mirrored session (plus the legacy `session`) and the persisted volume", async () => {
    onAir(info("x"), info("y", "live", "u3", "cid"));
    const res = await request(app).get("/live-mic/state");
    expect(res.status).toBe(200);
    expect(res.body.sessions.map((s: LiveSessionInfo) => s.sessionId)).toEqual(["x", "y"]);
    expect(res.body.session.sessionId).toBe("x");
    expect(res.body.musicVolume).toBe(0.45);
  });

  it("the mirror accepts a pre-0.4.0 encoder's single `session` (one-release compatibility)", async () => {
    const { LiveStateStatusSchema } = await import("@spectado/shared-types");
    const parsed = LiveStateStatusSchema.parse({ ts: new Date().toISOString(), session: info("legacy"), musicVolume: 0.3 });
    state.applyLiveSnapshot(parsed, parsed.ts);
    const res = await request(app).get("/live-mic/state");
    expect(res.body.sessions.map((s: LiveSessionInfo) => s.sessionId)).toEqual(["legacy"]);
  });

  it("POST /session returns 201 with ws path (no token in it) once the encoder reports", async () => {
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(201);
    expect(res.body.wsPath).toBe(`/live-mic/${res.body.sessionId}`);
    expect(res.body.token).toMatch(/^[0-9a-f]{48}$/);
    expect(res.body.musicVolume).toBe(0.45);
    expect(publishStart).toHaveBeenCalledWith(
      expect.objectContaining({ userName: "alice", musicVolume: 0.45, takeOver: false, replaceSessionId: null }),
    );
  });

  it("POST /session goes on air next to someone else (several presenters), no takeOver", async () => {
    onAir(info("bobs"));
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(201);
    expect(publishStart).toHaveBeenCalledWith(expect.objectContaining({ takeOver: false, replaceSessionId: null }));
    const after = await request(app).get("/live-mic/state");
    expect(after.body.sessions.map((s: LiveSessionInfo) => s.sessionId)).toEqual(["bobs", res.body.sessionId]);
  });

  it("POST /session replaces the caller's own session (another tab) without any flag", async () => {
    onAir(info("mine", "live", "u1", "alice"));
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(201);
    // takeOver=true only for a pre-0.4.0 encoder, and only because everything on air is the caller's own.
    expect(publishStart).toHaveBeenCalledWith(expect.objectContaining({ takeOver: true, replaceSessionId: null }));
  });

  it(`POST /session answers 409 capReached (listing everyone) when ${LIVE_MIC_MAX_SESSIONS} others are on air`, async () => {
    onAir(...others(LIVE_MIC_MAX_SESSIONS));
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe("capReached");
    expect(res.body.max).toBe(LIVE_MIC_MAX_SESSIONS);
    expect(res.body.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(["o0", "o1", "o2", "o3"]);
    expect(res.body.active.sessionId).toBe("o0");
    expect(publishStart).not.toHaveBeenCalled();
  });

  it("POST /session at the cap still works when one of the sessions is the caller's own", async () => {
    onAir(...others(LIVE_MIC_MAX_SESSIONS - 1), info("mine", "live", "u1", "alice"));
    expect((await request(app).post("/live-mic/session").send({})).status).toBe(201);
  });

  it("POST /session with replaceSessionId (live.manageOthers) forwards it and makes room", async () => {
    onAir(...others(LIVE_MIC_MAX_SESSIONS));
    const res = await request(app).post("/live-mic/session").send({ replaceSessionId: "o2" });
    expect(res.status).toBe(201);
    expect(publishStart).toHaveBeenCalledWith(expect.objectContaining({ replaceSessionId: "o2", takeOver: false }));
  });

  it("POST /session with a replaceSessionId that is no longer on air answers 409 replaceGone", async () => {
    onAir(info("o0", "ending"));
    const res = await request(app).post("/live-mic/session").send({ replaceSessionId: "o0" });
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe("replaceGone");
    expect(publishStart).not.toHaveBeenCalled();
  });

  it("ending sessions do not count toward the cap", async () => {
    onAir(...others(LIVE_MIC_MAX_SESSIONS).map((s) => ({ ...s, state: "ending" as const })));
    expect((await request(app).post("/live-mic/session").send({})).status).toBe(201);
  });

  it("POST /session answers 503 and sends a stop when the encoder never reports", { timeout: 10_000 }, async () => {
    publishStart.mockResolvedValue({});
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(503);
    expect(publishStop).toHaveBeenCalledTimes(1);
    const started = publishStart.mock.calls[0]![0] as { sessionId: string };
    expect(publishStop).toHaveBeenCalledWith({ sessionId: started.sessionId, userId: "u1" });
  });

  it("POST /session answers 409 capReached at once when the encoder refuses because of sessions the api had not seen", async () => {
    // Mirror empty (e.g. just after an api restart). The encoder publishes its live.state and then acks the
    // refusal; on separate subjects the state can still be delivered after the ack, which is the case here.
    publishStart.mockImplementation(async (p: { commandId: string }) => {
      // Ack delivered while the publish is still being audited -- the wait must already be registered.
      state.applyCommandAck({ commandId: p.commandId, ok: false, error: `${LIVE_MIC_START_CAP_REACHED_ERROR} (4)` });
      setTimeout(() => onAir(...others(LIVE_MIC_MAX_SESSIONS)), 30);
    });
    const t0 = Date.now();
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe("capReached");
    expect(res.body.sessions).toHaveLength(LIVE_MIC_MAX_SESSIONS);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(publishStop).not.toHaveBeenCalled();
  });

  it("a cap refusal waits for every session on air when the mirror is stale, so the Replace list is complete", async () => {
    onAir(...others(2)); // the api's mirror knows only 2 of the 4 presenters
    publishStart.mockImplementation(async (p: { commandId: string }) => {
      state.applyCommandAck({ commandId: p.commandId, ok: false, error: `${LIVE_MIC_START_CAP_REACHED_ERROR} (4)` });
      setTimeout(() => onAir(...others(LIVE_MIC_MAX_SESSIONS)), 30);
    });
    const res = await request(app).post("/live-mic/session").send({});
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe("capReached");
    expect(res.body.sessions).toHaveLength(LIVE_MIC_MAX_SESSIONS);
  });

  it("a pre-0.4.0 encoder's busy refusal is a 409 too (not 503 with the raw refusal), even if its state never arrives", async () => {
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

  it("POST /stop stops every session on air (live.manageOthers), 404 when none", async () => {
    expect((await request(app).post("/live-mic/stop")).status).toBe(404);
    onAir(info("s1"), info("s2", "live", "u3"), info("gone", "ending"));
    const res = await request(app).post("/live-mic/stop");
    expect(res.status).toBe(200);
    expect(res.body.sessionIds).toEqual(["s1", "s2"]);
    expect(publishStop.mock.calls.map((c) => c[0])).toEqual([
      { sessionId: "s1", userId: "u1" },
      { sessionId: "s2", userId: "u1" },
    ]);
  });

  it("POST /session/:id/stop stops exactly that session; 404 for a session nobody knows", async () => {
    onAir(info("s1"), info("s2", "live", "u3"));
    expect((await request(app).post("/live-mic/session/other/stop")).status).toBe(404);
    expect(publishStop).not.toHaveBeenCalled();
    expect((await request(app).post("/live-mic/session/s2/stop")).status).toBe(200);
    expect(publishStop).toHaveBeenCalledExactlyOnceWith({ sessionId: "s2", userId: "u1" });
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

  describe("ownership (live.broadcast without live.manageOthers)", () => {
    beforeEach(() => {
      currentPermissions = ["live.broadcast"];
    });

    it("may not replace, stop-all or stop-by-id someone else's session (403)", async () => {
      onAir(...others(LIVE_MIC_MAX_SESSIONS));
      expect((await request(app).post("/live-mic/session").send({ replaceSessionId: "o1" })).status).toBe(403);
      expect((await request(app).post("/live-mic/stop")).status).toBe(403);
      expect((await request(app).post("/live-mic/session/o1/stop")).status).toBe(403);
      expect(publishStart).not.toHaveBeenCalled();
      expect(publishStop).not.toHaveBeenCalled();
    });

    it("stop-all with a mix of own and others' sessions is refused as a whole (nothing stopped)", async () => {
      onAir(info("mine", "live", "u1"), info("theirs"));
      expect((await request(app).post("/live-mic/stop")).status).toBe(403);
      expect(publishStop).not.toHaveBeenCalled();
    });

    it("may go on air next to others, replace its own session, stop it by id and stop-all its own", async () => {
      onAir(info("theirs"), info("mine", "live", "u1", "alice"));
      const started = await request(app).post("/live-mic/session").send({});
      expect(started.status).toBe(201);
      // The fake encoder replaced "mine" with the new session; stop that one by id.
      expect((await request(app).post(`/live-mic/session/${started.body.sessionId}/stop`)).status).toBe(200);
      onAir(info("mine2", "live", "u1"));
      expect((await request(app).post("/live-mic/stop")).status).toBe(200);
      expect(publishStop.mock.calls.map((c) => c[0].sessionId)).toEqual([started.body.sessionId, "mine2"]);
    });

    it("the api's own issuance map makes a just-issued session the caller's own before the encoder reports it", async () => {
      // The encoder has not reported anything yet (and after an api restart the mirror is empty too).
      state.rememberIssuedLiveSession("fresh", "u1", Date.now() + 60_000);
      state.rememberIssuedLiveSession("foreign", "u9", Date.now() + 60_000);
      expect((await request(app).post("/live-mic/session/fresh/stop")).status).toBe(200);
      expect((await request(app).post("/live-mic/session/foreign/stop")).status).toBe(403);
      expect(publishStop).toHaveBeenCalledExactlyOnceWith({ sessionId: "fresh", userId: "u1" });
    });

    it("the issuance map wins over the mirrored userId", async () => {
      onAir(info("s", "live", "u1"));
      state.rememberIssuedLiveSession("s", "u9", Date.now() + 60_000);
      expect((await request(app).post("/live-mic/session/s/stop")).status).toBe(403);
    });

    it("at the cap of others it gets 409 capReached (not a takeOver) and nothing is published", async () => {
      onAir(...others(LIVE_MIC_MAX_SESSIONS));
      const res = await request(app).post("/live-mic/session").send({ takeOver: true });
      expect(res.status).toBe(409);
      expect(res.body.reason).toBe("capReached");
      expect(publishStart).not.toHaveBeenCalled();
    });

    it("never forwards a legacy takeOver while the mirror is empty (fail closed)", async () => {
      const res = await request(app).post("/live-mic/session").send({ takeOver: true });
      expect(res.status).toBe(201);
      expect(publishStart).toHaveBeenCalledWith(expect.objectContaining({ takeOver: false, replaceSessionId: null }));
    });
  });

  it("every live-mic write needs live.broadcast; GET /state is open", async () => {
    currentPermissions = [];
    onAir(info("theirs"));
    expect((await request(app).get("/live-mic/state")).status).toBe(200);
    expect((await request(app).post("/live-mic/session").send({})).status).toBe(403);
    expect((await request(app).post("/live-mic/stop")).status).toBe(403);
    expect((await request(app).post("/live-mic/music-volume").send({ volume: 0.2 })).status).toBe(403);
  });
});
