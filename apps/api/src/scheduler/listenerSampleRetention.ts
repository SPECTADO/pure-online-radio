import { prisma } from "@spectado/database";
import { LISTENER_SAMPLE_RETENTION_MONTHS } from "@spectado/shared-types";

/** How often the prune actually runs; the scheduler ticks far more often (SCHEDULER_TICK_MS). */
export const LISTENER_SAMPLE_PRUNE_INTERVAL_MS = 60 * 60_000;

let lastPruneAt = 0;

/** The cutoff: `now` minus LISTENER_SAMPLE_RETENTION_MONTHS calendar months (UTC). */
export function listenerSampleCutoff(now: Date, months: number = LISTENER_SAMPLE_RETENTION_MONTHS): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return cutoff;
}

/** Scheduler task: once an hour (and on the first tick after start), delete ListenerSample rows (one per minute)
 * older than LISTENER_SAMPLE_RETENTION_MONTHS (25: a full year-over-year month comparison plus slack, brief §2). */
export async function evaluateListenerSampleRetention(now: Date): Promise<void> {
  if (lastPruneAt !== 0 && now.getTime() - lastPruneAt < LISTENER_SAMPLE_PRUNE_INTERVAL_MS) return;
  lastPruneAt = now.getTime();
  await prisma.listenerSample.deleteMany({ where: { at: { lt: listenerSampleCutoff(now) } } });
}

/** Test hook. */
export function resetListenerSampleRetentionClock(): void {
  lastPruneAt = 0;
}
