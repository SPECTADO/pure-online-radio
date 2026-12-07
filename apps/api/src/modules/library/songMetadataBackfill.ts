import type { Readable } from "node:stream";
import { prisma } from "@spectado/database";
import type { SongMetadataRescanResultDTO } from "@spectado/shared-types";
import { extractRightsMetadataFromStream, type RightsMetadata } from "../../lib/audioMetadata.js";
import { getObjectStream } from "../../lib/storage.js";
import { logger } from "../../logger.js";

/**
 * Idempotent rights-metadata backfill (v0.5.0, brief section 1): fills Song.composer/lyricist/
 * publisher/isrc/year from the audio file's tags, ONLY where the column is still null -- a value a
 * manager typed (or an earlier scan filled) is never overwritten. Each song read is stamped with
 * `metadataScannedAt`.
 *
 * Two modes:
 * - "unscanned" (the startup job): songs never scanned (`metadataScannedAt IS NULL`). Once a song is
 *   stamped it is skipped on every later boot, so a restart costs nothing.
 * - "missing" (`POST /library/songs/rescan-metadata`, answered 202 at once; the run is queued and its counts
 *   are logged): every song that still has at least one empty rights field, scanned or not -- e.g. after
 *   re-tagging files outside the app.
 *
 * Only the header is parsed (music-metadata `parseStream`, no cover art, no duration scan) and the
 * object stream is destroyed right after, so the rest of the file is not downloaded.
 */
export type BackfillMode = "unscanned" | "missing";

export interface BackfillSong extends RightsMetadata {
  id: string;
  fileKey: string;
  fileMimeType: string;
}

export interface BackfillDeps {
  /** Next page of candidate songs after `cursor` (by id, ascending). */
  listSongs(mode: BackfillMode, cursor: string | null, take: number): Promise<BackfillSong[]>;
  /** Reads the tags of one stored object. Throws `ObjectReadError` when storage itself failed. */
  readRights(song: BackfillSong): Promise<RightsMetadata>;
  /** Writes the filled fields (may be empty) and stamps metadataScannedAt. */
  saveSong(id: string, fill: Partial<RightsMetadata>, scannedAt: Date): Promise<void>;
}

/** Storage could not deliver the object: the song is left unstamped so a later run retries it. */
export class ObjectReadError extends Error {}

const RIGHTS_FIELDS = ["composer", "lyricist", "publisher", "isrc", "year"] as const;

/** The subset of `extracted` that may be written: fields still null on the song and non-null in the tags. */
export function rightsFill(existing: RightsMetadata, extracted: RightsMetadata): Partial<RightsMetadata> {
  const fill: Partial<RightsMetadata> = {};
  for (const field of RIGHTS_FIELDS) {
    if (existing[field] == null && extracted[field] != null) {
      (fill as Record<string, unknown>)[field] = extracted[field];
    }
  }
  return fill;
}

/**
 * The fill for a replaced audio file (PATCH /library/songs/:id with `file`): the new file's tags fill only fields
 * that are still empty on the song AND not set by the same request (a value the user typed always wins). The
 * panel sends only the rights fields the user changed, so untouched empty fields are filled from the new file.
 */
export function replacedFileRightsFill(
  existing: RightsMetadata,
  extracted: RightsMetadata,
  requested: Partial<Record<keyof RightsMetadata, unknown>>,
): Partial<RightsMetadata> {
  const fill = rightsFill(existing, extracted);
  for (const field of RIGHTS_FIELDS) {
    if (requested[field] !== undefined) delete fill[field];
  }
  return fill;
}

const PAGE_SIZE = 100;

export async function backfillSongRightsMetadata(
  mode: BackfillMode,
  deps: BackfillDeps = prismaBackfillDeps,
): Promise<SongMetadataRescanResultDTO> {
  const result = { scanned: 0, filled: 0, failed: 0 };
  let cursor: string | null = null;
  for (;;) {
    const page = await deps.listSongs(mode, cursor, PAGE_SIZE);
    if (page.length === 0) break;
    cursor = page[page.length - 1]!.id;
    for (const song of page) {
      let extracted: RightsMetadata;
      try {
        extracted = await deps.readRights(song);
      } catch (err) {
        if (err instanceof ObjectReadError) {
          // Transient (Garage down, object missing): don't stamp, retry next run.
          result.failed += 1;
          logger.warn({ err, songId: song.id }, "metadata backfill: could not read the song's audio object");
          continue;
        }
        // The file itself can't be parsed: stamp it anyway (nothing to fill) so the startup job
        // doesn't re-read an unparseable file on every boot.
        logger.warn({ err, songId: song.id }, "metadata backfill: could not parse the song's tags");
        result.failed += 1;
        await deps.saveSong(song.id, {}, new Date());
        continue;
      }
      const fill = rightsFill(song, extracted);
      await deps.saveSong(song.id, fill, new Date());
      result.scanned += 1;
      if (Object.keys(fill).length > 0) result.filled += 1;
    }
    if (page.length < PAGE_SIZE) break;
  }
  return result;
}

