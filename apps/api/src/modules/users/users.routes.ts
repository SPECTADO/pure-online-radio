import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "@spectado/database";
import {
  CreateUserRequestSchema,
  UpdateUserRequestSchema,
  UserSchema,
  normalizePermissions,
  type Role,
  type UserDTO,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { auditRequest } from "../../lib/audit.js";
import { inSerializableTransaction } from "../../lib/serializable.js";
import { allow } from "../../middleware/routeAccess.js";
import { BCRYPT_COST } from "../auth/passwordHash.js";
import { clearSecondFactors } from "../auth/secondFactors.js";
import { stopLiveSessionsOf } from "../liveMic/stopLiveSessions.js";
import { dropUserPresence, publishPresenceIfChanged } from "../presence/presenceStore.js";
import {
  changeRevokesSessions,
  checkCreateUser,
  checkResetTwoFactor,
  checkRevokeSessions,
  checkUpdateUser,
  type PolicyActor,
  type PolicyTarget,
  type PolicyViolation,
} from "./userPolicy.js";

/**
 * User management (brief §2.6, amendments 1/2/10): list, create, edit (display name, role, permissions,
 * active, password reset) and "log out everywhere" for another user. All need `users.manage`; the
 * anti-escalation and self-lockout rules are in userPolicy.ts. Every change runs in a SERIALIZABLE
 * transaction (retried on P2034) that re-reads the target and finally checks that at least one active
 * ADMIN remains. There is no delete: deactivate instead (authorship columns point at users).
 */
export const usersRoutes = Router();

const USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  role: true,
  permissions: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  sessionVersion: true,
  // Only whether OTP is on and how many passkeys: never the secret or any key material.
  totpEnabledAt: true,
  _count: { select: { passkeys: true } },
} as const;

interface UserRow {
  id: string;
  username: string;
  displayName: string | null;
  role: Role;
  permissions: string[];
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  totpEnabledAt: Date | null;
  _count: { passkeys: number };
}

function toUserDTO(row: UserRow): UserDTO {
  return UserSchema.parse({
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    permissions: normalizePermissions(row.permissions),
    isActive: row.isActive,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    twoFactor: { totp: row.totpEnabledAt !== null, passkeys: row._count.passkeys },
  });
}

function toTarget(row: UserRow): PolicyTarget {
  return { id: row.id, role: row.role, permissions: normalizePermissions(row.permissions), isActive: row.isActive };
}

function actorOf(req: Request): PolicyActor {
  const user = req.user!;
  return { id: user.id, role: user.role, permissions: user.permissions };
}

/** Thrown inside a transaction to roll it back and answer with the violation. */
class PolicyError extends Error {
  constructor(readonly violation: PolicyViolation) {
    super(violation.error);
  }
}

class NotFoundError extends Error {}

const LAST_ADMIN: PolicyViolation = { status: 409, error: "at least one active admin must remain" };

function sendViolation(res: Response, v: PolicyViolation): void {
  res.status(v.status).json({ error: v.error, ...(v.keys ? { keys: v.keys } : {}) });
}

/** Field NAMES sent in the body (never values: the body may hold a password). */
function sentFields(req: Request): string[] {
  const body: unknown = req.body;
  return body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body).slice(0, 20) : [];
}

/**
 * Audits a refused user-management attempt (escalation 403, lockout 409): what an admin reviewing the
 * log most wants to see. Records the violation, the refused keys and the field names sent, never values.
 */
function auditDenied(
  req: Request,
  res: Response,
  action: string,
  v: PolicyViolation,
  targetId: string | null,
  extra: Record<string, unknown> = {},
): Promise<void> {
  return auditRequest(req, res, {
    action,
    targetType: "user",
    targetId,
    meta: { error: v.error, status: v.status, ...(v.keys ? { keys: v.keys } : {}), fields: sentFields(req), ...extra },
  });
}

function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { code?: unknown }).code === "P2002";
}

usersRoutes.get("/", allow("users.manage"), async (_req, res, next) => {
  try {
    const rows = await prisma.user.findMany({ select: USER_SELECT, orderBy: { username: "asc" } });
    res.json(rows.map(toUserDTO));
  } catch (err) {
    next(err);
  }
});

