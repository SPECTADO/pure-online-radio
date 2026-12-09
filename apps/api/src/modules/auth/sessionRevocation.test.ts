import { describe, expect, it, vi } from "vitest";

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { createMemoryRevocationStore, createRedisRevocationStore, isSessionRevoked, newSessionId, revokeSession, setSessionRevocationStore } =
  await import("./sessionRevocation.js");

describe("session revocation list", () => {
  it("memory store: revoked until the entry expires", async () => {
    let now = 1_000;
    const store = createMemoryRevocationStore(() => now);
    expect(await store.isRevoked("a")).toBe(false);
    await store.revoke("a", 61);
    expect(await store.isRevoked("a")).toBe(true);
    expect(await store.isRevoked("b")).toBe(false);
    now += 60_000;
    expect(await store.isRevoked("a")).toBe(false);
  });

  it("uses an absolute Redis expiry for bounded sessions and no expiry for legacy sessions", async () => {
    const keys = new Map<string, ["EXAT"?, number?]>();
    const store = createRedisRevocationStore({
      set: async (key, _value, ...expiry: ["EXAT"?, number?]) => void keys.set(key, expiry),
      exists: async (key) => (keys.has(key) ? 1 : 0),
    });
    await store.revoke("abc", 1_800_000_000);
    await store.revoke("legacy");
    expect([...keys]).toEqual([["auth:revoked-session:abc", ["EXAT", 1_800_000_000]], ["auth:revoked-session:legacy", []]]);
    expect(await store.isRevoked("abc")).toBe(true);
    expect(await store.isRevoked("other")).toBe(false);
  });

  it("a store that fails lets the request through instead of logging everyone out", async () => {
    setSessionRevocationStore({
      revoke: async () => {},
      isRevoked: async () => {
        throw new Error("redis down");
      },
    });
    expect(await isSessionRevoked("abc")).toBe(false);
    const memory = createMemoryRevocationStore();
    setSessionRevocationStore(memory);
    await revokeSession("abc");
    expect(await isSessionRevoked("abc")).toBe(true);
  });

  it("session ids are random and url-safe", () => {
    const a = newSessionId(1_800_000_000);
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}\.1800000000$/);
    expect(newSessionId(1_800_000_000)).not.toBe(a);
  });
});
