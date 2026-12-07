import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ events: [] as Array<Record<string, unknown>>, deleted: [] as unknown[], fail: false }));
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@spectado/database", () => ({
  prisma: {
    auditEvent: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.fail) throw new Error("db down");
        db.events.push(data);
        return data;
      }),
      deleteMany: vi.fn(async (args: unknown) => {
        db.deleted.push(args);
        return { count: 3 };
      }),
    },
  },
}));

const { auditWritesOnFinish, describeWrite, pruneAuditEvents, scrubSecrets, writeAudit } = await import("./audit.js");
const { evaluateAuditRetention, resetAuditRetentionClock, AUDIT_PRUNE_INTERVAL_MS } = await import(
  "../scheduler/auditRetention.js"
);

beforeEach(() => {
  db.events = [];
  db.deleted = [];
  db.fail = false;
});

describe("describeWrite", () => {
  it.each([
    ["DELETE", "/library/songs", "/:id", "song", "song.delete"],
    ["PATCH", "/library/songs", "/:id", "song", "song.update"],
    ["POST", "/library/songs", "/", "song", "song.upload"],
    ["POST", "/library/songs", "/batch-delete", "song", "song.batch-delete"],
    ["POST", "/podcasts", "/:id/refresh", "podcast", "podcast.refresh"],
    ["POST", "/queue", "/skip", "queue", "queue.skip"],
    ["POST", "/queue", "/items", "queue", "queue.add"],
    ["PATCH", "/settings/station", "/", "stationSettings", "stationSettings.update"],
    ["POST", "/clock-wheels", "/", "clockWheel", "clockWheel.create"],
    ["POST", "/live-mic", "/session/:id/stop", "liveMic", "liveMic.stop"],
  ])("%s %s%s -> %s / %s", (method, base, path, targetType, action) => {
    expect(describeWrite(method, base, path)).toEqual({ targetType, action });
  });
});

describe("scrubSecrets", () => {
  it("drops secret-named keys at any depth but keeps flags", () => {
    expect(
      scrubSecrets({ password: "p", nested: { newPassword: "x", accessToken: "t", ok: 1 }, passwordReset: true }),
    ).toEqual({ nested: { ok: 1 }, passwordReset: true });
  });
});

describe("writeAudit", () => {
  it("never throws when the insert fails", async () => {
    db.fail = true;
    await expect(writeAudit({ userId: null, action: "x.y", targetType: "x" })).resolves.toBeUndefined();
  });
});

describe("auditWritesOnFinish", () => {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  const asUser: express.RequestHandler = (req, _res, next) => {
    req.user = { id: "u1", username: "a", displayName: null, role: "MANAGER", permissions: [], sessionVersion: 0 };
    next();
  };
  router.post("/", asUser, auditWritesOnFinish, (_req, res) => {
    res.status(201).json({ id: "new-id", title: "x" });
  });
  router.patch("/:id", asUser, auditWritesOnFinish, (req, res) => {
    if (req.body.fail) {
      res.status(400).json({ error: "bad" });
      return;
    }
    res.json({ ok: true });
  });
  router.get("/:id", asUser, auditWritesOnFinish, (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/library/songs", router);
  const live = express.Router();
  live.post("/music-volume", asUser, auditWritesOnFinish, (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/live-mic", live);

  let server: Server;
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const send = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("records a successful edit with field NAMES only", async () => {
    await send("PATCH", "/library/songs/s1", { title: "Secret title", password: "nope" });
    await settle();
    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({ userId: "u1", action: "song.update", targetType: "song", targetId: "s1" });
    expect(db.events[0]!.meta).toEqual({ fields: ["title", "password"], status: 200 });
    expect(JSON.stringify(db.events)).not.toContain("Secret title");
    expect(JSON.stringify(db.events)).not.toContain("nope");
  });

  it("takes the target id of a create from the response body", async () => {
    await send("POST", "/library/songs", { title: "x" });
    await settle();
    expect(db.events[0]).toMatchObject({ action: "song.upload", targetId: "new-id" });
  });

  it("skips failed writes, reads and the music-volume fader", async () => {
    await send("PATCH", "/library/songs/s1", { fail: true });
    await send("GET", "/library/songs/s1");
    await send("POST", "/live-mic/music-volume", { volume: 0.5 });
    await settle();
    expect(db.events).toHaveLength(0);
  });
});

describe("retention", () => {
  it("deletes events older than 90 days, at most once an hour", async () => {
    resetAuditRetentionClock();
    const now = new Date("2026-12-07T12:00:00Z");
    expect(await pruneAuditEvents(now, 90)).toBe(3);
    expect(db.deleted[0]).toEqual({ where: { createdAt: { lt: new Date("2026-09-08T12:00:00Z") } } });

    db.deleted = [];
    await evaluateAuditRetention(now);
    await evaluateAuditRetention(new Date(now.getTime() + 60_000));
    expect(db.deleted).toHaveLength(1);
    await evaluateAuditRetention(new Date(now.getTime() + AUDIT_PRUNE_INTERVAL_MS));
    expect(db.deleted).toHaveLength(2);
  });
});
