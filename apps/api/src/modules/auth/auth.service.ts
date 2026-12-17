import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { prisma } from "@spectado/database";
import { AuthUserSchema, effectivePermissions, type AuthUserDTO, type Role } from "@spectado/shared-types";
import { config } from "../../config/env.js";
import { BCRYPT_COST, DUMMY_HASH } from "./passwordHash.js";
import { isSessionRevoked, newSessionId, sessionExpiresAt } from "./sessionRevocation.js";

export class InvalidCredentialsError extends Error {}
export class UnchangedPasswordError extends Error {}

/** The logged-in user as every request sees it (`req.user`): re-read from the DB on each request by
 * requireAuth, never taken from the JWT. `permissions` is the effective set (ADMIN = every key). */
export interface RequestUser extends AuthUserDTO {
  sessionVersion: number;
}

/** The only claims a token carries (ADR-0014): who, which kind, and the session version it was issued
 * under. Role and permissions are deliberately NOT in the token -- they are read per request. */
export interface TokenClaims {
  id: string;
  sv: number;
  /** The login this token belongs to (0.8.1, sessionRevocation.ts). Absent in tokens issued before 0.8.1. */
  sid?: string;
}

const AUTHZ_USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  role: true,
  permissions: true,
  isActive: true,
  sessionVersion: true,
} as const;

type AuthzUserRow = {
  id: string;
  username: string;
  displayName: string | null;
  role: Role;
  permissions: string[];
  isActive: boolean;
  sessionVersion: number;
};

function toRequestUser(user: AuthzUserRow): RequestUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    permissions: effectivePermissions(user.role, user.permissions),
    sessionVersion: user.sessionVersion,
  };
}

/** The wire shape (`AuthUserDTO`) of a request user -- strips the session version. */
export function toAuthUserDTO(user: RequestUser): AuthUserDTO {
  const { sessionVersion: _sv, ...dto } = user;
  return AuthUserSchema.parse(dto);
}

/**
 * Changes the password of `userId` after checking `currentPassword`, and bumps the session version so
 * every other session of that user is logged out (amendment 2). Returns the updated user (new `sv`), for
 * re-issuing the caller's own cookies. Throws InvalidCredentialsError on a wrong current password.
 */
export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<RequestUser> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  const matches = await bcrypt.compare(currentPassword, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.isActive || !matches) {
    throw new InvalidCredentialsError("current password is incorrect");
  }
  // Legacy bcrypt hashes can match different strings because bcrypt only uses the first 72 bytes.
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw new UnchangedPasswordError("the new password must differ from the current one");
  }
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { passwordHash, sessionVersion: { increment: 1 } },
    select: AUTHZ_USER_SELECT,
  });
  return toRequestUser(updated);
}

/** "Log out everywhere" for oneself: bumps the session version (every token stops working). */
export async function revokeAllSessions(userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
}

/** Checks username and password, nothing else: whether that is enough for a session is decided by the login route. */
export async function authenticate(username: string, password: string): Promise<RequestUser> {
  const user = await prisma.user.findUnique({ where: { username } });
  const passwordMatches = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.isActive || !passwordMatches) {
    throw new InvalidCredentialsError("invalid username or password");
  }

  return toRequestUser(user);
}

/** Asks for the current password again before a change of one's own second factors. */
export async function checkCurrentPassword(userId: string, password: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  const matches = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  return !!user && matches;
}

/** The user as they are now, unless deactivated or gone: for a login that starts without a password. */
export async function loadActiveUser(userId: string): Promise<RequestUser | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: AUTHZ_USER_SELECT });
  return user?.isActive ? toRequestUser(user) : null;
}

/**
 * One primary-key lookup per authenticated request (amendment 3 of the 0.4.0 brief, no cache): the
 * user must exist, be active and still be on the session version the token was issued under.
 * Returns null otherwise (the caller answers 401). This is what makes revocation immediate.
 */
