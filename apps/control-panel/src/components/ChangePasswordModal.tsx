import { type FormEvent, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH, passwordByteLength, type AuthUserDTO } from "@spectado/shared-types";
import { apiClient, ApiError } from "../lib/apiClient";
import { useAuthStore } from "../lib/authStore";
import { showToast } from "../lib/toastStore";
import { Modal } from "./Modal";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";

/** Change your own password. The api logs out every OTHER session of yours and keeps this one. */
export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const setUser = useAuthStore((s) => s.setUser);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => apiClient.post<AuthUserDTO>("/auth/change-password", { currentPassword, newPassword }),
    onSuccess: (user) => {
      setUser(user);
      showToast("success", "Password changed. Your other sessions were logged out.");
      onClose();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : "Request failed");
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError(`The new password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (passwordByteLength(newPassword) > PASSWORD_MAX_BYTES) {
      setError(`The password is too long: at most ${PASSWORD_MAX_BYTES} bytes (${PASSWORD_MAX_BYTES} plain letters or digits, fewer with accents).`);
      return;
    }
    if (newPassword !== confirm) {
      setError("The new passwords don't match.");
      return;
    }
    mutation.mutate();
  }

  return (
    <Modal title="Change password" onClose={onClose}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <label>
          <span className={labelClass}>Current password</span>
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className={inputClass}
            autoComplete="current-password"
            required
          />
        </label>
        <label>
          <span className={labelClass}>New password</span>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className={inputClass}
            autoComplete="new-password"
            placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
            required
          />
        </label>
        <label>
          <span className={labelClass}>Repeat new password</span>
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={inputClass}
            autoComplete="new-password"
            required
          />
        </label>

        {error && <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {mutation.isPending ? "Saving…" : "Change password"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
