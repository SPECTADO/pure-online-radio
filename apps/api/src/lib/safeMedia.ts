import type { Response } from "express";

/**
 * Stored media is served from the station's own origin (through Caddy's /api), so a response whose Content-Type
 * a browser renders as a document (text/html, image/svg+xml) or runs as a script is stored XSS against every
 * logged-in manager. The type of an uploaded or fetched file comes from outside: the client's multipart header,
 * the picture frame inside an audio file's tags, a podcast publisher's response. So it is never trusted:
 *  - an image is stored only when its BYTES are one of the raster formats below (sniffImageType), and under the
 *    type that was detected, not the one that was claimed;
 *  - every route that serves stored or proxied media sets the type through safeImageContentType /
 *    safeAudioContentType and calls setUntrustedMediaHeaders, so even an object stored before this check existed
 *    cannot be rendered as a page or loaded as a script.
 */

/** Raster formats only. Never image/svg+xml: an SVG opened as a document runs its scripts. */
export const SAFE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type SafeImageType = (typeof SAFE_IMAGE_TYPES)[number];

export const UNSUPPORTED_IMAGE_ERROR = "the image must be a JPEG, PNG, WebP or GIF file";

const FALLBACK_TYPE = "application/octet-stream";

/** The image format of `data` by its magic bytes, or null when it is none of SAFE_IMAGE_TYPES. */
export function sniffImageType(data: Uint8Array): SafeImageType | null {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (b.length >= 6) {
    const head = b.subarray(0, 6).toString("latin1");
    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") {
    return "image/webp";
  }
  return null;
}

function baseType(contentType: string | null | undefined): string {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase();
}

/** `contentType` when it is one of SAFE_IMAGE_TYPES, else application/octet-stream (which no browser renders). */
export function safeImageContentType(contentType: string | null | undefined): string {
  const type = baseType(contentType);
  return (SAFE_IMAGE_TYPES as readonly string[]).includes(type) ? type : FALLBACK_TYPE;
}

/** audio/*, video/* (m4a/webm episodes are often labelled so) and application/ogg: types a browser plays in a
 * media element and never renders as a page or runs. */
const MEDIA_TYPE = /^(?:(?:audio|video)\/[a-z0-9][a-z0-9.+-]*|application\/ogg)$/;

/** The first candidate that is a plain media type, else application/octet-stream. */
export function safeAudioContentType(...candidates: Array<string | null | undefined>): string {
  for (const candidate of candidates) {
    const type = baseType(candidate);
    if (MEDIA_TYPE.test(type)) return type;
  }
  return FALLBACK_TYPE;
}

/**
 * Headers for every response that carries stored or proxied media. `sandbox` with no allowances means that even
 * if a browser did open the response as a document, it gets an opaque origin (no cookies, no same-origin fetch)
 * and no script. This replaces helmet's page-oriented Content-Security-Policy for this response.
 */
export function setUntrustedMediaHeaders(res: Response): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
}
