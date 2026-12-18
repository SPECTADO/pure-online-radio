/**
 * User management + own-account routes (brief §2.6, §5 P2, amendments 1/2/10) against an in-memory user
 * table, with the REAL requireAuth (tokens, session version, isActive) so revocation is tested end to end.
 */
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  username: string;
  passwordHash: string;
  displayName: string | null;
  role: "ADMIN" | "MANAGER";
  permissions: string[];
  isActive: boolean;
  sessionVersion: number;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Second-factor state the list shows (the real select reads it from the user row and a passkey count). */
  totpEnabledAt?: Date | null;
  passkeys?: number;
}

const db = vi.hoisted(() => ({
  users: [] as Row[],
  audit: [] as Array<Record<string, unknown>>,
  /** How many upcoming $transaction calls fail with a serialization error (P2034). */
  failSerializable: 0,
  txCalls: 0,
  isolation: [] as unknown[],
  /** When set, the next active-ADMIN count returns this (simulates a concurrent demotion). */
  forcedAdminCount: null as number | null,
  /** Users whose second factors clearSecondFactors removed, in order. */
  factorsCleared: [] as string[],
}));
const publishStop = vi.hoisted(() => vi.fn(async () => ({})));
const liveSession = vi.hoisted(() => ({
  current: null as null | { sessionId: string; userId: string; state: string },
  extra: [] as string[],
}));

vi.mock("../../config/env.js", () => ({
  config: { cookieSecure: false, jwt: { secret: "users-test-secret", accessTtl: "15m", refreshTtl: "7d" } },
}));
vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../nats/publishers.js", () => ({ publishLiveStopCommand: publishStop }));
// Several presenters: the mock answers every session id the user owns (mirror + issuance map).
vi.mock("../liveMic/liveMicSessionState.js", () => ({
  liveSessionIdsOf: (userId: string) =>
    liveSession.current && liveSession.current.userId === userId && liveSession.current.state !== "ending"
      ? [liveSession.current.sessionId, ...(liveSession.extra ?? [])]
      : [],
}));
const presence = vi.hoisted(() => ({ drop: vi.fn(async (_userId: string) => {}), publish: vi.fn(async () => {}) }));
vi.mock("../presence/presenceStore.js", () => ({ dropUserPresence: presence.drop, publishPresenceIfChanged: presence.publish }));
// The real one deletes rows of tables this in-memory database does not have; here it clears the row's own state.
vi.mock("../auth/secondFactors.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/secondFactors.js")>()),
  clearSecondFactors: async (_tx: unknown, userId: string) => {
    db.factorsCleared.push(userId);
    const row = db.users.find((u) => u.id === userId);
    if (row) Object.assign(row, { totpEnabledAt: null, passkeys: 0 });
  },
}));
vi.mock("@spectado/database", () => {
  const pick = (row: Row) => ({ ...row, totpEnabledAt: row.totpEnabledAt ?? null, _count: { passkeys: row.passkeys ?? 0 } });
  const user = {
    findUnique: vi.fn(async ({ where }: { where: { id?: string; username?: string } }) => {
      const row = db.users.find((u) => (where.id ? u.id === where.id : u.username === where.username));
      return row ? pick(row) : null;
    }),
    findMany: vi.fn(async () => db.users.map(pick)),
    count: vi.fn(async ({ where }: { where: { role: string; isActive: boolean } }) => {
      if (db.forcedAdminCount !== null) {
        const forced = db.forcedAdminCount;
        db.forcedAdminCount = null;
        return forced;
      }
      return db.users.filter((u) => u.role === where.role && u.isActive === where.isActive).length;
    }),
    create: vi.fn(async ({ data }: { data: Partial<Row> }) => {
      if (db.users.some((u) => u.username === data.username)) throw Object.assign(new Error("dup"), { code: "P2002" });
      const row: Row = {
        id: `u${db.users.length + 1}`,
        displayName: null,
        role: "MANAGER",
        permissions: [],
        isActive: true,
        sessionVersion: 0,
        lastLoginAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        passwordHash: "",
        username: "",
        ...data,
      } as Row;
      db.users.push(row);
      return pick(row);
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = db.users.find((u) => u.id === where.id);
      if (!row) throw Object.assign(new Error("missing"), { code: "P2025" });
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === "object" && "increment" in (v as object)) {
          const rec = row as unknown as Record<string, number>;
          rec[k] = (rec[k] ?? 0) + (v as { increment: number }).increment;
        } else {
          (row as unknown as Record<string, unknown>)[k] = v;
        }
      }
      return pick(row);
    }),
  };
  const prisma = {
    user,
    // What the login asks before it decides whether the password is enough (v0.10.0).
    passkey: {
      count: vi.fn(async ({ where }: { where: { userId: string } }) => db.users.find((u) => u.id === where.userId)?.passkeys ?? 0),
    },
    stationSettings: { findFirst: vi.fn(async () => ({ requireTwoFactor: false })) },
    auditEvent: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.audit.push(data);
        return data;
      }),
    },
    // Snapshot-and-rollback transaction: a thrown error restores the table.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>, opts?: { isolationLevel?: unknown }) => {
      db.txCalls++;
      db.isolation.push(opts?.isolationLevel);
      if (db.failSerializable > 0) {
        db.failSerializable--;
        throw Object.assign(new Error("write conflict"), { code: "P2034" });
      }
      const snapshot = db.users.map((u) => ({ ...u }));
      try {
        return await fn(prisma);
      } catch (err) {
        db.users = snapshot;
        throw err;
      }
    }),
  };
  return { prisma };
});

