import type { NextFunction, Request, Response } from "express";
import { prisma } from "@spectado/database";
import { logger } from "../logger.js";

/**
 * The generic audit log (AuditEvent, ADR-0014 / brief §2.6 and amendment 10). Two ways in:
 *
 *  - `writeAudit()` / `auditRequest()`: explicit events with a hand-picked action and meta (logins, user
 *    and permission changes, password changes). `auditRequest` also marks the response as audited so the
 *    generic hook below does not record it a second time.
 *  - `auditWritesOnFinish`: run by every permission guard (`allow()` / `allowAny()` in routeAccess.ts).
 *    For a write request (anything but GET/HEAD/OPTIONS) that ends with a 2xx/3xx status it records
 *    `<targetType>.<verb>` with the NAMES of the body fields sent (never their values, so no secrets),
 *    the uploaded file name and, for batch requests, the ids. That covers uploads, edits, deletes, queue,
 *    playout, schedule, clock wheels, settings, relays and the live mic without touching every handler.
 *
 * Writing is fire-and-forget: a failing audit insert is logged and never fails the request.
 */

export interface AuditEntry {
  userId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  meta?: Record<string, unknown>;
}

/** Failed-login usernames (and other free text from the client) are cut to this length (amendment 10). */
export const AUDIT_TEXT_MAX = 64;

// Keys NAMED like a secret ("password", "currentPassword", "passwordHash", "accessToken", "secret"...).
// "passwordReset: true" is a flag, not a secret, and is kept.
const SECRET_KEY = /(password|passwordhash|hash|secret|token|credentials?)$/i;

/** Drops secret-looking keys (recursively) -- a safety net for explicit meta objects. */
export function scrubSecrets(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => scrubSecrets(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY.test(k)) continue;
    out[k] = scrubSecrets(v, depth + 1);
  }
  return out;
}

export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: {
        userId: entry.userId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId ?? null,
        meta: (scrubSecrets(entry.meta ?? {}) ?? {}) as object,
      },
    });
  } catch (err) {
    logger.warn({ err, action: entry.action }, "[audit] failed to write audit event");
  }
}

/** Explicit audit for the current request's user; the generic finish hook then skips this request. */
export function auditRequest(
  req: Request,
  res: Response,
  entry: Omit<AuditEntry, "userId"> & { userId?: string | null },
): Promise<void> {
  res.locals.audited = true;
  return writeAudit({ userId: entry.userId === undefined ? (req.user?.id ?? null) : entry.userId, ...entry });
}

// --- the generic write hook ---

/** API mount prefix -> audit target type. Anything not listed falls back to the prefix itself. */
const TARGET_TYPES: Record<string, string> = {
  "/library/categories": "category",
  "/library/songs": "song",
  "/library/jingles": "jingle",
  "/library/ads": "ad",
  "/library/voice-tracks": "voiceTrack",
  "/podcasts": "podcast",
  "/queue": "queue",
  "/schedule": "scheduleRule",
  "/clock-wheels": "clockWheel",
  "/settings/separation-rules": "separationRules",
  "/settings/station": "stationSettings",
  "/settings/scratch-pad": "scratchPad",
  "/settings/stream": "streamSettings",
  "/settings/security": "securitySettings",
  "/external-streams": "relay",
  "/live-mic": "liveMic",
  "/users": "user",
};

/** Readable action names where the generic `<type>.<path literal | method verb>` rule would be unclear. */
const ACTION_OVERRIDES: Record<string, string> = {
  "POST /library/songs": "song.upload",
  "POST /library/jingles": "jingle.upload",
  "POST /library/ads": "ad.upload",
  "POST /library/voice-tracks": "voiceTrack.upload",
  "POST /podcasts": "podcast.subscribe",
  "POST /queue/items": "queue.add",
  "DELETE /queue/items/:id": "queue.remove",
  "PATCH /queue/items/reorder": "queue.reorder",
  "DELETE /queue/rotation": "queue.clearRotation",
  "POST /queue/jingle/play": "queue.jinglePlay",
  "POST /queue/jingle/stop": "queue.jingleStop",
  "POST /live-mic/session": "liveMic.start",
  "POST /live-mic/stop": "liveMic.stop",
  "POST /live-mic/session/:id/stop": "liveMic.stop",
};

