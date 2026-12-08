import type { StreamOutputMode } from "@spectado/shared-types";
import { minuteStart } from "./listenerCollector.js";
import { ListenerSampler, type MinuteSample } from "./listenerSampler.js";
import type { ListenerSource } from "./listenerSource.js";

/** A finished minute tagged with the source it was counted from (ListenerSample.source). */
export interface SourcedMinuteSample extends MinuteSample {
  source: StreamOutputMode;
}

export interface CountingReading {
  listeners: number;
  at: Date;
  source: StreamOutputMode;
  /** Minutes that ended before this reading, to be persisted (oldest first). */
  finished: SourcedMinuteSample[];
}

/**
 * The facade over the two listener sources (v0.6.0, README "Listener counting"): the active output mode picks
 * which one is reported. Both sources keep running in both modes (the HLS log tailer and the Icecast poll), and
 * each has its own sampler, ticked together every 10 s -- so a minute's `listeners` and `peak` always come from ONE
 * source and are never a mix of two definitions.
 *
 * A finished minute is taken from the source that was active at the minute's last reading. A switch in the middle
 * of a minute therefore yields that source's own complete value for the minute (HLS: distinct clients over the
 * whole minute; Icecast: its highest reading in the minute), not a sum or a mix, and the row says which it was.
 * An Icecast row's `peak` is never below its `listeners` (see `tick`).
 * Pure (the caller supplies the mode and persists/publishes), so the switch is unit-tested directly.
 */
export class ListenerCounting {
  private readonly samplers: Record<StreamOutputMode, ListenerSampler>;
  /** minute start (ms) -> mode at the minute's latest reading so far. */
  private readonly minuteMode = new Map<number, StreamOutputMode>();

  constructor(sources: Record<StreamOutputMode, ListenerSource>) {
    this.samplers = { HLS: new ListenerSampler(sources.HLS), ICECAST: new ListenerSampler(sources.ICECAST) };
  }

  tick(now: number, mode: StreamOutputMode): CountingReading {
    const readings = { HLS: this.samplers.HLS.tick(now), ICECAST: this.samplers.ICECAST.tick(now) };
    const minute = minuteStart(now);
    this.minuteMode.set(minute, mode);

    const finishedMinutes = new Set<number>(
      [...readings.HLS.finished, ...readings.ICECAST.finished].map((s) => s.at.getTime()),
    );
    const finished: SourcedMinuteSample[] = [];
    for (const m of [...finishedMinutes].sort((a, b) => a - b)) {
      // A minute with no reading of its own (the api was busy or the clock jumped) goes to the current mode.
      const source = this.minuteMode.get(m) ?? mode;
      const sample = readings[source].finished.find((s) => s.at.getTime() === m);
      if (!sample) continue;
      // Icecast: the minute value IS the highest reading (of the polls at :05/:15/...), while `peak` is collected
      // on the :00/:10/... ticks, which see each poll 5 s later -- the :55 poll only at the next minute's :00. So a
      // listener who connects late in a minute would give a row with listeners above its own peak; the peak is
      // raised to the minute value. (HLS is left alone: distinct-in-the-minute and active-in-60-s differ by design.)
      const peak = source === "ICECAST" ? Math.max(sample.peak, sample.listeners) : sample.peak;
      finished.push({ ...sample, peak, source });
    }
    for (const m of this.minuteMode.keys()) if (m < minute) this.minuteMode.delete(m);

    return { listeners: readings[mode].listeners, at: readings[mode].at, source: mode, finished };
  }
}
