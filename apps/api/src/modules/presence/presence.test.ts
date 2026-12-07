/**
 * Presence (brief §3, §5 P4, amendment 12) against an in-memory Redis with a controllable clock: TTL expiry,
 * a snapshot published on join / leave / Mic ready change (and not on a plain refresh), two-tab dedupe, removal
 * of a user's tabs, inactive users left out, and the routes through the REAL requireAuth.
 */
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ now: 1_000_000 }));

/** Just the commands presenceStore uses, with SET ... EX expiry against `clock.now`. */
const fakeRedis = vi.hoisted(() => {
  const strings = new Map<string, { value: string; expiresAt: number | null }>();
  const zsets = new Map<string, Map<string, number>>();
  const live = (key: string) => {
    const entry = strings.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= clock.now) {
      strings.delete(key);
      return null;
    }
    return entry.value;
  };
  const zset = (key: string) => {
    let z = zsets.get(key);
    if (!z) {
      z = new Map();
      zsets.set(key, z);
    }
    return z;
  };
  const sortedMembers = (key: string) => [...zset(key).entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  return {
    reset() {
      strings.clear();
      zsets.clear();
    },
    async get(key: string) {
      return live(key);
    },
    async set(key: string, value: string, ex: "EX", seconds: number) {
      expect(ex).toBe("EX");
      strings.set(key, { value, expiresAt: clock.now + seconds * 1000 });
      return "OK";
    },
    async del(...keys: string[]) {
      let n = 0;
      for (const k of keys) if (live(k) !== null && strings.delete(k)) n++;
      return n;
    },
    async mget(...keys: string[]) {
      return keys.map(live);
    },
    async zadd(key: string, score: number, member: string) {
      const isNew = !zset(key).has(member);
      zset(key).set(member, score);
      return isNew ? 1 : 0;
    },
    async zrem(key: string, ...members: string[]) {
      let n = 0;
      for (const m of members) if (zset(key).delete(m)) n++;
      return n;
    },
    async zrange(key: string, start: number, stop: number) {
      const all = sortedMembers(key).map(([m]) => m);
      return stop === -1 ? all.slice(start) : all.slice(start, stop + 1);
    },
    async zremrangebyscore(key: string, min: string, max: number) {
      expect(min).toBe("-inf");
      let n = 0;
      for (const [m, score] of sortedMembers(key)) {
        if (score <= max) {
          zset(key).delete(m);
          n++;
        }
      }
      return n;
    },
  };
});

interface UserRow {
  id: string;
  username: string;
  displayName: string | null;
  role: "ADMIN" | "MANAGER";
  permissions: string[];
  isActive: boolean;
  sessionVersion: number;
}
const db = vi.hoisted(() => ({ users: [] as UserRow[] }));
const published = vi.hoisted(() => [] as Array<{ subject: string; payload: unknown }>);

vi.mock("../../redis/client.js", () => ({ redis: fakeRedis }));
vi.mock("../../config/env.js", () => ({
  config: { cookieSecure: false, jwt: { secret: "presence-test-secret", accessTtl: "15m", refreshTtl: "7d" } },
}));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../nats/client.js", () => ({
  publish: (subject: string, schema: { parse: (v: unknown) => unknown }, payload: unknown) => {
    published.push({ subject, payload: schema.parse(payload) });
  },
}));
vi.mock("@spectado/database", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = db.users.find((u) => u.id === where.id);
        return row ? { ...row } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] }; isActive: boolean } }) =>
        db.users.filter((u) => where.id.in.includes(u.id) && u.isActive === where.isActive).map((u) => ({ ...u })),
      ),
    },
  },
}));

const { NATS_SUBJECTS, PRESENCE_MAX_TABS_PER_USER, PRESENCE_TTL_SECONDS } = await import("@spectado/shared-types");
const { prisma } = await import("@spectado/database");
const store = await import("./presenceStore.js");
const { presenceRoutes } = await import("./presence.routes.js");
const { mountRoutes } = await import("../../middleware/routeAccess.js");

const app = express();
app.use(cookieParser());
app.use(express.json());
mountRoutes(app, "/presence", presenceRoutes);
let server: Server;
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  fakeRedis.reset();
  published.length = 0;
  store.resetPresencePublishState();
  clock.now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  db.users = [
    { id: "alice", username: "alice", displayName: "Alice", role: "MANAGER", permissions: ["live.broadcast"], isActive: true, sessionVersion: 0 },
    { id: "bob", username: "bob", displayName: null, role: "MANAGER", permissions: [], isActive: true, sessionVersion: 0 },
    { id: "root", username: "root", displayName: "Admin", role: "ADMIN", permissions: [], isActive: true, sessionVersion: 0 },
  ];
});

type Snapshot = { ts: string; users: Array<{ userId: string; tabs: number; micReady: string; canControl: Record<string, boolean> }> };
const lastPublished = () => published.at(-1)?.payload as Snapshot | undefined;

