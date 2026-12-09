import { describe, expect, it, vi } from "vitest";

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { createMemoryRevocationStore, createRedisRevocationStore, isSessionRevoked, newSessionId, revokeSession, setSessionRevocationStore } =
  await import("./sessionRevocation.js");

describe("session revocation list", () => {
  it("memory store: revoked until the entry expires", async () => {
    let now = 1_000;
    const store = createMemoryRevocationStore(() => now);
    expect(await store.isRevoked("a")).toBe(false);
    await store.revoke("a", 60);
    expect(await store.isRevoked("a")).toBe(true);
    expect(await store.isRevoked("b")).toBe(false);
    now += 61_000;
    expect(await store.isRevoked("a")).toBe(false);
  });

  it("redis store: one key per session with the token's remaining lifetime", async () => {
    const keys = new Map<string, number>();
    const store = createRedisRevocationStore({
      set: async (key, _value, _mode, seconds) => void keys.set(key, seconds),
      exists: async (key) => (keys.has(key) ? 1 : 0),
    });
    await store.revoke("abc", 604800.4);
    expect([...keys]).toEqual([["auth:revoked-session:abc", 604801]]);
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
    await revokeSession("abc", 10);
    expect(await isSessionRevoked("abc")).toBe(true);
  });

  it("session ids are random and url-safe", () => {
    const a = newSessionId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newSessionId()).not.toBe(a);
  });
});
