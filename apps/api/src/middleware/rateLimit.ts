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