describe("presence store", () => {
  it("a tab expires PRESENCE_TTL_SECONDS after its last heartbeat, and the sweep publishes the departure", async () => {
    await store.recordHeartbeat("alice", "t1", "off");
    await store.sweepPresence(new Date(clock.now));
    expect(lastPublished()?.users.map((u) => u.userId)).toEqual(["alice"]);

    clock.now += (PRESENCE_TTL_SECONDS - 1) * 1000;
    await store.sweepPresence(new Date(clock.now));
    expect(published).toHaveLength(1); // nothing changed, nothing re-published

    // A heartbeat refreshes the expiry.
    await store.recordHeartbeat("alice", "t1", "off");
    clock.now += (PRESENCE_TTL_SECONDS - 1) * 1000;
    expect((await store.buildPresenceSnapshot()).users).toHaveLength(1);

    clock.now += 2000;
    await store.sweepPresence(new Date(clock.now));
    expect(published).toHaveLength(2);
    expect(lastPublished()?.users).toEqual([]);
    expect(published.every((p) => p.subject === NATS_SUBJECTS.control.presence)).toBe(true);
  });

  it("two tabs of one user are one entry; micReady is the most ready tab", async () => {
    await store.recordHeartbeat("alice", "t1", "off");
    await store.recordHeartbeat("alice", "t2", "warming");
    await store.recordHeartbeat("bob", "b1", "off");
    let snap = await store.buildPresenceSnapshot();
    expect(snap.users).toHaveLength(2);
    expect(snap.users.find((u) => u.userId === "alice")).toMatchObject({ tabs: 2, micReady: "warming", displayName: "Alice" });

    await store.recordHeartbeat("alice", "t1", "ready");
    snap = await store.buildPresenceSnapshot();
    expect(snap.users.find((u) => u.userId === "alice")).toMatchObject({ tabs: 2, micReady: "ready" });

    // Closing one tab keeps the user online with the remaining tab.
    await store.removeTab("alice", "t1");
    snap = await store.buildPresenceSnapshot();
    expect(snap.users.find((u) => u.userId === "alice")).toMatchObject({ tabs: 1, micReady: "warming" });
  });

  it("recordHeartbeat reports a change only for a new tab or a different Mic ready state", async () => {
    expect(await store.recordHeartbeat("alice", "t1", "off")).toBe(true);
    expect(await store.recordHeartbeat("alice", "t1", "off")).toBe(false);
    expect(await store.recordHeartbeat("alice", "t1", "ready")).toBe(true);
    expect(await store.recordHeartbeat("alice", "t2", "ready")).toBe(true);
  });

  it("abilities come from the DB (ADMIN holds everything); inactive users are left out", async () => {
    await store.recordHeartbeat("alice", "t1", "off");
    await store.recordHeartbeat("bob", "b1", "off");
    await store.recordHeartbeat("root", "r1", "off");
    db.users.find((u) => u.id === "bob")!.isActive = false;
    const snap = await store.buildPresenceSnapshot();
    expect(snap.users.map((u) => u.userId)).toEqual(["root", "alice"]); // sorted by display name
    expect(snap.users[0]!.canControl).toEqual({ playout: true, queue: true, live: true });
    expect(snap.users[1]!.canControl).toEqual({ playout: false, queue: false, live: true });
  });

  it("a permission change is published by the next sweep", async () => {
    await store.recordHeartbeat("bob", "b1", "off");
    await store.sweepPresence(new Date(clock.now));
    db.users.find((u) => u.id === "bob")!.permissions = ["queue.manage"];
    await store.sweepPresence(new Date(clock.now));
    expect(published).toHaveLength(2);
    expect(lastPublished()?.users[0]?.canControl.queue).toBe(true);
  });

  it("dropUserPresence removes every tab of the user and publishes", async () => {
    await store.recordHeartbeat("alice", "t1", "off");
    await store.recordHeartbeat("alice", "t2", "ready");
    await store.recordHeartbeat("bob", "b1", "off");
    await store.dropUserPresence("alice");
    expect(lastPublished()?.users.map((u) => u.userId)).toEqual(["bob"]);
    expect(await fakeRedis.zrange(store.PRESENCE_INDEX_KEY, 0, -1)).toEqual(["bob:b1"]);
  });
});

