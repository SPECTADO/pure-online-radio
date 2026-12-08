import { HLS_PUBLIC_PATH, type IcecastQuality, type PublicStreamDTO } from "@spectado/shared-types";

/** localStorage key of the listener's Icecast quality (Low/High toggle). */
export const QUALITY_STORAGE_KEY = "spectado-player-quality";

/** The quality a listener starts on (brief v0.6.0 §6: High, unless they chose Low before). */
export const DEFAULT_QUALITY: IcecastQuality = "high";

export function parseStoredQuality(raw: string | null): IcecastQuality {
  return raw === "low" || raw === "high" ? raw : DEFAULT_QUALITY;
}

/** What the <audio> element plays: an HLS playlist (hls.js / native) or a plain Icecast mount. */
export type StreamSource =
  | { engine: "hls"; url: string }
  | { engine: "icecast"; url: string; contentType: string; codec: string };

/**
 * Used when `GET /public/stream` fails outright (an api older than 0.6 has no such route): HLS was the only output
 * before Icecast existed, so the player keeps working exactly as it did.
 */
export const HLS_FALLBACK_SOURCE: StreamSource = { engine: "hls", url: HLS_PUBLIC_PATH };

/**
 * The source to play for the api's answer and the listener's quality. `undefined` stream = not known yet (first
 * load still running): null, so nothing is attached until it is.
 */
export function pickStreamSource(
  stream: PublicStreamDTO | undefined,
  quality: IcecastQuality,
  failed: boolean,
): StreamSource | null {
  if (!stream) return failed ? HLS_FALLBACK_SOURCE : null;
  if (stream.mode === "HLS") return { engine: "hls", url: stream.hls.url };
  const variant = stream.icecast[quality];
  return { engine: "icecast", url: variant.url, contentType: variant.contentType, codec: variant.codec };
}

/**
 * Icecast engine: whether a `pause` event came from the stream failing rather than from the listener (or the OS, a
 * headset, the lock screen). A browser pauses the element on its own when a live stream breaks: with `error` set
 * (Chrome, when the proxied response is cut) or with `ended` true (a clean end of the response). The engine
 * reconnects in both cases, so the UI must keep showing "playing". Only while a connection is wanted: once the
 * listener paused (not playing) or nothing is attached, every pause is taken at face value.
 */
export function isStreamFailurePause(state: {
  connected: boolean;
  playing: boolean;
  ended: boolean;
  failed: boolean;
}): boolean {
  return state.connected && state.playing && (state.ended || state.failed);
}
