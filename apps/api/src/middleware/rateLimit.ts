import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";

/** Rate limit applied to all /public/* routes (unauthenticated, internet-facing). */
export const publicRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});

/** Key for the login limiter: client IP plus lower-cased username, so one attacker can't lock out
 * a username for everyone behind other IPs, yet can't try unlimited passwords per account either. */
export function loginKey(ip: string | undefined, body: unknown): string {
  const username =
    body && typeof body === "object" && typeof (body as { username?: unknown }).username === "string"
      ? (body as { username: string }).username.toLowerCase().slice(0, 128)
      : "";
  return `${ip ?? "unknown"}|${username}`;
}

/** Brute-force throttle for POST /auth/login: 10 failed attempts per 15 min per IP+username
 * (successful logins don't count). */
export const loginRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  // ipKeyGenerator collapses an IPv6 address to its /56 subnet so one client can't dodge the limiter by
  // rotating addresses inside its own prefix (express-rate-limit v8); IPv4 passes through unchanged.
  keyGenerator: (req) => loginKey(req.ip ? ipKeyGenerator(req.ip) : undefined, req.body),
  message: { error: "too many login attempts, try again later" },
});

/** Failed logins allowed per IP per 15 min, whatever usernames are tried. */
export const LOGIN_IP_FAILURE_LIMIT = 50;

/**
 * Second throttle for POST /auth/login and every later login step, keyed on the IP alone: the IP+username limiter
 * above lets one client rotate usernames forever, and every failure writes an `auth.loginFailed` audit row (kept 90 days).
 * Past this limit the request is refused before the handler, so no audit row is written either. High
 * enough that a shared office NAT is not locked out by a few mistyped passwords.
 */
export const loginIpRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: LOGIN_IP_FAILURE_LIMIT,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `ip:${req.ip ? ipKeyGenerator(req.ip) : "unknown"}`,
  message: { error: "too many login attempts, try again later" },
});

/**
 * Throttle for the requests that start a login step (WebAuthn options, the QR code of a setup): each one writes a
 * short-lived entry to Redis, and one of them needs no login at all. Counts every request, and is generous enough for
 * an office behind one address.
 */
export const loginOptionsRateLimit = rateLimit({
  windowMs: 5 * 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ip:${req.ip ? ipKeyGenerator(req.ip) : "unknown"}`,
  message: { error: "too many login attempts, try again later" },
});

/** Brute-force throttle for every own-account route that checks the current password (the password change and the
 * second factors): 10 failed attempts per 15 min, keyed by the logged-in user (it runs after the auth guard). Stops a
 * stolen session from being used to guess the password. One instance for all of them, so switching routes gives no
 * extra guesses. */
export const currentPasswordRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `user:${req.user?.id ?? (req.ip ? ipKeyGenerator(req.ip) : "unknown")}`,
  message: { error: "too many wrong passwords, try again later" },
});

/** Requests per user per 5 min to the own-account routes (/auth/me, Account security, Log out everywhere). */
export const ACCOUNT_REQUEST_LIMIT = 120;

/**
 * Ceiling for every logged-in /auth/* route, counting all requests, keyed by the user (it runs after the auth guard).
 * The routes that check a password or a code have their own, much lower, failure limits on top; this one bounds what
 * a stolen session can do with the rest (audit rows, Redis entries, bcrypt work) and is far above what the panel
 * sends: a tab reads /auth/me on load, on focus (at most every 5 s) and every 10 minutes.
 */
export const accountRateLimit = rateLimit({
  windowMs: 5 * 60_000,
  limit: ACCOUNT_REQUEST_LIMIT,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `user:${req.user?.id ?? (req.ip ? ipKeyGenerator(req.ip) : "unknown")}`,
  message: { error: "too many requests, try again later" },
});

/** Requests per IP per 5 min to the session routes that need no login (refresh, logout, the login page's config). */
export const SESSION_REQUEST_LIMIT = 300;

/**
 * Ceiling for /auth/refresh, /auth/logout and /auth/config, counting all requests, keyed on the IP. Each refresh
 * reads the user and the revocation list, so an unlimited loop is load nobody needs. High enough for an office of
 * panel tabs behind one address; a refused refresh does not log anyone out (the panel logs out only on 401/403).
 */
export const sessionRateLimit = rateLimit({
  windowMs: 5 * 60_000,
  limit: SESSION_REQUEST_LIMIT,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `ip:${req.ip ? ipKeyGenerator(req.ip) : "unknown"}`,
  message: { error: "too many requests, try again later" },
});

/** Requests per user (or, without a valid login, per IP) per 5 min to the logged-in api routes. */
export const API_REQUEST_LIMIT = 3000;

/** Path prefixes the api-wide limiter leaves alone: each has its own limiter (/auth, /public), is the encoder's
 * private channel that must never be throttled mid-broadcast (/internal), or is the container health check. */
const API_LIMIT_EXEMPT = ["/auth", "/public", "/internal", "/healthz"];

export function isApiLimitExempt(path: string): boolean {
  return API_LIMIT_EXEMPT.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Ceiling for every other api route (library, queue, schedule, settings, status, presence, live mic, users...),
 * counting all requests. Those routes already need a login and a permission key; this bounds what one stolen session
 * or one runaway client can do. Keyed by the user of a valid access token (`userIdOf`, signature checked, no database
 * read), so colleagues behind one office address do not share a budget; otherwise by the IP. Far above what the panel
 * sends: a busy tab polls a few requests every 5-10 s, and hidden tabs do not poll.
 */
export function createApiRateLimit(userIdOf: (req: Request) => string | undefined) {
  return rateLimit({
    windowMs: 5 * 60_000,
    limit: API_REQUEST_LIMIT,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => isApiLimitExempt(req.path),
    keyGenerator: (req) => {
      const userId = userIdOf(req);
      return userId ? `user:${userId}` : `ip:${req.ip ? ipKeyGenerator(req.ip) : "unknown"}`;
    },
    message: { error: "too many requests, try again later" },
  });
}
