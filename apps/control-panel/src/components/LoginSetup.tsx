import { useState } from "react";
import type { AuthUserDTO, LoginSetupDoneDTO, TotpSetupDTO } from "@spectado/shared-types";
import { describeSecurityError } from "../lib/twoFactor";
import { twoFactorApi } from "../lib/twoFactorApi";
import { useAsyncAction } from "../lib/useAsyncAction";
import { RecoveryCodesView } from "./RecoveryCodesView";
import { TotpEnroll } from "./TotpEnroll";

type Stage =
  | { name: "choose" }
  | { name: "totp"; setup: TotpSetupDTO }
  | { name: "passkey" }
  | { name: "codes"; done: LoginSetupDoneDTO };

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const choiceButton =
  "w-full rounded-md border border-slate-300 px-4 py-3 text-left text-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";

/**
 * A login that must set up a second factor before it gets a session (the station requires one and this user has
 * none): pick OTP or a passkey, set it up, see the recovery codes, and only after the user says they saved them is
 * the session handed to the panel (`onDone`). The api already set the session cookies with the setup, but the panel
 * does not treat the user as logged in -- and so does not leave this page -- before that.
 */
export function LoginSetup({
  username,
  passkeyUsable,
  onDone,
  onBack,
  onExpired,
}: {
  username: string;
  passkeyUsable: boolean;
  onDone: (user: AuthUserDTO) => void;
  onBack: () => void;
  onExpired: (message: string) => void;
}) {
  const [stage, setStage] = useState<Stage>({ name: "choose" });
  const [passkeyName, setPasskeyName] = useState("Passkey");
  const { run, pending, error, clearError } = useAsyncAction();

  /** To another way of setting up, without the message of the one that was left. */
  function choose(next: Stage) {
    clearError();
    setStage(next);
  }

  /** An expired pending login ends the setup; everything else stays on the step with its message. */
  function onFailure(err: unknown) {
    const described = describeSecurityError(err);
    if (described.kind === "expired") onExpired(described.message);
  }

  async function startTotp() {
    let thrown: unknown;
    const setup = await run(async () => {
      try {
        return await twoFactorApi.loginSetupTotp();
      } catch (err) {
        thrown = err;
        throw err;
      }
    });
    if (setup) setStage({ name: "totp", setup });
    else onFailure(thrown);
  }

  async function startPasskey() {
    let thrown: unknown;
    const done = await run(async () => {
      try {
        return await twoFactorApi.loginSetupPasskey(passkeyName.trim());
      } catch (err) {
        thrown = err;
        throw err;
      }
    });
    if (done) setStage({ name: "codes", done });
    else onFailure(thrown);
  }

  if (stage.name === "codes") {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold text-slate-900">Save your recovery codes</h1>
        <RecoveryCodesView
          codes={stage.done.recoveryCodes}
          continueLabel="Continue to the panel"
          onSaved={() => onDone(stage.done.user)}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="mb-1 text-xl font-semibold text-slate-900">Set up two-step login</h1>
        <p className="text-sm text-slate-500">
          This station requires a second step at sign-in{username ? `, ${username}` : ""}. Set one up now to continue.
        </p>
      </div>

      {stage.name === "choose" && (
        <div className="flex flex-col gap-3">
          <button type="button" disabled={pending} onClick={() => void startTotp()} className={choiceButton}>
            <span className="block font-medium text-slate-900">Authenticator app (OTP)</span>
            <span className="block text-xs text-slate-500">A 6-digit code from an app on your phone.</span>
          </button>
          {passkeyUsable && (
            <button type="button" disabled={pending} onClick={() => choose({ name: "passkey" })} className={choiceButton}>
              <span className="block font-medium text-slate-900">Passkey</span>
              <span className="block text-xs text-slate-500">Fingerprint, face or PIN on this device or a security key.</span>
            </button>
          )}
        </div>
      )}

      {stage.name === "totp" && (
        <TotpEnroll
          setup={stage.setup}
          confirm={twoFactorApi.loginSetupTotpConfirm}
          onDone={(done) => setStage({ name: "codes", done: done as LoginSetupDoneDTO })}
          onFailed={onFailure}
        />
      )}

      {stage.name === "passkey" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void startPasskey();
          }}
          className="flex flex-col gap-4"
        >
          <label>
            <span className="mb-1 block text-sm font-medium text-slate-700">Name of this passkey</span>
            <input
              type="text"
              autoFocus
              required
              maxLength={64}
              value={passkeyName}
              onChange={(e) => setPasskeyName(e.target.value)}
              className={inputClass}
            />
          </label>
          <button
            type="submit"
            disabled={pending || passkeyName.trim() === ""}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? "Waiting for the passkey…" : "Create a passkey"}
          </button>
        </form>
      )}

      {error && error.kind !== "expired" && (
        <div
          role="alert"
          className={`rounded-md px-3 py-2 text-sm ${error.kind === "cancelled" ? "bg-slate-100 text-slate-700" : "bg-red-50 text-red-700"}`}
        >
          {error.message}
        </div>
      )}

      <div className="flex flex-col gap-2 text-center text-sm">
        {stage.name !== "choose" && (
          <button type="button" onClick={() => choose({ name: "choose" })} className="text-slate-500 underline hover:text-slate-700">
            Choose another way
          </button>
        )}
        <button type="button" onClick={onBack} className="text-slate-500 underline hover:text-slate-700">
          Back to sign in
        </button>
      </div>
    </div>
  );
}
