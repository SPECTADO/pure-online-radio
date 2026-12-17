import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { loadRequestUser, type RequestUser } from "./auth.service.js";
import { AuthError, loginExpired } from "./authErrors.js";
import { loginState } from "./loginState.js";
import { cookieBase } from "./session.js";

/**
 * A login whose password was right but which still needs a second step, or the setup of a first factor. The browser
 * holds only a random id in an httpOnly cookie; no access or refresh token exists before the last step, so no other
 * route has to know that such a half-finished login exists.
 */
export const PENDING_LOGIN_COOKIE = "pending_login";
export const PENDING_LOGIN_SECONDS = 5 * 60;

/** "secondFactor": prove a factor. "setup": the station requires one and the user has none. Never interchangeable:
 * a setup step in the place of a second step would let the password alone add a factor. */
export type PendingStage = "secondFactor" | "setup";

interface StoredPendingLogin {
  userId: string;
  sv: number;
  stage: PendingStage;
}

export interface PendingLogin {
  id: string;
  user: RequestUser;
}

export async function startPendingLogin(res: Response, user: RequestUser, stage: PendingStage): Promise<void> {
  const id = randomBytes(32).toString("base64url");
  const stored: StoredPendingLogin = { userId: user.id, sv: user.sessionVersion, stage };
  await loginState.set("pending-login", id, stored, PENDING_LOGIN_SECONDS);
  res.cookie(PENDING_LOGIN_COOKIE, id, { ...cookieBase, maxAge: PENDING_LOGIN_SECONDS * 1000 });
}

/** The pending login of this browser with its user as they are now, or `loginExpired`: also when the user was
 * deactivated or logged out everywhere (password change, factor reset) since the password was checked. */
export async function loadPendingLogin(req: Request, stage: PendingStage): Promise<PendingLogin> {
  const id: unknown = req.cookies?.[PENDING_LOGIN_COOKIE];
  if (typeof id !== "string" || id === "") throw loginExpired();
  const stored = await loginState.get<StoredPendingLogin>("pending-login", id);
  if (!stored || stored.stage !== stage) throw loginExpired();
  const user = await loadRequestUser({ id: stored.userId, sv: stored.sv });
  if (!user) throw loginExpired();
  return { id, user };
}

/** Uses the pending login up, right before the session is issued: one password check gives one session at most. */
export async function claimPendingLogin(res: Response, pending: PendingLogin): Promise<void> {
  if (!(await loginState.take("pending-login", pending.id))) throw loginExpired();
  res.clearCookie(PENDING_LOGIN_COOKIE, cookieBase);
}

export const CODE_ATTEMPT_LIMIT = 10;
const CODE_ATTEMPT_WINDOW_SECONDS = 15 * 60;

/**
 * Counts an attempt to enter a code, per user over all their pending logins. Called BEFORE the code is checked, so
 * parallel requests cannot slip past the limit; a right code clears the count. Passkeys are not affected: they
 * cannot be guessed, and stay a way in while somebody who knows the password is trying codes.
 */
export async function countCodeAttempt(userId: string): Promise<void> {
  if ((await loginState.increment("wrong-codes", userId, CODE_ATTEMPT_WINDOW_SECONDS)) > CODE_ATTEMPT_LIMIT) {
    throw new AuthError(429, "too many wrong codes, try again later", "tooManyAttempts");
  }
}

export async function clearCodeAttempts(userId: string): Promise<void> {
  await loginState.delete("wrong-codes", userId);
}
