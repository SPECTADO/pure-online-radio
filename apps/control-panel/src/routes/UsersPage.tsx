import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UserDTO } from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { useAuthStore } from "../lib/authStore";
import { formatDateTime } from "../lib/format";
import { showToast } from "../lib/toastStore";
import { useTimeFormat } from "../lib/useTimeFormat";
import { canTakeOverUser, matchingTemplate } from "../lib/userPermissions";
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
                    <td className="px-4 py-3 text-slate-600">{formatDateTime(user.lastLoginAt, timeFormat)}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditing({ mode: "edit", user })}
                          disabled={locked}
                          title={locked ? "Only an admin can edit an admin" : undefined}
                          className={rowActionButton}
                        >
                          Edit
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
