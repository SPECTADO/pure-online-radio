import type { Express, NextFunction, Request, RequestHandler, Response, Router } from "express";
import type { Permission } from "@spectado/shared-types";
import { requireAnyPermission, requireAuth, requirePermission } from "./auth.js";
import { internalOnly } from "./internalOnly.js";
import { auditWritesOnFinish } from "../lib/audit.js";

/**
 * Declarative route access (ADR-0014, brief amendment 9). EVERY route in the api is registered with
 * one of these guards as its FIRST handler:
 *
 *   songsRoutes.delete("/:id", allow("library.music.delete"), async (req, res) => { ... });
 *
 * The guard both enforces the rule and carries it as data (`ROUTE_ACCESS`), so `collectRoutes(app)`
 * can list every route with its access rule. routeAccess.test.ts fails when any route was registered
 * without a guard or when the rules differ from the reviewed table in routePermissions.ts, and calls
 * every permission-guarded route as a user lacking the key, expecting 403. Router-wide auth
 * (`router.use(requireAuth, ...)`) is not used anymore: it would hide a route that forgot its guard.
 */
export type RouteAccess =
  | { kind: "public" }
  | { kind: "internal"; via: "bearer" | "signed" }
  | { kind: "authOnly" }
  | { kind: "all"; keys: readonly Permission[] }
  | { kind: "any"; keys: readonly Permission[] };

export const ROUTE_ACCESS: unique symbol = Symbol.for("spectado.routeAccess");

type GuardHandler = RequestHandler & { [ROUTE_ACCESS]: RouteAccess };

function chain(...steps: Array<(req: Request, res: Response, next: NextFunction) => unknown>): RequestHandler {
  return (req, res, next) => {
    let i = 0;
    const step = (err?: unknown): void => {
      if (err) {
        next(err);
        return;
      }
      const current = steps[i++];
      if (!current) {
        next();
        return;
      }
      try {
        const result = current(req, res, step);
        if (result instanceof Promise) result.catch(next);
      } catch (e) {
        next(e);
      }
    };
    step();
  };
}

function guard(access: RouteAccess, handler: RequestHandler): GuardHandler {
  // A fresh function per route: the marker must never be shared (or overwritten) between routes.
  const g = ((req, res, next) => handler(req, res, next)) as GuardHandler;
  g[ROUTE_ACCESS] = access;
  return g;
}

const passThrough: RequestHandler = (_req, _res, next) => next();

/** No authentication at all (public player endpoints, login/refresh/logout, healthz). */
// Typed as a bare `(req: any, ...) => void`, not RequestHandler: as the FIRST handler of a route, a
// RequestHandler would pin Express's route-param inference to ParamsDictionary/any, and the later
// handlers would lose `req.params.id: string`. A plain any-parameter function contributes no inference.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Guard = (req: any, res: any, next: any) => void;

export function publicRoute(): Guard {
  return guard({ kind: "public" }, passThrough) as unknown as Guard;
}

/** Encoder-only: the shared ENCODER_CALLBACK_TOKEN bearer (middleware/internalOnly.ts). */
export function internalBearer(): Guard {
  return guard({ kind: "internal", via: "bearer" }, internalOnly) as unknown as Guard;
}

/** Encoder-only, authenticated by the route's own HMAC signature check inside the handler. */
export function internalSigned(): Guard {
  return guard({ kind: "internal", via: "signed" }, passThrough) as unknown as Guard;
}

/** Any logged-in, active user. Reads are open to everyone (brief §2.1). */
export function authOnly(): Guard {
  return guard({ kind: "authOnly" }, requireAuth) as unknown as Guard;
}

/** Logged in AND holding every one of `keys`. A successful write is recorded in the audit log
 * (lib/audit.ts, auditWritesOnFinish). */
export function allow(...keys: [Permission, ...Permission[]]): Guard {
  return guard(
    { kind: "all", keys },
    chain(requireAuth, requirePermission(...keys), auditWritesOnFinish),
  ) as unknown as Guard;
}

