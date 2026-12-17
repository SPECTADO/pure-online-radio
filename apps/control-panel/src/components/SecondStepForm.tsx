import { type FormEvent, useEffect, useRef, useState } from "react";
import type { AuthUserDTO, SecondFactorMethod } from "@spectado/shared-types";
import { TRUSTED_DEVICE_DAYS } from "@spectado/shared-types";
import {
  cleanRecoveryInput,
  cleanTotpInput,
  secondStepPlan,
} from "../lib/twoFactor";
import { twoFactorApi } from "../lib/twoFactorApi";
import { useAsyncAction } from "../lib/useAsyncAction";

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const secondaryButton =
  "w-full rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";

/**
 * The second step of a login: whatever the api listed that can work in this browser (an OTP app code, a passkey, a
 * recovery code), the "trust this browser" box and a way back. Used inside the login card.
 */
export function SecondStepForm({
  methods,
  passkeyUsable,
  onDone,
  onBack,
  onExpired,
}: {
  methods: readonly SecondFactorMethod[];
  passkeyUsable: boolean;
  onDone: (user: AuthUserDTO) => void;
  onBack: () => void;
  /** The half-finished login is gone: back to the password step, with the reason. */
  onExpired: (message: string) => void;
}) {
  const plan = secondStepPlan(methods, passkeyUsable);
  const [view, setView] = useState<"totp" | "recoveryCode">(plan.initialCode ?? "totp");
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const { run, pending, error, clearError } = useAsyncAction();
  const input = useRef<HTMLInputElement>(null);

  // Focus goes to the code field when the step appears and when the user switches between app and recovery code.
  useEffect(() => {
    input.current?.focus();
  }, [view]);

  async function finish(call: () => Promise<{ user: AuthUserDTO }>) {
    const result = await run(call, "Sign-in failed");
    if (result) onDone(result.user);
  }

  // `run` described the error; an expired login also hands the user back to the first step.
  const onExpiredRef = useRef(onExpired);
  useEffect(() => {
    onExpiredRef.current = onExpired;
  });
  useEffect(() => {
    if (error?.kind === "expired") onExpiredRef.current(error.message);
  }, [error]);

  function submitCode(e: FormEvent) {
    e.preventDefault();
    void finish(() => twoFactorApi.loginWithCode({ method: view, code, trustDevice }));
  }

  function switchView(next: "totp" | "recoveryCode") {
    setView(next);
    setCode("");
    clearError();
  }

  if (plan.none) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold text-slate-900">Confirm your login</h1>
        <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          None of the ways to confirm your login can be used in this browser. Ask an administrator to reset your
          two-step login, or open the panel on the address your passkeys were made for.
        </p>
        <button type="button" onClick={onBack} className={secondaryButton}>
          Back to sign in
        </button>
      </div>
    );
  }

  const showCodeForm = plan.initialCode !== null;
  const trust = (
    <label className="flex items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-0.5" checked={trustDevice} onChange={(e) => setTrustDevice(e.target.checked)} />
      <span>Trust this browser for {TRUSTED_DEVICE_DAYS} days</span>
    </label>
  );

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="mb-1 text-xl font-semibold text-slate-900">Confirm your login</h1>
        <p className="text-sm text-slate-500">
          {view === "recoveryCode" && showCodeForm
            ? "Enter one of your recovery codes. Each works once."
            : showCodeForm
              ? "Enter the 6-digit code from your authenticator app."
              : "Use your passkey to finish signing in."}
        </p>
      </div>

      {showCodeForm && (
        <form onSubmit={submitCode} className="flex flex-col gap-4">
          <label>
            <span className="mb-1 block text-sm font-medium text-slate-700">
              {view === "totp" ? "Code from the app" : "Recovery code"}
            </span>
            {view === "totp" ? (
              <input
                key="totp"
                ref={input}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                required
                value={code}
                onChange={(e) => setCode(cleanTotpInput(e.target.value))}
                className={inputClass}
                placeholder="123456"
              />
            ) : (
              <input
                key="recovery"
                ref={input}
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                required
                value={code}
                onChange={(e) => setCode(cleanRecoveryInput(e.target.value))}
                className={`${inputClass} font-mono`}
              />
            )}
          </label>
          {trust}
          <FormError error={error} />
          <button
            type="submit"
            disabled={pending || code === ""}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? "Checking…" : "Sign in"}
          </button>
        </form>
      )}

      {plan.passkey && (
        <div className="flex flex-col gap-3">
          {!showCodeForm && trust}
          <button
            type="button"
            disabled={pending}
            onClick={() => void finish(() => twoFactorApi.loginWithPasskey(trustDevice))}
            className={showCodeForm ? secondaryButton : "w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"}
          >
            Use a passkey
          </button>
          {!showCodeForm && <FormError error={error} />}
        </div>
      )}

      <div className="flex flex-col gap-2 text-center text-sm">
        {plan.totp && plan.recoveryCode && (
          <button
            type="button"
            onClick={() => switchView(view === "totp" ? "recoveryCode" : "totp")}
            className="text-slate-500 underline hover:text-slate-700"
          >
            {view === "totp" ? "Use a recovery code instead" : "Use the app code instead"}
          </button>
        )}
        <button type="button" onClick={onBack} className="text-slate-500 underline hover:text-slate-700">
          Back to sign in
        </button>
      </div>
    </div>
  );
}

function FormError({ error }: { error: { kind: string; message: string } | null }) {
  if (!error || error.kind === "expired") return null;
  return (
    <div
      role="alert"
      className={`rounded-md px-3 py-2 text-sm ${error.kind === "cancelled" ? "bg-slate-100 text-slate-700" : "bg-red-50 text-red-700"}`}
    >
      {error.message}
    </div>
  );
}
