import type { NextFunction, Request, Response } from "express";
import type { Permission } from "@spectado/shared-types";
import { loadRequestUser, verifyToken, type RequestUser } from "../modules/auth/auth.service.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: RequestUser;
    }
  }
}

export type { RequestUser };

/**
 * Verifies the JWT in the httpOnly `access_token` cookie, then re-reads the user by primary key
 * (role, permissions, isActive, sessionVersion -- ADR-0014) and attaches it as `req.user`. 401 when
 * the token is missing/invalid, the user is gone or inactive, or the token's `sv` no longer matches
 * (password change, deactivation, "log out everywhere"...). The panel then tries /auth/refresh, which
 * fails for the same reasons and sends the user to the login page.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.access_token as string | undefined;
  if (!token) {
    res.status(401).json({ error: "missing access token" });
    return;
  }

  let claims;
  try {
    claims = verifyToken(token, "access");
  } catch {
    res.status(401).json({ error: "invalid or expired access token" });
    return;
  }

  try {
    const user = await loadRequestUser(claims);
    if (!user) {
      res.status(401).json({ error: "session revoked or user no longer active" });
      return;
    }
    req.user = user;
  } catch (err) {
    next(err);
    return;
  }
  next();
}

/** Whether `user` effectively holds `key` (ADMIN's list is already expanded to every key). */
export function can(user: Pick<RequestUser, "permissions"> | undefined, key: Permission): boolean {
  return !!user && user.permissions.includes(key);
}

function forbidden(res: Response, missing: readonly Permission[], mode: "all" | "any"): void {
  res.status(403).json({
    error: "forbidden",
    // Which keys would have allowed it -- shown by the panel's "You don't have permission" toast.
    required: missing,
    mode,
  });
}

/** Must run after requireAuth. 403 unless the user holds EVERY one of `keys`. */
export function requirePermission(...keys: Permission[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const missing = keys.filter((key) => !can(req.user, key));
    if (missing.length > 0) {
      forbidden(res, missing, "all");
      return;
    }
    next();
  };
}

/** Must run after requireAuth. 403 unless the user holds AT LEAST ONE of `keys`. */
export function requireAnyPermission(...keys: Permission[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    if (!keys.some((key) => can(req.user, key))) {
      forbidden(res, keys, "any");
      return;
    }
    next();
  };
}

/** In-handler variant for checks that depend on the request (owner, fields changed, file present):
 * sends the 403 and returns false when `key` is missing. */
export function ensurePermission(req: Request, res: Response, ...keys: Permission[]): boolean {
  const missing = keys.filter((key) => !can(req.user, key));
  if (missing.length > 0) {
    forbidden(res, missing, "all");
    return false;
  }
  return true;
}

/**
 * For PATCH routes that may also replace the audio: runs AFTER the multer middleware, and when the
 * request carries an audio `file` additionally requires `uploadKey` (the route guard already required
 * `edit`). So an edit-only user can change metadata but cannot swap the audio (brief §2.1). Cover art
 * (`coverArt`) is an edit, not an upload. Multer uses memory storage, so a refused file leaves nothing behind.
 */
export function requireUploadPermissionForAudioFile(uploadKey: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const files = req.files;
    const fieldFiles = files && !Array.isArray(files) ? files.file : undefined;
    const hasAudio = req.file?.fieldname === "file" || (Array.isArray(fieldFiles) && fieldFiles.length > 0);
    if (hasAudio && !ensurePermission(req, res, uploadKey)) return;
    next();
  };
}