describe("presence limits and revocation", () => {
  it("caps the open tabs per user; refreshing an existing tab still works at the cap; an expired tab frees a slot", async () => {
    for (let i = 0; i < PRESENCE_MAX_TABS_PER_USER; i++) await store.recordHeartbeat("alice", `t${i}`, "off");
    await expect(store.recordHeartbeat("alice", "one-too-many", "off")).rejects.toBeInstanceOf(store.PresenceTabLimitError);
    expect(await store.recordHeartbeat("alice", "t0", "ready")).toBe(true);
    // Another user is not affected by alice's tabs.
    expect(await store.recordHeartbeat("bob", "b1", "off")).toBe(true);

    clock.now += (PRESENCE_TTL_SECONDS - 1) * 1000;
    await store.recordHeartbeat("alice", "t0", "ready"); // only t0 stays alive
    clock.now += 2000;
    expect(await store.recordHeartbeat("alice", "one-too-many", "off")).toBe(true);
    expect((await store.buildPresenceSnapshot()).users.find((u) => u.userId === "alice")?.tabs).toBe(2);
  });

  it("confirmHeartbeatSession removes a tab written after its session was revoked", async () => {
    await store.recordHeartbeat("alice", "t1", "off");
    expect(await store.confirmHeartbeatSession("alice", "t1", 0)).toBe(true);
    db.users.find((u) => u.id === "alice")!.sessionVersion = 1; // e.g. log out everywhere
    expect(await store.confirmHeartbeatSession("alice", "t1", 0)).toBe(false);
    expect((await store.buildPresenceSnapshot()).users).toEqual([]);

    await store.recordHeartbeat("bob", "b1", "off");
    db.users.find((u) => u.id === "bob")!.isActive = false;
    expect(await store.confirmHeartbeatSession("bob", "b1", 0)).toBe(false);
    expect(await fakeRedis.zrange(store.PRESENCE_INDEX_KEY, 0, -1)).toEqual([]);
  });
});

describe("presence routes", () => {
  const cookie = (id: string, sv = 0) =>
    `access_token=${jwt.sign({ id, sv, typ: "access" }, "presence-test-secret", { expiresIn: 60 })}`;
  const call = (method: string, path: string, user: string | null, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { ...(user ? { cookie: cookie(user) } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  it("publishes on join and on a Mic ready change, not on a plain refresh; DELETE publishes the leave", async () => {
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "tab-1", micReady: "off" })).status).toBe(204);
    expect(published).toHaveLength(1);
    expect(lastPublished()?.users).toMatchObject([{ userId: "alice", tabs: 1, micReady: "off" }]);

    await call("POST", "/presence/heartbeat", "alice", { tabId: "tab-1", micReady: "off" });
    expect(published).toHaveLength(1);

    await call("POST", "/presence/heartbeat", "alice", { tabId: "tab-1", micReady: "warming" });
    expect(published).toHaveLength(2);
    expect(lastPublished()?.users[0]?.micReady).toBe("warming");

    // A second tab of the same user: one entry, two tabs.
    await call("POST", "/presence/heartbeat", "alice", { tabId: "tab-2" });
    expect(published).toHaveLength(3);
    expect(lastPublished()?.users).toMatchObject([{ userId: "alice", tabs: 2, micReady: "warming" }]);

    expect((await call("DELETE", "/presence/tab-1", "alice")).status).toBe(204);
    expect(lastPublished()?.users).toMatchObject([{ userId: "alice", tabs: 1, micReady: "off" }]);
    expect((await call("DELETE", "/presence/tab-2", "alice")).status).toBe(204);
    expect(lastPublished()?.users).toEqual([]);
    // Deleting an unknown tab publishes nothing.
    const before = published.length;
    await call("DELETE", "/presence/tab-2", "alice");
    expect(published).toHaveLength(before);
  });

  it("GET /presence returns the snapshot; DELETE only touches the caller's own tabs", async () => {
    await call("POST", "/presence/heartbeat", "alice", { tabId: "same" });
    await call("POST", "/presence/heartbeat", "bob", { tabId: "same" });
    await call("DELETE", "/presence/same", "bob");
    const res = await call("GET", "/presence", "bob");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Snapshot;
    expect(body.users.map((u) => u.userId)).toEqual(["alice"]);
  });

  it("a heartbeat revoked between requireAuth and its write gets 401 and leaves no ghost tab", async () => {
    const findUnique = vi.mocked(prisma.user.findUnique);
    // requireAuth reads alice at sv 0; the revocation (sv bump + dropUserPresence) lands right after it.
    findUnique.mockImplementationOnce((async () => {
      const row = db.users.find((u) => u.id === "alice")!;
      const copy = { ...row };
      row.sessionVersion = 1;
      await store.dropUserPresence("alice");
      return copy;
    }) as never);
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "late" })).status).toBe(401);
    expect((await store.buildPresenceSnapshot()).users).toEqual([]);
    expect(lastPublished()?.users ?? []).toEqual([]);
  });

  it("a new tab beyond the per-user cap gets 429", async () => {
    for (let i = 0; i < PRESENCE_MAX_TABS_PER_USER; i++) {
      expect((await call("POST", "/presence/heartbeat", "alice", { tabId: `t${i}` })).status).toBe(204);
    }
    const before = published.length;
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "extra" })).status).toBe(429);
    expect(published).toHaveLength(before);
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "t0" })).status).toBe(204);
  });

  it("requires a session, an active user and a valid body", async () => {
    expect((await call("GET", "/presence", null)).status).toBe(401);
    expect((await call("POST", "/presence/heartbeat", null, { tabId: "x" })).status).toBe(401);
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "bad:id" })).status).toBe(400);
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "x", micReady: "on" })).status).toBe(400);
    db.users.find((u) => u.id === "alice")!.isActive = false;
    expect((await call("POST", "/presence/heartbeat", "alice", { tabId: "x" })).status).toBe(401);
    expect(published).toHaveLength(0);
  });
});
