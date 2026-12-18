import { type FormEvent, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  passwordByteLength,
  PERMISSION_GROUPS,
  PERMISSION_TEMPLATES,
  normalizePermissions,
  type Permission,
  type Role,
  type UserDTO,
} from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { useAuthStore } from "../lib/authStore";
import { showToast } from "../lib/toastStore";
import { applyTemplate, canChangeRole, canTakeOverUser, isPermissionEditable, matchingTemplate } from "../lib/userPermissions";
import { Modal, ModalCancelButton } from "./Modal";
import { useFormDirty } from "../lib/formDirty";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 disabled:bg-slate-50 disabled:text-slate-500";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";

export const USERS_KEY = ["users"];

/** Create a user (no `user`) or edit one. Keys the logged-in user may not grant are shown but locked
 * (the api refuses them anyway -- userPolicy.ts); roles can only be changed by an admin. */
export function UserModal({ user, onClose }: { user?: UserDTO; onClose: () => void }) {
  const queryClient = useQueryClient();
  const actor = useAuthStore((s) => s.user)!;
  const isSelf = user?.id === actor.id;

  const [username, setUsername] = useState(user?.username ?? "");
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>(user?.role ?? "MANAGER");
  const [permissions, setPermissions] = useState<Permission[]>(user?.permissions ?? []);
  const [isActive, setIsActive] = useState(user?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);
  const { dirty } = useFormDirty({ username, displayName, password, role, permissions, isActive });

  const roleEditable = canChangeRole(actor) && !isSelf;
  // Resetting the password of (or reactivating) a user holding keys you could not grant would let you
  // log in as them -- the api refuses it (userPolicy.ts), so the dialog hides/locks those controls. Since
  // 0.8.1 the same goes for taking something away: removing a key the user has, or deactivating them.
  const canTakeOver = !user || canTakeOverUser(actor, user);
  const keptKeys: readonly Permission[] = user && !isSelf && !canTakeOver ? user.permissions : [];
  const isAdminRole = role === "ADMIN";
  const currentTemplate = matchingTemplate(role, permissions);

  const mutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      user ? apiClient.patch<UserDTO>(`/users/${user.id}`, payload) : apiClient.post<UserDTO>("/users", payload),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      showToast("success", user ? `Saved changes to "${saved.username}"` : `Created user "${saved.username}"`);
      onClose();
    },
    onError: (err) => {
      const message = err instanceof ApiError ? err.message : "Request failed";
      setError(message);
      showToast("error", message);
    },
  });

  function handleTemplate(id: string) {
    const template = PERMISSION_TEMPLATES.find((t) => t.id === id);
    if (!template) return;
    if (roleEditable) setRole(template.role);
    if (template.role === "ADMIN" && roleEditable) return;
    setPermissions(normalizePermissions([...applyTemplate(actor, template, permissions), ...keptKeys]));
  }

  function toggle(key: Permission, checked: boolean) {
    setPermissions((prev) => normalizePermissions(checked ? [...prev, key] : prev.filter((k) => k !== key)));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if ((!user || password) && password.length < PASSWORD_MIN_LENGTH) {
      setError(`The password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (password && passwordByteLength(password) > PASSWORD_MAX_BYTES) {
      setError(`The password is too long: at most ${PASSWORD_MAX_BYTES} bytes (${PASSWORD_MAX_BYTES} plain letters or digits, fewer with accents).`);
      return;
    }
    const base = {
      displayName: displayName.trim() || null,
      ...(isAdminRole ? {} : { permissions }),
    };
    if (!user) {
      mutation.mutate({ username: username.trim(), password, role, ...base });
      return;
    }
    mutation.mutate({
      ...base,
      ...(role !== user.role ? { role } : {}),
      ...(isActive !== user.isActive ? { isActive } : {}),
      ...(password ? { password } : {}),
    });
  }

  return (
    <Modal title={user ? `Edit "${user.username}"` : "New user"} onClose={onClose} dirty={dirty} wide>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-4">
          <label>
            <span className={labelClass}>Username</span>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={inputClass}
              disabled={!!user}
              autoComplete="off"
              pattern="[A-Za-z0-9._\-]{3,64}"
              title="3-64 characters: letters, digits, dot, dash or underscore"
              required
            />
          </label>
          <label>
            <span className={labelClass}>Display name</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className={inputClass}
              placeholder="Shown on air and to other users"
              maxLength={80}
            />
          </label>
        </div>

        {user && !isSelf && !canTakeOver && (
          <p className="text-xs text-slate-500">
            You can't reset this user's password: they hold permissions you could not grant yourself.
          </p>
        )}
        {!isSelf && canTakeOver && (
          <label>
            <span className={labelClass}>{user ? "Reset password" : "Password"}</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
              autoComplete="new-password"
              placeholder={user ? "Leave empty to keep the current password" : `At least ${PASSWORD_MIN_LENGTH} characters`}
              required={!user}
            />
            {user && (
              <p className="mt-1 text-xs text-slate-500">
                Resetting the password logs the user out everywhere. It does not remove their OTP app or passkeys: use{" "}
                <strong>Reset two-step login</strong> on the Users page for that.
              </p>
            )}
          </label>
        )}

        <div className="grid grid-cols-2 gap-4">
          <label>
            <span className={labelClass}>Template</span>
            <select
              value={currentTemplate?.id ?? ""}
              onChange={(e) => handleTemplate(e.target.value)}
              className={inputClass}
            >
              <option value="" disabled>
                Custom
              </option>
              {PERMISSION_TEMPLATES.filter((t) => t.role !== "ADMIN" || roleEditable).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            {currentTemplate && <p className="mt-1 text-xs text-slate-500">{currentTemplate.description}</p>}
          </label>
          <label>
            <span className={labelClass}>Role</span>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className={inputClass}
              disabled={!roleEditable}
              title={roleEditable ? undefined : isSelf ? "You can't change your own role" : "Only an admin can change roles"}
            >
              <option value="MANAGER">Manager (the permissions below)</option>
              <option value="ADMIN">Admin (every permission)</option>
            </select>
          </label>
        </div>

        <div className="rounded-md border border-slate-200 p-3">
          <span className={labelClass}>Permissions</span>
          {isAdminRole ? (
            <p className="text-sm text-slate-500">Admins hold every permission, including ones added later.</p>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {PERMISSION_GROUPS.map((group) => (
                <fieldset key={group.id}>
                  <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
                    {group.label}
                  </legend>
                  <div className="flex flex-col gap-1">
                    {group.permissions.map((perm) => {
                      const kept = keptKeys.includes(perm.key);
                      const editable = isPermissionEditable(actor, perm.key) && !kept;
                      return (
                        <label
                          key={perm.key}
                          className={`flex items-start gap-2 text-sm ${editable ? "text-slate-700" : "text-slate-400"}`}
                          title={
                            editable
                              ? perm.description
                              : kept && isPermissionEditable(actor, perm.key)
                                ? "You cannot remove permissions from a user who holds some you could not grant yourself"
                                : "You can only grant permissions you hold yourself"
                          }
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={permissions.includes(perm.key)}
                            disabled={!editable}
                            onChange={(e) => toggle(perm.key, e.target.checked)}
                          />
                          <span>
                            {perm.label}
                            {perm.description && <span className="block text-xs text-slate-400">{perm.description}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
          )}
        </div>

        {user && !isSelf && (
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              disabled={!canTakeOver}
              title={
                !canTakeOver
                  ? "You can only deactivate or reactivate a user whose permissions you could grant yourself"
                  : undefined
              }
            />
            Active
            <span className="text-xs text-slate-500">
              (a deactivated user is logged out at once and taken off the live mic)
            </span>
          </label>
        )}

        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        <div className="flex justify-end gap-2">
          <ModalCancelButton />
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {mutation.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
