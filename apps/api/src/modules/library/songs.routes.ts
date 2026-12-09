import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { Prisma, prisma } from "@spectado/database";
import {
  ALL_CATEGORY_NAME,
  ApplyMetadataRequestSchema,
  BatchCategoryRequestSchema,
  BatchDeleteRequestSchema,
  BatchResultSchema,
  CreateSongRequestSchema,
  MetadataSearchQuerySchema,
  MetadataSearchResultSchema,
  SongMetadataRescanStartedSchema,
  SongSchema,
  UpdateSongRequestSchema,
  type SongDTO,
} from "@spectado/shared-types";
import { songUpload } from "../../middleware/upload.js";
import { extractAudioMetadata, UNKNOWN_DURATION_ERROR } from "../../lib/audioMetadata.js";
import { parseJsonArrayField, optionalStringField, optionalNumberField } from "../../lib/multipartFields.js";
import {
  deleteObject,
  extensionFor,
  songAudioKey,
  songCoverArtKey,
  uploadObject,
} from "../../lib/storage.js";
import { sniffImageType, UNSUPPORTED_IMAGE_ERROR } from "../../lib/safeMedia.js";
import { streamAudioResponse, streamImageResponse } from "../../lib/streamAudioResponse.js";
import { deletePendingRotationItems, findBlockingMediaReference } from "../../lib/mediaReferences.js";
import { ensureAllCategoryId } from "./allCategory.js";
import {
  fetchCoverArtImage,
  MusicBrainzUnavailableError,
  searchSongMetadata,
} from "./metadataProviders/musicBrainzProvider.js";
import { requireUploadPermissionForAudioFile } from "../../middleware/auth.js";
import { allow, authOnly } from "../../middleware/routeAccess.js";
import { replacedFileRightsFill, startSongMetadataBackfillInBackground } from "./songMetadataBackfill.js";

export const songsRoutes = Router();

const songInclude = {
  categories: true,
  _count: { select: { playbackHistory: true } },
  playbackHistory: {
    orderBy: { startedAt: "desc" as const },
    take: 1,
    select: { startedAt: true },
  },
} satisfies Prisma.SongInclude;

type SongWithIncludes = Prisma.SongGetPayload<{ include: typeof songInclude }>;

function toSongDTO(song: SongWithIncludes): SongDTO {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    durationMs: song.durationMs,
    // Relative to the API root -- streamed by the /:id/cover-art route below,
    // never a direct S3 URL (Garage is internal-only; a browser
    // could never reach `garage:3900` even with a valid presigned signature).
    coverArtUrl: song.coverArtKey ? `/library/songs/${song.id}/cover-art` : null,
    categories: song.categories.map((c) => ({ id: c.id, name: c.name })),
    tags: song.tags,
    isActive: song.isActive,
    lastPlayedAt: song.playbackHistory[0]?.startedAt.toISOString() ?? null,
    playCount: song._count.playbackHistory,
    createdAt: song.createdAt.toISOString(),
    mixInPointMs: song.mixInPointMs,
    mixInDurationMs: song.mixInDurationMs,
    mixOutPointMs: song.mixOutPointMs,
    mixOutDurationMs: song.mixOutDurationMs,
    composer: song.composer,
    lyricist: song.lyricist,
    publisher: song.publisher,
    isrc: song.isrc,
    year: song.year,
  };
}

/** A nullable text field of a multipart PATCH: absent = leave alone, "" = clear (null), else the value. */
function nullableStringField(value: unknown): string | null | undefined {
  return value === "" ? null : optionalStringField(value);
}

/** Always includes the "ALL" category alongside whatever the manager picked. */
async function resolveCategoryIds(requestedIds: string[]): Promise<string[]> {
  const allCategoryId = await ensureAllCategoryId();
  return [...new Set([...requestedIds, allCategoryId])];
}

