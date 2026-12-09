import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Request, Response } from "express";
import { logger } from "../logger.js";
import { safeAudioContentType, safeImageContentType, setUntrustedMediaHeaders } from "./safeMedia.js";
import { getObjectStream } from "./storage.js";

/** Streams an S3 object body into the response. Never `body.pipe(res)`: pipe() attaches no
 * error listener to the source (an S3 reset mid-stream is then an uncaught exception that
 * kills the whole api) and doesn't destroy it when the client aborts (every abandoned <audio>
 * Range request would keep a socket from the SDK's pool). pipeline() handles both. Headers are
 * already sent by the time this can fail, so errors are logged, never rethrown to Express. */
export async function pipeObjectToResponse(body: Readable, res: Response): Promise<void> {
  // Which side failed first. When the client goes away, pipeline() destroys the S3 body, and the SDK's
  // IncomingMessage then rejects with its own "aborted" (ECONNRESET) -- not ERR_STREAM_PREMATURE_CLOSE -- so the
  // error code alone can't tell a dropped Range request from a storage failure; the order of events can.
  let bodyFailed = false;
  let clientGone = false;
  body.once("error", () => {
    bodyFailed = true;
  });
  res.once("close", () => {
    if (!bodyFailed && !res.writableFinished) clientGone = true;
  });
  try {
    await pipeline(body, res);
  } catch (err) {
    // Client went away mid-stream (seek, closed tab, a monitor deck unloading) -- routine, not worth a log line.
    if (clientGone || (err as NodeJS.ErrnoException).code === "ERR_STREAM_PREMATURE_CLOSE") return;
    logger.warn({ err }, "failed streaming object to response");
  }
}

/** Shared by songs/jingles/ads/voice-tracks `/:id/audio` preview routes -- passes the
 * incoming Range header straight through to the S3 API and mirrors its response
 * headers/status back, so the browser's <audio> element can seek.
 *
 * `downloadFilename`, when set, adds `Content-Disposition: attachment` so the browser
 * shows a save dialog with a human-readable name instead of streaming inline for
 * playback -- used by the library's per-row "Download" links. */
export async function streamAudioResponse(
  req: Request,
  res: Response,
  fileKey: string,
  fallbackMimeType: string,
  downloadFilename?: string,
): Promise<void> {
  const range = req.headers.range;
  const { body, contentType, contentLength, contentRange, statusCode } = await getObjectStream(fileKey, range);

  res.status(statusCode);
  // Never the stored type as it is: it was the uploader's claim (lib/safeMedia.ts).
  res.setHeader("Content-Type", safeAudioContentType(contentType, fallbackMimeType));
  setUntrustedMediaHeaders(res);
  res.setHeader("Accept-Ranges", "bytes");
  if (contentLength !== undefined) res.setHeader("Content-Length", String(contentLength));
  if (contentRange) res.setHeader("Content-Range", contentRange);
  res.setHeader("Cache-Control", "private, max-age=300");
  if (downloadFilename) {
    // filename* (RFC 5987) carries the real UTF-8 name; the plain ASCII fallback keeps
    // older clients from mangling the response entirely.
    const asciiFallback = downloadFilename.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadFilename)}`,
    );
  }
  await pipeObjectToResponse(body, res);
}

/**
 * Shared by every route that serves a stored image (cover art, station logo, podcast image). The stored
 * Content-Type is only used when it is one of the raster types in lib/safeMedia.ts; anything else (an object
 * stored before uploads were checked, e.g. text/html or image/svg+xml from a crafted tag) goes out as
 * application/octet-stream, which a browser neither renders nor runs.
 */
export async function streamImageResponse(res: Response, key: string, cacheControl: string): Promise<void> {
  const { body, contentType } = await getObjectStream(key);
  res.setHeader("Content-Type", safeImageContentType(contentType));
  setUntrustedMediaHeaders(res);
  res.setHeader("Cache-Control", cacheControl);
  await pipeObjectToResponse(body, res);
}
