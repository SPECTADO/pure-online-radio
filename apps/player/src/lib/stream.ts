import { HLS_PUBLIC_PATH, PublicStreamSchema, type IcecastQuality, type PublicStreamDTO } from "@spectado/shared-types";
import { apiClient } from "./apiClient";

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

/**
 * While the stream the listener plays keeps failing (hls.js fatal error or a missing playlist, Icecast error/ended):
 * the output may just have been switched off while the other one runs, so `GET /public/stream` is re-read right away
 * and then on this short backoff -- every 2 s for the first 10 s, every 5 s up to a minute, then every 10 s -- until
 * playback recovers or the engine is swapped. A healthy player keeps the normal poll.
 */
export function streamFailureRefetchDelay(failingForMs: number): number {
  if (failingForMs < 10_000) return 2_000;
  if (failingForMs < 60_000) return 5_000;
  return 10_000;
}

/** What the player says while the station sends nothing out. */
export const NOT_BROADCASTING_MESSAGE = "The station is not broadcasting right now.";

/** The api answered and no output runs (HLS and Icecast both off): nothing to play, and the listener is told so. */
export function isNotBroadcasting(stream: PublicStreamDTO | undefined): boolean {
  return stream !== undefined && pickStreamSource(stream, "high", false) === null;
}

/**
 * The delay to the next `GET /public/stream`: short while nothing is broadcast, so the player recovers by itself,
 * and shorter still while the stream being played fails (`failingForMs`: how long it has been failing; null = it
 * is not), see streamFailureRefetchDelay.
 */
export function streamRefetchInterval(stream: PublicStreamDTO | undefined, failingForMs: number | null = null): number {
  if (failingForMs !== null) return streamFailureRefetchDelay(failingForMs);
  return isNotBroadcasting(stream) ? STREAM_INFO_RETRY_MS : STREAM_INFO_REFETCH_MS;
}

/**
 * `GET /public/stream`, parsed. `fresh`: past the browser's HTTP cache (the answer carries a short max-age), for the
 * re-reads while the stream fails -- a cached answer would still name the output that was just switched off.
 */
export async function fetchPublicStream(fresh: boolean): Promise<PublicStreamDTO> {
  return PublicStreamSchema.parse(await apiClient.get<unknown>("/public/stream", fresh ? { cache: "no-cache" } : {}));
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