/** Logged in AND holding at least one of `keys` (the handler then refines, e.g. per field). */
export function allowAny(...keys: [Permission, Permission, ...Permission[]]): Guard {
  return guard(
    { kind: "any", keys },
    chain(requireAuth, requireAnyPermission(...keys), auditWritesOnFinish),
  ) as unknown as Guard;
}

/**
 * Marks a reviewed, NON-endpoint middleware (helmet, cors, body/cookie parsers, request logging, rate
 * limiting, the error handler) registered with `app.use(...)` / `router.use(...)`. collectRoutes() reports
 * every OTHER `use` layer as unguarded, so a handler that answers requests via `use` (which bypasses the
 * per-route guards) fails routeAccess.test.ts until it is either turned into a guarded route or reviewed
 * and marked here. Sets a property on `fn` itself and returns it unchanged.
 */
export const REVIEWED_MIDDLEWARE: unique symbol = Symbol.for("spectado.reviewedMiddleware");

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
export function reviewedMiddleware<T extends Function>(fn: T): T {
  (fn as unknown as Record<symbol, boolean>)[REVIEWED_MIDDLEWARE] = true;
  return fn;
}

function isReviewedMiddleware(handle: unknown): boolean {
  return typeof handle === "function" && (handle as unknown as Record<symbol, unknown>)[REVIEWED_MIDDLEWARE] === true;
}

export function accessOf(handler: unknown): RouteAccess | undefined {
  return typeof handler === "function" ? (handler as Partial<GuardHandler>)[ROUTE_ACCESS] : undefined;
}

// --- mounting + introspection ---

const MOUNT_PREFIX = new WeakMap<object, string>();

/** `app.use(prefix, router)` that also remembers the prefix, so collectRoutes() can report full paths. */
export function mountRoutes(app: Express, prefix: string, router: Router): void {
  MOUNT_PREFIX.set(router, prefix);
  app.use(prefix, router);
}

export interface CollectedRoute {
  method: string;
  path: string;
  /** undefined = the route's first handler is not a guard (a test failure). */
  access: RouteAccess | undefined;
}

interface LayerLike {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown; method?: string }> };
  handle?: unknown;
  name?: string;
}

function joinPath(prefix: string, path: string): string {
  const joined = `${prefix}${path === "/" ? "" : path}`;
  return joined === "" ? "/" : joined;
}

/**
 * Walks the app's router stack (one level of mounted routers) and lists every route + its guard. Unknown
 * routers and `use` middleware not marked with reviewedMiddleware() are listed with `access: undefined`.
 */
export function collectRoutes(app: Express): CollectedRoute[] {
  const out: CollectedRoute[] = [];
  const visit = (stack: LayerLike[], prefix: string, nested: boolean): void => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          const first = layer.route.stack.find((l) => !l.method || l.method === method);
          out.push({
            method: method.toUpperCase(),
            path: joinPath(prefix, layer.route.path),
            access: accessOf(first?.handle),
          });
        }
        continue;
      }
      const handle = layer.handle as { stack?: LayerLike[] } | undefined;
      if (handle && Array.isArray(handle.stack)) {
        const mount = MOUNT_PREFIX.get(handle);
        if (mount === undefined || nested) {
          // A router mounted without mountRoutes() would have unknown paths -- report it so the test fails.
          out.push({ method: "USE", path: `${prefix}<unknown router>`, access: undefined });
          continue;
        }
        visit(handle.stack, joinPath(prefix, mount), true);
        continue;
      }
      // A plain `use` layer (app.use / router.use with a function). It runs for every path under its mount
      // point and could answer requests without any guard, so only reviewed middleware may take this form.
      // (Express 5 layers keep no path string, hence the placeholder.)
      if (!isReviewedMiddleware(layer.handle)) {
        out.push({ method: "USE", path: `${prefix}<middleware ${layer.name ?? "<anonymous>"}>`, access: undefined });
      }
    }
  };
  const router = (app as unknown as { router: { stack: LayerLike[] } }).router;
  visit(router.stack, "", false);
  return out;
}
