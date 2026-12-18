import type { CookieOptions, Request, Response } from "express";
import { prisma } from "@spectado/database";
import { config } from "../../config/env.js";
import { auditRequest } from "../../lib/audit.js";
import {
  newLoginSessionId,
  signAccessToken,
  signRefreshToken,
  ttlToMs,
  verifyToken,
  type RequestUser,
} from "./auth.service.js";
import { sessionExpiresAt } from "./sessionRevocation.js";

// `secure` follows whether the site is really served over HTTPS (PUBLIC_BASE_URL's scheme, or an
// explicit COOKIE_SECURE -- see config/env.ts), not NODE_ENV. Over plain HTTP (local dev at
// http://localhost:8000 / :5173, or a LAN deploy with SITE_ADDRESS unset) a `Secure` cookie isn't
// just unsent, some browsers (Safari confirmed) refuse to store it at all, so login looks like it
// succeeds (the JSON body comes back fine) while every subsequent authenticated request 401s
// because no cookie was ever actually kept.
export const cookieBase: CookieOptions = {
  httpOnly: true,
  secure: config.cookieSecure,
  sameSite: "strict",
};

type SessionUser = { id: string; sessionVersion: number };

/** A new login: both tokens carry the same new session id, which "Log out" later revokes (sessionRevocation.ts). */
function issueSessionCookies(res: Response, user: SessionUser, sid: string = newLoginSessionId()): void {
  res.cookie("access_token", signAccessToken(user, sid), { ...cookieBase, maxAge: ttlToMs(config.jwt.accessTtl) });
  res.cookie("refresh_token", signRefreshToken(user, sid), { ...cookieBase, maxAge: ttlToMs(config.jwt.refreshTtl) });
}

/**
 * New cookies for the login this request already belongs to, after its session version was bumped (password change).
 * It keeps its session id and so its signed deadline: a running session can never prolong itself, which would put off
 * the second step, or the setup of a required one, for ever. For behind an auth guard, which verified the token.
 */
export function renewSessionCookies(req: Request, res: Response, user: SessionUser): void {
  const { sid } = verifyToken(String(req.cookies?.access_token), "access");
  // An id from before 0.8.2 has no deadline to keep: a new one at least gets one.
  issueSessionCookies(res, user, sid && sessionExpiresAt(sid) !== undefined ? sid : undefined);
}

/** How a login was completed, as the audit log records it. */
export type LoginMethod = "password" | "trustedDevice" | "totp" | "recoveryCode" | "passkeySecondStep" | "passkey" | "setup";

/** The one place a login ends in a session. Every check must be done by now; the caller sends the answer. */
export async function completeLogin(req: Request, res: Response, user: RequestUser, method: LoginMethod): Promise<void> {
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  issueSessionCookies(res, user);
  await auditRequest(req, res, {
    userId: user.id,
    action: "auth.login",
    targetType: "user",
    targetId: user.id,
    meta: { method },
  });
}