export async function loadRequestUser(claims: TokenClaims): Promise<RequestUser | null> {
  const user = await prisma.user.findUnique({ where: { id: claims.id }, select: AUTHZ_USER_SELECT });
  if (!user || !user.isActive || user.sessionVersion !== claims.sv) {
    return null;
  }
  // This one login was logged out (sessionRevocation.ts).
  if (claims.sid && (await isSessionRevoked(claims.sid))) return null;
  return toRequestUser(user);
}

/** Access and refresh tokens share one secret, so each carries a `typ` claim and each verifier
 * checks it -- otherwise a 7-day refresh token dropped into the access_token cookie would pass
 * requireAuth directly. Tokens without a numeric `sv` (minted before 0.4.0) are rejected too: every
 * user logs in once after the upgrade. */
export type TokenType = "access" | "refresh";

export function newLoginSessionId(): string {
  // A refresh just before the refresh token expires can issue one last access token.
  const refreshSeconds = Math.max(0, Math.floor(ttlToMs(config.jwt.refreshTtl) / 1000));
  const accessSeconds = Math.max(0, Math.floor(ttlToMs(config.jwt.accessTtl) / 1000));
  return newSessionId(Math.floor(Date.now() / 1000) + refreshSeconds + accessSeconds);
}

function signToken(user: { id: string; sessionVersion: number }, typ: TokenType, ttl: string, sid: string): string {
  const claims: TokenClaims & { typ: TokenType } = { id: user.id, sv: user.sessionVersion, sid, typ };
  const iat = Math.floor(Date.now() / 1000);
  const exp = Math.min(iat + Math.floor(ttlToMs(ttl) / 1000), sessionExpiresAt(sid) ?? Infinity);
  return jwt.sign({ ...claims, iat, exp }, config.jwt.secret);
}

/** `sid`: the login's session id -- a new one at login (the default), the token's own on a refresh. */
export function signAccessToken(user: { id: string; sessionVersion: number }, sid: string = newLoginSessionId()): string {
  return signToken(user, "access", config.jwt.accessTtl, sid);
}

export function signRefreshToken(user: { id: string; sessionVersion: number }, sid: string = newLoginSessionId()): string {
  return signToken(user, "refresh", config.jwt.refreshTtl, sid);
}

/** Verifies a token's signature/expiry, its `typ` and the presence of `id`/`sv`; throws on any mismatch. */
export function verifyToken(token: string, typ: TokenType): TokenClaims {
  const decoded = jwt.verify(token, config.jwt.secret);
  if (typeof decoded !== "object" || decoded.typ !== typ) {
    throw new Error(`not a${typ === "access" ? "n" : ""} ${typ} token`);
  }
  const { id, sv, sid } = decoded as { id?: unknown; sv?: unknown; sid?: unknown };
  if (typeof id !== "string" || typeof sv !== "number" || !Number.isInteger(sv)) {
    throw new Error("token is missing its id/sv claims");
  }
  return typeof sid === "string" && sid ? { id, sv, sid } : { id, sv };
}

/**
 * A refresh token from before 0.8.1 has no session id, so logging out could never revoke it; it is refused, which
 * costs every user one new login after the upgrade (when their 15-minute access token runs out).
 */
export function verifyRefreshToken(token: string): TokenClaims & { sid: string } {
  const claims = verifyToken(token, "refresh");
  if (!claims.sid) throw new Error("refresh token without a session id");
  return { ...claims, sid: claims.sid };
}

/** Converts a jsonwebtoken-style TTL string ("15m", "7d", ...) to milliseconds for cookie maxAge. */
export function ttlToMs(ttl: string): number {
  const match = /^(\d+)\s*(ms|s|m|h|d)$/.exec(ttl.trim());
  if (!match) {
    const n = Number(ttl);
    return Number.isFinite(n) ? n : 15 * 60_000;
  }
  const value = Number(match[1]);
  const unit = match[2] as "ms" | "s" | "m" | "h" | "d";
  const multipliers: Record<typeof unit, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return value * multipliers[unit];
}
