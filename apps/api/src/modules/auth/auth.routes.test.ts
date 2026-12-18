import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ jwt: { secret: "test-secret", accessTtl: "30m", refreshTtl: "10m" } }));
vi.mock("../../config/env.js", () => ({ config }));
vi.mock("../../lib/audit.js", () => ({ auditRequest: vi.fn() }));
vi.mock("../../middleware/rateLimit.js", () => ({
  accountRateLimit: [], currentPasswordRateLimit: [], loginIpRateLimit: [], loginOptionsRateLimit: [], loginRateLimit: [],
  sessionRateLimit: [],
}));
vi.mock("../liveMic/stopLiveSessions.js", () => ({ stopLiveSessionsOf: vi.fn() }));
vi.mock("../presence/presenceStore.js", () => ({ dropUserPresence: vi.fn() }));
vi.mock("@spectado/database", () => ({
  prisma: { user: { findUnique: async () => ({
    id: "u1", username: "alice", displayName: null, role: "MANAGER", permissions: [], isActive: true, sessionVersion: 2,
  }) } },
}));

const { authRoutes } = await import("./auth.routes.js");
const { newLoginSessionId, signRefreshToken, signAccessToken } = await import("./auth.service.js");
const { createMemoryRevocationStore, setSessionRevocationStore } = await import("./sessionRevocation.js");

afterEach(() => vi.restoreAllMocks());

it("rejects all tokens for a logged-out login through their signed expiry, across TTL changes", async () => {
  const start = Date.UTC(2026, 0, 1);
  let now = start;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  setSessionRevocationStore(createMemoryRevocationStore());
  const user = { id: "u1", sessionVersion: 2 };
  const sid = newLoginSessionId();
  const refresh = signRefreshToken(user, sid);
  const originalAccess = signAccessToken(user, sid);
  const otherAccess = signAccessToken(user);

  const app = express();
  app.use(cookieParser(), authRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, cookie: string, method = "POST") =>
    fetch(url + path, { method, headers: { cookie } });
  try {
    now += 9 * 60_000;
    config.jwt.accessTtl = "1h";
    config.jwt.refreshTtl = "1m";
    const response = await call("/refresh", `refresh_token=${refresh}`);
    expect(response.status).toBe(200);
    const renewed = response.headers.getSetCookie()[0]!.split(";")[0]!;
    expect(jwt.decode(renewed.slice("access_token=".length))).toMatchObject({ exp: start / 1000 + 40 * 60 });

    expect((await call("/logout", `refresh_token=${refresh}; access_token=${originalAccess}`)).status).toBe(204);
    expect((await call("/refresh", `refresh_token=${refresh}`)).status).toBe(401);
    now += 12 * 60_000; // Past both the old refresh lifetime from logout and the new setting.
    expect((await call("/me", `access_token=${originalAccess}`, "GET")).status).toBe(401);
    expect((await call("/me", renewed, "GET")).status).toBe(401);
    expect((await call("/me", `access_token=${otherAccess}`, "GET")).status).toBe(200);
    now = start + 40 * 60_000 - 1;
    const revoked = await call("/me", renewed, "GET");
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toMatchObject({ error: "session revoked or user no longer active" });
    now += 1;
    const expired = await call("/me", renewed, "GET");
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ error: "invalid or expired access token" });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
