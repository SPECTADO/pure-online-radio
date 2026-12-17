import { type FormEvent, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  PASSKEY_NAME_MAX,
  RECOVERY_CODES_LOW,
  TRUSTED_DEVICE_DAYS,
  type FactorAddedDTO,
  type PasskeyDTO,
  type TotpSetupDTO,
} from "@spectado/shared-types";
import { Modal, ModalCancelButton } from "../components/Modal";
import { PasswordPromptModal } from "../components/PasswordPromptModal";
import { RecoveryCodesView } from "../components/RecoveryCodesView";
import { TotpEnroll } from "../components/TotpEnroll";
import { rowActionButton, rowActionButtonDanger } from "../lib/buttonStyles";
import { formatDateTime } from "../lib/format";
import { showToast } from "../lib/toastStore";
import {
  describeSecurityError,
  hasAnyFactor,
  LAST_FACTOR_TEXT,
  passkeysUsableHere,
  passkeyHiddenText,
  recoveryCodesLow,
  removalBlocked,
  suggestPasskeyName,
} from "../lib/twoFactor";
import { ACCOUNT_SECURITY_KEY, AUTH_CONFIG_KEY, twoFactorApi } from "../lib/twoFactorApi";
import { useAsyncAction } from "../lib/useAsyncAction";
import { useFormDirty } from "../lib/formDirty";
import { useTimeFormat } from "../lib/useTimeFormat";
import { webAuthnSupported } from "../lib/webauthn";

type Dialog =
  | { kind: "totp-password" }
  | { kind: "totp-enroll"; setup: TotpSetupDTO }
  | { kind: "totp-disable" }
  | { kind: "passkey-add" }
  | { kind: "passkey-rename"; passkey: PasskeyDTO }
  | { kind: "passkey-remove"; passkey: PasskeyDTO }
  | { kind: "codes-password" }
  | { kind: "codes"; codes: string[] }
  | null;

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const primaryButton =
  "rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <h2 className="mb-3 text-base font-semibold text-slate-900">{title}</h2>
      <div className="flex flex-col gap-3 text-sm text-slate-600">{children}</div>
    </section>
  );
}

