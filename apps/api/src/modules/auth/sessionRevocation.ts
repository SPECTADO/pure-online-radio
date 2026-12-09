import { randomBytes } from "node:crypto";
import { logger } from "../../logger.js";

/**
 * Logging out revokes that one login (0.8.1). Tokens are stateless JWTs; before, "Log out" only cleared the
 * browser's cookies, so a copy of the refresh token kept working for its 7 days. Every login now gets a random
 * session id (`sid` claim, shared by its access and refresh tokens and kept across refreshes); logging out puts
 * that id on a revocation list through the latest possible expiry of any token for the login, and every authenticated
 * request and every refresh checks the list. ("Log out everywhere" and a password change keep working through
 * the user's session version, which needs no list.)
 *
 * The list lives in Redis (index.ts wires it at start), so it survives an api restart. The in-memory store below
 * is what tests run on. A Redis failure while checking lets the request through and is logged: refusing would log
 * every user out whenever Redis hiccups, to defend against a token that in almost every case was never copied.
 */
export interface SessionRevocationStore {
  revoke(sessionId: string, expiresAt?: number): Promise<void>;
  isRevoked(sessionId: string): Promise<boolean>;
}

export function createMemoryRevocationStore(now: () => number = Date.now): SessionRevocationStore {
  const expiresAt = new Map<string, number>();
  return {
    async revoke(sessionId, deadline) {
      for (const [id, at] of expiresAt) if (at <= now()) expiresAt.delete(id);
      expiresAt.set(sessionId, deadline === undefined ? Infinity : deadline * 1000);
    },
    async isRevoked(sessionId) {
      const at = expiresAt.get(sessionId);
      return at !== undefined && at > now();
    },
  };
}

/** The slice of ioredis this needs. */
interface RedisLike {
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, mode: "EXAT", unixSeconds: number): Promise<unknown>;
  exists(key: string): Promise<number>;
}

const KEY_PREFIX = "auth:revoked-session:";

export function createRedisRevocationStore(redis: RedisLike): SessionRevocationStore {
  return {
    async revoke(sessionId, expiresAt) {
      const key = KEY_PREFIX + sessionId;
      // Legacy IDs have no signed deadline. The current config cannot bound tokens already issued for them.
      if (expiresAt === undefined) await redis.set(key, "1");
      else await redis.set(key, "1", "EXAT", expiresAt);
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

export function newSessionId(expiresAt: number): string {
  if (!Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(expiresAt * 1000) || expiresAt <= 0) {
    throw new Error("invalid session expiration");
  }
  return `${randomBytes(16).toString("base64url")}.${expiresAt}`;
}

/** Absolute Unix seconds encoded in new session IDs, which are covered by the JWT signature. */
export function sessionExpiresAt(sessionId: string): number | undefined {
  const match = /^[A-Za-z0-9_-]{22}\.(\d+)$/.exec(sessionId);
  return match ? Number(match[1]) : undefined;
}

export async function revokeSession(sessionId: string): Promise<void> {
  await store.revoke(sessionId, sessionExpiresAt(sessionId));
}

export async function isSessionRevoked(sessionId: string): Promise<boolean> {
  try {
    return await store.isRevoked(sessionId);
  } catch (err) {
    logger.warn({ err }, "[auth] could not check the session revocation list; letting the request through");
    return false;
  }
}
