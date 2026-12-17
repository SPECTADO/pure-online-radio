import { createHash, randomBytes } from "node:crypto";
import { prisma, type Prisma } from "@spectado/database";
import { RECOVERY_CODE_COUNT } from "@spectado/shared-types";
import { base32Encode } from "./totp.js";

/**
 * Single-use codes for when the phone or the passkey is gone. Random enough (80 bits) that a plain SHA-256 is all the
 * protection they need at rest, and deliberately not keyed with JWT_SECRET: they are the way back in after it changed.
 */
const CODE_BYTES = 10;

export function newRecoveryCode(): string {
  return base32Encode(randomBytes(CODE_BYTES)).toLowerCase().match(/.{4}/g)!.join("-");
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(code.replace(/[\s-]/g, "").toLowerCase()).digest("hex");
}

/** Replaces every code of the user, used or not, and returns the new ones: the only time they are readable. */
export async function replaceRecoveryCodes(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode());
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.recoveryCode.createMany({ data: codes.map((code) => ({ userId, codeHash: hashRecoveryCode(code) })) });
  return codes;
}

/** Uses a code up. One conditional update, so two parallel requests with the same code cannot both succeed. */
export async function consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
  const { count } = await prisma.recoveryCode.updateMany({
    where: { userId, codeHash: hashRecoveryCode(code), usedAt: null },
    data: { usedAt: new Date() },
  });
  return count === 1;
}
