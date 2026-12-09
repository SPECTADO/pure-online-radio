/**
 * Route-matrix test (ADR-0014, brief amendment 9). Builds the REAL app (createApp) with the database,
 * Redis and logger mocked, then:
 *  1. every registered route has an access guard as its first handler, and the guards equal the
 *     reviewed table in routePermissions.ts (a new route without a guard, or a changed rule, fails);
 *  2. every permission-guarded route answers 403 to a user lacking the key (each key of an all-of
 *     rule on its own, all keys of an any-of rule), and 401 without a session;
 *  3. the request-dependent refinements: PATCH-with-file needs `upload`, jingle firing via the
 *     scratch pad, per-field station settings, session-version revocation and /auth/me.
 */
import jwt from "jsonwebtoken";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const values: Record<string, string> = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://x:y@localhost:1/z",
    REDIS_URL: "redis://localhost:1",
    S3_ENDPOINT: "http://localhost:1",
    S3_BUCKET: "b",
    S3_ACCESS_KEY_ID: "GK000000000000000000000000",
    S3_SECRET_ACCESS_KEY: "0".repeat(64),
    API_NATS_PASSWORD: "x",
    CONTROL_PANEL_NATS_PASSWORD: "x",
    JWT_SECRET: "route-matrix-test-secret",
    ENCODER_CALLBACK_TOKEN: "encoder-token",
  };
  Object.assign(process.env, values);
  return values;
});

interface FakeUser {
  id: string;
  username: string;
  displayName: string | null;
  role: "MANAGER" | "ADMIN";
  permissions: string[];
  isActive: boolean;
  sessionVersion: number;
}

const db = vi.hoisted(() => ({
  user: null as FakeUser | null,
  scratchSlots: [] as Array<{ position: number; jingleId: string | null }>,
  station: null as Record<string, unknown> | null,
}));

vi.mock("@spectado/database", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string } }) =>
        db.user && where.id === db.user.id ? { ...db.user } : null,
      ),
    },
    scratchPad: {
      findFirst: vi.fn(async () => ({ id: "pad", slots: db.scratchSlots, updatedAt: new Date() })),
    },
    jingle: { findUnique: vi.fn(async () => null) },
    stationSettings: {
      findFirst: vi.fn(async () => db.station),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...db.station, ...data })),
    },
    $queryRaw: vi.fn(async () => 1),
  };
  return { prisma, Prisma: {} };
});
vi.mock("./redis/client.js", () => ({ redis: { ping: async () => "PONG" }, getRedisUptimeSec: async () => null }));
vi.mock("./logger.js", async () => {
  const pino = (await import("pino")).default;
  return { logger: pino({ level: "silent" }) };
});

const { ALL_PERMISSIONS } = await import("@spectado/shared-types");
const { createApp } = await import("./app.js");
const { collectRoutes, mountRoutes, publicRoute, reviewedMiddleware } = await import("./middleware/routeAccess.js");
const express = (await import("express")).default;
const { ROUTE_PERMISSIONS } = await import("./routePermissions.js");

const app = createApp();
let server: Server;
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

function userWith(permissions: readonly string[], overrides: Partial<FakeUser> = {}): FakeUser {
  return {
    id: "u1",
    username: "alice",
    displayName: null,
    role: "MANAGER",
    permissions: [...permissions],
    isActive: true,
    sessionVersion: 3,
    ...overrides,
  };
}

function cookieFor(claims: Record<string, unknown>): string {
  const token = jwt.sign({ typ: "access", ...claims }, env.JWT_SECRET!, { expiresIn: 60 });
  return `access_token=${token}`;
}

const validCookie = () => cookieFor({ id: "u1", sv: 3 });

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/** Minimal fetch-based client (no supertest types in this repo). `body` is JSON unless it is FormData. */
async function call(
  method: string,
  path: string,
  opts: { cookie?: string; body?: unknown; form?: Record<string, string | Blob> } = {},
): Promise<Reply> {
  const url = base + path.replace(/:[A-Za-z]+/g, "x");
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: FormData | string | undefined;
  if (opts.form) {
    const form = new FormData();
    for (const [k, v] of Object.entries(opts.form)) {
      if (typeof v === "string") form.append(k, v);
      else form.append(k, v, "a.mp3");
    }
    body = form;
  } else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const r = await fetch(url, { method, headers, body });
  const text = await r.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: r.status, body: parsed };
}

beforeEach(() => {
  db.user = null;
  db.scratchSlots = [];
  db.station = null;
});