/** Writes not worth an audit row: the live music-level fader sends a request per slider movement. */
const NOT_AUDITED = new Set(["POST /live-mic/music-volume"]);

const METHOD_VERB: Record<string, string> = { POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };

function joinRoute(base: string, path: string): string {
  return `${base}${path === "/" ? "" : path}` || "/";
}

/** `{targetType, action}` for a route, e.g. ("DELETE", "/library/songs", "/:id") -> song.delete. Exported for tests. */
export function describeWrite(method: string, baseUrl: string, routePath: string): { targetType: string; action: string } {
  const targetType = TARGET_TYPES[baseUrl] ?? (baseUrl.replace(/^\//, "").replace(/\//g, ".") || "api");
  const full = `${method} ${joinRoute(baseUrl, routePath)}`;
  const override = ACTION_OVERRIDES[full];
  if (override) return { targetType, action: override };
  const literals = routePath.split("/").filter((seg) => seg && !seg.startsWith(":"));
  const verb = literals.length > 0 ? literals.join(".") : (METHOD_VERB[method] ?? method.toLowerCase());
  return { targetType, action: `${targetType}.${verb}` };
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function bodyMeta(req: Request): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  const body: unknown = req.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const fields = Object.keys(body);
    if (fields.length > 0) meta.fields = fields;
    const ids = (body as { ids?: unknown }).ids;
    if (Array.isArray(ids)) meta.ids = ids.filter((id) => typeof id === "string").slice(0, 100);
  }
  const files: string[] = [];
  if (req.file) files.push(req.file.originalname);
  if (req.files) {
    const list = Array.isArray(req.files) ? req.files : Object.values(req.files).flat();
    for (const f of list) files.push(f.originalname);
  }
  if (files.length > 0) meta.files = files.map((f) => f.slice(0, 200));
  return meta;
}

/**
 * Express middleware (run by the permission guards): records a successful write when the response
 * finishes. Captures the `id` of a JSON response body as the target of a create.
 */
export function auditWritesOnFinish(req: Request, res: Response, next: NextFunction): void {
  if (READ_METHODS.has(req.method)) {
    next();
    return;
  }
  // The guard runs as the route's first handler, so the route, mount prefix and params are known now
  // (and are captured now: Express may reset them once the request leaves the router).
  const routePath = (req.route as { path?: unknown } | undefined)?.path;
  const baseUrl = req.baseUrl;
  const paramId = typeof req.params?.id === "string" ? req.params.id : undefined;
  if (typeof routePath !== "string" || NOT_AUDITED.has(`${req.method} ${joinRoute(baseUrl, routePath)}`)) {
    next();
    return;
  }
  let responseId: string | undefined;
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (body && typeof body === "object" && typeof (body as { id?: unknown }).id === "string") {
      responseId = (body as { id: string }).id;
    }
    return originalJson(body);
  }) as Response["json"];

  res.on("finish", () => {
    if (res.locals.audited || res.statusCode >= 400) return;
    const { targetType, action } = describeWrite(req.method, baseUrl, routePath);
    void writeAudit({
      userId: req.user?.id ?? null,
      action,
      targetType,
      targetId: paramId ?? responseId ?? null,
      meta: { ...bodyMeta(req), status: res.statusCode },
    });
  });
  next();
}

/** Deletes audit events older than `retentionDays` (amendment 10). Returns how many were removed. */
export async function pruneAuditEvents(now: Date, retentionDays: number): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const { count } = await prisma.auditEvent.deleteMany({ where: { createdAt: { lt: cutoff } } });
  if (count > 0) logger.info({ count, cutoff }, "[audit] pruned old audit events");
  return count;
}
