import { Router, type CookieOptions, type Response } from "express";
import { ChangePasswordRequestSchema, LoginRequestSchema } from "@spectado/shared-types";
import { AUDIT_TEXT_MAX, auditRequest } from "../../lib/audit.js";
import { config } from "../../config/env.js";
import { changePasswordRateLimit, loginIpRateLimit, loginRateLimit } from "../../middleware/rateLimit.js";
import {
  InvalidCredentialsError,
  authenticate,
  changePassword,
  loadRequestUser,
  revokeAllSessions,
  signAccessToken,
  signRefreshToken,
  toAuthUserDTO,
  ttlToMs,
  verifyRefreshToken,
} from "./auth.service.js";
import { authOnly, publicRoute } from "../../middleware/routeAccess.js";
import { dropUserPresence } from "../presence/presenceStore.js";

export const authRoutes = Router();

// `secure` follows whether the site is really served over HTTPS (PUBLIC_BASE_URL's scheme, or an
// explicit COOKIE_SECURE -- see config/env.ts), not NODE_ENV. Over plain HTTP (local dev at
// http://localhost:8000 / :5173, or a LAN deploy with SITE_ADDRESS unset) a `Secure` cookie isn't
// just unsent, some browsers (Safari confirmed) refuse to store it at all, so login looks like it
// succeeds (the JSON body comes back fine) while every subsequent authenticated request 401s
// because no cookie was ever actually kept.
const cookieBase: CookieOptions = {
  httpOnly: true,
  secure: config.cookieSecure,
  sameSite: "strict",
};

authRoutes.post("/login", publicRoute(), loginIpRateLimit, loginRateLimit, async (req, res, next) => {
  const parsed = LoginRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }

  try {
    const user = await authenticate(parsed.data.username, parsed.data.password);
    issueSessionCookies(res, user);
    await auditRequest(req, res, { userId: user.id, action: "auth.login", targetType: "user", targetId: user.id });
    res.json(toAuthUserDTO(user));
  } catch (err) {
    if (err instanceof InvalidCredentialsError) {
      // Unknown and known usernames are logged alike (no user id); the name is truncated (amendment 10).
      await auditRequest(req, res, {
        userId: null,
        action: "auth.loginFailed",
        targetType: "user",
        meta: { username: parsed.data.username.slice(0, AUDIT_TEXT_MAX), ip: req.ip ?? null },
      });
      res.status(401).json({ error: "invalid username or password" });
      return;
    }
    next(err);
  }
});

function issueSessionCookies(res: Response, user: { id: string; sessionVersion: number }): void {
  res.cookie("access_token", signAccessToken(user), { ...cookieBase, maxAge: ttlToMs(config.jwt.accessTtl) });
  res.cookie("refresh_token", signRefreshToken(user), { ...cookieBase, maxAge: ttlToMs(config.jwt.refreshTtl) });
}

/**
 * Change your own password (amendment 2): needs the current one, is throttled like login, bumps the
 * session version (every OTHER session of yours is logged out) and re-issues this browser's cookies with
 * the new version, so the caller stays logged in.
 */
authRoutes.post("/change-password", authOnly(), changePasswordRateLimit, async (req, res, next) => {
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
    issueSessionCookies(res, user);
    await auditRequest(req, res, { action: "auth.changePassword", targetType: "user", targetId: user.id });
    res.json(toAuthUserDTO(user));
  } catch (err) {
    if (err instanceof InvalidCredentialsError) {
      await auditRequest(req, res, { action: "auth.changePasswordFailed", targetType: "user", targetId: req.user!.id });
      res.status(401).json({ error: "current password is incorrect" });
      return;
    }
    next(err);
  }
});

/** "Log out everywhere": bumps your session version (all your tokens, on every device, stop working)
 * and clears this browser's cookies. */
authRoutes.post("/logout-everywhere", authOnly(), async (req, res, next) => {
  try {
    await revokeAllSessions(req.user!.id);
    await dropUserPresence(req.user!.id);
    await auditRequest(req, res, { action: "auth.logoutEverywhere", targetType: "user", targetId: req.user!.id });
    res.clearCookie("access_token", cookieBase);
    res.clearCookie("refresh_token", cookieBase);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

authRoutes.post("/refresh", publicRoute(), async (req, res) => {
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
  const accessToken = signAccessToken(user);
  res.cookie("access_token", accessToken, { ...cookieBase, maxAge: ttlToMs(config.jwt.accessTtl) });
  res.json(toAuthUserDTO(user));
});

authRoutes.post("/logout", publicRoute(), (_req, res) => {
  res.clearCookie("access_token", cookieBase);
  res.clearCookie("refresh_token", cookieBase);
  res.status(204).end();
});

// requireAuth (inside authOnly) already re-read the user from the DB on this request; permissions are
// the effective set (ADMIN expanded to every key). The panel refetches this on focus to pick up changes.
authRoutes.get("/me", authOnly(), (req, res) => {
  res.json(toAuthUserDTO(req.user!));
});
