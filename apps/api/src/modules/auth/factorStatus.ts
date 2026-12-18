import type { Request } from "express";
import { prisma } from "@spectado/database";
import type { AccountSecurityDTO, PasskeyDTO, SecondFactorMethod } from "@spectado/shared-types";
import type { RequestUser } from "./auth.service.js";
import { isSecondFactorRequired } from "./factorChanges.js";
import { currentRpId } from "./passkeys.js";
import { countUsableFactors } from "./secondFactors.js";
import { listTrustedDevices } from "./trustedDevices.js";

/** Read-only views of a user's second factors: what the login may offer, and what the account page shows. */

async function totpStatus(userId: string): Promise<AccountSecurityDTO["totp"]> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true } });
  if (!user?.totpEnabledAt) return { enabled: false, enabledAt: null, usable: true };
  const { totp } = await countUsableFactors(prisma, userId);
  return { enabled: true, enabledAt: user.totpEnabledAt.toISOString(), usable: totp };
}

const unusedCodes = (userId: string) => prisma.recoveryCode.count({ where: { userId, usedAt: null } });

/** What can complete this user's login right now. May be empty (every factor unusable, all codes used): the login
 * still does not fall back to the password, an admin has to reset the second step. */
export async function usableMethods(userId: string): Promise<SecondFactorMethod[]> {
  const [usable, codes] = await Promise.all([countUsableFactors(prisma, userId), unusedCodes(userId)]);
  const methods: SecondFactorMethod[] = [];
  if (usable.passkeys > 0) methods.push("passkey");
  if (usable.totp) methods.push("totp");
  if (codes > 0) methods.push("recoveryCode");
  return methods;
}

export function toPasskeyDTO(row: {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  rpId: string;
}): PasskeyDTO {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    usable: row.rpId === currentRpId(),
  };
}

export async function accountSecurity(req: Request, user: RequestUser): Promise<AccountSecurityDTO> {
  const [totp, passkeys, recoveryCodesLeft, trustedDevices, required] = await Promise.all([
    totpStatus(user.id),
    prisma.passkey.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
    unusedCodes(user.id),
    listTrustedDevices(req, user),
    isSecondFactorRequired(),
  ]);
  return { totp, passkeys: passkeys.map(toPasskeyDTO), recoveryCodesLeft, trustedDevices, required };
}
