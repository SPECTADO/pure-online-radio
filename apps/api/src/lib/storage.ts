import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "../config/env.js";

/**
 * Garage (the bundled object store) is S3-API-compatible, so the plain AWS SDK v3
 * S3 client works unmodified against it. Two settings matter: `forcePathStyle`
 * (virtual-hosted-style bucket URLs don't resolve for a self-hosted,
 * non-DNS-wildcarded endpoint) and `region`, which must match garage.toml's
 * `s3_region` ("garage") -- Garage rejects requests signed for another region.
 */
const s3 = new S3Client({
  endpoint: config.s3.endpoint,
  region: config.s3.region,
  forcePathStyle: config.s3.forcePathStyle,
  credentials: {
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
  },
});

const COVER_ART_URL_TTL_SECONDS = 3600;

export async function uploadObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: config.s3.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

export async function deleteObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: config.s3.bucket, Key: key }));
}

/** Used by the system status page -- HeadBucket works against any S3-compatible
 * endpoint (unlike a vendor-specific health URL), so this keeps working if
 * `S3_ENDPOINT` is later pointed at a real AWS/other provider. */
export async function isStorageHealthy(): Promise<boolean> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: config.s3.bucket }));
    return true;
  } catch {
    return false;
  }
}

export interface StorageKindStats {
  objectCount: number;
  totalBytes: number;
}

export interface StorageStats {
  totalBytes: number;
  totalObjectCount: number;
  songs: StorageKindStats;
  jingles: StorageKindStats;
  ads: StorageKindStats;
  voiceTracks: StorageKindStats;
}

function emptyKindStats(): StorageKindStats {
  return { objectCount: 0, totalBytes: 0 };
}

/**
 * Used by the system status page. A single paginated listing of the whole
 * bucket, bucketed by the `{kind}/{id}/...` key prefix convention (see
 * songAudioKey/jingleAudioKey/adAudioKey below) -- real object counts/bytes
 * as the object store actually has them (so this also counts cover art and any
 * orphaned objects), not a derived sum of the DB's fileSizeBytes columns.
 */
export async function getStorageStats(): Promise<StorageStats> {
  const byKind: Record<"songs" | "jingles" | "ads" | "voiceTracks", StorageKindStats> = {
    songs: emptyKindStats(),
    jingles: emptyKindStats(),
    ads: emptyKindStats(),
    voiceTracks: emptyKindStats(),
  };
  let totalBytes = 0;
  let totalObjectCount = 0;
  let continuationToken: string | undefined;

  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: config.s3.bucket, ContinuationToken: continuationToken }),
    );

    for (const object of page.Contents ?? []) {
      const size = object.Size ?? 0;
      totalBytes += size;
      totalObjectCount += 1;

      const kind = object.Key?.startsWith("songs/")
        ? "songs"
        : object.Key?.startsWith("jingles/")
          ? "jingles"
          : object.Key?.startsWith("ads/")
            ? "ads"
            : object.Key?.startsWith("voiceTracks/")
              ? "voiceTracks"
              : null;
      if (kind) {
        byKind[kind].objectCount += 1;
        byKind[kind].totalBytes += size;
      }
    }

    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  return { totalBytes, totalObjectCount, ...byKind };
}

/**
 * Garage is never exposed through the webserver (the dev override only binds it to
 * 127.0.0.1:9000 for host tools) -- and a presigned URL names the internal
 * `garage:3900` host it was signed for, so it is only ever fetchable from inside
 * the compose network, never from a manager's browser.
 * This is fine for server-to-server consumers (e.g. the encoder's
 * `/internal/playback/next` audio URL, resolved and used entirely inside the
 * Docker network) but NOT for anything rendered in the control panel --
 * browser-facing assets (cover art) must instead be streamed through an
 * authenticated API route with getObjectStream() below.
 */
export async function getPresignedGetUrl(
  key: string,
  ttlSeconds = COVER_ART_URL_TTL_SECONDS,
): Promise<string> {
  const command = new GetObjectCommand({ Bucket: config.s3.bucket, Key: key });
  return getSignedUrl(s3, command, { expiresIn: ttlSeconds });
}

export interface ObjectStream {
  body: Readable;
  contentType: string;
  contentLength?: number;
  contentRange?: string;
  /** 206 when `range` was honored, 200 for a full-object response. */
  statusCode: number;
}

/**
 * `range` is passed straight through to the S3 API's own Range support (S3 API) --
 * used for audio preview playback, where the browser's `<audio>` element
 * issues Range requests on its own (seeking, and some browsers probe the
 * end of the file to read duration metadata even before playback starts).
 * Without this, larger files either fail to seek or don't play at all in
 * some browsers.
 */
export async function getObjectStream(key: string, range?: string): Promise<ObjectStream> {
  const result = await s3.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: key, Range: range }));
  return {
    body: result.Body as Readable,
    contentType: result.ContentType ?? "application/octet-stream",
    contentLength: result.ContentLength,
    contentRange: result.ContentRange,
    statusCode: result.$metadata.httpStatusCode ?? (range ? 206 : 200),
  };
}

// ── Object key layout ────────────────────────────────────────────────────
// Every library media type gets its own top-level "folder" (S3 key prefix),
// with each item further namespaced by its own id -- keeps the bucket
// browsable with any S3 client and means deleting an item's folder never
// risks touching another item's files.
//
// Every key also carries a random per-upload token: a replacement upload
// (PATCH with a new file) must never land on the same key as the file it
// replaces -- otherwise it overwrites the live object before validation runs,
// and the handler's rollback `deleteObject(newKey)` would then delete the only
// copy. The DB row stores the full key, so nothing ever re-derives it.

function uploadToken(): string {
  return randomBytes(6).toString("hex");
}

export function songAudioKey(songId: string, ext: string): string {
  return `songs/${songId}/original-${uploadToken()}${ext}`;
}

export function songCoverArtKey(songId: string, ext: string): string {
  return `songs/${songId}/cover-${uploadToken()}${ext}`;
}

export function jingleAudioKey(jingleId: string, ext: string): string {
  return `jingles/${jingleId}/original-${uploadToken()}${ext}`;
}

export function adAudioKey(adId: string, ext: string): string {
  return `ads/${adId}/original-${uploadToken()}${ext}`;
}

export function voiceTrackAudioKey(voiceTrackId: string, ext: string): string {
  return `voiceTracks/${voiceTrackId}/original-${uploadToken()}${ext}`;
}

/** Garage copy of a podcast's cover image (the episode audio itself is never stored -- ADR-0010).
 * Storage stats deliberately don't bucket the `podcasts/` prefix (it only counts toward the total). */
export function podcastImageKey(podcastId: string, ext: string): string {
  return `podcasts/${podcastId}/image-${uploadToken()}${ext}`;
}

/** Singleton, unlike the per-item keys above -- there's only ever one station logo. */
export function stationLogoKey(ext: string): string {
  return `station/logo-${uploadToken()}${ext}`;
}

const MIME_EXTENSIONS: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/ogg": ".ogg",
  "audio/aac": ".aac",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

/** Prefers the extension from the uploaded filename (preserves e.g. `.flac`
 * vs `.mp3` precisely); falls back to a mime-type table since some browsers/
 * clients send extension-less filenames for drag-and-drop uploads. */
export function extensionFor(originalFilename: string, mimeType: string): string {
  const match = /\.[a-zA-Z0-9]+$/.exec(originalFilename);
  if (match) return match[0].toLowerCase();
  return MIME_EXTENSIONS[mimeType] ?? "";
}