songsRoutes.post("/batch-delete", allow("library.music.delete"), async (req, res) => {
  const parsed = BatchDeleteRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const songs = await prisma.song.findMany({
    where: { id: { in: parsed.data.ids } },
    select: { id: true, title: true, fileKey: true, coverArtKey: true },
  });
  const songIds = songs.map((s) => s.id);

  const blocking = await findBlockingMediaReference("songId", songIds);
  if (blocking) {
    const title = songs.find((s) => s.id === blocking.mediaId)?.title ?? blocking.mediaId;
    res.status(409).json({ error: `"${title}" is ${blocking.reason} (nothing was deleted)` });
    return;
  }

  await prisma.$transaction(async (tx) => {
    await deletePendingRotationItems(tx, "songId", songIds);
    await tx.song.deleteMany({ where: { id: { in: songIds } } });
  });
  for (const song of songs) {
    await deleteObject(song.fileKey).catch(() => {});
    if (song.coverArtKey) await deleteObject(song.coverArtKey).catch(() => {});
  }

  res.json(BatchResultSchema.parse({ count: songs.length }));
});

songsRoutes.post("/batch-category", allow("library.music.edit"), async (req, res) => {
  const parsed = BatchCategoryRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  if (parsed.data.action === "remove" && parsed.data.categoryId === (await ensureAllCategoryId())) {
    res.status(400).json({ error: `the "${ALL_CATEGORY_NAME}" category cannot be removed` });
    return;
  }

  const data: Prisma.SongUpdateInput = {
    categories:
      parsed.data.action === "add"
        ? { connect: { id: parsed.data.categoryId } }
        : { disconnect: { id: parsed.data.categoryId } },
  };

  let count = 0;
  for (const id of parsed.data.ids) {
    try {
      await prisma.song.update({ where: { id }, data });
      count++;
    } catch (err) {
      // Missing song or bad categoryId -- skip it and keep applying to the rest.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") continue;
      throw err;
    }
  }

  res.json(BatchResultSchema.parse({ count }));
});

// Metadata search must be registered before "/:id" so "metadata-search" isn't
// swallowed as a song id.
// Idempotent rights-metadata backfill (v0.5.0): re-reads the tags of every song that still has an empty
// composer/lyricist/publisher/isrc/year and fills only those empty fields. Answers 202 at once (a scan of the
// whole library can take minutes); the run is queued behind any run in progress and logs its counts.
songsRoutes.post("/rescan-metadata", allow("library.music.edit"), (_req, res) => {
  startSongMetadataBackfillInBackground("missing");
  res.status(202).json(SongMetadataRescanStartedSchema.parse({ started: true }));
});

songsRoutes.get("/metadata-search", allow("library.music.edit"), async (req, res) => {
  const parsed = MetadataSearchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", details: parsed.error.issues });
    return;
  }
  let results;
  try {
    results = await searchSongMetadata(parsed.data);
  } catch (err) {
    if (err instanceof MusicBrainzUnavailableError) {
      res.status(503).json({ error: err.message });
      return;
    }
    throw err;
  }
  res.json(results.map((r) => MetadataSearchResultSchema.parse(r)));
});

songsRoutes.get("/", authOnly(), async (_req, res) => {
  const songs = await prisma.song.findMany({
    include: songInclude,
    orderBy: { createdAt: "desc" },
  });
  res.json(songs.map((song) => SongSchema.parse(toSongDTO(song))));
});

songsRoutes.get("/:id/cover-art", authOnly(), async (req, res) => {
  const song = await prisma.song.findUnique({
    where: { id: req.params.id },
    select: { coverArtKey: true },
  });
  if (!song?.coverArtKey) {
    res.status(404).json({ error: "no cover art for this song" });
    return;
  }

  await streamImageResponse(res, song.coverArtKey, "private, max-age=300");
});

// For control-panel audio preview -- same never-a-direct-S3-URL reasoning
// as cover-art above, plus Range pass-through so the <audio> element can seek.
songsRoutes.get("/:id/audio", authOnly(), async (req, res) => {
  const song = await prisma.song.findUnique({
    where: { id: req.params.id },
    select: { fileKey: true, fileMimeType: true },
  });
  if (!song) {
    res.status(404).json({ error: "song not found" });
    return;
  }
  await streamAudioResponse(req, res, song.fileKey, song.fileMimeType);
});

songsRoutes.get("/:id", authOnly(), async (req, res) => {
  const song = await prisma.song.findUnique({
    where: { id: req.params.id },
    include: songInclude,
  });
  if (!song) {
    res.status(404).json({ error: "song not found" });
    return;
  }
  res.json(SongSchema.parse(toSongDTO(song)));
});

