import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/env.js", () => ({ config: { jwt: { secret: "secret", accessTtl: "15m", refreshTtl: "7d" } } }));
const row = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock("@spectado/database", () => ({
  prisma: { user: { findUnique: vi.fn(async () => row.current) } },
}));

const { loadRequestUser, signAccessToken, signRefreshToken, verifyToken } = await import("./auth.service.js");

beforeEach(() => {
  row.current = {
    id: "u1",
    username: "alice",
    displayName: null,
    role: "MANAGER",
    permissions: ["queue.manage"],
    isActive: true,
    sessionVersion: 2,
  };
});

describe("tokens", () => {
  it("carry only id, sv, sid and typ -- never role or permissions", () => {
    const decoded = jwt.decode(signAccessToken({ id: "u1", sessionVersion: 2 })) as Record<string, unknown>;
    expect(Object.keys(decoded).sort()).toEqual(["exp", "iat", "id", "sid", "sv", "typ"]);
    expect(verifyToken(signAccessToken({ id: "u1", sessionVersion: 2 }, "login-1"), "access")).toEqual({ id: "u1", sv: 2, sid: "login-1" });
  });
  it("refresh tokens carry sv too and are not access tokens", () => {
    const refresh = signRefreshToken({ id: "u1", sessionVersion: 5 }, "login-1");
    expect(verifyToken(refresh, "refresh")).toEqual({ id: "u1", sv: 5, sid: "login-1" });
    expect(() => verifyToken(refresh, "access")).toThrow();
  });
  it("accepts a token from before 0.8.1, which has no session id", () => {
    const old = jwt.sign({ id: "u1", sv: 1, typ: "access" }, "secret");
    expect(verifyToken(old, "access")).toEqual({ id: "u1", sv: 1 });
  });
  it("rejects pre-0.4.0 tokens without sv", () => {
    const legacy = jwt.sign({ id: "u1", username: "alice", role: "ADMIN", typ: "access" }, "secret");
    expect(() => verifyToken(legacy, "access")).toThrow();
  });
});

describe("loadRequestUser", () => {
  it("returns the effective user when active and on the same session version", async () => {
    expect(await loadRequestUser({ id: "u1", sv: 2 })).toMatchObject({ id: "u1", permissions: ["queue.manage"] });
  });
  it("is null after a session-version bump", async () => {
    expect(await loadRequestUser({ id: "u1", sv: 1 })).toBeNull();
  });
  it("is null for an inactive or missing user", async () => {
    row.current!.isActive = false;
    expect(await loadRequestUser({ id: "u1", sv: 2 })).toBeNull();
    row.current = null;
    expect(await loadRequestUser({ id: "u1", sv: 2 })).toBeNull();
  });
});
