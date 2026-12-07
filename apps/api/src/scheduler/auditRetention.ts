import { AUDIT_RETENTION_DAYS } from "@spectado/shared-types";
import { pruneAuditEvents } from "../lib/audit.js";

/** How often the prune actually runs; the scheduler ticks far more often (SCHEDULER_TICK_MS). */
export const AUDIT_PRUNE_INTERVAL_MS = 60 * 60_000;

let lastPruneAt = 0;

/** Scheduler task: once an hour (and on the first tick after start), delete audit events older than
 * AUDIT_RETENTION_DAYS (90, brief amendment 10). */
export async function evaluateAuditRetention(now: Date): Promise<void> {
  if (lastPruneAt !== 0 && now.getTime() - lastPruneAt < AUDIT_PRUNE_INTERVAL_MS) return;
  lastPruneAt = now.getTime();
  await pruneAuditEvents(now, AUDIT_RETENTION_DAYS);
}

/** Test hook. */
export function resetAuditRetentionClock(): void {
  lastPruneAt = 0;
}
