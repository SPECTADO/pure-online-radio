import { randomBytes } from "node:crypto";
import { logger } from "../../logger.js";

/**
 * Logging out revokes that one login (0.8.1). Tokens are stateless JWTs; before, "Log out" only cleared the
 * browser's cookies, so a copy of the refresh token kept working for its 7 days. Every login now gets a random
 * session id (`sid` claim, shared by its access and refresh tokens and kept across refreshes); logging out puts
 * that id on a revocation list until the refresh token would have expired anyway, and every authenticated
 * request and every refresh checks the list. ("Log out everywhere" and a password change keep working through
 * the user's session version, which needs no list.)
 *
 * The list lives in Redis (index.ts wires it at start), so it survives an api restart. The in-memory store below
 * is what tests run on. A Redis failure while checking lets the request through and is logged: refusing would log
 * every user out whenever Redis hiccups, to defend against a token that in almost every case was never copied.
 */
export interface SessionRevocationStore {
  revoke(sessionId: string, ttlSeconds: number): Promise<void>;
  isRevoked(sessionId: string): Promise<boolean>;
}

export function createMemoryRevocationStore(now: () => number = Date.now): SessionRevocationStore {
  const expiresAt = new Map<string, number>();
  return {
    async revoke(sessionId, ttlSeconds) {
      for (const [id, at] of expiresAt) if (at <= now()) expiresAt.delete(id);
      expiresAt.set(sessionId, now() + ttlSeconds * 1000);
    },
    async isRevoked(sessionId) {
      const at = expiresAt.get(sessionId);
      return at !== undefined && at > now();
    },
  };
}

/** The slice of ioredis this needs. */
interface RedisLike {
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  exists(key: string): Promise<number>;
}

const KEY_PREFIX = "auth:revoked-session:";

export function createRedisRevocationStore(redis: RedisLike): SessionRevocationStore {
  return {
    async revoke(sessionId, ttlSeconds) {
      await redis.set(KEY_PREFIX + sessionId, "1", "EX", Math.max(1, Math.ceil(ttlSeconds)));
    },
    async isRevoked(sessionId) {
      return (await redis.exists(KEY_PREFIX + sessionId)) > 0;
    },
  };
}

let store: SessionRevocationStore = createMemoryRevocationStore();

export function setSessionRevocationStore(next: SessionRevocationStore): void {
  store = next;
}

export function newSessionId(): string {
  return randomBytes(16).toString("base64url");
}

export async function revokeSession(sessionId: string, ttlSeconds: number): Promise<void> {
  await store.revoke(sessionId, ttlSeconds);
}

export async function isSessionRevoked(sessionId: string): Promise<boolean> {
  try {
    return await store.isRevoked(sessionId);
  } catch (err) {
    logger.warn({ err }, "[auth] could not check the session revocation list; letting the request through");
    return false;
  }
}
