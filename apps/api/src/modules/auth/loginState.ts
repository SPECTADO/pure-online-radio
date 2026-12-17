import { createHash } from "node:crypto";
import { logger } from "../../logger.js";
import { AuthError } from "./authErrors.js";

/**
 * Short-lived state of logins and factor setups (v0.10.0): pending logins, WebAuthn challenges, an OTP secret that is
 * not confirmed yet and the count of wrong codes. It lives in Redis (index.ts wires it at start); the in-memory store
 * is what tests run on.
 *
 * Unlike the revocation list (sessionRevocation.ts) it FAILS CLOSED: without the store there is no way to know that
 * the password was right, that a challenge is ours or how many codes were tried, so every error is a 503 and never a
 * login. An account without a second factor does not need it and can still log in.
 */
export interface LoginStateStore {
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  get(key: string): Promise<string | null>;
  /** Get and delete in one step: of two parallel callers only one receives the value. */
  take(key: string): Promise<string | null>;
  /** Adds one and returns the new count. The time runs from the first increment; later ones do not extend it. */
  increment(key: string, ttlSeconds: number): Promise<number>;
  delete(key: string): Promise<void>;
}

export function createMemoryLoginStateStore(now: () => number = Date.now): LoginStateStore {
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry && entry.expiresAt > now()) return entry;
    entries.delete(key);
    return undefined;
  };
  return {
    async set(key, value, ttlSeconds) {
      entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
    },
    async get(key) {
      return live(key)?.value ?? null;
    },
    async take(key) {
      const value = live(key)?.value ?? null;
      entries.delete(key);
      return value;
    },
    async increment(key, ttlSeconds) {
      const entry = live(key) ?? { value: "0", expiresAt: now() + ttlSeconds * 1000 };
      entry.value = String(Number(entry.value) + 1);
      entries.set(key, entry);
      return Number(entry.value);
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}

/** The slice of ioredis this needs. */
interface RedisMulti {
  set(key: string, value: string, mode: "EX", seconds: number, condition: "NX"): RedisMulti;
  incr(key: string): RedisMulti;
  exec(): Promise<Array<[Error | null, unknown]> | null>;
}
interface RedisLike {
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  getdel(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
  multi(): RedisMulti;
}

export function createRedisLoginStateStore(redis: RedisLike): LoginStateStore {
  return {
    async set(key, value, ttlSeconds) {
      await redis.set(key, value, "EX", ttlSeconds);
    },
    get: (key) => redis.get(key),
    take: (key) => redis.getdel(key),
    async increment(key, ttlSeconds) {
      // In one transaction: a counter that expired between the two commands would come back without an expiry.
      const replies = await redis.multi().set(key, "0", "EX", ttlSeconds, "NX").incr(key).exec();
      const [err, count] = replies?.[1] ?? [null, null];
      if (err) throw err;
      if (typeof count !== "number") throw new Error("unexpected reply to INCR");
      return count;
    },
    async delete(key) {
      await redis.del(key);
    },
  };
}

let store: LoginStateStore = createMemoryLoginStateStore();

export function setLoginStateStore(next: LoginStateStore): void {
  store = next;
}

type Kind = "pending-login" | "passkey-challenge" | "totp-setup" | "totp-setup-codes" | "wrong-codes";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Keys hold only a hash of the id, so reading Redis does not hand out a usable pending login or challenge. */
const keyOf = (kind: Kind, id: string) => `auth:${kind}:${sha256(id)}`;

async function closed<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    logger.error({ err }, "[auth] the login state store failed; refusing the request");
    throw new AuthError(503, "logging in is not possible right now, try again in a moment");
  }
}

const parse = <T>(raw: string | null): T | null => (raw === null ? null : (JSON.parse(raw) as T));

/** Typed access to the store; every failure (also an unreadable value) is a 503. */
export const loginState = {
  set: (kind: Kind, id: string, value: unknown, ttlSeconds: number) =>
    closed(() => store.set(keyOf(kind, id), JSON.stringify(value), ttlSeconds)),
  get: <T>(kind: Kind, id: string) => closed(async () => parse<T>(await store.get(keyOf(kind, id)))),
  take: <T>(kind: Kind, id: string) => closed(async () => parse<T>(await store.take(keyOf(kind, id)))),
  increment: (kind: Kind, id: string, ttlSeconds: number) => closed(() => store.increment(keyOf(kind, id), ttlSeconds)),
  delete: (kind: Kind, id: string) => closed(() => store.delete(keyOf(kind, id))),
};