usersRoutes.post("/", allow("users.manage"), async (req, res, next) => {
  const parsed = CreateUserRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }
  const input = parsed.data;
  const permissions = input.role === "ADMIN" ? [] : normalizePermissions(input.permissions);
  const violation = checkCreateUser(actorOf(req), { role: input.role, permissions });
  if (violation) {
    await auditDenied(req, res, "user.createDenied", violation, null, {
      username: input.username,
      role: input.role,
      permissions,
    });
    sendViolation(res, violation);
    return;
  }
  try {
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    const created = await prisma.user.create({
      data: {
        username: input.username,
        passwordHash,
        displayName: input.displayName ?? null,
        role: input.role,
        permissions,
      },
      select: USER_SELECT,
    });
    await auditRequest(req, res, {
      action: "user.create",
      targetType: "user",
      targetId: created.id,
      meta: { username: created.username, role: created.role, permissions },
    });
    res.status(201).json(toUserDTO(created));
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: "username already taken" });
      return;
    }
    next(err);
  }
});

usersRoutes.patch("/:id", allow("users.manage"), async (req, res, next) => {
  const parsed = UpdateUserRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request body", issues: parsed.error.issues });
    return;
  }
  const change = {
    ...parsed.data,
    permissions: parsed.data.permissions ? normalizePermissions(parsed.data.permissions) : undefined,
  };
  const actor = actorOf(req);
  const id = req.params.id;
  try {
    // Hash outside the transaction: bcrypt takes ~250 ms and would widen the serialization window.
    const passwordHash = change.password !== undefined ? await bcrypt.hash(change.password, BCRYPT_COST) : undefined;

    const { before, after } = await inSerializableTransaction(async (tx) => {
      const row = await tx.user.findUnique({ where: { id }, select: USER_SELECT });
      if (!row) throw new NotFoundError();
      const target = toTarget(row);
      const violation = checkUpdateUser(actor, target, change);
      if (violation) throw new PolicyError(violation);

      const updated = await tx.user.update({
        where: { id },
        data: {
          ...(change.displayName !== undefined ? { displayName: change.displayName } : {}),
          ...(change.role !== undefined ? { role: change.role } : {}),
          ...(change.permissions !== undefined ? { permissions: change.permissions } : {}),
          ...(change.isActive !== undefined ? { isActive: change.isActive } : {}),
          ...(passwordHash !== undefined ? { passwordHash } : {}),
          ...(changeRevokesSessions(target, change) ? { sessionVersion: { increment: 1 } } : {}),
        },
        select: USER_SELECT,
      });

      const activeAdmins = await tx.user.count({ where: { role: "ADMIN", isActive: true } });
      if (activeAdmins < 1) throw new PolicyError(LAST_ADMIN);
      return { before: row, after: updated };
    });

    const beforePerms = new Set(normalizePermissions(before.permissions));
    const afterPerms = normalizePermissions(after.permissions);
    const added = afterPerms.filter((k) => !beforePerms.has(k));
    const removed = [...beforePerms].filter((k) => !afterPerms.includes(k));
    const changed: Record<string, unknown> = {};
    if (before.displayName !== after.displayName) changed.displayName = { from: before.displayName, to: after.displayName };
    if (before.role !== after.role) changed.role = { from: before.role, to: after.role };
    if (before.isActive !== after.isActive) changed.isActive = { from: before.isActive, to: after.isActive };
    if (added.length > 0 || removed.length > 0) changed.permissions = { added, removed };
    // Never the password itself -- only that it was reset.
    if (change.password !== undefined) changed.passwordReset = true;
    if (after.sessionVersion !== before.sessionVersion) changed.sessionsRevoked = true;
    if (Object.keys(changed).length > 0) {
      await auditRequest(req, res, {
        action: after.isActive !== before.isActive ? (after.isActive ? "user.activate" : "user.deactivate") : "user.update",
        targetType: "user",
        targetId: after.id,
        meta: { username: after.username, changes: changed },
      });
    } else {
      // Nothing actually changed (e.g. the dialog saved unchanged values): no audit row, and keep the
      // generic write hook from recording one either.
      res.locals.audited = true;
    }

    // Deactivation, or losing live.broadcast, takes the user off air (brief §2.4/§2.6). ADMINs always
    // hold live.broadcast, so only a deactivation or a MANAGER without the key counts.
    const canBroadcast =
      after.isActive && (after.role === "ADMIN" || normalizePermissions(after.permissions).includes("live.broadcast"));
    // So does anything that revokes the user's sessions (a password reset, a role change): the mic websocket's
    // own token is not reached by the session version (0.8.1).
    if (!canBroadcast || after.sessionVersion !== before.sessionVersion) await stopLiveSessionsOf(after.id, actor.id);

    // Presence (amendment 12): a deactivated user, or one whose sessions were all revoked, leaves the online
    // list at once; any other change (name, role, permissions) shows up in the snapshot now, not at the next sweep.
    if (!after.isActive || after.sessionVersion !== before.sessionVersion) await dropUserPresence(after.id);
    else await publishPresenceIfChanged();

    res.json(toUserDTO(after));
  } catch (err) {
    if (err instanceof NotFoundError) {
      res.status(404).json({ error: "user not found" });
      return;
    }
    if (err instanceof PolicyError) {
      await auditDenied(req, res, "user.updateDenied", err.violation, id);
      sendViolation(res, err.violation);
      return;
    }
    next(err);
  }
});