songsRoutes.post("/", allow("library.music.upload"), songUpload, async (req, res) => {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  const audioFile = files?.file?.[0];
  if (!audioFile) {
    res.status(400).json({ error: "an audio file ('file' field) is required" });
    return;
  }

  const parsed = CreateSongRequestSchema.safeParse({
    title: optionalStringField(req.body.title),
    artist: optionalStringField(req.body.artist),
    album: optionalStringField(req.body.album),
    categoryIds: parseJsonArrayField(req.body.categoryIds),
    tags: parseJsonArrayField(req.body.tags),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const id3 = await extractAudioMetadata(audioFile.buffer, audioFile.mimetype);
  if (id3.durationMs <= 0) {
    res.status(400).json({ error: UNKNOWN_DURATION_ERROR });
    return;
  }
  const fallbackTitle = audioFile.originalname.replace(/\.[^.]+$/, "");
  const title = parsed.data.title ?? id3.title ?? fallbackTitle;
  const artist = parsed.data.artist ?? id3.artist ?? "Unknown Artist";
  const album = parsed.data.album ?? id3.album ?? null;

  const id = randomUUID();
  const audioKey = songAudioKey(id, extensionFor(audioFile.originalname, audioFile.mimetype));

  const coverArtFile = files?.coverArt?.[0];
  // The stored type and extension come from the image's bytes, never from the client's claim (lib/safeMedia.ts).
  const coverArtType = coverArtFile ? sniffImageType(coverArtFile.buffer) : null;
  if (coverArtFile && !coverArtType) {
    res.status(400).json({ error: UNSUPPORTED_IMAGE_ERROR });
    return;
  }
  let coverArtKey: string | null = null;
  if (coverArtFile) {
    coverArtKey = songCoverArtKey(id, extensionFor("", coverArtType!));
  } else if (id3.picture) {
    coverArtKey = songCoverArtKey(id, extensionFor("", id3.picture.mimeType));
  }

  await uploadObject(audioKey, audioFile.buffer, audioFile.mimetype);
  if (coverArtFile) {
    await uploadObject(coverArtKey!, coverArtFile.buffer, coverArtType!);
  } else if (id3.picture) {
    await uploadObject(coverArtKey!, id3.picture.data, id3.picture.mimeType);
  }

  try {
    const categoryIds = await resolveCategoryIds(parsed.data.categoryIds);
    const song = await prisma.song.create({
      data: {
        id,
        title,
        artist,
        album,
        durationMs: id3.durationMs,
        fileKey: audioKey,
        fileMimeType: audioFile.mimetype,
        fileSizeBytes: audioFile.size,
        coverArtKey,
        composer: id3.composer,
        lyricist: id3.lyricist,
        publisher: id3.publisher,
        isrc: id3.isrc,
        year: id3.year,
        metadataScannedAt: new Date(),
        tags: parsed.data.tags,
        categories: { connect: categoryIds.map((categoryId) => ({ id: categoryId })) },
        createdById: req.user!.id,
      },
      include: songInclude,
    });
    res.status(201).json(SongSchema.parse(toSongDTO(song)));
  } catch (err) {
    // Roll back the objects we just wrote so a rejected create (e.g. an
    // unknown categoryId) doesn't leave orphaned files in the bucket.
    await deleteObject(audioKey).catch(() => {});
    if (coverArtKey) await deleteObject(coverArtKey).catch(() => {});
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      res.status(400).json({ error: "one or more categoryIds do not exist" });
      return;
    }
    throw err;
  }
});

// Guard: edit; with an audio `file` also upload (an edit-only user cannot swap the audio).
songsRoutes.patch("/:id", allow("library.music.edit"), songUpload, requireUploadPermissionForAudioFile("library.music.upload"), async (req: Request<{ id: string }>, res) => {
  const existing = await prisma.song.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: "song not found" });
    return;
  }

  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  const parsed = UpdateSongRequestSchema.safeParse({
    title: optionalStringField(req.body.title),
    artist: optionalStringField(req.body.artist),
    album: req.body.album === "" ? null : optionalStringField(req.body.album),
    categoryIds: req.body.categoryIds === undefined ? undefined : parseJsonArrayField(req.body.categoryIds),
    tags: req.body.tags === undefined ? undefined : parseJsonArrayField(req.body.tags),
    isActive: req.body.isActive === undefined ? undefined : req.body.isActive === "true",
    removeCoverArt: req.body.removeCoverArt === "true",
    mixInPointMs: optionalNumberField(req.body.mixInPointMs),
    mixInDurationMs: optionalNumberField(req.body.mixInDurationMs),
    mixOutPointMs: optionalNumberField(req.body.mixOutPointMs),
    mixOutDurationMs: optionalNumberField(req.body.mixOutDurationMs),
    composer: nullableStringField(req.body.composer),
    lyricist: nullableStringField(req.body.lyricist),
    publisher: nullableStringField(req.body.publisher),
    isrc: nullableStringField(req.body.isrc),
    year: optionalNumberField(req.body.year),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const data: Prisma.SongUpdateInput = {};
  if (parsed.data.title !== undefined) data.title = parsed.data.title;
  if (parsed.data.artist !== undefined) data.artist = parsed.data.artist;
  if (parsed.data.album !== undefined) data.album = parsed.data.album;
  if (parsed.data.tags !== undefined) data.tags = parsed.data.tags;
  if (parsed.data.isActive !== undefined) data.isActive = parsed.data.isActive;
  if (parsed.data.mixInPointMs !== undefined) data.mixInPointMs = parsed.data.mixInPointMs;
  if (parsed.data.mixInDurationMs !== undefined) data.mixInDurationMs = parsed.data.mixInDurationMs;
  if (parsed.data.mixOutPointMs !== undefined) data.mixOutPointMs = parsed.data.mixOutPointMs;
  if (parsed.data.mixOutDurationMs !== undefined) data.mixOutDurationMs = parsed.data.mixOutDurationMs;
  // Trimmed by the schema; a value that trims to "" clears the field.
  for (const field of ["composer", "lyricist", "publisher", "isrc"] as const) {
    const value = parsed.data[field];
    if (value !== undefined) data[field] = value || null;
  }
  if (parsed.data.year !== undefined) data.year = parsed.data.year;
  if (parsed.data.categoryIds !== undefined) {
    const categoryIds = await resolveCategoryIds(parsed.data.categoryIds);
    data.categories = { set: categoryIds.map((categoryId) => ({ id: categoryId })) };
  }

  const coverArtType = files?.coverArt?.[0] ? sniffImageType(files.coverArt[0].buffer) : null;
  if (files?.coverArt?.[0] && !coverArtType) {
    res.status(400).json({ error: UNSUPPORTED_IMAGE_ERROR });
    return;
  }

  const audioFile = files?.file?.[0];
  const oldAudioKey = existing.fileKey;
  let newAudioKey: string | null = null;
  if (audioFile) {
    const id3 = await extractAudioMetadata(audioFile.buffer, audioFile.mimetype);
    if (id3.durationMs <= 0) {
      res.status(400).json({ error: UNKNOWN_DURATION_ERROR });
      return;
    }
    newAudioKey = songAudioKey(existing.id, extensionFor(audioFile.originalname, audioFile.mimetype));
    await uploadObject(newAudioKey, audioFile.buffer, audioFile.mimetype);
    data.fileKey = newAudioKey;
    data.fileMimeType = audioFile.mimetype;
    data.fileSizeBytes = audioFile.size;
    data.durationMs = id3.durationMs;
    // The new file's rights tags fill only fields that are empty and not set by this request.
    Object.assign(data, replacedFileRightsFill(existing, id3, parsed.data));
    data.metadataScannedAt = new Date();
  }

  // Validated against whichever duration will actually be in effect after
  // this update (a replaced audio file may shorten the track) -- must run
  // after the id3 probe above, not against the parsed request in isolation.
  const effectiveDurationMs = (data.durationMs as number | undefined) ?? existing.durationMs;
  if (parsed.data.mixInPointMs != null && parsed.data.mixInPointMs >= effectiveDurationMs) {
    if (newAudioKey) await deleteObject(newAudioKey).catch(() => {});
    res.status(400).json({ error: "mixInPointMs must be less than the song's duration" });
    return;
  }
  if (parsed.data.mixOutPointMs != null && parsed.data.mixOutPointMs >= effectiveDurationMs) {
    if (newAudioKey) await deleteObject(newAudioKey).catch(() => {});
    res.status(400).json({ error: "mixOutPointMs must be less than the song's duration" });
    return;
  }

  // A replaced (shorter) file can leave *stored* mix points beyond its end, which
  // resolveMixPoints would clamp to the very end -- effectively skipping the song. Reset any
  // such point (not re-sent in this request) back to null = "use the station default".
  if (audioFile) {
    if (parsed.data.mixInPointMs === undefined && (existing.mixInPointMs ?? 0) >= effectiveDurationMs) {
      data.mixInPointMs = null;
    }
    if (parsed.data.mixOutPointMs === undefined && (existing.mixOutPointMs ?? 0) >= effectiveDurationMs) {
      data.mixOutPointMs = null;
    }
  }

  const coverArtFile = files?.coverArt?.[0];
  const oldCoverArtKey = existing.coverArtKey;
  let newCoverArtKey: string | null = null;
  if (coverArtFile) {
    // Checked before the audio upload above (coverArtType); stored under the detected type.
    newCoverArtKey = songCoverArtKey(existing.id, extensionFor("", coverArtType!));
    await uploadObject(newCoverArtKey, coverArtFile.buffer, coverArtType!);
    data.coverArtKey = newCoverArtKey;
  } else if (parsed.data.removeCoverArt) {
    data.coverArtKey = null;
  }

  try {
    const song = await prisma.song.update({ where: { id: existing.id }, data, include: songInclude });
    if (newAudioKey && newAudioKey !== oldAudioKey) await deleteObject(oldAudioKey).catch(() => {});
    if ((newCoverArtKey || parsed.data.removeCoverArt) && oldCoverArtKey && oldCoverArtKey !== newCoverArtKey) {
      await deleteObject(oldCoverArtKey).catch(() => {});
    }
    res.json(SongSchema.parse(toSongDTO(song)));
  } catch (err) {
    if (newAudioKey) await deleteObject(newAudioKey).catch(() => {});
    if (newCoverArtKey) await deleteObject(newCoverArtKey).catch(() => {});
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      res.status(400).json({ error: "one or more categoryIds do not exist" });
      return;
    }
    throw err;
  }
});

