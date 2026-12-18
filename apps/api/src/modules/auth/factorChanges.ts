import { prisma, type Prisma } from "@spectado/database";
import { MAX_PASSKEYS_PER_USER } from "@spectado/shared-types";
import { inSerializableTransaction } from "../../lib/serializable.js";
import { AuthError, factorRequired, loginExpired } from "./authErrors.js";
import type { NewPasskey } from "./passkeys.js";
import { replaceRecoveryCodes } from "./recoveryCodes.js";
import { clearFactorLeftovers, countSecondFactors, hasSecondFactor, hasUsableFactor } from "./secondFactors.js";
import { matchTotpStep } from "./totp.js";
import { decryptTotpSecret } from "./totpSecretBox.js";

/**
 * Adding, using and removing a user's second factors. Whatever depends on "is this the first / the last one?" runs in
 * one serializable transaction, so two requests at the same moment cannot both believe it.
 */

type Tx = Prisma.TransactionClient;
type SessionUser = { id: string; sessionVersion: number };

export async function isSecondFactorRequired(client: Pick<Tx, "stationSettings"> = prisma): Promise<boolean> {
  const settings = await client.stationSettings.findFirst({ select: { requireTwoFactor: true } });
  return settings?.requireTwoFactor ?? false;
}

/** The name authenticator apps and passkey dialogs show. */
export async function stationName(): Promise<string> {
  const settings = await prisma.stationSettings.findFirst({ select: { name: true } });
  return settings?.name.trim() || "Online Radio";
}

export async function addFactor(
  user: SessionUser,
  write: (tx: Tx) => Promise<void>,
  { duringLogin = false }: { duringLogin?: boolean } = {},
): Promise<string[] | null> {
  return inSerializableTransaction(async (tx) => {
    const current = await tx.user.findUnique({
      where: { id: user.id },
      select: { isActive: true, sessionVersion: true },
    });
    // Logged out everywhere or reset since this request was let in: it may not leave a factor behind.
    if (!current?.isActive || current.sessionVersion !== user.sessionVersion) {
      throw duringLogin ? loginExpired() : new AuthError(401, "session revoked or user no longer active");
    }
    const first = !(await hasSecondFactor(tx, user.id));
    // The setup during a login is only for a user without a factor; anybody else has to prove theirs.
    if (duringLogin && !first) throw loginExpired();
    await write(tx);
    if (!first) return null;
    await clearFactorLeftovers(tx, user.id);
    return replaceRecoveryCodes(tx, user.id);
  });
}

/** `step`: the one of the confirming code, which is thereby used up and cannot log in as well. */
export function writeTotp(userId: string, totpSecretEnc: string, step: number): (tx: Tx) => Promise<void> {
  return async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { totpSecretEnc, totpEnabledAt: new Date(), totpLastStep: step },
    });
  };
}

export async function assertRoomForPasskey(client: Pick<Tx, "passkey">, userId: string): Promise<void> {
  if ((await client.passkey.count({ where: { userId } })) >= MAX_PASSKEYS_PER_USER) {
    throw new AuthError(409, `at most ${MAX_PASSKEYS_PER_USER} passkeys per user`);
  }
}

export function writePasskey(userId: string, name: string, passkey: NewPasskey): (tx: Tx) => Promise<void> {
  return async (tx) => {
    await assertRoomForPasskey(tx, userId);
    if (await tx.passkey.findUnique({ where: { credentialId: passkey.credentialId }, select: { id: true } })) {
      throw new AuthError(409, "this passkey is already registered");
    }
    await tx.passkey.create({ data: { ...passkey, userId, name } });
  };
}

/**
 * Runs `remove` unless the station requires a factor and it would take the last one, or the last one that still works:
 * with only dead ones left (an old domain, an unreadable OTP) the next login would depend on the recovery codes. A
 * dead one may go while another remains. Returns what `remove` did.
 */
async function removeFactor(userId: string, remove: (tx: Tx) => Promise<boolean>): Promise<boolean> {
  return inSerializableTransaction(async (tx) => {
    const required = await isSecondFactorRequired(tx);
    const couldLogIn = required && (await hasUsableFactor(tx, userId));
    if (!(await remove(tx))) return false;
    const left = await hasSecondFactor(tx, userId);
    // Thrown inside the transaction, so the removal is rolled back.
    if (required && (!left || (couldLogIn && !(await hasUsableFactor(tx, userId))))) throw factorRequired();
    if (!left) await clearFactorLeftovers(tx, userId);
    return true;
  });
}

/** false: OTP was not set up. */
export function removeTotp(userId: string): Promise<boolean> {
  return removeFactor(userId, async (tx) => {
    if (!(await countSecondFactors(tx, userId)).totp) return false;
    await tx.user.update({
      where: { id: userId },
      data: { totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null },
    });
    return true;
  });
}

/** false: this user has no such passkey. */
export function removePasskey(userId: string, id: string): Promise<boolean> {
  return removeFactor(userId, async (tx) => (await tx.passkey.deleteMany({ where: { id, userId } })).count === 1);
}

/** null: there is no factor the codes could stand in for. */
export function regenerateRecoveryCodes(userId: string): Promise<string[] | null> {
  return inSerializableTransaction(async (tx) =>
    (await hasSecondFactor(tx, userId)) ? replaceRecoveryCodes(tx, userId) : null,
  );
}

/**
 * Checks an OTP code at login and uses its time step up. The step is claimed by one conditional update: the same code
 * never works twice, not even in two parallel requests, and neither does an older one after a newer.
 */
export async function consumeTotpCode(userId: string, code: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpSecretEnc: true, totpEnabledAt: true },
  });
  if (!user?.totpEnabledAt || !user.totpSecretEnc) return false;
  const secret = decryptTotpSecret(user.totpSecretEnc, userId);
  const step = secret === null ? null : matchTotpStep(secret, code);
  if (step === null) return false;
  const { count } = await prisma.user.updateMany({
    where: {
      id: userId,
      totpSecretEnc: user.totpSecretEnc,
      OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
    },
    data: { totpLastStep: step },
  });
  return count === 1;
}
