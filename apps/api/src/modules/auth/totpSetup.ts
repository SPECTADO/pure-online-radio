import type { TotpSetupDTO } from "@spectado/shared-types";
import { AuthError, setupExpired } from "./authErrors.js";
import { stationName } from "./factorChanges.js";
import { loginState } from "./loginState.js";
import { matchTotpStep, newTotpSecret, otpauthUrl } from "./totp.js";
import { decryptTotpSecret, encryptTotpSecret } from "./totpSecretBox.js";

/**
 * An OTP setup between showing the QR code and the first right code. Until then the secret lives only in the login
 * state store, encrypted like in the database, and nothing about the account changes. `owner` is the session
 * (user and session version) or the pending login that started it.
 */
const SETUP_SECONDS = 10 * 60;
export const SETUP_CODE_LIMIT = 10;

export async function startTotpSetup(user: { id: string; username: string }, owner: string): Promise<TotpSetupDTO> {
  const secret = newTotpSecret();
  await loginState.set("totp-setup", owner, encryptTotpSecret(secret, user.id), SETUP_SECONDS);
  return { secret, otpauthUrl: otpauthUrl(secret, await stationName(), user.username) };
}

/**
 * Checks the confirming code. A wrong one leaves the setup open, so a typo does not need a new QR code, but only
 * SETUP_CODE_LIMIT are checked: a setup can be confirmed from any session of the user without the password, so whoever
 * holds a stolen one could otherwise guess the code of a setup the user left open.
 */
export async function checkTotpSetup(
  userId: string,
  owner: string,
  code: string,
): Promise<{ secretEnc: string; step: number }> {
  const secretEnc = await loginState.get<string>("totp-setup", owner);
  const secret = secretEnc === null ? null : decryptTotpSecret(secretEnc, userId);
  if (secretEnc === null || secret === null) throw setupExpired();
  // Counted before the check, so parallel guesses cannot slip past. Per setup (the encrypted secret is unique), so a
  // new one, which needs the password again, starts from zero.
  if ((await loginState.increment("totp-setup-codes", secretEnc, SETUP_SECONDS)) > SETUP_CODE_LIMIT) throw setupExpired();
  const step = matchTotpStep(secret, code);
  if (step === null) throw new AuthError(400, "the code is not right", "invalidCode");
  return { secretEnc, step };
}

/** Ends the setup. Of two parallel confirmations only one gets past this. */
export async function finishTotpSetup(owner: string, secretEnc: string): Promise<void> {
  if ((await loginState.take<string>("totp-setup", owner)) !== secretEnc) throw setupExpired();
}
