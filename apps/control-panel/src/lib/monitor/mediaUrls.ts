import type { MonitorTrack } from "@spectado/shared-types";
import { apiUrl } from "../apiClient";

export type MonitorMediaKind = MonitorTrack["mediaKind"];

const LIBRARY_SEGMENT: Record<Exclude<MonitorMediaKind, "PODCAST">, string> = {
  SONG: "songs",
  JINGLE: "jingles",
  AD: "ads",
  VOICE_TRACK: "voice-tracks",
};

/**
 * API-relative audio route for an item (the same cookie-authenticated, Range-capable routes the preview
 * buttons use). The ONE place the Realtime monitor derives media URLs: correct it here if the routes change.
 * PODCAST episodes are not in the library: they play through the API's authenticated proxy of the publisher's
 * enclosure URL (a cross-origin publisher URL without CORS would be silent in the monitor's Web Audio graph).
 */
export function mediaAudioPath(kind: MonitorMediaKind, id: string): string {
  if (kind === "PODCAST") return `/podcasts/episodes/${encodeURIComponent(id)}/audio`;
  return `/library/${LIBRARY_SEGMENT[kind]}/${encodeURIComponent(id)}/audio`;
}

/** Absolute (API-base-resolved) audio URL for an `<audio src>`. */
export function mediaAudioUrl(kind: MonitorMediaKind, id: string): string {
  return apiUrl(mediaAudioPath(kind, id));
}
