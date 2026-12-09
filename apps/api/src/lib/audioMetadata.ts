import type { Readable } from "node:stream";
import { parseBuffer, parseStream, type ICommonTagsResult } from "music-metadata";
import { sniffImageType } from "./safeMedia.js";

/** Rights & credits for the airplay report (v0.5.0). Every field null when the tags don't carry it. */
export interface RightsMetadata {
  composer: string | null;
  lyricist: string | null;
  publisher: string | null;
  isrc: string | null;
  year: number | null;
}

export interface ExtractedAudioMetadata extends RightsMetadata {
  title: string | null;
  artist: string | null;
  album: string | null;
  durationMs: number;
  picture: { data: Buffer; mimeType: string } | null;
}

/** Trimmed, de-duplicated, non-empty names joined with "; " -- or null when none are left. */
function joinNames(values: readonly string[] | undefined): string | null {
  const names = [...new Set((values ?? []).map((v) => v.trim()).filter(Boolean))];
  return names.length > 0 ? names.join("; ") : null;
}

function firstNonEmpty(values: readonly string[] | undefined): string | null {
  return (values ?? []).map((v) => v.trim()).find(Boolean) ?? null;
}

/**
 * Maps `music-metadata`'s common tags to the rights fields (brief v0.5.0 section 1):
 * composer <- composers; lyricist <- lyricists, else writers; publisher <- publishers, else labels
 * (ID3 TPUB lands in `labels`); isrc <- first of isrcs; year <- year (1000..9999 only).
 */
export function mapRightsMetadata(common: Partial<ICommonTagsResult>): RightsMetadata {
  const year = typeof common.year === "number" && Number.isInteger(common.year) ? common.year : null;
  return {
    composer: joinNames(common.composers),
    lyricist: joinNames(common.lyricists) ?? joinNames(common.writers),
    publisher: firstNonEmpty(common.publishers) ?? firstNonEmpty(common.labels),
    isrc: firstNonEmpty(common.isrcs),
    year: year !== null && year >= 1000 && year <= 9999 ? year : null,
  };
}

/**
 * Header-only parse for the metadata backfill: tags only, no cover art, no duration scan. The caller
 * passes the object's body stream (from Garage) and must destroy it afterwards, since the parser stops
 * reading once it has the tags and the rest of the object is never needed.
 */
export async function extractRightsMetadataFromStream(
  stream: Readable,
  mimeType: string,
  size?: number,
): Promise<RightsMetadata> {
  const parsed = await parseStream(stream, { mimeType, size }, { duration: false, skipCovers: true });
  return mapRightsMetadata(parsed.common);
}

/** Upload handlers reject a file whose duration came back as 0 (see extractAudioMetadata) with
 * a 400 *before* uploading/creating anything -- every response DTO requires a positive
 * durationMs, so letting one through would 500 the create (after the row commits) and then
 * every list that includes the row. */
export const UNKNOWN_DURATION_ERROR =
  "could not determine the audio duration of this file -- re-export it (e.g. as MP3/WAV/FLAC) and try again";

/**
 * Reads ID3v1/v2 (and FLAC/OGG/MP4-equivalent) tags plus duration straight
 * from the uploaded file's bytes -- no separate ffprobe pass needed, since
 * `music-metadata` reads container/stream headers itself. `duration: true`
 * makes it scan the stream when the headers don't carry a duration
 * (e.g. MediaRecorder WebM, headerless VBR MP3); `durationMs` is still 0
 * when even that fails -- callers must reject that (UNKNOWN_DURATION_ERROR).
 */
export async function extractAudioMetadata(
  buffer: Buffer,
  mimeType: string,
): Promise<ExtractedAudioMetadata> {
  let parsed: Awaited<ReturnType<typeof parseBuffer>>;
  try {
    parsed = await parseBuffer(buffer, mimeType, { duration: true });
  } catch {
    // Not something the parser can read at all (a playlist sent as audio/mpegurl, a text file, a truncated
    // container): the same answer as a file without a duration, so every upload route replies 400 with
    // UNKNOWN_DURATION_ERROR. Before 0.8.1 the parser's error escaped as a 500.
    return { title: null, artist: null, album: null, durationMs: 0, picture: null, ...mapRightsMetadata({}) };
  }
  // The picture frame's own type field (`picture.format`) is whatever the file says -- "text/html" included --
  // and the cover is later served from the station's origin. Keep the first picture whose bytes are a raster
  // image, under the detected type; a file with no such picture just has no cover (lib/safeMedia.ts).
  let picture: ExtractedAudioMetadata["picture"] = null;
  for (const candidate of parsed.common.picture ?? []) {
    const data = Buffer.from(candidate.data);
    const mimeType = sniffImageType(data);
    if (mimeType) {
      picture = { data, mimeType };
      break;
    }
  }

  return {
    title: parsed.common.title?.trim() || null,
    artist: parsed.common.artist?.trim() || null,
    album: parsed.common.album?.trim() || null,
    durationMs: Math.round((parsed.format.duration ?? 0) * 1000),
    picture,
    ...mapRightsMetadata(parsed.common),
  };
}
