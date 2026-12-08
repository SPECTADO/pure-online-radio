import { HLS_PUBLIC_PATH, PublicStreamSchema, type PublicStreamDTO } from "@spectado/shared-types";
import { apiClient } from "../apiClient";

/**
 * Which engine the Stream Monitor uses, from `GET /public/stream` (the station's ACTIVE output). Not from
 * `GET /settings/stream`: most Monitor users lack `settings.stream`, and the saved mode can differ from what runs.
 */
export type MonitorStreamChoice = { kind: "hls"; url: string } | { kind: "icecast"; url: string };

/**
 * Pure. Icecast plays the High mount (the operator hears the best the station sends). Unknown (the api has no
 * answer, e.g. an api older than 0.6) means HLS, the only output there was before.
 */
export function pickMonitorStream(stream: PublicStreamDTO | null): MonitorStreamChoice {
  if (stream?.mode === "ICECAST") return { kind: "icecast", url: stream.icecast.high.url };
  return { kind: "hls", url: stream?.mode === "HLS" ? stream.hls.url : HLS_PUBLIC_PATH };
}

export function sameMonitorStream(a: MonitorStreamChoice, b: MonitorStreamChoice): boolean {
  return a.kind === b.kind && a.url === b.url;
}

let latest: MonitorStreamChoice | null = null;
let inFlight: Promise<MonitorStreamChoice> | null = null;

/** The last known choice, for starting synchronously inside a click; null before the first answer. */
export function cachedMonitorStream(): MonitorStreamChoice | null {
  return latest;
}

/** Fetches the current choice (deduplicated). A failure keeps the last known choice, or HLS when there is none. */
export function loadMonitorStream(): Promise<MonitorStreamChoice> {
  if (!inFlight) {
    inFlight = apiClient
      .get<unknown>("/public/stream")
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
