import { prisma } from "@spectado/database";
import { logger } from "../logger.js";

/** How often the cleanup actually runs; the scheduler ticks far more often (SCHEDULER_TICK_MS). */
export const TRUSTED_DEVICE_CLEANUP_INTERVAL_MS = 60 * 60_000;

let lastRunAt = 0;

/** Deletes trusted browsers (v0.10.0) that can no longer skip the second step: expired ones, and ones whose
 * `sessionVersion` is no longer their user's (a password change, a reset or "log out everywhere" ended the trust).
 * Login never honours such a row anyway; this only keeps the table small. Returns how many rows went. */
export async function pruneTrustedDevices(now: Date): Promise<number> {
  // Prisma cannot compare a column with a column of the related row in deleteMany, hence the join in SQL.
  const count = await prisma.$executeRaw`
    DELETE FROM "TrustedDevice" AS t
    USING "User" AS u
    WHERE u."id" = t."userId"
      AND (t."expiresAt" <= ${now} OR t."sessionVersion" <> u."sessionVersion")`;
  if (count > 0) logger.info({ count }, "[auth] removed expired or revoked trusted devices");
  return count;
}

/** Scheduler task: once an hour (and on the first tick after start), see `pruneTrustedDevices`. */
export async function evaluateTrustedDeviceCleanup(now: Date): Promise<void> {
  if (lastRunAt !== 0 && now.getTime() - lastRunAt < TRUSTED_DEVICE_CLEANUP_INTERVAL_MS) return;
  lastRunAt = now.getTime();
  await pruneTrustedDevices(now);
}

/** Test hook. */
export function resetTrustedDeviceCleanupClock(): void {
  lastRunAt = 0;
}
