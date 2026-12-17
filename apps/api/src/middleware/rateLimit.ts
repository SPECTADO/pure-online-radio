import rateLimit, { ipKeyGenerator } from "express-rate-limit";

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
