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

/** How often the player re-reads `GET /public/stream` while an output runs, so a switch reaches it without a reload. */
export const STREAM_INFO_REFETCH_MS = 30_000;
/** The quieter-but-quicker retry while no output runs: sound should come back soon after the operator switches one on. */
export const STREAM_INFO_RETRY_MS = 10_000;

/** What the player says while the station sends nothing out. */
export const NOT_BROADCASTING_MESSAGE = "The station is not broadcasting right now.";

/** The api answered and no output runs (HLS and Icecast both off): nothing to play, and the listener is told so. */
export function isNotBroadcasting(stream: PublicStreamDTO | undefined): boolean {
  return stream !== undefined && pickStreamSource(stream, "high", false) === null;
}

/** The delay to the next `GET /public/stream`: short while nothing is broadcast, so the player recovers by itself. */
export function streamRefetchInterval(stream: PublicStreamDTO | undefined): number {
  return isNotBroadcasting(stream) ? STREAM_INFO_RETRY_MS : STREAM_INFO_REFETCH_MS;
}

/**
 * The source to play for the api's answer and the listener's quality: the preferred output (HLS when it runs, else
 * Icecast). `undefined` stream = not known yet (first load still running), and no output running: null, so nothing
 * is attached.
 */
export function pickStreamSource(
  stream: PublicStreamDTO | undefined,
  quality: IcecastQuality,
  failed: boolean,
): StreamSource | null {
  if (!stream) return failed ? HLS_FALLBACK_SOURCE : null;
  if (stream.preferred === "HLS" && stream.hls) return { engine: "hls", url: stream.hls.url };
  if (stream.preferred === "ICECAST" && stream.icecast) {
    const variant = stream.icecast[quality];
    return { engine: "icecast", url: variant.url, contentType: variant.contentType, codec: variant.codec };
  }
  return null;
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
