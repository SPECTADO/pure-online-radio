import cors, { type CorsOptions } from "cors";
import type { Request, RequestHandler } from "express";

/**
 * Cross-origin access to the api.
 *
 * The control panel and the player are served from the same origin as the api (Caddy, or a Vite dev proxy), so
 * they need no CORS at all. What used to be here -- reflect any Origin, with credentials -- let every other origin
 * that counts as the same *site* (a sibling subdomain, another port of the same host; SameSite=Strict cookies are
 * still sent from those) read any response as the logged-in manager and act for them.
 *
 *  - /public/*: readable from anywhere, without credentials. It is public data (now playing, station, stream
 *    info, cover art), and a station's own website may want to show it.
 *  - everything else: no CORS headers unless the request's Origin is listed in CORS_ALLOWED_ORIGINS (exact
 *    origins, comma-separated; empty by default). Only those get credentials.
 */
export function corsMiddleware(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  const publicOptions: CorsOptions = { origin: "*", credentials: false, methods: ["GET", "HEAD"] };
  const closedOptions: CorsOptions = { origin: false };
  return cors((req, callback) => {
    const path = (req as Request).path;
    if (path === "/public" || path.startsWith("/public/")) {
      callback(null, publicOptions);
      return;
    }
    const origin = req.headers.origin;
    callback(null, typeof origin === "string" && allowed.has(origin) ? { origin, credentials: true } : closedOptions);
  });
}

/**
 * Lets other websites SHOW what /public/* serves (v0.9.0): helmet's default `Cross-Origin-Resource-Policy:
 * same-origin` makes a browser refuse a cover image or the station logo inside the player embedded on another
 * origin, even though the same bytes are readable there with CORS. Only /public/*: everything else keeps
 * `same-origin`. Register it after helmet.
 */
export function publicResourcePolicy(): RequestHandler {
  return (req, res, next) => {
    if (req.path === "/public" || req.path.startsWith("/public/")) {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    }
    next();
  };
}

/** "https://a.example, https://b.example" -> exact origins; throws on an entry that is not a bare origin. */
export function parseAllowedOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let origin: string;
      try {
        origin = new URL(entry).origin;
      } catch {
        throw new Error(`"${entry}" is not a URL`);
      }
      if (origin === "null" || origin !== entry.replace(/\/$/, "")) {
        throw new Error(`"${entry}" must be a bare origin like https://www.example.com (scheme, host, optional port)`);
      }
      return origin;
    });
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses a state-changing request that a browser says comes from another site or another origin of this site.
 *
 * Closing CORS stops other origins from READING responses, but a browser still SENDS a "simple" request (a form
 * post, a multipart upload, a POST without a body) from a sibling subdomain or another port of the same host, with
 * the SameSite=Strict cookies. Browsers label every request with Sec-Fetch-Site; the panel's own requests are
 * "same-origin" (also through the Vite dev proxy). "same-site" and "cross-site" writes are refused unless their
 * Origin is in CORS_ALLOWED_ORIGINS. A request without the header (curl, the encoder, an old browser, or a browser
 * on a plain-http address other than localhost, where the header is not sent) passes as before.
 */
export function crossSiteWriteGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const site = req.headers["sec-fetch-site"];
    if (site !== "cross-site" && site !== "same-site") return next();
    const origin = req.headers.origin;
    if (typeof origin === "string" && allowed.has(origin)) return next();
    res.status(403).json({ error: "cross-site request refused" });
  };
}