describe("route matrix", () => {
  it("every route is registered with an access guard and matches routePermissions.ts", () => {
    const collected = collectRoutes(app);
    const unguarded = collected.filter((r) => r.access === undefined).map((r) => `${r.method} ${r.path}`);
    expect(unguarded).toEqual([]);

    const key = (method: string, path: string) => `${method} ${path}`;
    const actual = Object.fromEntries(collected.map((r) => [key(r.method, r.path), r.access]));
    const expected = Object.fromEntries(ROUTE_PERMISSIONS.map(([m, p, a]) => [key(m, p), a]));
    expect(Object.keys(actual).length).toBe(collected.length); // no duplicate registrations
    expect(actual).toEqual(expected);
  });

  it("collectRoutes reports an unreviewed `use` handler (app- or router-level) as unguarded", () => {
    const probe = express();
    probe.use(reviewedMiddleware(express.json()));
    probe.use("/sneaky", function sneakyHandler(_req, res) {
      res.json({ leaked: true });
    });
    const router = express.Router();
    router.use(function routerLevel(_req, _res, next) {
      next();
    });
    router.get("/ok", publicRoute(), (_req, res) => {
      res.end();
    });
    mountRoutes(probe, "/r", router);

    const unguarded = collectRoutes(probe)
      .filter((r) => r.access === undefined)
      .map((r) => `${r.method} ${r.path}`);
    expect(unguarded).toEqual(["USE <middleware sneakyHandler>", "USE /r<middleware routerLevel>"]);
  });

  const guarded = ROUTE_PERMISSIONS.filter(([, , access]) => access.kind === "all" || access.kind === "any");

  it.each(guarded.map(([m, p, a]) => [`${m} ${p}`, m, p, a] as const))(
    "%s answers 403 to a user lacking its permission",
    async (_label, method, path, access) => {
      if (access.kind !== "all" && access.kind !== "any") throw new Error("unreachable");
      const lackingSets =
        access.kind === "all"
          ? access.keys.map((missing) => ALL_PERMISSIONS.filter((k) => k !== missing))
          : [ALL_PERMISSIONS.filter((k) => !access.keys.includes(k))];
      for (const permissions of lackingSets) {
        db.user = userWith(permissions);
        const res = await call(method, path, { cookie: validCookie() });
        expect(res.status, `${method} ${path} with ${permissions.length} keys`).toBe(403);
        expect(res.body.error).toBe("forbidden");
      }
    },
  );

  const needsSession = ROUTE_PERMISSIONS.filter(([, , a]) => a.kind !== "public" && a.kind !== "internal");
  it.each(needsSession.map(([m, p]) => [`${m} ${p}`, m, p] as const))(
    "%s answers 401 without a session",
    async (_label, method, path) => {
      const res = await call(method, path);
      expect(res.status).toBe(401);
    },
  );

  it("/internal bearer routes refuse a request without the encoder token", async () => {
    for (const [method, path, access] of ROUTE_PERMISSIONS) {
      if (access.kind === "internal" && access.via === "bearer") {
        expect((await call(method, path)).status).toBe(401);
      }
    }
  });
});

describe("requireAuth: per-request user lookup", () => {
  it("rejects a token whose sv no longer matches (session revoked)", async () => {
    db.user = userWith(ALL_PERMISSIONS, { sessionVersion: 4 });
    expect((await call("GET", "/auth/me", { cookie: validCookie() })).status).toBe(401);
  });

  it("rejects a pre-0.4.0 token without sv", async () => {
    db.user = userWith(ALL_PERMISSIONS);
    const cookie = cookieFor({ id: "u1", username: "alice", role: "ADMIN" });
    expect((await call("GET", "/auth/me", { cookie: cookie })).status).toBe(401);
  });

  it("rejects a deactivated user immediately", async () => {
    db.user = userWith(ALL_PERMISSIONS, { isActive: false });
    expect((await call("GET", "/auth/me", { cookie: validCookie() })).status).toBe(401);
  });

  it("rejects a refresh token used as an access token", async () => {
    db.user = userWith(ALL_PERMISSIONS);
    const cookie = cookieFor({ id: "u1", sv: 3, typ: "refresh" });
    expect((await call("GET", "/auth/me", { cookie: cookie })).status).toBe(401);
  });

  it("applies a permission change on the very next request (no token refresh needed)", async () => {
    db.user = userWith(["queue.manage"]);
    expect((await call("POST", "/queue/skip", { cookie: validCookie() })).status).toBe(403);
    db.user = userWith(["queue.manage", "playout.control"]);
    // Passes the guard now; the handler then fails on the unmocked NATS publisher, which is not 403.
    expect((await call("POST", "/queue/skip", { cookie: validCookie() })).status).not.toBe(403);
  });
});

describe("/auth/me", () => {
  it("returns the effective permissions, ignoring unknown stored keys", async () => {
    db.user = userWith(["queue.manage", "not.a.key", "live.broadcast"], { displayName: "Alice" });
    const res = await call("GET", "/auth/me", { cookie: validCookie() });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: "u1",
      username: "alice",
      displayName: "Alice",
      role: "MANAGER",
      permissions: ["queue.manage", "live.broadcast"],
    });
  });

  it("expands ADMIN to every key regardless of the stored list", async () => {
    db.user = userWith([], { role: "ADMIN" });
    const res = await call("GET", "/auth/me", { cookie: validCookie() });
    expect(res.body.permissions).toEqual([...ALL_PERMISSIONS]);
  });
});

