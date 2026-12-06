import type { MonitorTrack } from "@spectado/shared-types";
import { apiUrl } from "../apiClient";

export type MonitorMediaKind = MonitorTrack["mediaKind"];

const LIBRARY_SEGMENT: Record<MonitorMediaKind, string> = {
  SONG: "songs",
  JINGLE: "jingles",
  AD: "ads",
  VOICE_TRACK: "voice-tracks",
};

/**
 * API-relative audio route for a library item (the same cookie-authenticated, Range-capable routes the preview
 * buttons use). The ONE place the Realtime monitor derives media URLs: correct it here if the routes change.
 */
export function mediaAudioPath(kind: MonitorMediaKind, id: string): string {
  return `/library/${LIBRARY_SEGMENT[kind]}/${encodeURIComponent(id)}/audio`;
}

/** Absolute (API-base-resolved) audio URL for an `<audio src>`. */
export function mediaAudioUrl(kind: MonitorMediaKind, id: string): string {
  return apiUrl(mediaAudioPath(kind, id));
}
