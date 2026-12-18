import { describe, expect, it, vi } from "vitest";

vi.mock("../../logger.js", () => ({ logger: { error: vi.fn() } }));
const { createMemoryLoginStateStore, createRedisLoginStateStore, loginState, setLoginStateStore, sha256 } =
  await import("./loginState.js");

describe("login state store", () => {
  it("memory store: expiry, take once, a counter whose time is not extended", async () => {
    let now = 0;
    const store = createMemoryLoginStateStore(() => now);
    await store.set("a", "1", 10);
    expect(await store.get("a")).toBe("1");
    expect(await Promise.all([store.take("a"), store.take("a")])).toEqual(["1", null]);
    await store.set("b", "1", 10);
    expect(await store.increment("n", 10)).toBe(1);
    now = 9_999;
    expect(await store.get("b")).toBe("1");
    expect(await store.increment("n", 10)).toBe(2);
    now = 10_000;
    expect(await store.get("b")).toBeNull();
    expect(await store.take("b")).toBeNull();
    expect(await store.increment("n", 10)).toBe(1);
  });

  it("Redis store: GETDEL, and a counter that always has an expiry", async () => {
    const calls: unknown[][] = [];
    const record = (name: string, reply: unknown) => async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return reply;
    };
    let replies: Array<[Error | null, unknown]> | null = [[null, "OK"], [null, 3]];
    const multi = {
      set: (...args: unknown[]) => (calls.push(["multi.set", ...args]), multi),
      incr: (...args: unknown[]) => (calls.push(["multi.incr", ...args]), multi),
      exec: async () => replies,
    };
    const store = createRedisLoginStateStore({
      set: record("set", "OK"), get: record("get", "v") as never, getdel: record("getdel", "v") as never,
      del: record("del", 1), multi: () => multi as never,
    });
    await store.set("k", "v", 300);
    expect(await store.take("k")).toBe("v");
    expect(await store.increment("n", 900)).toBe(3);
    expect(calls).toEqual([["set", "k", "v", "EX", 300], ["getdel", "k"], ["multi.set", "n", "0", "EX", 900, "NX"], ["multi.incr", "n"]]);
    replies = [[null, "OK"], [new Error("READONLY"), null]];
    await expect(store.increment("n", 900)).rejects.toThrow("READONLY");
    replies = null;
    await expect(store.increment("n", 900)).rejects.toThrow();
  });

  it("keys carry a hash of the id, never the id; kinds do not mix; a failing store is a 503", async () => {
    const memory = createMemoryLoginStateStore();
    const keys: string[] = [];
    setLoginStateStore({ ...memory, set: (key, value, ttl) => (keys.push(key), memory.set(key, value, ttl)) });
    await loginState.set("pending-login", "the-id", { a: 1 }, 10);
    expect(keys).toEqual([`auth:pending-login:${sha256("the-id")}`]);
    expect(await loginState.get("passkey-challenge", "the-id")).toBeNull();
    expect(await loginState.take("pending-login", "the-id")).toEqual({ a: 1 });

    const down = async () => Promise.reject(new Error("redis down"));
    setLoginStateStore({ set: down, get: down, take: down, increment: down, delete: down });
    await expect(loginState.get("pending-login", "x")).rejects.toMatchObject({ status: 503 });
    await expect(loginState.increment("wrong-codes", "x", 1)).rejects.toMatchObject({ status: 503 });
  });
});
