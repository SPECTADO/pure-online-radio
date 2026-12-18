import { useEffect, useState } from "react";
import { RECOVERY_CODES_FILENAME, recoveryCodesText } from "../lib/twoFactor";
import { warnBeforeUnload } from "../lib/unloadWarning";

/**
 * The recovery codes, shown once (login setup, first factor, regeneration). They live only in the props of this
 * component: copy and download are the user's own actions, and "Continue" stays disabled until the user says they
 * saved them.
 */
export function RecoveryCodesView({
  codes,
  onSaved,
  continueLabel = "Continue",
  onSavedChange,
}: {
  codes: string[];
  onSaved: () => void;
  continueLabel?: string;
  /** Reports the checkbox, so a surrounding dialog can ask before it is closed without it. */
  onSavedChange?: (saved: boolean) => void;
}) {
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // The account has these codes already and they are never shown again, also when the tab is reloaded during a login
  // that required the setup (its session exists by now, so the panel would simply open).
  useEffect(() => (saved ? undefined : warnBeforeUnload()), [saved]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(recoveryCodesText(codes));
      setNote("Copied to the clipboard.");
    } catch {
      setNote("Copying is not allowed here. Select the codes and copy them by hand, or download the file.");
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([recoveryCodesText(codes)], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = RECOVERY_CODES_FILENAME;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setNote("Downloaded.");
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-slate-600">
        These recovery codes let you sign in if you lose your phone or passkey. Each works <strong>once</strong>. They
        are shown <strong>only now</strong>: save them somewhere safe before you continue.
      </p>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-[repeat(auto-fit,minmax(20ch,1fr))] gap-x-4 gap-y-1 whitespace-nowrap rounded-md border border-slate-200 bg-slate-50 px-4 py-3 font-mono text-sm text-slate-900"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void copy()}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Copy
        </button>
        <button
          type="button"
          onClick={download}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Download as text file
        </button>
        {note && (
          <span role="status" className="text-xs text-slate-500">
            {note}
          </span>
        )}
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={saved}
          onChange={(e) => {
            setSaved(e.target.checked);
            onSavedChange?.(e.target.checked);
          }}
        />
        <span>I have saved these codes in a safe place.</span>
      </label>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={!saved}
          onClick={onSaved}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {continueLabel}
        </button>
      </div>
    </div>
  );
}