songsRoutes.post("/:id/apply-metadata", allow("library.music.edit"), async (req, res) => {
  const existing = await prisma.song.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: "song not found" });
    return;
  }

  const parsed = ApplyMetadataRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const data: Prisma.SongUpdateInput = {
    title: parsed.data.title,
    artist: parsed.data.artist ?? existing.artist,
    album: parsed.data.album ?? existing.album,
    // Rights metadata from MusicBrainz: only the year, and only when the song has none yet.
    year: existing.year ?? parsed.data.year ?? null,
  };

  let newCoverArtKey: string | null = null;
  if (parsed.data.coverArtUrl) {
    const image = await fetchCoverArtImage(parsed.data.coverArtUrl);
    const imageType = image ? sniffImageType(image.data) : null;
    if (image && imageType) {
      newCoverArtKey = songCoverArtKey(existing.id, extensionFor("", imageType));
      await uploadObject(newCoverArtKey, image.data, imageType);
      data.coverArtKey = newCoverArtKey;
    }
  }

  const song = await prisma.song.update({ where: { id: existing.id }, data, include: songInclude });
  if (newCoverArtKey && existing.coverArtKey && existing.coverArtKey !== newCoverArtKey) {
    await deleteObject(existing.coverArtKey).catch(() => {});
  }
  res.json(SongSchema.parse(toSongDTO(song)));
});

songsRoutes.delete("/:id", allow("library.music.delete"), async (req, res) => {
  const existing = await prisma.song.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: "song not found" });
    return;
  }

  const blocking = await findBlockingMediaReference("songId", [existing.id]);
  if (blocking) {
    res.status(409).json({ error: `"${existing.title}" is ${blocking.reason}` });
    return;
  }

  await prisma.$transaction(async (tx) => {
    await deletePendingRotationItems(tx, "songId", [existing.id]);
    await tx.song.delete({ where: { id: existing.id } });
  });
  await deleteObject(existing.fileKey).catch(() => {});
  if (existing.coverArtKey) await deleteObject(existing.coverArtKey).catch(() => {});
  res.status(204).send();
});
