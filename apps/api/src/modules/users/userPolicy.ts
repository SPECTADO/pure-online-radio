import { canGrantPermission, effectivePermissions, type Permission, type Role } from "@spectado/shared-types";

/**
 * Who may change whom (brief §2.6 + amendment 1). Pure, so every rule is unit-tested; users.routes.ts
 * runs it inside the serializable transaction against the freshly read target row, and then checks the
 * one rule that needs the whole table (at least one active ADMIN remains).
 *
 *  - Only an ADMIN may create or edit an ADMIN user, change anyone's role, or grant `users.manage`.
 *  - Anyone else (a MANAGER with `users.manage`) may grant only keys it holds itself.
 *  - A non-ADMIN may reset the password of, or reactivate, only a user whose every key (after the
 *    change) it could grant itself: otherwise it could log in as a more privileged account (a peer
 *    with `users.manage`, or someone holding keys the actor lacks) and so escalate.
 *  - A non-ADMIN may take something away from another user -- remove keys, deactivate, log out everywhere --
 *    only when it could grant every key that user holds NOW (0.8.1). Before, it could strip, switch off or
 *    log out a peer user manager or anyone holding keys it lacks (and take a presenter off air that way),
 *    and stripping the keys first made the password reset above pass.
 *  - Resetting someone's second factor (OTP, passkeys, recovery codes) follows the password reset rules exactly,
 *    since it opens the same door: the account then needs the password alone.
 *  - Nobody may deactivate themselves, drop their own ADMIN role or remove their own `users.manage`
 *    (lockout protection), or reset their own password here (that is /auth/change-password, which asks
 *    for the current password).
 */

export interface PolicyActor {
  id: string;
  role: Role;
  /** Effective keys (ADMIN = every key). */
  permissions: readonly Permission[];
}

export interface PolicyTarget {
  id: string;
  role: Role;
  /** Stored keys (normalized). */
  permissions: readonly Permission[];
  isActive: boolean;
}

export interface PolicyChange {
  role?: Role;
  permissions?: readonly Permission[];
  isActive?: boolean;
  password?: string;
  displayName?: string | null;
}

export interface PolicyViolation {
  status: 400 | 403 | 409;
  error: string;
  keys?: Permission[];
}

function ungrantable(actor: PolicyActor, keys: readonly Permission[]): Permission[] {
  return keys.filter((key) => !canGrantPermission(actor, key));
}

export function checkCreateUser(
  actor: PolicyActor,
  input: { role: Role; permissions: readonly Permission[] },
): PolicyViolation | null {
  if (input.role === "ADMIN" && actor.role !== "ADMIN") {
    return { status: 403, error: "only an admin can create an admin user" };
  }
  const refused = ungrantable(actor, input.permissions);
  if (refused.length > 0) {
    return { status: 403, error: "you can only grant permissions you hold yourself", keys: refused };
  }
  return null;
}