/** "Log out everywhere" for another user: bumps the session version, so every token they hold stops
 * working on its next request (and refresh). Your own sessions: POST /auth/logout-everywhere. */
usersRoutes.post("/:id/logout-everywhere", allow("users.manage"), async (req, res, next) => {
  const actor = actorOf(req);
  const id = req.params.id;
  try {
    const row = await prisma.user.findUnique({ where: { id }, select: USER_SELECT });
    if (!row) {
      res.status(404).json({ error: "user not found" });
      return;
    }
    const violation = checkRevokeSessions(actor, toTarget(row));
    if (violation) {
      await auditDenied(req, res, "user.logoutEverywhereDenied", violation, id, { username: row.username });
      sendViolation(res, violation);
      return;
    }
    await prisma.user.update({ where: { id }, data: { sessionVersion: { increment: 1 } } });
    await stopLiveSessionsOf(id, actor.id);
    await dropUserPresence(id);
    await auditRequest(req, res, {
      action: "user.logoutEverywhere",
      targetType: "user",
      targetId: id,
      meta: { username: row.username },
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/** Second factor reset for another user (v0.10.0), under the rules of a password reset: removes OTP, passkeys, recovery
 * codes and trusted browsers and logs the user out everywhere, so the account falls back to the password alone until
 * they set a factor up again (or the station's requirement makes them). Fine for a user with no factor too. */
usersRoutes.post("/:id/reset-two-factor", allow("users.manage"), async (req, res, next) => {
  const actor = actorOf(req);
  const id = req.params.id;
  try {
    const { before, after } = await inSerializableTransaction(async (tx) => {
      const row = await tx.user.findUnique({ where: { id }, select: USER_SELECT });
      if (!row) throw new NotFoundError();
      const violation = checkResetTwoFactor(actor, toTarget(row));
      if (violation) throw new PolicyError(violation);
      await clearSecondFactors(tx, id);
      const updated = await tx.user.update({
        where: { id },
        data: { sessionVersion: { increment: 1 } },
        select: USER_SELECT,
      });
      return { before: row, after: updated };
    });
    await stopLiveSessionsOf(id, actor.id);
    await dropUserPresence(id);
    await auditRequest(req, res, {
      action: "user.twoFactorReset",
      targetType: "user",
      targetId: id,
      meta: {
        username: after.username,
        had: { totp: before.totpEnabledAt !== null, passkeys: before._count.passkeys },
      },
    });
    res.json(toUserDTO(after));
  } catch (err) {
    if (err instanceof NotFoundError) {
      res.status(404).json({ error: "user not found" });
      return;
    }
    if (err instanceof PolicyError) {
      await auditDenied(req, res, "user.twoFactorResetDenied", err.violation, id);
      sendViolation(res, err.violation);
      return;
    }
    next(err);
  }
});
