import type { IcecastPoll } from "../icecast/icecastClient.js";
import { minuteStart } from "./listenerCollector.js";
import type { ListenerSource } from "./listenerSource.js";

/**
 * The Icecast listener source (v0.6.0, ADR-0023, README "Listener counting"), fed by the shared 10-second
 * `/admin/stats` poll (icecast/icecastPoller.ts). A reading is the number of open connections on `/low` plus `/high`
 * -- a point-in-time count, not distinct clients, so the panel Monitor counts too. The minute value is the highest
 * reading taken in that minute.
 *
 * Unavailable (count 0, listenersAtStart null) after a failed poll (down, timeout, wrong password, unreadable
 * response), when Icecast is not configured, or when the last good reading is older than READING_MAX_AGE_MS.
 * Pure: the poller calls `record`, so it is unit-tested without HTTP.
 */

/** A reading older than this (two missed polls plus slack) no longer counts as the live value. */
export const READING_MAX_AGE_MS = 25_000;
/** Minutes kept when nothing drains them (the sampler normally takes each one at the next minute's first tick). */
const MAX_MINUTES_KEPT = 10;

export class IcecastListenerSource implements ListenerSource {
  private last: { count: number | null; at: number } | null = null;
  /** minute start (ms) -> highest reading in that minute. */
  private readonly minuteMax = new Map<number, number>();

  record(poll: IcecastPoll, at: number): void {
    if (poll.state !== "ok") {
      this.last = { count: null, at };
      return;
    }
    const count = poll.stats.low.listeners + poll.stats.high.listeners;
    this.last = { count, at };
    const minute = minuteStart(at);
    this.minuteMax.set(minute, Math.max(this.minuteMax.get(minute) ?? 0, count));
    if (this.minuteMax.size > MAX_MINUTES_KEPT) {
      const oldest = Math.min(...this.minuteMax.keys());
      this.minuteMax.delete(oldest);
    }
  }

  isAvailable(now: number): boolean {
    return this.last !== null && this.last.count !== null && now - this.last.at <= READING_MAX_AGE_MS;
  }

  activeCount(now: number): number {
    return this.isAvailable(now) ? this.last!.count! : 0;
  }

  clearLive(): void {
    this.last = null;
  }

  minutesBefore(minute: number): number[] {
    return [...this.minuteMax.keys()].filter((m) => m < minute);
  }

  takeMinuteDistinct(minute: number): number {
    const value = this.minuteMax.get(minute) ?? 0;
    this.minuteMax.delete(minute);
    return value;
  }
}
