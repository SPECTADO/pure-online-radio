import { minuteStart } from "./listenerCollector.js";
import type { ListenerSource } from "./listenerSource.js";

/** One finished minute, as written to ListenerSample. */
export interface MinuteSample {
  /** Start of the minute (UTC). */
  at: Date;
  /** The source's minute value: HLS = distinct clients seen during the minute, Icecast = highest reading. */
  listeners: number;
  /** Highest of the minute's 10-second live readings (HLS: "active in the last 60 s"; Icecast: open connections). */
  peak: number;
}

export interface Reading {
  listeners: number;
  at: Date;
  /** Minutes that ended before this reading, to be persisted (oldest first). */
  finished: MinuteSample[];
}

/**
 * The sampler (brief §2 "Sampling"): `tick` runs every LISTENER_READING_INTERVAL_MS (aligned to :00/:10/...).
 * Each tick reads the active count, raises the current minute's peak, and closes every earlier minute it still
 * holds -- normally exactly one, at the first tick of a new minute. Pure (the caller persists `finished` and
 * publishes the reading), so the minute rollover and the peak are unit-tested without a database. Reads one
 * ListenerSource; listenerCounting.ts runs one sampler per source and picks between them.
 */
export class ListenerSampler {
  /** minute start (ms) -> highest reading so far. */
  private readonly peaks = new Map<number, number>();
  private lastFinishedMinute = -Infinity;

  constructor(private readonly tracker: ListenerSource) {}

  tick(now: number): Reading {
    const listeners = this.tracker.activeCount(now);
    const minute = minuteStart(now);
    this.peaks.set(minute, Math.max(this.peaks.get(minute) ?? 0, listeners));

    const pending = new Set<number>([...this.peaks.keys(), ...this.tracker.minutesBefore(minute)]);
    const finished: MinuteSample[] = [];
    for (const m of [...pending].filter((m) => m < minute).sort((a, b) => a - b)) {
      const peak = this.peaks.get(m) ?? 0;
      const distinct = this.tracker.takeMinuteDistinct(m);
      this.peaks.delete(m);
      // A minute already written (clock stepped backwards) is dropped rather than overwritten with a partial value.
      if (m <= this.lastFinishedMinute) continue;
      this.lastFinishedMinute = m;
      finished.push({ at: new Date(m), listeners: distinct, peak });
    }
    return { listeners, at: new Date(now), finished };
  }
}
