import { type FormEvent, useEffect, useRef, useState } from "react";
import type { TotpSetupDTO } from "@spectado/shared-types";
import { cleanTotpInput } from "../lib/twoFactor";
import { useAsyncAction } from "../lib/useAsyncAction";
import { QrCode } from "./QrCode";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

/** Groups of four, so the secret is easy to type into an app by hand. */
function spaced(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

/**
 * Step two of an OTP setup: the QR code, the secret as text and the field for the first code. The setup itself
 * (which may need the current password, or a pending login) is started by the parent; `confirm` finishes it and
 * throws what the api answered. A wrong code keeps the setup and the field.
 */
export function TotpEnroll({
  setup,
  confirm,
  onDone,
  onFailed,
  onChange,
}: {
  setup: TotpSetupDTO;
  confirm: (code: string) => Promise<unknown>;
  /** The confirm call went through. */
  onDone: (result: unknown) => void;
  /** Every failed confirm, raw, so the parent can react to the ones that end the setup (an expired login). */
  onFailed?: (error: unknown) => void;
  /** Reports whether a code was typed, for a dialog's discard question. */
  onChange?: (hasInput: boolean) => void;
}) {
  const [code, setCode] = useState("");
  const { run, pending, error } = useAsyncAction();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    let thrown: unknown;
    const result = await run(async () => {
      try {
        return { value: await confirm(code) };
      } catch (err) {
        thrown = err;
        throw err;
      }
    });
    if (result) onDone(result.value);
    else if (thrown !== undefined) onFailed?.(thrown);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-600">
        <li>Open an authenticator app (any app that supports one-time codes).</li>
        <li>Scan this QR code, or type the secret below into the app.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <div className="flex justify-center">
        <QrCode value={setup.otpauthUrl} label="QR code for your authenticator app" />
      </div>
      <div>
        <span className="mb-1 block text-sm font-medium text-slate-700">Secret</span>
        <code className="block select-all break-all rounded-md bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900">
          {spaced(setup.secret)}
        </code>
      </div>
      <label>
        <span className="mb-1 block text-sm font-medium text-slate-700">Code from the app</span>
        <input
          ref={input}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          value={code}
          onChange={(e) => {
            const next = cleanTotpInput(e.target.value);
            setCode(next);
            onChange?.(next.length > 0);
          }}
          className={inputClass}
          placeholder="123456"
          required
        />
      </label>
      {error && (
        <div role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error.message}
        </div>
      )}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={pending || code.length !== 6}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? "Checking…" : "Turn on"}
        </button>
      </div>
    </form>
  );
}
