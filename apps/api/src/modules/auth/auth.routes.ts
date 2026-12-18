import { Router } from "express";
import { ChangePasswordRequestSchema } from "@spectado/shared-types";
import { auditRequest } from "../../lib/audit.js";
import { config } from "../../config/env.js";
import { logger } from "../../logger.js";
import { accountRateLimit, currentPasswordRateLimit, sessionRateLimit } from "../../middleware/rateLimit.js";
import {
  InvalidCredentialsError,
  UnchangedPasswordError,
  changePassword,
  loadRequestUser,
  revokeAllSessions,
  signAccessToken,
  toAuthUserDTO,
  ttlToMs,
  verifyRefreshToken,
  verifyToken,
} from "./auth.service.js";
import { registerAccountSecurityRoutes } from "./accountSecurity.routes.js";
import { registerLoginRoutes } from "./login.routes.js";
import { cookieBase, renewSessionCookies } from "./session.js";
import { revokeSession } from "./sessionRevocation.js";
import { authOnly, publicRoute } from "../../middleware/routeAccess.js";
import { stopLiveSessionsOf } from "../liveMic/stopLiveSessions.js";
import { dropUserPresence } from "../presence/presenceStore.js";

/** Session upkeep (refresh, logout, /me, the own password). Logging in is in login.routes.ts, the second factors of
 * the own account are in accountSecurity.routes.ts. */
export const authRoutes = Router();

registerLoginRoutes(authRoutes);
registerAccountSecurityRoutes(authRoutes);

/**
 * Change your own password (amendment 2): needs the current one, is throttled like login, bumps the
 * session version (every OTHER session of yours is logged out) and re-issues this browser's cookies with
 * the new version, so the caller stays logged in, for as long as this login would have lasted anyway.
 */
authRoutes.post("/change-password", authOnly(), accountRateLimit, currentPasswordRateLimit, async (req, res, next) => {
  const parsed = ChangePasswordRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }
  if (parsed.data.newPassword === parsed.data.currentPassword) {
    res.status(400).json({ error: "the new password must differ from the current one" });
    return;
  }
  try {
    const user = await changePassword(req.user!.id, parsed.data.currentPassword, parsed.data.newPassword);
    // Every other session of this user ends, and so does a live-mic session: its own token is not reached by the
    // session version, and a password is changed exactly when someone else may hold what this user held.
    await stopLiveSessionsOf(user.id, user.id);
    renewSessionCookies(req, res, user);
    await auditRequest(req, res, { action: "auth.changePassword", targetType: "user", targetId: user.id });
    res.json(toAuthUserDTO(user));
  } catch (err) {
    if (err instanceof InvalidCredentialsError) {
      await auditRequest(req, res, { action: "auth.changePasswordFailed", targetType: "user", targetId: req.user!.id });
      // 400, not 401: the panel takes a 401 for an expired session and sends the user to the login page.
      res.status(400).json({ error: "current password is incorrect", code: "wrongPassword" });
      return;
    }
    if (err instanceof UnchangedPasswordError) {
      res.status(400).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/** "Log out everywhere": bumps your session version (all your tokens, on every device, stop working)
 * and clears this browser's cookies. */
authRoutes.post("/logout-everywhere", authOnly(), accountRateLimit, async (req, res, next) => {
  try {
    await revokeAllSessions(req.user!.id);
    // "Everywhere" includes the air: a live-mic session has its own token, which the session version does not reach.
    await stopLiveSessionsOf(req.user!.id, req.user!.id);
    await dropUserPresence(req.user!.id);
    await auditRequest(req, res, { action: "auth.logoutEverywhere", targetType: "user", targetId: req.user!.id });
    res.clearCookie("access_token", cookieBase);
    res.clearCookie("refresh_token", cookieBase);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

authRoutes.post("/refresh", publicRoute(), sessionRateLimit, async (req, res) => {
  const refreshToken = req.cookies?.refresh_token as string | undefined;
  if (!refreshToken) {
    res.status(401).json({ error: "missing refresh token" });
    return;
  }

  let claims;
  try {
    claims = verifyRefreshToken(refreshToken);
  } catch {
    res.status(401).json({ error: "invalid or expired refresh token" });
    return;
  }

  // Re-check the DB: a deactivated/deleted user, or one whose sessionVersion was bumped since this
  // refresh token was issued (password change, "log out everywhere"...), gets no new access token.
  const user = await loadRequestUser(claims);
  if (!user) {
    res.status(401).json({ error: "session revoked or user no longer active" });
    return;
  }
  // The same login continues: keep its session id, so logging out later revokes this access token too.
  const accessToken = signAccessToken(user, claims.sid);
  res.cookie("access_token", accessToken, { ...cookieBase, maxAge: ttlToMs(config.jwt.accessTtl) });
  res.json(toAuthUserDTO(user));
});

/**
 * Logs this browser out and revokes this login on the server: a copy of its tokens stops working at once, not when
 * the refresh token expires. Public (an expired access token must still be able to log out); a token that does not
 * verify, or one from before 0.8.1 without a session id, just has its cookies cleared.
 */
authRoutes.post("/logout", publicRoute(), sessionRateLimit, async (req, res) => {
  let sid: string | undefined;
  for (const [cookie, typ] of [
    ["refresh_token", "refresh"],
    ["access_token", "access"],
  ] as const) {
    const token = req.cookies?.[cookie] as string | undefined;
    if (!token || sid) continue;
    try {
      sid = verifyToken(token, typ).sid;
    } catch {
      // expired or not ours: nothing to revoke with this one
    }
  }
  if (sid) {
    try {
      await revokeSession(sid);
    } catch (err) {
      // The browser is logged out either way; a copy of the tokens stays valid until they expire.
      logger.warn({ err }, "[auth] could not put the login on the revocation list; only the cookies were cleared");
    }
  }
  res.clearCookie("access_token", cookieBase);
  res.clearCookie("refresh_token", cookieBase);
  res.status(204).end();
});

// requireAuth (inside authOnly) already re-read the user from the DB on this request; permissions are
// the effective set (ADMIN expanded to every key). The panel refetches this on focus to pick up changes.
authRoutes.get("/me", authOnly(), accountRateLimit, (req, res) => {
  res.json(toAuthUserDTO(req.user!));
});
