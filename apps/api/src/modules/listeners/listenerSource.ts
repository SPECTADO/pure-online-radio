/**
 * What the listener sampler reads (v0.6.0, README "Listener counting"). Two implementations, one per output:
 * - HLS: `ListenerTracker` (listenerCollector.ts), fed by Caddy's playlist log (ADR-0020). `activeCount` = distinct
 *   clients that fetched a playlist in the last 60 s; a minute's value = distinct clients seen during it.
 * - Icecast: `IcecastListenerSource` (icecastListenerSource.ts), fed by the 10-second `/admin/stats` poll
 *   (ADR-0023). `activeCount` = open connections on `/low` + `/high`; a minute's value = its highest reading.
 * `ListenerCounting` (listenerCounting.ts) sums them over the outputs the encoder is running.
 */
export interface ListenerSource {
  /** The live count at `now`. */
  activeCount(now: number): number;
  /** Forgets the live readings (not the minute values): called every tick while the output is off, so a count left
   * from before it was turned off is never reported when it comes back. */
  clearLive(): void;
  /** Minute starts (ms) before `minute` the source still holds a value for, so the sampler can close them. */
  minutesBefore(minute: number): number[];
  /** The value of a finished minute; forgets it (0 when the source holds nothing for it). */
  takeMinuteDistinct(minute: number): number;
}