describe("PATCH with an audio file needs edit AND upload", () => {
  const cases = [
    ["/library/songs/x", "library.music.upload"],
    ["/library/jingles/x", "library.jingles.upload"],
    ["/library/ads/x", "library.ads.upload"],
    ["/library/voice-tracks/x", "library.voicetracks.upload"],
  ] as const;

  it.each(cases)("%s with a file and no %s is 403", async (path, uploadKey) => {
    db.user = userWith(ALL_PERMISSIONS.filter((k) => k !== uploadKey));
    const res = await call("PATCH", path, {
      cookie: validCookie(),
      form: { file: new Blob([Buffer.from("ID3")], { type: "audio/mpeg" }) },
    });
    expect(res.status).toBe(403);
    expect(res.body.required).toEqual([uploadKey]);
  });
});

describe("song and jingle multipart metadata", () => {
  it.each([
    ["POST", "/library/songs"],
    ["PATCH", "/library/songs/x"],
    ["POST", "/library/jingles"],
    ["PATCH", "/library/jingles/x"],
  ])("%s %s rejects indexed field names", async (method, path) => {
    db.user = userWith([...ALL_PERMISSIONS]);
    const res = await call(method, path, {
      cookie: validCookie(),
      form: { "tags[0]": "news" },
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Field name nesting too deep" });
  });
});

describe("POST /queue/jingle/play", () => {
  it("scratchpad.play alone may not fire a jingle that is not on the scratch pad", async () => {
    db.user = userWith(["scratchpad.play"]);
    db.scratchSlots = [{ position: 0, jingleId: "other" }];
    const res = await call("POST", "/queue/jingle/play", { cookie: validCookie(), body: { jingleId: "j1" } });
    expect(res.status).toBe(403);
  });

  it("scratchpad.play may fire a scratch-pad jingle (reaches the jingle lookup)", async () => {
    db.user = userWith(["scratchpad.play"]);
    db.scratchSlots = [{ position: 0, jingleId: "j1" }];
    const res = await call("POST", "/queue/jingle/play", { cookie: validCookie(), body: { jingleId: "j1" } });
    expect(res.status).toBe(404); // jingle.findUnique is mocked to null
  });

  it("queue.manage may fire any jingle", async () => {
    db.user = userWith(["queue.manage"]);
    const res = await call("POST", "/queue/jingle/play", { cookie: validCookie(), body: { jingleId: "j1" } });
    expect(res.status).toBe(404);
  });
});

describe("PATCH /settings/station is gated per field", () => {
  const station = () => ({
    id: "s1",
    name: "Radio",
    description: null,
    links: [{ url: "https://x", platform: "WEBSITE" }],
    logoKey: null,
    logoMimeType: null,
    timeFormat: "24h",
    timeZone: "UTC",
    queuePlanningHorizonMinutes: 240,
    defaultMixInDurationMs: 5000,
    defaultMixOutDurationMs: 5000,
    liveMusicVolume: 0.45,
    updatedAt: new Date(),
  });

  it("rules.manage alone may change the planning horizon but not the name", async () => {
    db.station = station();
    db.user = userWith(["rules.manage"]);
    const ok = await call("PATCH", "/settings/station", {
      cookie: validCookie(),
      form: { queuePlanningHorizonMinutes: "120" },
    });
    expect(ok.status).toBe(200);
    const denied = await call("PATCH", "/settings/station", { cookie: validCookie(), form: { name: "New" } });
    expect(denied.status).toBe(403);
    expect(denied.body.required).toEqual(["settings.station"]);
  });

  it("settings.station alone may rename, even when the form echoes unchanged programming fields and links", async () => {
    db.station = station();
    db.user = userWith(["settings.station"]);
    const ok = await call("PATCH", "/settings/station", {
      cookie: validCookie(),
      form: {
        name: "New",
        links: JSON.stringify([{ platform: "WEBSITE", url: "https://x" }]),
        queuePlanningHorizonMinutes: "240",
      },
    });
    expect(ok.status).toBe(200);
    const denied = await call("PATCH", "/settings/station", {
      cookie: validCookie(),
      form: { defaultMixInDurationMs: "1000" },
    });
    expect(denied.status).toBe(403);
    expect(denied.body.required).toEqual(["rules.manage"]);
  });

  it("timeZone is a station field (settings.station) and must be a valid IANA zone", async () => {
    db.station = station();
    db.user = userWith(["rules.manage"]);
    const denied = await call("PATCH", "/settings/station", { cookie: validCookie(), form: { timeZone: "Europe/Prague" } });
    expect(denied.status).toBe(403);
    expect(denied.body.required).toEqual(["settings.station"]);
    // Echoing the current zone back is not a change.
    const echo = await call("PATCH", "/settings/station", {
      cookie: validCookie(),
      form: { timeZone: "UTC", queuePlanningHorizonMinutes: "120" },
    });
    expect(echo.status).toBe(200);

    db.user = userWith(["settings.station"]);
    const ok = await call("PATCH", "/settings/station", { cookie: validCookie(), form: { timeZone: "Europe/Prague" } });
    expect(ok.status).toBe(200);
    expect(ok.body.timeZone).toBe("Europe/Prague");
    const invalid = await call("PATCH", "/settings/station", { cookie: validCookie(), form: { timeZone: "Mars/Olympus" } });
    expect(invalid.status).toBe(400);
  });
});
