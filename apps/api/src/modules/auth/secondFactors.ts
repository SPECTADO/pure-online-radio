import type { Prisma } from "@spectado/database";
import { currentRpId } from "./passkeys.js";
import { decryptTotpSecret } from "./totpSecretBox.js";

/**
 * Which second factors an account has (v0.10.0). An OTP app or at least one passkey turns the second login step on.
 * Recovery codes and trusted browsers are not factors: they only exist next to one.
 */

type FactorClient = Pick<Prisma.TransactionClient, "user" | "passkey">;

export interface FactorCounts {
  /** A confirmed OTP setup, also when its secret can no longer be read (JWT_SECRET changed): it still counts, so
   * that a changed secret never turns an account back into a password-only one. */
  totp: boolean;
  passkeys: number;
}

export async function countSecondFactors(client: FactorClient, userId: string): Promise<FactorCounts> {
  const [user, passkeys] = [
    await client.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true } }),
    await client.passkey.count({ where: { userId } }),
  ];
  return { totp: !!user?.totpEnabledAt, passkeys };
}

export async function hasSecondFactor(client: FactorClient, userId: string): Promise<boolean> {
  const { totp, passkeys } = await countSecondFactors(client, userId);
  return totp || passkeys > 0;
}

/**
 * The factors that can complete a login right now: without an OTP whose secret can no longer be read and passkeys of
 * an earlier domain. For deciding whether somebody could still log in; whether the second step is on is
 * hasSecondFactor()'s question, where a dead factor must keep counting.
 */
export async function countUsableFactors(client: FactorClient, userId: string): Promise<FactorCounts> {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { totpSecretEnc: true, totpEnabledAt: true },
  });
  const rpId = currentRpId();
  return {
    totp: !!user?.totpEnabledAt && user.totpSecretEnc !== null && decryptTotpSecret(user.totpSecretEnc, userId) !== null,
    passkeys: rpId === null ? 0 : await client.passkey.count({ where: { userId, rpId } }),
  };
}

export async function hasUsableFactor(client: FactorClient, userId: string): Promise<boolean> {
  const { totp, passkeys } = await countUsableFactors(client, userId);
  return totp || passkeys > 0;
}

/** Removes everything of the second login step (an admin's reset). The caller also bumps the session version. */
export async function clearSecondFactors(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: { totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null },
  });
  await tx.passkey.deleteMany({ where: { userId } });
  await clearFactorLeftovers(tx, userId);
}

/** Recovery codes and trusted browsers mean nothing without a factor: gone with the last one. */
export async function clearFactorLeftovers(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.trustedDevice.deleteMany({ where: { userId } });
}
