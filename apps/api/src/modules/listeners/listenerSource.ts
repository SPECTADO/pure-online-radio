/**
 * What the listener sampler reads (v0.6.0, README "Listener counting"). Two implementations, one per output mode:
 * - HLS: `ListenerTracker` (listenerCollector.ts), fed by Caddy's playlist log (ADR-0020). `activeCount` = distinct
 *   clients that fetched a playlist in the last 60 s; a minute's value = distinct clients seen during it.
 * - Icecast: `IcecastListenerSource` (icecastListenerSource.ts), fed by the 10-second `/admin/stats` poll
 *   (ADR-0023). `activeCount` = open connections on `/low` + `/high`; a minute's value = its highest reading.
 * `ListenerCounting` (listenerCounting.ts) picks between them by the active output mode.
 */
export interface ListenerSource {
  /** The live count at `now`. */
  activeCount(now: number): number;
  /** Minute starts (ms) before `minute` the source still holds a value for, so the sampler can close them. */
  minutesBefore(minute: number): number[];
  /** The value of a finished minute; forgets it (0 when the source holds nothing for it). */
  takeMinuteDistinct(minute: number): number;
}