export function checkUpdateUser(actor: PolicyActor, target: PolicyTarget, change: PolicyChange): PolicyViolation | null {
  const self = actor.id === target.id;
  if (target.role === "ADMIN" && actor.role !== "ADMIN") {
    return { status: 403, error: "only an admin can edit an admin user" };
  }
  const nextRole = change.role ?? target.role;
  if (nextRole !== target.role && actor.role !== "ADMIN") {
    return { status: 403, error: "only an admin can change a user's role" };
  }
  if (change.permissions) {
    const before = new Set(target.permissions);
    const refused = ungrantable(
      actor,
      change.permissions.filter((key) => !before.has(key)),
    );
    if (refused.length > 0) {
      return { status: 403, error: "you can only grant permissions you hold yourself", keys: refused };
    }
  }
  if (!self && actor.role !== "ADMIN") {
    const heldNow = effectivePermissions(target.role, target.permissions);
    const after = new Set(change.permissions ?? target.permissions);
    const removesKeys = change.permissions !== undefined && target.permissions.some((key) => !after.has(key));
    const deactivates = change.isActive === false && target.isActive;
    if (removesKeys || deactivates) {
      const refused = ungrantable(actor, heldNow);
      if (refused.length > 0) {
        return {
          status: 403,
          error: deactivates
            ? "you can only deactivate a user whose permissions you could grant yourself"
            : "you can only remove permissions from a user whose permissions you could grant yourself",
          keys: refused,
        };
      }
    }
    const reactivates = change.isActive === true && !target.isActive;
    if (change.password !== undefined || reactivates) {
      const refused = ungrantable(actor, effectivePermissions(nextRole, change.permissions ?? target.permissions));
      if (refused.length > 0) {
        return {
          status: 403,
          error:
            change.password !== undefined
              ? "you can only reset the password of a user whose permissions you could grant yourself"
              : "you can only reactivate a user whose permissions you could grant yourself",
          keys: refused,
        };
      }
    }
  }
  if (self) {
    if (change.password !== undefined) {
      return { status: 400, error: "change your own password with /auth/change-password" };
    }
    if (change.isActive === false) {
      return { status: 409, error: "you cannot deactivate yourself" };
    }
    if (target.role === "ADMIN" && nextRole !== "ADMIN") {
      return { status: 409, error: "you cannot remove your own admin role" };
    }
    const hadUsersManage = effectivePermissions(target.role, target.permissions).includes("users.manage");
    const keepsUsersManage = effectivePermissions(nextRole, change.permissions ?? target.permissions).includes(
      "users.manage",
    );
    if (hadUsersManage && !keepsUsersManage) {
      return { status: 409, error: "you cannot remove your own users.manage permission" };
    }
  }
  return null;
}

/** Revoking sessions of someone else: an ADMIN's only by an ADMIN, and by a non-ADMIN only those of a user whose
 * every key it could grant itself (it also ends that user's live-mic session). */
export function checkRevokeSessions(
  actor: PolicyActor,
  target: Pick<PolicyTarget, "id" | "role" | "permissions">,
): PolicyViolation | null {
  if (target.role === "ADMIN" && actor.role !== "ADMIN") {
    return { status: 403, error: "only an admin can log out an admin user" };
  }
  if (actor.role !== "ADMIN" && actor.id !== target.id) {
    const refused = ungrantable(actor, effectivePermissions(target.role, target.permissions));
    if (refused.length > 0) {
      return { status: 403, error: "you can only log out a user whose permissions you could grant yourself", keys: refused };
    }
  }
  return null;
}

/** Resetting another user's second factor (v0.10.0): the same rules as a password reset. An ADMIN's only by an ADMIN;
 * a non-ADMIN's only for a user whose every key it could grant itself; never one's own (the account page asks for the
 * current password there). */
export function checkResetTwoFactor(
  actor: PolicyActor,
  target: Pick<PolicyTarget, "id" | "role" | "permissions">,
): PolicyViolation | null {
  if (target.role === "ADMIN" && actor.role !== "ADMIN") {
    return { status: 403, error: "only an admin can reset the two-factor sign-in of an admin user" };
  }
  if (actor.id === target.id) {
    return { status: 400, error: "manage your own two-factor sign-in on your account page" };
  }
  if (actor.role !== "ADMIN") {
    const refused = ungrantable(actor, effectivePermissions(target.role, target.permissions));
    if (refused.length > 0) {
      return {
        status: 403,
        error: "you can only reset the two-factor sign-in of a user whose permissions you could grant yourself",
        keys: refused,
      };
    }
  }
  return null;
}

/** Whether the change must log the user out everywhere (session version bump, amendment 2). */
export function changeRevokesSessions(target: PolicyTarget, change: PolicyChange): boolean {
  return (
    change.password !== undefined ||
    (change.isActive === false && target.isActive) ||
    (change.role !== undefined && change.role !== target.role)
  );
}
