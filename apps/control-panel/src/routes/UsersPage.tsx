import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UserDTO } from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { useAuthStore } from "../lib/authStore";
import { formatDateTime } from "../lib/format";
import { showToast } from "../lib/toastStore";
import { useTimeFormat } from "../lib/useTimeFormat";
import { canTakeOverUser, matchingTemplate } from "../lib/userPermissions";
import { describeSecurityError, hasTwoFactor, requirementConfirmText, twoFactorSummary } from "../lib/twoFactor";
import { SECURITY_SETTINGS_KEY, twoFactorApi } from "../lib/twoFactorApi";
import { rowActionButton, rowActionButtonDanger } from "../lib/buttonStyles";
import { Modal } from "../components/Modal";
import { USERS_KEY, UserModal } from "../components/UserModal";

type Editing = { mode: "create" } | { mode: "edit"; user: UserDTO } | null;

export function UsersPage() {
  const queryClient = useQueryClient();
  const actor = useAuthStore((s) => s.user);
  const timeFormat = useTimeFormat();
  const [editing, setEditing] = useState<Editing>(null);
  const [pendingLogout, setPendingLogout] = useState<UserDTO | null>(null);
  const [pendingReset, setPendingReset] = useState<UserDTO | null>(null);
  // Turning the station-wide requirement on or off (true/false) is confirmed first; null = no question open.
  const [pendingRequirement, setPendingRequirement] = useState<boolean | null>(null);

  const query = useQuery({
    queryKey: USERS_KEY,
    queryFn: () => apiClient.get<UserDTO[]>("/users"),
    retry: false,
  });

  const activeMutation = useMutation({
    mutationFn: (user: UserDTO) => apiClient.patch<UserDTO>(`/users/${user.id}`, { isActive: !user.isActive }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      showToast("success", saved.isActive ? `Activated "${saved.username}"` : `Deactivated "${saved.username}"`);
    },
    onError: (err) => {
      showToast("error", err instanceof ApiError ? err.message : "Couldn't change the user");
    },
  });

  const logoutMutation = useMutation({
    mutationFn: (user: UserDTO) => apiClient.post(`/users/${user.id}/logout-everywhere`),
    onSuccess: (_data, user) => {
      showToast("success", `Logged "${user.username}" out everywhere`);
      setPendingLogout(null);
    },
    onError: (err) => {
      showToast("error", err instanceof ApiError ? err.message : "Couldn't log the user out");
    },
  });

  const securitySettings = useQuery({
    queryKey: SECURITY_SETTINGS_KEY,
    queryFn: twoFactorApi.securitySettings,
    retry: false,
  });

  const resetMutation = useMutation({
    mutationFn: (user: UserDTO) => twoFactorApi.resetUserTwoFactor(user.id),
    onSuccess: (_data, user) => {
      void queryClient.invalidateQueries({ queryKey: USERS_KEY });
      showToast("success", `Reset two-step login of "${user.username}"`);
      setPendingReset(null);
    },
    onError: (err) => {
      showToast("error", describeSecurityError(err, "Couldn't reset two-step login").message);
      setPendingReset(null);
    },
  });

  const users = query.data ?? [];
  const actorIsAdmin = actor?.role === "ADMIN";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">Users</h1>
        <button
          type="button"
          onClick={() => setEditing({ mode: "create" })}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          + New user
        </button>
      </div>

      <p className="text-sm text-slate-500">
        Users are never deleted, only deactivated: their name stays on everything they created.
      </p>

      {securitySettings.data && (
        <RequirementCard
          required={securitySettings.data.requireTwoFactor}
          canChange={actorIsAdmin}
          onToggle={() => setPendingRequirement(!securitySettings.data.requireTwoFactor)}
        />
      )}

      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}

      {query.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load users: {(query.error as Error).message}
        </div>
      )}

      {users.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Username</th>
                <th className="px-4 py-3">Display name</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Permissions</th>
                <th className="px-4 py-3">Two-step login</th>
                <th className="px-4 py-3">Last login</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((user) => {
                const isSelf = user.id === actor?.id;
                // Only an admin may edit an admin (the api enforces it; this just avoids a dead button).
                const locked = user.role === "ADMIN" && !actorIsAdmin;
                // A non-admin may log out or (de)activate only a user whose every key it could grant itself
                // (api: userPolicy.ts, 0.8.1).
                const outOfReach = !locked && !!actor && !canTakeOverUser(actor, user);
                const outOfReachTitle = "This user holds permissions you could not grant yourself";
                const template = matchingTemplate(user.role, user.permissions);
                return (
                  <tr key={user.id} className={user.isActive ? "" : "bg-slate-50 text-slate-400"}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      <div className="flex items-center gap-2">
                        {user.username}
                        {isSelf && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-normal text-slate-500">
                            You
                          </span>
                        )}
                        {!user.isActive && (
                          <span className="rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-600">
                            Inactive
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{user.displayName ?? "—"}</td>
                    <td className="px-4 py-3 text-slate-600">{user.role === "ADMIN" ? "Admin" : "Manager"}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {user.role === "ADMIN"
                        ? "All"
                        : template
                          ? template.label
                          : `Custom (${user.permissions.length})`}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{twoFactorSummary(user.twoFactor)}</td>
                    <td className="px-4 py-3 text-slate-600">{formatDateTime(user.lastLoginAt, timeFormat)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditing({ mode: "edit", user })}
                          disabled={locked}
                          title={locked ? "Only an admin can edit an admin" : undefined}
                          className={rowActionButton}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingReset(user)}
                          disabled={isSelf || locked || outOfReach || !hasTwoFactor(user.twoFactor)}
                          title={
                            isSelf
                              ? "Manage your own two-step login under Account security"
                              : locked
                                ? "Only an admin can reset an admin's two-step login"
                                : outOfReach
                                  ? outOfReachTitle
                                  : !hasTwoFactor(user.twoFactor)
                                    ? "This user has no OTP app or passkey"
                                    : undefined
                          }
                          className={rowActionButton}
                        >
                          Reset two-step login
                        </button>
                        {!isSelf && (
                          <>
                            <button
                              type="button"
                              onClick={() => setPendingLogout(user)}
                              disabled={locked || outOfReach || !user.isActive}
                              title={locked ? "Only an admin can log out an admin" : outOfReach ? outOfReachTitle : undefined}
                              className={rowActionButton}
                            >
                              Log out everywhere
                            </button>
                            <button
                              type="button"
                              onClick={() => activeMutation.mutate(user)}
                              disabled={locked || outOfReach || activeMutation.isPending}
                              title={locked ? "Only an admin can deactivate an admin" : outOfReach ? outOfReachTitle : undefined}
                              className={user.isActive ? rowActionButtonDanger : rowActionButton}
                            >
                              {user.isActive ? "Deactivate" : "Activate"}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <UserModal user={editing.mode === "edit" ? editing.user : undefined} onClose={() => setEditing(null)} />
      )}

      {pendingReset && (
        <Modal title="Reset two-step login" onClose={() => setPendingReset(null)}>
          <p className="text-sm text-slate-600">
            This removes the OTP app, every passkey, the recovery codes and the trusted browsers of{" "}
            <span className="font-medium text-slate-900">{pendingReset.username}</span> and logs them out everywhere.
            They can sign in with their password again and set up a new second step.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingReset(null)}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => resetMutation.mutate(pendingReset)}
              disabled={resetMutation.isPending}
              className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
            >
              {resetMutation.isPending ? "Resetting…" : "Reset two-step login"}
            </button>
          </div>
        </Modal>
      )}

      {pendingRequirement !== null && (
        <RequirementDialog turningOn={pendingRequirement} onClose={() => setPendingRequirement(null)} />
      )}

      {pendingLogout && (
        <Modal title="Log out everywhere" onClose={() => setPendingLogout(null)}>
          <p className="text-sm text-slate-600">
            <span className="font-medium text-slate-900">{pendingLogout.username}</span> will be logged out on every
            device and has to log in again.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingLogout(null)}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => logoutMutation.mutate(pendingLogout)}
              disabled={logoutMutation.isPending}
              className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
            >
              {logoutMutation.isPending ? "Logging out…" : "Log out everywhere"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** The station-wide "Require two-step login for everyone" switch. Only an ADMIN may change it. */
function RequirementCard({
  required,
  canChange,
  onToggle,
}: {
  required: boolean;
  canChange: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
      <div className="text-sm">
        <div className="font-medium text-slate-900">Require two-step login for everyone</div>
        <div className="text-slate-500">
          {required
            ? "On: every user needs an OTP app or a passkey. Applies at each user's next login."
            : "Off: each user chooses whether to add an OTP app or a passkey."}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={required}
        aria-label="Require two-step login for everyone"
        onClick={onToggle}
        disabled={!canChange}
        title={canChange ? undefined : "Only an admin can change this"}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${required ? "bg-slate-900" : "bg-slate-300"}`}
      >
        <span
          className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${required ? "translate-x-5" : ""}`}
        />
      </button>
    </div>
  );
}

function RequirementDialog({ turningOn, onClose }: { turningOn: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => twoFactorApi.setRequireTwoFactor(turningOn),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SECURITY_SETTINGS_KEY });
      showToast("success", turningOn ? "Two-step login is now required." : "Two-step login is no longer required.");
      onClose();
    },
  });
  // The api's own text for a refusal (409: the acting admin has no second factor yet) stays on screen.
  const error = mutation.error ? describeSecurityError(mutation.error, "Couldn't change the setting").message : null;
  return (
    <Modal title={turningOn ? "Require two-step login" : "Stop requiring two-step login"} onClose={onClose}>
      <p className="text-sm text-slate-600">{requirementConfirmText(turningOn)}</p>
      {error && (
        <div role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {mutation.isPending ? "Saving…" : turningOn ? "Require it" : "Stop requiring it"}
        </button>
      </div>
    </Modal>
  );
}
