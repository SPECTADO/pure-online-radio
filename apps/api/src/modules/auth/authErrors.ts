import type { Request, RequestHandler, Response } from "express";
import type { z } from "zod";

/** An answer other than success from a login step or an own-account route: `{error, code?}` with this status. */
export class AuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const loginExpired = () => new AuthError(401, "the login expired, start again", "loginExpired");
export const setupExpired = () => new AuthError(400, "the setup expired, start again", "setupExpired");
export const passkeysUnavailable = () => new AuthError(409, "passkeys cannot be used here", "passkeysUnavailable");
export const factorRequired = () =>
  new AuthError(409, "this station requires a second factor: add another one before removing the last", "factorRequired");

/** Wraps a handler: AuthError becomes its answer, anything else goes to the error handler. Nothing may be cached:
 * several of these answers carry a secret or recovery codes. */
export function authHandler(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await handler(req, res);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}), ...err.extra });
        return;
      }
      next(err);
    }
  };
}

export function parseBody<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) throw new AuthError(400, "invalid request body", undefined, { issues: parsed.error.issues });
  return parsed.data;
}
