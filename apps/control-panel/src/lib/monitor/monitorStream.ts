import { HLS_PUBLIC_PATH, PublicStreamSchema, type PublicStreamDTO } from "@spectado/shared-types";
import { apiClient } from "../apiClient";

/**
 * Which engine the Stream Monitor uses, from `GET /public/stream` (the station's RUNNING outputs). Not from
 * `GET /settings/stream`: most Monitor users lack `settings.stream`, and the saved settings can differ from what runs.
 * `none`: no output runs (v0.7.0), there is nothing to listen to.
 */
export type MonitorStreamChoice = { kind: "hls"; url: string } | { kind: "icecast"; url: string } | { kind: "none" };

/** The Monitor's message while no output runs. */
export const MONITOR_NO_OUTPUT_MESSAGE = "No output is running: the station is not broadcasting.";

/**
 * Pure. HLS when it runs, else Icecast (its High mount: the operator hears the best the station sends), else `none`.
 * Unknown (the api has no answer, e.g. an api older than 0.6) means HLS, the only output there was before.
 */
export function pickMonitorStream(stream: PublicStreamDTO | null): MonitorStreamChoice {
  if (!stream) return { kind: "hls", url: HLS_PUBLIC_PATH };
  if (stream.preferred === "HLS" && stream.hls) return { kind: "hls", url: stream.hls.url };
  if (stream.preferred === "ICECAST" && stream.icecast) return { kind: "icecast", url: stream.icecast.high.url };
  return { kind: "none" };
}

export function sameMonitorStream(a: MonitorStreamChoice, b: MonitorStreamChoice): boolean {
  return a.kind === b.kind && (a.kind === "none" || (b.kind !== "none" && a.url === b.url));
}

let latest: MonitorStreamChoice | null = null;
let inFlight: Promise<MonitorStreamChoice> | null = null;

/** The last known choice, for starting synchronously inside a click; null before the first answer. */
export function cachedMonitorStream(): MonitorStreamChoice | null {
  return latest;
}

/**
 * Fetches the current choice (deduplicated). A failure keeps the last known choice, or HLS when there is none.
 * `fresh`: past the browser's HTTP cache (the answer carries a short max-age), for the re-read when the played stream
 * fails -- a cached answer would still name the output that was just switched off.
 */
export function loadMonitorStream(fresh = false): Promise<MonitorStreamChoice> {
  if (!inFlight) {
    inFlight = apiClient
      .get<unknown>("/public/stream", fresh ? { cache: "no-cache" } : {})
      .then((body) => pickMonitorStream(PublicStreamSchema.parse(body)))
      .catch(() => latest ?? pickMonitorStream(null))
      .then((choice) => {
        latest = choice;
        return choice;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}
