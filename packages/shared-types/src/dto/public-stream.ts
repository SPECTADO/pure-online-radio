import { z } from "zod";
import {
  ICECAST_CONTENT_TYPES,
  ICECAST_PUBLIC_PATHS,
  StreamCodecSchema,
  type IcecastQuality,
  type StreamCodec,
  type StreamOutputMode,
} from "./stream-settings.js";

/** The HLS output's public entry point (a multivariant playlist; the player's hls.js picks low/high itself). */
export const HLS_PUBLIC_PATH = "/master.m3u8";

/** How long `GET /public/stream` may be cached: short, so a mode switch reaches players within their ~30 s poll. */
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

/**
 * `GET /public/stream` (v0.6.0): what listeners should open right now -- the ACTIVE output (what the encoder runs),
 * not the saved setting. Read by the public player (to pick its engine) and by the panel's Stream Monitor.
 */
export const PublicStreamSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("HLS"),
    hls: z.object({ url: z.string(), absoluteUrl: z.string() }),
  }),
  z.object({
    mode: z.literal("ICECAST"),
    icecast: z.object({ low: PublicIcecastVariantSchema, high: PublicIcecastVariantSchema }),
  }),
]);
export type PublicStreamDTO = z.infer<typeof PublicStreamSchema>;

/** `base` + `path`, tolerating a trailing slash on the base (PUBLIC_BASE_URL is operator-typed). */
export function toAbsoluteUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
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
 * The listener addresses of an output mode. Pure, shared by the api (`GET /public/stream`, from the active mode) and
 * the panel's Stream Settings "Listener URLs" card (from the saved mode), so the two can never disagree.
 */
export function buildPublicStream(
  mode: StreamOutputMode,
  settings: { codec: StreamCodec; lowBitrateKbps: number; highBitrateKbps: number },
  publicBaseUrl: string,
): PublicStreamDTO {
  if (mode === "HLS") {
    return { mode, hls: { url: HLS_PUBLIC_PATH, absoluteUrl: toAbsoluteUrl(publicBaseUrl, HLS_PUBLIC_PATH) } };
  }
  const variant = (quality: IcecastQuality, bitrateKbps: number): PublicIcecastVariantDTO => ({
    url: ICECAST_PUBLIC_PATHS[quality],
    absoluteUrl: toAbsoluteUrl(publicBaseUrl, ICECAST_PUBLIC_PATHS[quality]),
    codec: settings.codec,
    contentType: ICECAST_CONTENT_TYPES[settings.codec],
    bitrateKbps,
  });
  return {
    mode,
    icecast: { low: variant("low", settings.lowBitrateKbps), high: variant("high", settings.highBitrateKbps) },
  };
}