const { mountRoutes } = await import("../../middleware/routeAccess.js");
const { usersRoutes } = await import("./users.routes.js");
const { authRoutes } = await import("../auth/auth.routes.js");
const { realtimeRoutes } = await import("../realtime/realtime.routes.js");
const { MANAGER_BACKFILL_PERMISSIONS } = await import("@spectado/shared-types");

const app = express();
app.use(cookieParser());
app.use(express.json());
mountRoutes(app, "/users", usersRoutes);
mountRoutes(app, "/auth", authRoutes);
mountRoutes(app, "/realtime", realtimeRoutes);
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
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const PASSWORD_HASH = bcrypt.hashSync("old-password", 4);

function row(id: string, overrides: Partial<Row> = {}): Row {
  return {
    id,
    username: id,
    passwordHash: PASSWORD_HASH,
    displayName: null,
    role: "MANAGER",
    permissions: [],
    isActive: true,
    sessionVersion: 0,
    lastLoginAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

const find = (id: string) => db.users.find((u) => u.id === id)!;

function cookieFor(id: string, sv = find(id)?.sessionVersion ?? 0): string {
  return `access_token=${jwt.sign({ id, sv, typ: "access" }, "users-test-secret", { expiresIn: 60 })}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, as: string | null, body?: unknown): Promise<{ status: number; body: any; setCookie: string[] }> {
  const headers: Record<string, string> = {};
  if (as) headers.cookie = cookieFor(as);
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : {}, setCookie: r.headers.getSetCookie() };
}

const usersManager = [...MANAGER_BACKFILL_PERMISSIONS, "users.manage"];

beforeEach(() => {
  db.users = [
    row("admin", { role: "ADMIN" }),
    row("admin2", { role: "ADMIN" }),
    // A non-ADMIN user manager: holds everything except audit.view and settings.stream.
    row("mgr", { permissions: usersManager }),
    row("presenter", { permissions: ["live.broadcast", "queue.manage"] }),
  ];
  db.audit = [];
  db.failSerializable = 0;
  db.txCalls = 0;
  db.isolation = [];
  db.forcedAdminCount = null;
  db.factorsCleared = [];
  liveSession.current = null;
  publishStop.mockClear();
});

describe("GET/POST /users", () => {
  it("lists users without secrets", async () => {
    const r = await call("GET", "/users", "admin");
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(4);
    expect(JSON.stringify(r.body)).not.toContain("passwordHash");
    expect(JSON.stringify(r.body)).not.toContain("sessionVersion");
  });

  it("needs users.manage", async () => {
    expect((await call("GET", "/users", "presenter")).status).toBe(403);
    expect((await call("GET", "/users", null)).status).toBe(401);
  });

  it("creates a user, stores normalized keys and writes an audit row without the password", async () => {
    const r = await call("POST", "/users", "admin", {
      username: "newbie",
      password: "secret-pass-1",
      displayName: "New Bie",
      permissions: ["queue.manage", "live.broadcast", "queue.manage"],
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ username: "newbie", role: "MANAGER", permissions: ["queue.manage", "live.broadcast"] });
    expect(await bcrypt.compare("secret-pass-1", find(r.body.id).passwordHash)).toBe(true);
    const event = db.audit.find((e) => e.action === "user.create")!;
    expect(event).toMatchObject({ userId: "admin", targetType: "user", targetId: r.body.id });
    expect(JSON.stringify(event)).not.toContain("secret-pass-1");
  });

  it("rejects a duplicate username (409) and a short password (400)", async () => {
    expect((await call("POST", "/users", "admin", { username: "mgr", password: "long-enough" })).status).toBe(409);
    expect((await call("POST", "/users", "admin", { username: "x1y", password: "short" })).status).toBe(400);
  });

  it("a non-ADMIN may not create an ADMIN or grant keys it lacks (or users.manage)", async () => {
    const admin = await call("POST", "/users", "mgr", { username: "boss", password: "long-enough", role: "ADMIN" });
    expect(admin.status).toBe(403);
    const lacking = await call("POST", "/users", "mgr", { username: "aud", password: "long-enough", permissions: ["audit.view"] });
    expect(lacking.status).toBe(403);
    expect(lacking.body.keys).toEqual(["audit.view"]);
    const um = await call("POST", "/users", "mgr", { username: "umx", password: "long-enough", permissions: ["users.manage"] });
    expect(um.status).toBe(403);
    const ok = await call("POST", "/users", "mgr", { username: "ok1", password: "long-enough", permissions: ["queue.manage"] });
    expect(ok.status).toBe(201);
  });
});

describe("PATCH /users/:id: lockout invariants", () => {
  it("an ADMIN may demote or deactivate another ADMIN while an active ADMIN remains", async () => {
    expect((await call("PATCH", "/users/admin2", "admin", { role: "MANAGER" })).status).toBe(200);
    expect(find("admin2").role).toBe("MANAGER");
    expect(find("admin2").sessionVersion).toBe(1); // role change logs out
    // admin2 is now a MANAGER: it may not touch the remaining ADMIN at all.
    find("admin2").permissions = ["users.manage"];
    expect((await call("PATCH", "/users/admin", "admin2", { isActive: false })).status).toBe(403);
    expect(find("admin").isActive).toBe(true);
  });

  it("refuses when the update would leave zero active ADMINs even though the policy allowed it", async () => {
    // Inconsistent starting state (e.g. a concurrent change): the only "other" ADMIN is inactive and the
    // actor is an ADMIN whose own row the count no longer sees as ADMIN.
    db.users = [row("a", { role: "ADMIN" }), row("b", { role: "ADMIN" })];
    // Make the count blind to `a` (as if a concurrent tx demoted it) by deactivating it after auth.
    db.forcedAdminCount = 0;
    const r = await call("PATCH", "/users/b", "a", { isActive: false });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/active admin/);
    expect(find("b").isActive).toBe(true); // rolled back
  });

  it("no self-demote, self-deactivate, removing own users.manage or own password reset", async () => {
    expect((await call("PATCH", "/users/admin", "admin", { role: "MANAGER" })).status).toBe(409);
    expect((await call("PATCH", "/users/admin", "admin", { isActive: false })).status).toBe(409);
    const own = await call("PATCH", "/users/mgr", "mgr", { permissions: ["queue.manage"] });
    expect(own.status).toBe(409);
    expect(own.body.error).toMatch(/users\.manage/);
    expect((await call("PATCH", "/users/mgr", "mgr", { password: "another-one" })).status).toBe(400);
    // Editing one's own display name is fine.
    expect((await call("PATCH", "/users/mgr", "mgr", { displayName: "Manager" })).status).toBe(200);
  });

  it("a non-ADMIN may not edit an ADMIN, change roles, or grant keys it lacks, or take keys from someone holding more", async () => {
    expect((await call("PATCH", "/users/admin", "mgr", { displayName: "x" })).status).toBe(403);
    expect((await call("PATCH", "/users/presenter", "mgr", { role: "ADMIN" })).status).toBe(403);
    const grant = await call("PATCH", "/users/presenter", "mgr", { permissions: ["live.broadcast", "settings.stream"] });
    expect(grant.status).toBe(403);
    expect(grant.body.keys).toEqual(["settings.stream"]);
    // presenter already holding a key the actor lacks keeps it: not a grant.
    find("presenter").permissions = ["live.broadcast", "audit.view"];
    const keep = await call("PATCH", "/users/presenter", "mgr", { permissions: ["live.broadcast", "audit.view", "queue.manage"] });
    expect(keep.status).toBe(200);
    expect(keep.body.permissions).toEqual(["queue.manage", "live.broadcast", "audit.view"]);
    // ...but mgr may not take a key away from, or deactivate, someone who holds a key mgr lacks (0.8.1).
    const strip = await call("PATCH", "/users/presenter", "mgr", { permissions: ["audit.view"] });
    expect(strip.status).toBe(403);
    expect(strip.body.keys).toEqual(["audit.view"]);
    expect((await call("PATCH", "/users/presenter", "mgr", { isActive: false })).status).toBe(403);
    expect(find("presenter").isActive).toBe(true);
  });

  it("a non-ADMIN may not reset the password of (or reactivate) a user holding keys it lacks", async () => {
    // mgr lacks settings.stream and audit.view; it cannot hand them to itself by taking the account over.
    find("presenter").permissions = ["live.broadcast", "settings.stream"];
    const reset = await call("PATCH", "/users/presenter", "mgr", { password: "takeover-pass" });
    expect(reset.status).toBe(403);
    expect(reset.body.keys).toEqual(["settings.stream"]);
    expect(await bcrypt.compare("old-password", find("presenter").passwordHash)).toBe(true);
    // A peer holding users.manage is out of reach too.
    db.users.push(row("peer", { permissions: ["users.manage", "queue.manage"] }));
    expect((await call("PATCH", "/users/peer", "mgr", { password: "takeover-pass" })).status).toBe(403);
    // Reactivating a more privileged account is refused the same way.
    find("presenter").isActive = false;
    expect((await call("PATCH", "/users/presenter", "mgr", { isActive: true })).status).toBe(403);
    expect(find("presenter").isActive).toBe(false);
    // A user whose keys mgr holds itself is fine.
    find("presenter").permissions = ["live.broadcast"];
    find("presenter").isActive = true;
    expect((await call("PATCH", "/users/presenter", "mgr", { password: "fresh-pass-1" })).status).toBe(200);
  });

  it("refused attempts are audited with the violation, keys and field names, never the password", async () => {
    find("presenter").permissions = ["settings.stream"];
    await call("PATCH", "/users/presenter", "mgr", { password: "takeover-pass" });
    await call("POST", "/users", "mgr", { username: "aud2", password: "long-enough", permissions: ["audit.view"] });
    await call("POST", "/users/admin/logout-everywhere", "mgr");
    await call("PATCH", "/users/mgr", "mgr", { isActive: false });
    const update = db.audit.find((e) => e.action === "user.updateDenied" && e.targetId === "presenter")!;
    expect(update).toMatchObject({ userId: "mgr", targetType: "user" });
    expect(update.meta).toMatchObject({ status: 403, keys: ["settings.stream"], fields: ["password"] });
    expect(db.audit.find((e) => e.action === "user.createDenied")?.meta).toMatchObject({ keys: ["audit.view"] });
    expect(db.audit.find((e) => e.action === "user.logoutEverywhereDenied")).toMatchObject({ targetId: "admin" });
    expect(db.audit.find((e) => e.action === "user.updateDenied" && e.targetId === "mgr")?.meta).toMatchObject({
      status: 409,
    });
    expect(JSON.stringify(db.audit)).not.toContain("takeover-pass");
    expect(JSON.stringify(db.audit)).not.toContain("long-enough");
  });

  it("an empty PATCH is a 400 and an unchanged one writes no audit row", async () => {
    expect((await call("PATCH", "/users/presenter", "admin", {})).status).toBe(400);
    const same = await call("PATCH", "/users/presenter", "admin", { displayName: null, permissions: ["live.broadcast", "queue.manage"] });
    expect(same.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(db.audit).toHaveLength(0);
  });

  it("runs SERIALIZABLE and retries a P2034 write conflict", async () => {
    db.failSerializable = 2;
    const r = await call("PATCH", "/users/presenter", "admin", { displayName: "Pres" });
    expect(r.status).toBe(200);
    expect(db.txCalls).toBe(3);
    expect(db.isolation.every((level) => level === "Serializable")).toBe(true);
  });

  it("404 for an unknown user", async () => {
    expect((await call("PATCH", "/users/nobody", "admin", { displayName: "x" })).status).toBe(404);
  });
});

describe("PATCH /users/:id: revocation", () => {
  it("deactivation logs the user out at once, stops their live session and is audited", async () => {
    liveSession.current = { sessionId: "s1", userId: "presenter", state: "live" };
    expect((await call("GET", "/auth/me", "presenter")).status).toBe(200);
    const presenterCookie = cookieFor("presenter");

    const r = await call("PATCH", "/users/presenter", "admin", { isActive: false });
    expect(r.status).toBe(200);
    expect(find("presenter").sessionVersion).toBe(1);
    const me = await fetch(`${base}/auth/me`, { headers: { cookie: presenterCookie } });
    expect(me.status).toBe(401);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s1", userId: "admin" });
    const event = db.audit.find((e) => e.action === "user.deactivate")!;
    expect(event).toMatchObject({ userId: "admin", targetId: "presenter" });
    // Amendment 12: their presence goes at once.
    expect(presence.drop).toHaveBeenCalledWith("presenter");
  });

  it("presence: a permission-only change republishes the snapshot without dropping the user", async () => {
    presence.drop.mockClear();
    presence.publish.mockClear();
    await call("PATCH", "/users/presenter", "admin", { permissions: ["queue.manage"] });
    expect(presence.drop).not.toHaveBeenCalled();
    expect(presence.publish).toHaveBeenCalled();
  });

  it("taking live.broadcast away stops every session of theirs but keeps them logged in", async () => {
    liveSession.current = { sessionId: "s2", userId: "presenter", state: "live" };
    liveSession.extra = ["s2-issued"];
    const r = await call("PATCH", "/users/presenter", "admin", { permissions: ["queue.manage"] });
    expect(r.status).toBe(200);
    expect(find("presenter").sessionVersion).toBe(0);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s2", userId: "admin" });
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s2-issued", userId: "admin" });
    liveSession.extra = [];
    // Exactly one row: the explicit user.update, not a second generic one from the allow() guard's hook.
    await new Promise((r) => setTimeout(r, 20));
    expect(db.audit).toHaveLength(1);
    const event = db.audit.find((e) => e.action === "user.update")!;
    expect(event.meta).toMatchObject({ changes: { permissions: { added: [], removed: ["live.broadcast"] } } });
  });

  it("a permission change applies on the next request without logging out", async () => {
    expect((await call("GET", "/users", "presenter")).status).toBe(403);
    await call("PATCH", "/users/presenter", "admin", { permissions: ["users.manage"] });
    expect((await call("GET", "/users", "presenter")).status).toBe(200);
  });

  it("a password reset and a role change bump the session version; the audit never holds the password", async () => {
    await call("PATCH", "/users/presenter", "admin", { password: "brand-new-pass" });
    expect(find("presenter").sessionVersion).toBe(1);
    expect(await bcrypt.compare("brand-new-pass", find("presenter").passwordHash)).toBe(true);
    await call("PATCH", "/users/presenter", "admin", { role: "ADMIN" });
    expect(find("presenter").sessionVersion).toBe(2);
    expect(JSON.stringify(db.audit)).not.toContain("brand-new-pass");
    expect(db.audit.some((e) => (e.meta as { changes?: { passwordReset?: boolean } }).changes?.passwordReset)).toBe(true);
  });

  it("POST /users/:id/logout-everywhere bumps the version; a non-ADMIN cannot do it to an ADMIN", async () => {
    presence.drop.mockClear();
    liveSession.current = { sessionId: "s9", userId: "presenter", state: "live" };
    expect((await call("POST", "/users/presenter/logout-everywhere", "mgr")).status).toBe(204);
    expect(find("presenter").sessionVersion).toBe(1);
    expect(presence.drop).toHaveBeenCalledWith("presenter");
    // The mic's own token is not reached by the session version: the session is stopped (0.8.1).
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s9", userId: "mgr" });
    expect((await call("POST", "/users/admin/logout-everywhere", "mgr")).status).toBe(403);
  });

  it("a non-ADMIN cannot log out a user holding keys it lacks, or a peer user manager", async () => {
    find("presenter").permissions = ["live.broadcast", "audit.view"];
    const refused = await call("POST", "/users/presenter/logout-everywhere", "mgr");
    expect(refused.status).toBe(403);
    expect(refused.body.keys).toEqual(["audit.view"]);
    expect(find("presenter").sessionVersion).toBe(0);
    db.users.push(row("peer", { permissions: ["users.manage"] }));
    expect((await call("POST", "/users/peer/logout-everywhere", "mgr")).status).toBe(403);
    expect((await call("POST", "/users/peer/logout-everywhere", "admin")).status).toBe(204);
  });

  it("an admin's password reset takes the user's live-mic session off air", async () => {
    liveSession.current = { sessionId: "s7", userId: "presenter", state: "live" };
    expect((await call("PATCH", "/users/presenter", "admin", { password: "a-new-password" })).status).toBe(200);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s7", userId: "admin" });
  });
});

describe("two-factor state and reset", () => {
  const withFactors = (id: string) => Object.assign(find(id), { totpEnabledAt: new Date("2026-02-01T00:00:00Z"), passkeys: 2 });

  it("lists whether OTP is on and how many passkeys, never the secret", async () => {
    withFactors("presenter");
    const list = await call("GET", "/users", "admin");
    expect(list.body.find((u: { id: string }) => u.id === "presenter").twoFactor).toEqual({ totp: true, passkeys: 2 });
    expect(list.body.find((u: { id: string }) => u.id === "mgr").twoFactor).toEqual({ totp: false, passkeys: 0 });
    expect(JSON.stringify(list.body)).not.toMatch(/totpSecret|publicKey|_count/);
  });

  it("an admin resets a user: factors gone, sessions revoked, live mic and presence dropped, audited", async () => {
    withFactors("presenter");
    liveSession.current = { sessionId: "s5", userId: "presenter", state: "live" };
    presence.drop.mockClear();
    const res = await call("POST", "/users/presenter/reset-two-factor", "admin");
    expect(res.status).toBe(200);
    expect(res.body.twoFactor).toEqual({ totp: false, passkeys: 0 });
    expect(db.factorsCleared).toEqual(["presenter"]);
    expect(find("presenter").sessionVersion).toBe(1);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s5", userId: "admin" });
    expect(presence.drop).toHaveBeenCalledWith("presenter");
    expect(db.audit.at(-1)).toMatchObject({
      action: "user.twoFactorReset",
      targetType: "user",
      targetId: "presenter",
      meta: { had: { totp: true, passkeys: 2 } },
    });
    expect(db.isolation).toEqual(["Serializable"]);
  });

  it("works for a user with no factor too", async () => {
    const res = await call("POST", "/users/presenter/reset-two-factor", "admin");
    expect(res.status).toBe(200);
    expect(res.body.twoFactor).toEqual({ totp: false, passkeys: 0 });
  });

  it("a user manager resets a weaker user, but not an ADMIN, a peer, someone holding keys it lacks, or itself", async () => {
    expect((await call("POST", "/users/presenter/reset-two-factor", "mgr")).status).toBe(200);
    db.users.push(row("peer", { permissions: ["users.manage"] }), row("strong", { permissions: ["live.broadcast", "audit.view"] }));
    for (const id of ["admin", "peer", "strong"]) {
      withFactors(id);
      const version = find(id).sessionVersion;
      db.factorsCleared = [];
      db.audit = [];
      expect((await call("POST", `/users/${id}/reset-two-factor`, "mgr")).status).toBe(403);
      // A refused reset changes nothing and is audited as denied.
      expect(db.factorsCleared).toEqual([]);
      expect(find(id).sessionVersion).toBe(version);
      expect(find(id).passkeys).toBe(2);
      expect(db.audit).toHaveLength(1);
      expect(db.audit[0]).toMatchObject({ action: "user.twoFactorResetDenied", targetId: id });
    }
    expect((await call("POST", "/users/strong/reset-two-factor", "mgr")).body.keys).toEqual(["audit.view"]);
    const self = await call("POST", "/users/mgr/reset-two-factor", "mgr");
    expect(self.status).toBe(400);
    expect(self.body.error).toMatch(/account page/);
  });

  it("an ADMIN resets another ADMIN but not themselves; unknown user is 404; needs users.manage", async () => {
    expect((await call("POST", "/users/admin2/reset-two-factor", "admin")).status).toBe(200);
    expect((await call("POST", "/users/admin/reset-two-factor", "admin")).status).toBe(400);
    expect((await call("POST", "/users/nobody/reset-two-factor", "admin")).status).toBe(404);
    expect((await call("POST", "/users/presenter/reset-two-factor", "presenter")).status).toBe(403);
  });
});

describe("own account", () => {
  it("change-password needs the current password, bumps sv and re-issues working cookies", async () => {
    const wrong = await call("POST", "/auth/change-password", "presenter", {
      currentPassword: "nope-nope",
      newPassword: "fresh-password",
    });
    // Not 401: the panel would take that for an expired session.
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe("wrongPassword");
    expect(db.audit.some((e) => e.action === "auth.changePasswordFailed")).toBe(true);

    const oldCookie = cookieFor("presenter");
    const ok = await call("POST", "/auth/change-password", "presenter", {
      currentPassword: "old-password",
      newPassword: "fresh-password",
    });
    expect(ok.status).toBe(200);
    expect(find("presenter").sessionVersion).toBe(1);
    expect(await bcrypt.compare("fresh-password", find("presenter").passwordHash)).toBe(true);
    // The old session is dead; the re-issued cookie works.
    expect((await fetch(`${base}/auth/me`, { headers: { cookie: oldCookie } })).status).toBe(401);
    const access = ok.setCookie.find((c) => c.startsWith("access_token="))!.split(";")[0]!;
    expect((await fetch(`${base}/auth/me`, { headers: { cookie: access } })).status).toBe(200);
    expect(ok.setCookie.some((c) => c.startsWith("refresh_token="))).toBe(true);
    expect(JSON.stringify(db.audit)).not.toContain("fresh-password");
  });

  it("change-password rejects a too-short or unchanged password", async () => {
    expect(
      (await call("POST", "/auth/change-password", "presenter", { currentPassword: "old-password", newPassword: "short" }))
        .status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/auth/change-password", "presenter", {
          currentPassword: "old-password",
          newPassword: "old-password",
        })
      ).status,
    ).toBe(400);
  });

  it("preserves login for a legacy long password but refuses an equivalent replacement", async () => {
    const prefix = "é".repeat(36); // Exactly 72 UTF-8 bytes.
    const currentPassword = `${prefix}-legacy`;
    const originalHash = bcrypt.hashSync(currentPassword, 4);
    find("presenter").passwordHash = originalHash;
    const login = (password: string) => call("POST", "/auth/login", null, { username: "presenter", password });
    const change = (newPassword: string) => call("POST", "/auth/change-password", "presenter", {
      currentPassword,
      newPassword,
    });

    expect((await login(currentPassword)).status).toBe(200);
    expect((await change(`${prefix}x`)).status).toBe(400);
    const equivalent = await change(prefix);
    expect(equivalent.status).toBe(400);
    expect(equivalent.body.error).toBe("the new password must differ from the current one");
    expect(equivalent.setCookie).toEqual([]);
    expect(find("presenter").passwordHash).toBe(originalHash);
    expect(find("presenter").sessionVersion).toBe(0);

    const replacement = `${"é".repeat(35)}ab`;
    expect((await change(replacement)).status).toBe(200);
    expect((await login(currentPassword)).status).toBe(401);
    expect((await login(replacement)).status).toBe(200);
  });

  it("rejects passwords over 72 UTF-8 bytes on user creation and admin reset", async () => {
    const password = "é".repeat(37);
    expect((await call("POST", "/users", "admin", { username: "new-user", password })).status).toBe(400);
    expect((await call("PATCH", "/users/presenter", "admin", { password })).status).toBe(400);
    expect(db.users).toHaveLength(4);
    expect(find("presenter").passwordHash).toBe(PASSWORD_HASH);
  });

  it("logout revokes that login only: its tokens stop working, another login of the same user keeps working", async () => {
    const login = async () => {
      const r = await call("POST", "/auth/login", null, { username: "presenter", password: "old-password" });
      return r.setCookie.map((c) => c.split(";")[0]).join("; ");
    };
    const first = await login();
    const second = await login();
    const me = (cookie: string) => fetch(`${base}/auth/me`, { headers: { cookie } });
    const refresh = (cookie: string) => fetch(`${base}/auth/refresh`, { method: "POST", headers: { cookie } });
    const authorize = (cookie: string) => fetch(`${base}/realtime/authorize`, { headers: { cookie } });
    expect((await me(first)).status).toBe(200);
    expect((await authorize(first)).status).toBe(204);
    // A refresh keeps the login's session id, so the access token it hands out dies with the login too.
    const refreshed = await refresh(first);
    expect(refreshed.status).toBe(200);
    const refreshedAccess = refreshed.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    const out = await fetch(`${base}/auth/logout`, { method: "POST", headers: { cookie: first } });
    expect(out.status).toBe(204);
    expect((await me(first)).status).toBe(401);
    expect((await me(refreshedAccess)).status).toBe(401);
    expect((await refresh(first)).status).toBe(401);
    expect((await authorize(first)).status).toBe(401);
    // The other browser is untouched, and so is the user's session version.
    expect((await me(second)).status).toBe(200);
    expect((await authorize(second)).status).toBe(204);
    expect(find("presenter").sessionVersion).toBe(0);
  });

  it("logout without cookies, or with garbage, still answers 204", async () => {
    expect((await call("POST", "/auth/logout", null)).status).toBe(204);
    const r = await fetch(`${base}/auth/logout`, { method: "POST", headers: { cookie: "refresh_token=garbage; access_token=x.y.z" } });
    expect(r.status).toBe(204);
  });

  it("GET /realtime/authorize: 204 for a live session (access or refresh cookie), 401 otherwise", async () => {
    const authorize = (cookie?: string) => fetch(`${base}/realtime/authorize`, { headers: cookie ? { cookie } : {} });
    expect((await authorize()).status).toBe(401);
    expect((await authorize("access_token=garbage")).status).toBe(401);
    expect((await authorize(cookieFor("presenter"))).status).toBe(204);
    // Only the refresh token left (the access token ran out while the tab was reconnecting).
    const refreshOnly = `refresh_token=${jwt.sign({ id: "presenter", sv: 0, sid: "login-x", typ: "refresh" }, "users-test-secret", { expiresIn: 60 })}`;
    // A refresh token from before 0.8.1 (no session id) could never be revoked by a logout: refused everywhere.
    const oldRefresh = `refresh_token=${jwt.sign({ id: "presenter", sv: 0, typ: "refresh" }, "users-test-secret", { expiresIn: 60 })}`;
    expect((await authorize(oldRefresh)).status).toBe(401);
    expect((await fetch(`${base}/auth/refresh`, { method: "POST", headers: { cookie: oldRefresh } })).status).toBe(401);
    expect((await authorize(refreshOnly)).status).toBe(204);
    // A refresh token is not an access token and the other way round.
    expect((await authorize(refreshOnly.replace("refresh_token=", "access_token="))).status).toBe(401);
    // Deactivated, or logged out everywhere: the shared NATS password alone no longer opens the stream.
    find("presenter").isActive = false;
    expect((await authorize(cookieFor("presenter"))).status).toBe(401);
    find("presenter").isActive = true;
    find("presenter").sessionVersion = 3;
    expect((await authorize(cookieFor("presenter", 0))).status).toBe(401);
    expect((await authorize(refreshOnly)).status).toBe(401);
  });

  it("changing the own password takes the own live-mic session off air", async () => {
    liveSession.current = { sessionId: "s5", userId: "presenter", state: "live" };
    const r = await call("POST", "/auth/change-password", "presenter", { currentPassword: "old-password", newPassword: "a-new-password-1" });
    expect(r.status).toBe(200);
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s5", userId: "presenter" });
  });

  it("logout-everywhere bumps sv and clears cookies", async () => {
    presence.drop.mockClear();
    liveSession.current = { sessionId: "s6", userId: "presenter", state: "live" };
    const r = await call("POST", "/auth/logout-everywhere", "presenter");
    expect(publishStop).toHaveBeenCalledWith({ sessionId: "s6", userId: "presenter" });
    expect(r.status).toBe(204);
    expect(find("presenter").sessionVersion).toBe(1);
    expect(presence.drop).toHaveBeenCalledWith("presenter");
    expect(r.setCookie.some((c) => c.startsWith("access_token=;"))).toBe(true);
  });

  it("logins are audited, failures with a truncated username and no user id", async () => {
    const ok = await call("POST", "/auth/login", null, { username: "presenter", password: "old-password" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "ok", user: { id: "presenter" } });
    expect(db.audit.find((e) => e.action === "auth.login")).toMatchObject({ userId: "presenter", meta: { method: "password" } });
    const longName = "x".repeat(300);
    const bad = await call("POST", "/auth/login", null, { username: longName, password: "whatever" });
    expect(bad.status).toBe(401);
    const failed = db.audit.find((e) => e.action === "auth.loginFailed")!;
    expect(failed.userId).toBeNull();
    expect((failed.meta as { username: string }).username).toHaveLength(64);
    expect(JSON.stringify(failed)).not.toContain("whatever");
  });
});
