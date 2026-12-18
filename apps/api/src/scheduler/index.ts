import { PRESENCE_SWEEP_MS } from "@spectado/shared-types";
import { logger } from "../logger.js";
import { sweepPresence } from "../modules/presence/presenceStore.js";
import { evaluateAuditRetention } from "./auditRetention.js";
import { evaluateTrustedDeviceCleanup } from "./trustedDeviceCleanup.js";
import { evaluateClockWheelFill } from "./clockWheelEngine.js";
import { SCHEDULER_TICK_MS } from "./constants.js";
import { evaluateExternalStreams } from "./externalStreamScheduler.js";
import { evaluateListenerSampleRetention } from "./listenerSampleRetention.js";
import { evaluatePodcastRefresh } from "./podcastRefreshScheduler.js";
import { evaluateScheduleRules } from "./scheduleRuleScheduler.js";

/** Runs `task` unless its previous run is still in flight. setInterval doesn't wait for async
 * work, so without this a slow evaluator (a large initial / post-DELETE /queue/rotation clock-wheel
 * fill can exceed the 15s tick) would overlap with itself -- two fills computing the same coverage
 * and each planning the full horizon (doubled rotation, defeated separation rules). */
function nonOverlapping(name: string, task: (now: Date) => Promise<void>): (now: Date) => void {
  let running = false;
  return (now) => {
    if (running) {
      logger.debug({ task: name }, "previous scheduler run still in flight -- skipping this tick");
      return;
    }
    running = true;
    task(now)
      .catch((err: unknown) => {
        logger.error({ err }, `${name} tick failed`);
      })
      .finally(() => {
        running = false;
      });
  };
}

/** Starts the scheduler tick and returns the timer so callers can clear it on shutdown --
 * same pattern as the encoder's statusPublisher.startHeartbeatLoop. */
export function startScheduler(): NodeJS.Timeout {
  const scheduleRules = nonOverlapping("schedule rule evaluation", evaluateScheduleRules);
  const externalStreams = nonOverlapping("external stream evaluation", evaluateExternalStreams);
  const clockWheelFill = nonOverlapping("clock wheel fill", evaluateClockWheelFill);
  // Own guard: feed fetches are network-bound (up to 15 s+ per slow publisher) and must never hold
  // up the three evaluators above.
  const podcastRefresh = nonOverlapping("podcast refresh", evaluatePodcastRefresh);
  // Hourly 90-day prune of the audit log (runs inside the tick, throttled by itself).
  const auditRetention = nonOverlapping("audit retention", evaluateAuditRetention);
  // Hourly 25-month prune of the per-minute listener samples (v0.5.0, ADR-0020).
  const listenerSampleRetention = nonOverlapping("listener sample retention", evaluateListenerSampleRetention);
  // Hourly removal of expired or revoked trusted browsers (v0.10.0).
  const trustedDeviceCleanup = nonOverlapping("trusted device cleanup", evaluateTrustedDeviceCleanup);
  return setInterval(() => {
    const now = new Date();
    scheduleRules(now);
    externalStreams(now);
    clockWheelFill(now);
    podcastRefresh(now);
    auditRetention(now);
    listenerSampleRetention(now);
    trustedDeviceCleanup(now);
  }, SCHEDULER_TICK_MS);
}

/** Presence sweeper (brief §3): every PRESENCE_SWEEP_MS (5 s, faster than the 15 s scheduler tick) drop
 * expired panel tabs and publish `radio.control.presence` if the snapshot changed. Own timer, own guard. */
export function startPresenceSweeper(): NodeJS.Timeout {
  const sweep = nonOverlapping("presence sweep", sweepPresence);
  return setInterval(() => sweep(new Date()), PRESENCE_SWEEP_MS);
}

export function stopScheduler(timer: NodeJS.Timeout): void {
  clearInterval(timer);
}
