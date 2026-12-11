import { minuteStart } from "./listenerCollector.js";
import { ListenerSampler, type MinuteSample } from "./listenerSampler.js";
import type { ListenerSource } from "./listenerSource.js";

/** Which outputs the encoder is running (heartbeat `outputs.*.running`). Only these contribute to the count. */
export interface RunningOutputs {
  hls: boolean;
  icecast: boolean;
}

/** A finished minute as written to ListenerSample: the total and its split. */
export interface SplitMinuteSample extends MinuteSample {
  /** HLS's share of `listeners` (0 when HLS was not running during the minute). */
  hlsListeners: number;
  /** Icecast's share of `listeners` (0 when Icecast was not running during the minute). */
  icecastListeners: number;
}

export interface CountingReading {
  /** hls + icecast. */
  listeners: number;
  hls: number;
  icecast: number;
  at: Date;
  /** Minutes that ended before this reading, to be persisted (oldest first). */
  finished: SplitMinuteSample[];
  /** Start (ms) of every finished minute in which HLS ran at any reading: the minutes whose row depends on the
   * HLS source. The state of the tick that reports a minute says nothing about the minute itself. */
  finishedWithHls: number[];
}

/**
 * The facade over the two listener sources (v0.7.0, ADR-0024 and the summed-count ADR): the live count and every
 * finished minute are the SUM of the outputs that were running. Both sources keep collecting all the time (the HLS
 * log tailer and the Icecast poll) and each has its own sampler, ticked together every 10 s; the heartbeat's running
 * flags only decide what is counted:
 * - An output that is not running reads 0, and its live set is cleared (`clearLive`), so nothing stale (HLS clients
 *   of the last 60 s, the last Icecast reading) is counted after it was turned off or when it is turned on again.
 * - A finished minute counts an output if it was running at ANY reading of that minute; an output that was off for
 *   the whole minute contributes 0 even if its source holds a value.
 *
 * Peak semantics of a summed minute: `peak` is the highest SUMMED live reading of the minute (the 10-second HLS
 * "active in the last 60 s" count plus the Icecast open connections, read at the same tick) -- the real simultaneous
 * peak, not the sum of the two outputs' own peaks (which may have happened at different moments). It is never below
 * the minute's Icecast value, because the Icecast minute value is the highest 5-second-offset poll while peaks are
 * read on the 10-second ticks, so a poll seen only by the next minute's first tick would otherwise exceed its own
 * peak. HLS keeps its documented quirk: the distinct-in-the-minute count may be above the peak. `listeners` is
 * `hlsListeners + icecastListeners`, each the output's own minute value (HLS: distinct clients over the minute;
 * Icecast: its highest reading). Someone on both outputs counts twice.
 * Pure (the caller supplies the running outputs and persists/publishes), so it is unit-tested directly.
 */
export class ListenerCounting {
  private readonly samplers: { hls: ListenerSampler; icecast: ListenerSampler };
  /** minute start (ms) -> outputs that ran at any reading of the minute so far. */
  private readonly minuteRan = new Map<number, RunningOutputs>();
  /** minute start (ms) -> highest summed live reading so far. */
  private readonly minuteSumPeak = new Map<number, number>();

  constructor(private readonly sources: { hls: ListenerSource; icecast: ListenerSource }) {
    this.samplers = { hls: new ListenerSampler(sources.hls), icecast: new ListenerSampler(sources.icecast) };
  }

  tick(now: number, running: RunningOutputs): CountingReading {
    if (!running.hls) this.sources.hls.clearLive();
    if (!running.icecast) this.sources.icecast.clearLive();
    const readings = { hls: this.samplers.hls.tick(now), icecast: this.samplers.icecast.tick(now) };
    const hls = running.hls ? readings.hls.listeners : 0;
    const icecast = running.icecast ? readings.icecast.listeners : 0;
    const sum = hls + icecast;

    const minute = minuteStart(now);
    const ran = this.minuteRan.get(minute);
    this.minuteRan.set(minute, { hls: (ran?.hls ?? false) || running.hls, icecast: (ran?.icecast ?? false) || running.icecast });
    this.minuteSumPeak.set(minute, Math.max(this.minuteSumPeak.get(minute) ?? 0, sum));

    const finishedMinutes = new Set<number>(
      [...readings.hls.finished, ...readings.icecast.finished].map((s) => s.at.getTime()),
    );
    const finished: SplitMinuteSample[] = [];
    const finishedWithHls: number[] = [];
    for (const m of [...finishedMinutes].sort((a, b) => a - b)) {
      // A minute with no reading of its own (the api was busy or the clock jumped) is judged by the current state.
      const ranThen = this.minuteRan.get(m) ?? running;
      const hlsSample = readings.hls.finished.find((s) => s.at.getTime() === m);
      const icecastSample = readings.icecast.finished.find((s) => s.at.getTime() === m);
      if (ranThen.hls) finishedWithHls.push(m);
      const hlsListeners = ranThen.hls ? (hlsSample?.listeners ?? 0) : 0;
      const icecastListeners = ranThen.icecast ? (icecastSample?.listeners ?? 0) : 0;
      // No summed reading for the minute: the sum of the running outputs' own peaks (an upper bound).
      const sumPeak =
        this.minuteSumPeak.get(m) ??
        (ranThen.hls ? (hlsSample?.peak ?? 0) : 0) + (ranThen.icecast ? (icecastSample?.peak ?? 0) : 0);
      finished.push({
        at: new Date(m),
        listeners: hlsListeners + icecastListeners,
        peak: Math.max(sumPeak, icecastListeners),
        hlsListeners,
        icecastListeners,
      });
    }
    for (const m of this.minuteRan.keys()) if (m < minute) this.minuteRan.delete(m);
    for (const m of this.minuteSumPeak.keys()) if (m < minute) this.minuteSumPeak.delete(m);

    return { listeners: sum, hls, icecast, at: readings.hls.at, finished, finishedWithHls };
  }
}
