import { z } from "zod";
import {
  ICECAST_CONTENT_TYPES,
  ICECAST_PUBLIC_PATHS,
  StreamCodecSchema,
  StreamOutputSchema,
  type IcecastPipelineSettings,
  type IcecastQuality,
  type StreamOutput,
} from "./stream-settings.js";

/** The HLS output's public entry point (a multivariant playlist; the player's hls.js picks low/high itself). */
export const HLS_PUBLIC_PATH = "/master.m3u8";

/** How long `GET /public/stream` may be cached: short, so an output switched on or off reaches players within their ~30 s poll. */
export const PUBLIC_STREAM_MAX_AGE_SEC = 10;

/** One Icecast mount as listeners reach it. */
export const PublicIcecastVariantSchema = z.object({
  /** Same-origin path the web player uses (Caddy proxies exactly these to Icecast). */
  url: z.string(),
  /** The same address on the station's public URL (PUBLIC_BASE_URL), for apps and directories. */
  absoluteUrl: z.string(),
  codec: StreamCodecSchema,
  contentType: z.string(),
  bitrateKbps: z.number().int().positive(),
});
export type PublicIcecastVariantDTO = z.infer<typeof PublicIcecastVariantSchema>;

/** The HLS output as listeners reach it. */
export const PublicHlsSchema = z.object({ url: z.string(), absoluteUrl: z.string() });
export type PublicHlsDTO = z.infer<typeof PublicHlsSchema>;

/** The Icecast output as listeners reach it: its two mounts. */
export const PublicIcecastSchema = z.object({ low: PublicIcecastVariantSchema, high: PublicIcecastVariantSchema });
export type PublicIcecastDTO = z.infer<typeof PublicIcecastSchema>;

/**
 * `GET /public/stream` (v0.7.0): what listeners can open right now -- every RUNNING output (what the encoder runs,
 * not the saved settings), and `preferred`: `HLS` when it runs, else `ICECAST`, else `null` (no output: the station
 * is not broadcasting). Read by the public player (to pick its engine) and by the panel's Stream Monitor.
 * A 0.6 answer (`{ mode, hls }` or `{ mode, icecast }`) is upgraded to the same shape with `preferred` = its mode.
 */
export const PublicStreamSchema = z.preprocess(
  (value) => {
    if (typeof value !== "object" || value === null || "preferred" in value || !("mode" in value)) return value;
    const { mode, ...rest } = value as Record<string, unknown>;
    return { ...rest, preferred: mode };
  },
  z.object({
    hls: PublicHlsSchema.optional(),
    icecast: PublicIcecastSchema.optional(),
    preferred: StreamOutputSchema.nullable(),
  }),
);
export type PublicStreamDTO = z.infer<typeof PublicStreamSchema>;

/** The output a listener should open when several run: HLS first, then Icecast, else none. */
export function preferredOutput(running: { hls: boolean; icecast: boolean }): StreamOutput | null {
  if (running.hls) return "HLS";
  if (running.icecast) return "ICECAST";
  return null;
}

/** `value` without its trailing slashes. A loop, not `/\/+$/`: that regex is quadratic on a long run of slashes. */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* "/" */) end--;
  return value.slice(0, end);
}

/** `base` + `path`, tolerating a trailing slash on the base (PUBLIC_BASE_URL is operator-typed). */
export function toAbsoluteUrl(base: string, path: string): string {
  return `${trimTrailingSlashes(base)}${path}`;
}

/**
 * An Icecast mount URL with a cache-busting query, so every (re)connect of a plain <audio> opens a fresh request at
 * the live edge instead of a browser- or proxy-cached response. Icecast ignores the query when it picks the mount.
 * Used by the public player and the panel's Stream Monitor.
 */
export function liveEdgeUrl(url: string, now: number = Date.now()): string {
  return `${url}${url.includes("?") ? "&" : "?"}t=${now}`;
}

/**
 * The listener addresses of the given outputs (`hls`: whether it is included; `icecast`: its codec and bitrates, or
 * null when not included). Pure, shared by the api (`GET /public/stream`, from the RUNNING outputs) and the panel's
 * Stream Settings "Listener URLs" card (from the ENABLED outputs), so the two can never disagree.
 */
export function buildPublicStream(
  outputs: { hls: boolean; icecast: IcecastPipelineSettings | null },
  publicBaseUrl: string,
): PublicStreamDTO {
  const stream: PublicStreamDTO = {
    preferred: preferredOutput({ hls: outputs.hls, icecast: outputs.icecast !== null }),
  };
  if (outputs.hls) {
    stream.hls = { url: HLS_PUBLIC_PATH, absoluteUrl: toAbsoluteUrl(publicBaseUrl, HLS_PUBLIC_PATH) };
  }
  const icecast = outputs.icecast;
  if (icecast) {
    const variant = (quality: IcecastQuality, bitrateKbps: number): PublicIcecastVariantDTO => ({
      url: ICECAST_PUBLIC_PATHS[quality],
      absoluteUrl: toAbsoluteUrl(publicBaseUrl, ICECAST_PUBLIC_PATHS[quality]),
      codec: icecast.codec,
      contentType: ICECAST_CONTENT_TYPES[icecast.codec],
      bitrateKbps,
    });
    stream.icecast = { low: variant("low", icecast.lowBitrateKbps), high: variant("high", icecast.highBitrateKbps) };
  }
  return stream;
}
