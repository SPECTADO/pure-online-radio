import type { ReactNode } from "react";
import { PERMISSION_GROUPS, type AuthUserDTO, type Permission } from "@spectado/shared-types";
import { useAuthStore } from "./authStore";

/**
 * Panel-side permission gating (v0.4.0, ADR-0014, brief §2.5). Everything here is a UI hint only: the api
 * checks every request itself (apps/api/src/routePermissions.ts), so a stale permission list in the
 * browser at worst shows a button that then answers 403 (see apiClient's isForbidden + toast) -- never
 * lets anything through.
 *
 * Conventions:
 * - a whole page section the user may not use is HIDDEN (`<Can>` / `useCan` + conditional render);
 * - an inline action (row button, Save, Skip...) is DISABLED with a `deniedTitle(...)` tooltip, so the
 *   user sees that the action exists and why it is unavailable.
 */

/** One key, or several. An array means ALL of them unless the caller asks for `any`. */
export type PermissionRequirement = Permission | readonly Permission[];

export type RequirementMode = "all" | "any";

/** Whether `user` satisfies `requirement` (ADMIN's list already comes expanded from the api). */
export function can(
  user: Pick<AuthUserDTO, "permissions"> | null | undefined,
  requirement: PermissionRequirement,
  mode: RequirementMode = "all",
): boolean {
  if (!user) return false;
  const keys: readonly Permission[] = typeof requirement === "string" ? [requirement] : requirement;
  if (keys.length === 0) return true;
  return mode === "any"
    ? keys.some((key) => user.permissions.includes(key))
    : keys.every((key) => user.permissions.includes(key));
}

/** Hook form of `can` for the logged-in user. Re-renders when the user's permissions change (e.g. the
 * focus refetch of /auth/me picks up an edit an admin just made). */
export function useCan(requirement: PermissionRequirement, mode: RequirementMode = "all"): boolean {
  const user = useAuthStore((s) => s.user);
  return can(user, requirement, mode);
}

/** Renders `children` only when the user satisfies `perm` (else `fallback`, default nothing). */
export function Can({
  perm,
  any = false,
  fallback = null,
  children,
}: {
  perm: PermissionRequirement;
  /** With an array: any one key is enough (default: all of them). */
  any?: boolean;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const allowed = useCan(perm, any ? "any" : "all");
  return <>{allowed ? children : fallback}</>;
}

const LABELS: ReadonlyMap<Permission, string> = new Map(
  PERMISSION_GROUPS.flatMap((group) =>
    group.permissions.map((info) => [info.key, `${group.label}: ${info.label}`] as const),
  ),
);

/** Human label of a key, e.g. "Music: Upload". */
export function permissionLabel(key: Permission): string {
  return LABELS.get(key) ?? key;
}

/** Tooltip for a disabled action: which permission would allow it. */
export function deniedTitle(requirement: PermissionRequirement, mode: RequirementMode = "all"): string {
  const keys: readonly Permission[] = typeof requirement === "string" ? [requirement] : requirement;
  const names = keys.map((key) => `"${permissionLabel(key)}"`);
  const joined = names.length <= 1 ? (names[0] ?? "") : names.join(mode === "any" ? " or " : " and ");
  return `You don't have permission to do this${joined ? ` (needs ${joined})` : ""}`;
}

/**
 * Props for an inline action button gated by `allowed`: disabled with the "no permission" tooltip when not
 * allowed, otherwise the caller's own `disabled`/`title`. Spread onto a <button>.
 */
export function gateProps(
  allowed: boolean,
  requirement: PermissionRequirement,
  own: { disabled?: boolean; title?: string } = {},
  mode: RequirementMode = "all",
): { disabled: boolean; title: string | undefined } {
  return allowed
    ? { disabled: !!own.disabled, title: own.title }
    : { disabled: true, title: deniedTitle(requirement, mode) };
}

export { FORBIDDEN_MESSAGE } from "./permissionMessages";

/**
 * Which key acting on (stopping / taking over) the current live-mic session needs: your own session --
 * also one from another tab or device of yours -- needs `live.broadcast`, anyone else's
 * `live.manageOthers` (mirrors apps/api liveMic.routes.ts, amendment 6).
 */
export function liveSessionActionKey(
  user: Pick<AuthUserDTO, "id"> | null | undefined,
  session: { userId: string | null } | null | undefined,
): Permission {
  return user && session && session.userId === user.id ? "live.broadcast" : "live.manageOthers";
}

/** "Read only" banner for a settings page the user may view but not change (nothing when allowed). */
export function ReadOnlyNotice({ perm, any = false }: { perm: PermissionRequirement; any?: boolean }) {
  const mode: RequirementMode = any ? "any" : "all";
  const allowed = useCan(perm, mode);
  if (allowed) return null;
  return (
    <div role="note" className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
      Read only: {deniedTitle(perm, mode).replace(/^You don't have permission to do this/, "you can't change these settings")}.
    </div>
  );
}
