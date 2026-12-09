import { createHmac, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Request, Response } from "express";
import { config } from "../../config/env.js";
import { logger } from "../../logger.js";
import { safeFetch } from "../../lib/safeFetch.js";
import { safeAudioContentType, setUntrustedMediaHeaders } from "../../lib/safeMedia.js";
import { pipeObjectToResponse } from "../../lib/streamAudioResponse.js";
import { AUDIO_PROXY_CONNECT_TIMEOUT_MS } from "./constants.js";

/**
 * The one way episode audio is fetched from a publisher (ADR-0010): a streaming proxy through safeFetch,
 * so every hop -- including each redirect -- passes the private-network guard (PODCAST_ALLOW_PRIVATE_NETWORKS).
 * Used by the control panel's preview/Realtime monitor (authenticated, podcasts.routes.ts) and by the
 * encoder for on-air playback (signed URL, internal.routes.ts). The encoder therefore never opens a
 * feed-supplied URL itself: it sits on the internal `data` network, and ffmpeg follows redirects and
 * playlist (HLS) segment URLs on its own, so a feed enclosure like http://nats:8222/... or a public URL
 * that 302s to one would otherwise be fetched from inside the trust boundary.
 */

export interface ProxiedEpisode {
  id: string;
  enclosureUrl: string;
  mimeType: string;
}

/** Playlist responses are refused for on-air playback: ffmpeg's HLS demuxer would fetch every segment URL
 * in them directly, around this proxy. (The encoder also restricts its demuxers -- defense in depth.) */
const PLAYLIST_CONTENT_TYPE = /mpegurl|scpls/i;

/**
 * Pipes the episode's enclosure to `res`, forwarding the client's Range header.
 *  - "preview": always advertises byte ranges (the browser's <audio> seeks), cacheable for 5 min.
 *  - "encoder": mirrors the publisher's range support exactly, so ffmpeg's reconnect logic knows whether a
 *    resume at an offset is possible; refuses a live stream (icy-* headers -- an Icecast/SHOUTcast mount
 *    published as an "episode" would never reach EOF) and playlist responses.
 */
export async function proxyEpisodeAudio(
  episode: ProxiedEpisode,
  req: Request,
  res: Response,
  mode: "preview" | "encoder",
): Promise<void> {
  const abort = new AbortController();
  res.once("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  let upstream: globalThis.Response;
  try {
    const headers: Record<string, string> = { Accept: "audio/*, */*;q=0.5" };
    if (typeof req.headers.range === "string") headers.Range = req.headers.range;
    ({ response: upstream } = await safeFetch(episode.enclosureUrl, {
      headers,
      timeoutMs: AUDIO_PROXY_CONNECT_TIMEOUT_MS,
      signal: abort.signal,
    }));
  } catch (err) {
    if (abort.signal.aborted) return; // the client went away first
    logger.warn({ err, episodeId: episode.id, mode }, "podcast audio proxy could not reach the publisher");
    res.status(502).json({ error: "could not reach the podcast publisher" });
    return;
  }

  if (upstream.status !== 200 && upstream.status !== 206 && upstream.status !== 416) {
    await upstream.body?.cancel().catch(() => undefined);
    logger.warn({ episodeId: episode.id, status: upstream.status, mode }, "podcast publisher returned an error status");
    res.status(502).json({ error: `podcast publisher returned HTTP ${upstream.status}` });
    return;
  }

  const contentType = upstream.headers.get("content-type");
  if (mode === "encoder") {
    const isLiveStream = [...upstream.headers.keys()].some((name) => name.toLowerCase().startsWith("icy-"));
    const isPlaylist = contentType !== null && PLAYLIST_CONTENT_TYPE.test(contentType);
    if (isLiveStream || isPlaylist) {
      await upstream.body?.cancel().catch(() => undefined);
      logger.warn(
        { episodeId: episode.id, contentType, isLiveStream },
        "podcast enclosure is a live stream or a playlist, not an episode file -- refusing it",
      );
      res.status(502).json({ error: "podcast enclosure is a live stream or playlist, not an episode file" });
      return;
    }
  }

  res.status(upstream.status);
  // Never the publisher's Content-Type as it is: the preview is served from the station's origin, so text/html or
  // a script type there would be stored XSS against whoever opens the link (lib/safeMedia.ts). ffmpeg probes the
  // bytes and does not need the header.
  res.setHeader("Content-Type", safeAudioContentType(contentType, episode.mimeType));
  setUntrustedMediaHeaders(res);
  if (mode === "preview") {
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=300");
  } else {
    const acceptRanges = upstream.headers.get("accept-ranges");
    if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
    res.setHeader("Cache-Control", "no-store");
  }
  for (const header of ["content-length", "content-range"]) {
    const value = upstream.headers.get(header);
    if (value) res.setHeader(header, value);
  }
  if (!upstream.body) {
    res.end();
    return;
  }
  await pipeObjectToResponse(Readable.fromWeb(upstream.body as NodeReadableStream<Uint8Array>), res);
}

function streamSignature(episodeId: string, expiresAtSeconds: number): string {
  return createHmac("sha256", config.encoderCallbackToken)
    .update(`podcast-stream:${episodeId}:${expiresAtSeconds}`)
    .digest("base64url");
}

/** The URL the encoder streams an episode from: this api's stream proxy, signed (HMAC with
 * ENCODER_CALLBACK_TOKEN) so it works as a plain ffmpeg input without an Authorization header. */
export function signedEpisodeStreamUrl(episodeId: string, expiresAt: Date): string {
  const exp = Math.floor(expiresAt.getTime() / 1000);
  const url = new URL(`${config.internalApiUrl}/internal/podcast-episodes/${encodeURIComponent(episodeId)}/stream`);
  url.searchParams.set("exp", String(exp));
  url.searchParams.set("sig", streamSignature(episodeId, exp));
  return url.href;
}

/** True when `exp`/`sig` are a valid, unexpired signature for `episodeId`. */
export function verifyEpisodeStreamSignature(episodeId: string, exp: unknown, sig: unknown, now = new Date()): boolean {
  if (typeof exp !== "string" || typeof sig !== "string" || !/^\d{1,12}$/.test(exp)) return false;
  const expiresAtSeconds = Number(exp);
  if (expiresAtSeconds * 1000 < now.getTime()) return false;
  const expected = Buffer.from(streamSignature(episodeId, expiresAtSeconds));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
