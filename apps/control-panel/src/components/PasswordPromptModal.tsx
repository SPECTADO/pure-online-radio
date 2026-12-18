import { type FormEvent, useState } from "react";
import { useAsyncAction } from "../lib/useAsyncAction";
import { useFormDirty } from "../lib/formDirty";
import { Modal, ModalCancelButton } from "./Modal";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const labelClass = "mb-1 block text-sm font-medium text-slate-700";

/**
 * The one dialog that asks for the current password before a change of one's own factors. `onSubmit` makes the call
 * and throws what the api answered; on success the parent moves on (closes this, or opens the next dialog), so this
 * never closes itself. A wrong password keeps the dialog open with the message.
 */
export function PasswordPromptModal({
  title,
  description,
  confirmLabel,
  danger = false,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onSubmit: (currentPassword: string) => Promise<unknown>;
  onClose: () => void;
  /** Extra fields shown above the password (the passkey name). Their values are part of `dirty` through the parent. */
  children?: React.ReactNode;
}) {
  const [password, setPassword] = useState("");
  const { run, pending, error } = useAsyncAction();
  const { dirty } = useFormDirty({ password });

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await run(() => onSubmit(password));
  }

  return (
    <Modal title={title} onClose={onClose} dirty={dirty}>
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
        <p className="text-sm text-slate-600">{description}</p>
        {children}
        <label>
          <span className={labelClass}>Current password</span>
          <input
            type="password"
            autoFocus
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputClass}
          />
        </label>
        {error && (
          <div
            role="alert"
            className={`rounded-md px-3 py-2 text-sm ${error.kind === "cancelled" ? "bg-slate-100 text-slate-700" : "bg-red-50 text-red-700"}`}
          >
            {error.message}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <ModalCancelButton />
          <button
            type="submit"
            disabled={pending || password === ""}
            className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60 ${danger ? "bg-red-600 hover:bg-red-700" : "bg-slate-900 hover:bg-slate-800"}`}
          >
            {pending ? "Working…" : confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
