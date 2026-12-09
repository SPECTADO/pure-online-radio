import {
  PERMISSION_TEMPLATES,
  canGrantPermission,
  effectivePermissions,
  normalizePermissions,
  type AuthUserDTO,
  type Permission,
  type PermissionTemplate,
  type Role,
} from "@spectado/shared-types";

/** Whether the logged-in user holds `key` (ADMIN's list is already expanded by the api). A UI hint only:
 * the api checks every request itself. */
export function hasPermission(user: Pick<AuthUserDTO, "permissions"> | null | undefined, key: Permission): boolean {
  return !!user && user.permissions.includes(key);
}

/**
 * Whether a checkbox in the user dialog is editable for `actor`: an ADMIN may tick anything; anyone else
 * only keys it holds (and never `users.manage`). A key the target already has but the actor may not grant
 * stays as it is (locked) -- un-ticking it would be allowed by the api, re-ticking would not, so the
 * dialog keeps it simple and locks it both ways. Mirrors the api's userPolicy.ts.
 */
export function isPermissionEditable(actor: Pick<AuthUserDTO, "role" | "permissions">, key: Permission): boolean {
  return canGrantPermission(actor, key);
}

/**
 * Applies a template to the current selection on behalf of `actor`: the template's keys the actor may
 * grant, plus every key the actor may NOT touch kept exactly as it was (so a non-ADMIN applying a template
 * never silently removes or adds keys it cannot grant).
 */
export function applyTemplate(
  actor: Pick<AuthUserDTO, "role" | "permissions">,
  template: Pick<PermissionTemplate, "permissions">,
  current: readonly Permission[],
): Permission[] {
  const fromTemplate = template.permissions.filter((key) => canGrantPermission(actor, key));
  const locked = current.filter((key) => !canGrantPermission(actor, key));
  return normalizePermissions([...fromTemplate, ...locked]);
}

/** The template whose role and key set exactly match, for labelling a user ("Presenter", "Custom"...). */
export function matchingTemplate(role: Role, permissions: readonly Permission[]): PermissionTemplate | null {
  if (role === "ADMIN") return PERMISSION_TEMPLATES.find((t) => t.role === "ADMIN") ?? null;
  const key = normalizePermissions(permissions).join(",");
  return (
    PERMISSION_TEMPLATES.find((t) => t.role === role && normalizePermissions(t.permissions).join(",") === key) ?? null
  );
}

/** The roles `actor` may set: only an ADMIN may change a role (or create an ADMIN). */
export function canChangeRole(actor: Pick<AuthUserDTO, "role">): boolean {
  return actor.role === "ADMIN";
}

/**
 * Whether `actor` may reset `target`'s password, reactivate or deactivate them, remove keys from them or log
 * them out everywhere: an ADMIN always; anyone else only when every key the target holds is one the actor could
 * grant itself (so never a peer holding `users.manage`) -- otherwise the actor could log in as, or switch off,
 * a more privileged account. Mirrors the api's userPolicy.ts.
 */
export function canTakeOverUser(
  actor: Pick<AuthUserDTO, "role" | "permissions">,
  target: { role: Role; permissions: readonly Permission[] },
): boolean {
  if (actor.role === "ADMIN") return true;
  return effectivePermissions(target.role, target.permissions).every((key) => canGrantPermission(actor, key));
}