/** Your own OTP app, passkeys, recovery codes and trusted browsers (v0.10.0). Every logged-in user may open it. */
export function AccountSecurityPage() {
  const queryClient = useQueryClient();
  const timeFormat = useTimeFormat();
  const [dialog, setDialog] = useState<Dialog>(null);

  const security = useQuery({
    queryKey: ACCOUNT_SECURITY_KEY,
    queryFn: twoFactorApi.security,
    retry: false,
  });
  const config = useQuery({ queryKey: AUTH_CONFIG_KEY, queryFn: twoFactorApi.authConfig, retry: false, staleTime: 5 * 60_000 });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ACCOUNT_SECURITY_KEY });

  const removeDevice = useMutation({
    mutationFn: (id: string) => twoFactorApi.removeTrustedDevice(id),
    onSuccess: () => {
      void refresh();
      showToast("success", "Browser removed. It will ask for the second step next time.");
    },
    onError: (err) => showToast("error", describeSecurityError(err, "Couldn't remove the browser").message),
  });
  const removeAllDevices = useMutation({
    mutationFn: () => twoFactorApi.removeAllTrustedDevices(),
    onSuccess: () => {
      void refresh();
      showToast("success", "All trusted browsers removed.");
    },
    onError: (err) => showToast("error", describeSecurityError(err, "Couldn't remove the browsers").message),
  });

  /** A factor was added or the codes made again: show the new codes once, if the api made some. */
  function afterFactorAdded(result: FactorAddedDTO, message: string) {
    void refresh();
    if (result.recoveryCodes) {
      setDialog({ kind: "codes", codes: result.recoveryCodes });
    } else {
      setDialog(null);
      showToast("success", message);
    }
  }

  const data = security.data;
  const passkeyUsable = passkeysUsableHere(config.data, window.location.hostname, webAuthnSupported());
  const passkeyHidden = passkeyHiddenText(
    config.data,
    { hostname: window.location.hostname, isSecureContext: window.isSecureContext },
    webAuthnSupported(),
  );

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Account security</h1>
        <p className="mt-1 text-sm text-slate-500">
          A second step makes a stolen password useless on its own. Once you add an OTP app or a passkey, signing in with
          your password asks for it too.
        </p>
      </div>

      {security.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {security.isError && (
        <div role="alert" className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load your security settings: {(security.error as Error).message}
        </div>
      )}

      {data && (
        <>
          {data.required && (
            <p className="rounded-md bg-slate-100 px-4 py-3 text-sm text-slate-700">
              This station requires two-step login, so your last way to confirm a login cannot be removed.
            </p>
          )}

          <Section title="Authenticator app (OTP)">
            {!data.totp.enabled && (
              <>
                <p>Use an authenticator app on your phone to get a 6-digit code at each sign-in.</p>
                <div>
                  <button type="button" onClick={() => setDialog({ kind: "totp-password" })} className={primaryButton}>
                    Set up an authenticator app
                  </button>
                </div>
              </>
            )}
            {data.totp.enabled && (
              <>
                <p>
                  Turned on {data.totp.enabledAt ? `since ${formatDateTime(data.totp.enabledAt, timeFormat)}` : ""}.
                </p>
                {!data.totp.usable && (
                  <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
                    The station's secret key changed, so your OTP setup can no longer be read and its codes will not
                    work. Set it up again, or sign in with a passkey or a recovery code.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDialog({ kind: "totp-password" })}
                    className={rowActionButton}
                  >
                    {data.totp.usable ? "Replace" : "Set up again"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDialog({ kind: "totp-disable" })}
                    disabled={removalBlocked(data, "totp")}
                    title={removalBlocked(data, "totp") ? LAST_FACTOR_TEXT : undefined}
                    className={rowActionButtonDanger}
                  >
                    Turn off
                  </button>
                </div>
                {removalBlocked(data, "totp") && <p className="text-xs text-slate-500">{LAST_FACTOR_TEXT}</p>}
              </>
            )}
          </Section>

          <Section title="Passkeys">
            {passkeyHidden && <p className="rounded-md bg-slate-50 px-3 py-2">{passkeyHidden}</p>}
            {data.passkeys.length === 0 && (
              <p>A passkey signs you in with your fingerprint, face or device PIN: no password, no code.</p>
            )}
            {data.passkeys.length > 0 && (
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {data.passkeys.map((passkey) => (
                  <li key={passkey.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-medium text-slate-900">
                        <span className="truncate">{passkey.name}</span>
                        {!passkey.usable && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-normal text-amber-900">
                            Cannot be used
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        Added {formatDateTime(passkey.createdAt, timeFormat)} · Last used{" "}
                        {passkey.lastUsedAt ? formatDateTime(passkey.lastUsedAt, timeFormat) : "never"}
                      </div>
                      {!passkey.usable && (
                        <div className="text-xs text-amber-800">
                          Made for another address of this station. It can only be removed.
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setDialog({ kind: "passkey-rename", passkey })}
                        className={rowActionButton}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => setDialog({ kind: "passkey-remove", passkey })}
                        disabled={removalBlocked(data, passkey.id)}
                        title={removalBlocked(data, passkey.id) ? LAST_FACTOR_TEXT : undefined}
                        className={rowActionButtonDanger}
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {passkeyUsable && (
              <div>
                <button type="button" onClick={() => setDialog({ kind: "passkey-add" })} className={primaryButton}>
                  Add a passkey
                </button>
              </div>
            )}
          </Section>

          <Section title="Recovery codes">
            <p>
              One-time codes for when you lose your phone or passkey. Each works once.{" "}
              {hasAnyFactor(data)
                ? `${data.recoveryCodesLeft} left.`
                : "They are made when you add your first OTP app or passkey."}
            </p>
            {recoveryCodesLow(data) && (
              <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
                {data.recoveryCodesLeft === 0
                  ? "You have no recovery codes left."
                  : `Only ${data.recoveryCodesLeft} recovery ${data.recoveryCodesLeft === 1 ? "code is" : "codes are"} left (a warning shows at ${RECOVERY_CODES_LOW} or fewer).`}{" "}
                Make new ones.
              </p>
            )}
            <div>
              <button
                type="button"
                onClick={() => setDialog({ kind: "codes-password" })}
                disabled={!hasAnyFactor(data)}
                title={hasAnyFactor(data) ? undefined : "Add an OTP app or a passkey first"}
                className={rowActionButton}
              >
                Make new recovery codes
              </button>
              {hasAnyFactor(data) && (
                <span className="ml-2 text-xs text-slate-500">The old codes stop working.</span>
              )}
            </div>
          </Section>

          <Section title="Trusted browsers">
            <p>
              A trusted browser skips the second step for {TRUSTED_DEVICE_DAYS} days (never the password). Choose "Trust
              this browser" when you sign in. Trust ends early when you change your password or log out everywhere.
            </p>
            {data.trustedDevices.length === 0 ? (
              <p className="text-slate-500">No trusted browsers.</p>
            ) : (
              <>
                <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                  {data.trustedDevices.map((device) => (
                    <li key={device.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 font-medium text-slate-900">
                          <span className="truncate">{device.label}</span>
                          {device.current && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-normal text-slate-600">
                              This browser
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">
                          Trusted {formatDateTime(device.createdAt, timeFormat)} · Last used{" "}
                          {device.lastUsedAt ? formatDateTime(device.lastUsedAt, timeFormat) : "never"} · Expires{" "}
                          {formatDateTime(device.expiresAt, timeFormat)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeDevice.mutate(device.id)}
                        disabled={removeDevice.isPending}
                        aria-label={`Remove trusted browser ${device.label}`}
                        className={rowActionButtonDanger}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
                <div>
                  <button
                    type="button"
                    onClick={() => removeAllDevices.mutate()}
                    disabled={removeAllDevices.isPending}
                    className={rowActionButtonDanger}
                  >
                    Remove all
                  </button>
                </div>
              </>
            )}
          </Section>

          {dialog?.kind === "totp-password" && (
            <PasswordPromptModal
              title={data.totp.enabled ? "Replace the authenticator app" : "Set up an authenticator app"}
              description="Enter your password to start. Nothing changes until you confirm a code from the new app."
              confirmLabel="Continue"
              onSubmit={async (password) => {
                const setup = await twoFactorApi.totpSetup(password);
                setDialog({ kind: "totp-enroll", setup });
              }}
              onClose={() => setDialog(null)}
            />
          )}
          {dialog?.kind === "totp-enroll" && (
            <TotpEnrollDialog
              setup={dialog.setup}
              onClose={() => setDialog(null)}
              onDone={(result) => afterFactorAdded(result, "Authenticator app turned on.")}
            />
          )}
          {dialog?.kind === "totp-disable" && (
            <PasswordPromptModal
              title="Turn off the authenticator app"
              description="Codes from your app will no longer be asked for or accepted."
              confirmLabel="Turn off"
              danger
              onSubmit={async (password) => {
                await twoFactorApi.totpDisable(password);
                void refresh();
                setDialog(null);
                showToast("success", "Authenticator app turned off.");
              }}
              onClose={() => setDialog(null)}
            />
          )}
          {dialog?.kind === "passkey-add" && (
            <AddPasskeyDialog
              existingNames={data.passkeys.map((p) => p.name)}
              onClose={() => setDialog(null)}
              onAdded={(result) => afterFactorAdded(result, "Passkey added.")}
            />
          )}
          {dialog?.kind === "passkey-rename" && (
            <RenamePasskeyDialog
              passkey={dialog.passkey}
              onClose={() => setDialog(null)}
              onRenamed={() => {
                void refresh();
                setDialog(null);
              }}
            />
          )}
          {dialog?.kind === "passkey-remove" && (
            <PasswordPromptModal
              title={`Remove "${dialog.passkey.name}"`}
              description="This passkey will no longer sign you in."
              confirmLabel="Remove"
              danger
              onSubmit={async (password) => {
                await twoFactorApi.removePasskey(dialog.passkey.id, password);
                void refresh();
                setDialog(null);
                showToast("success", "Passkey removed.");
              }}
              onClose={() => setDialog(null)}
            />
          )}
          {dialog?.kind === "codes-password" && (
            <PasswordPromptModal
              title="Make new recovery codes"
              description="The codes you have now stop working at once."
              confirmLabel="Make new codes"
              onSubmit={async (password) => {
                const result = await twoFactorApi.regenerateRecoveryCodes(password);
                afterFactorAdded(result, "New recovery codes made.");
              }}
              onClose={() => setDialog(null)}
            />
          )}
          {dialog?.kind === "codes" && <RecoveryCodesDialog codes={dialog.codes} onClose={() => setDialog(null)} />}
        </>
      )}
    </div>
  );
}

function TotpEnrollDialog({
  setup,
  onClose,
  onDone,
}: {
  setup: TotpSetupDTO;
  onClose: () => void;
  onDone: (result: FactorAddedDTO) => void;
}) {
  const [typed, setTyped] = useState(false);
  return (
    <Modal title="Set up an authenticator app" onClose={onClose} dirty={typed}>
      <TotpEnroll
        setup={setup}
        confirm={twoFactorApi.totpConfirm}
        onChange={setTyped}
        onDone={(result) => onDone(result as FactorAddedDTO)}
      />
      <div className="mt-3 flex justify-start">
        <ModalCancelButton />
      </div>
    </Modal>
  );
}

/** Name + current password in one dialog: the browser's passkey prompt opens after both were sent. */
function AddPasskeyDialog({
  existingNames,
  onClose,
  onAdded,
}: {
  existingNames: string[];
  onClose: () => void;
  onAdded: (result: FactorAddedDTO) => void;
}) {
  const [name, setName] = useState(() => suggestPasskeyName(existingNames));
  return (
    <PasswordPromptModal
      title="Add a passkey"
      description="Enter your password, then follow your browser's prompt (fingerprint, face, PIN or a security key)."
      confirmLabel="Add passkey"
      onSubmit={async (password) => onAdded(await twoFactorApi.addPasskey(password, name.trim()))}
      onClose={onClose}
    >
      <label>
        <span className="mb-1 block text-sm font-medium text-slate-700">Name</span>
        <input
          type="text"
          required
          maxLength={PASSKEY_NAME_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
          placeholder="e.g. Work laptop"
        />
      </label>
    </PasswordPromptModal>
  );
}

function RenamePasskeyDialog({
  passkey,
  onClose,
  onRenamed,
}: {
  passkey: PasskeyDTO;
  onClose: () => void;
  onRenamed: () => void;
}) {
  const [name, setName] = useState(passkey.name);
  const { run, pending, error } = useAsyncAction();
  const { dirty } = useFormDirty({ name });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const saved = await run(() => twoFactorApi.renamePasskey(passkey.id, name.trim()), "Couldn't rename the passkey");
    if (saved) {
      showToast("success", "Passkey renamed.");
      onRenamed();
    }
  }

  return (
    <Modal title="Rename passkey" onClose={onClose} dirty={dirty}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <label>
          <span className="mb-1 block text-sm font-medium text-slate-700">Name</span>
          <input
            type="text"
            autoFocus
            required
            maxLength={PASSKEY_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </label>
        {error && (
          <div role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error.message}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <ModalCancelButton />
          <button type="submit" disabled={pending || name.trim() === ""} className={primaryButton}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RecoveryCodesDialog({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  // Closing before "I have saved them" asks first: the codes are never shown again.
  return (
    <Modal title="Your recovery codes" onClose={onClose} dirty={!saved}>
      <RecoveryCodesView codes={codes} onSavedChange={setSaved} onSaved={onClose} continueLabel="Done" />
    </Modal>
  );
}
