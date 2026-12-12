import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  /** The form inside has changes that are not saved: closing it by the ✕, Escape or a `<ModalCancelButton>` asks
   * first ("Discard changes?"). A save that closes the modal itself calls `onClose` directly and is not asked. */
  dirty?: boolean;
}

// Open modals, innermost last: only the topmost one handles Escape/Tab when modals nest (e.g. the podcast episode
// picker opened from the schedule-rule modal). Both listen on `document`, where stopPropagation() can't stop the
// other listener.
const openModals: object[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The modal's user-initiated close (asks first when the form is dirty), for the Cancel button inside it. */
const ModalCloseContext = createContext<(() => void) | null>(null);

/**
 * Every panel popup: a title bar that stays put while the body scrolls (title + ✕), Escape to close, Tab trapped
 * inside, focus returned to the opener. With `dirty` set, a user's close asks to discard the changes first.
 */
export function Modal({ title, onClose, children, wide, dirty = false }: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  const requestClose = useCallback(() => {
    if (dirty) setConfirmingDiscard(true);
    else onClose();
  }, [dirty, onClose]);

  // Read by the keydown listener, which is registered once per mount.
  const requestCloseRef = useRef(requestClose);
  const confirmingRef = useRef(confirmingDiscard);
  useEffect(() => {
    requestCloseRef.current = requestClose;
    confirmingRef.current = confirmingDiscard;
  }, [requestClose, confirmingDiscard]);

  // Escape closes, Tab is trapped inside the dialog, and focus returns to the
  // element that opened it. Runs once per mount so typing in a child form does
  // not steal focus back on re-render.
  useEffect(() => {
    const dialog = dialogRef.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const token = {};
    openModals.push(token);
    if (dialog && !dialog.contains(document.activeElement)) {
      const first = dialog.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? dialog).focus();
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (openModals[openModals.length - 1] !== token) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        // Escape on the discard question means "keep editing".
        if (confirmingRef.current) setConfirmingDiscard(false);
        else requestCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      openModals.splice(openModals.indexOf(token), 1);
      previouslyFocused?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex max-h-[90vh] w-full ${wide ? "max-w-2xl" : "max-w-md"} flex-col overflow-hidden rounded-lg bg-white shadow-xl outline-none`}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <h2 id={titleId} className="min-w-0 truncate text-lg font-semibold text-slate-900" title={title}>
            {title}
          </h2>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close"
            className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            ✕
          </button>
        </div>
        {confirmingDiscard && (
          <div
            role="alertdialog"
            aria-label="Discard unsaved changes?"
            className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900"
          >
            <span>
              <strong>You have unsaved changes.</strong> Close and discard them?
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmingDiscard(false)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700"
              >
                Discard changes
              </button>
            </span>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <ModalCloseContext.Provider value={requestClose}>{children}</ModalCloseContext.Provider>
        </div>
      </div>
    </div>
  );
}

/** The Cancel button of a modal's form: closes through the modal, so unsaved changes are asked about first. */
export function ModalCancelButton({ label = "Cancel", disabled }: { label?: string; disabled?: boolean }) {
  const requestClose = useContext(ModalCloseContext);
  return (
    <button
      type="button"
      onClick={() => requestClose?.()}
      disabled={disabled}
      className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {label}
    </button>
  );
}