async function readRightsFromStorage(song: BackfillSong): Promise<RightsMetadata> {
  let body: Readable;
  let size: number | undefined;
  try {
    const object = await getObjectStream(song.fileKey);
    body = object.body;
    size = object.contentLength;
  } catch (err) {
    throw new ObjectReadError(`could not read ${song.fileKey}`, { cause: err });
  }
  try {
    return await extractRightsMetadataFromStream(body, song.fileMimeType, size);
  } finally {
    body.destroy();
  }
}

const backfillSelect = {
  id: true,
  fileKey: true,
  fileMimeType: true,
  composer: true,
  lyricist: true,
  publisher: true,
  isrc: true,
  year: true,
} as const;

export const prismaBackfillDeps: BackfillDeps = {
  listSongs(mode, cursor, take) {
    const where =
      mode === "unscanned"
        ? { metadataScannedAt: null }
        : { OR: RIGHTS_FIELDS.map((field) => ({ [field]: null })) };
    return prisma.song.findMany({
      where: cursor ? { AND: [where, { id: { gt: cursor } }] } : where,
      orderBy: { id: "asc" },
      take,
      select: backfillSelect,
    });
  },
  readRights: readRightsFromStorage,
  async saveSong(id, fill, scannedAt) {
    // One atomic statement; COALESCE keeps any value that is no longer null (a manager may have
    // edited the song while the file was being read), so only still-empty fields are filled.
    await prisma.$executeRaw`
      UPDATE "Song" SET
        "composer" = COALESCE("composer", ${fill.composer ?? null}::text),
        "lyricist" = COALESCE("lyricist", ${fill.lyricist ?? null}::text),
        "publisher" = COALESCE("publisher", ${fill.publisher ?? null}::text),
        "isrc" = COALESCE("isrc", ${fill.isrc ?? null}::text),
        "year" = COALESCE("year", ${fill.year ?? null}::int),
        "metadataScannedAt" = ${scannedAt}
      WHERE "id" = ${id}`;
  },
};

/** Runs waiting to start, by mode (at most one per mode). */
const waiting = new Map<BackfillMode, Promise<SongMetadataRescanResultDTO>>();
/** The last run scheduled; runs execute one at a time, in order. */
let tail: Promise<unknown> = Promise.resolve();

/**
 * Schedules a backfill run. Runs are serialized (never two scans at once). A request for a mode that already has
 * a run *waiting* joins it; otherwise a new run is queued after whatever is in progress -- so a "missing" rescan
 * requested during the startup "unscanned" job (or during an earlier "missing" run, after files were re-tagged)
 * still runs in full, never silently returning the other run's result.
 */
export function runSongMetadataBackfill(
  mode: BackfillMode,
  deps: BackfillDeps = prismaBackfillDeps,
): Promise<SongMetadataRescanResultDTO> {
  const queued = waiting.get(mode);
  if (queued) return queued;
  const run: Promise<SongMetadataRescanResultDTO> = tail
    .catch(() => undefined)
    .then(() => {
      if (waiting.get(mode) === run) waiting.delete(mode);
      return backfillSongRightsMetadata(mode, deps);
    });
  waiting.set(mode, run);
  tail = run;
  return run;
}

/** Starts a run in the background and logs its counts when done; never rejects, never crashes the api. */
export function startSongMetadataBackfillInBackground(mode: BackfillMode): void {
  runSongMetadataBackfill(mode)
    .then((result) =>
      logger.info({ ...result, mode }, `metadata backfill (${mode}): filled rights metadata on ${result.filled} song(s)`),
    )
    .catch((err) => logger.error({ err, mode }, `metadata backfill (${mode}) failed`));
}

/** The one-shot startup job: fire-and-forget, logs its counts, never crashes the api. */
export function startSongMetadataBackfill(): void {
  startSongMetadataBackfillInBackground("unscanned");
}
