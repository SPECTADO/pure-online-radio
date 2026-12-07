import { z } from "zod";
import { CategorySchema } from "./category.js";

/** Release year as stored on Song.year. */
export const SongYearSchema = z.number().int().min(1000).max(9999);

export const SongSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  durationMs: z.number().int().positive(),
  coverArtUrl: z.string().nullable(),
  categories: z.array(CategorySchema),
  tags: z.array(z.string()),
  isActive: z.boolean(),
  lastPlayedAt: z.string().datetime().nullable(),
  playCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  // Raw, possibly-unset crossfade points -- null means "use the station's
  // default mix-in/out duration" (see resolveMixPoints in
  // packages/shared-types/src/lib/mixPoints.ts, which the control panel also
  // calls to preview the effective value of an unset field).
  mixInPointMs: z.number().int().nonnegative().nullable(),
  mixInDurationMs: z.number().int().nonnegative().nullable(),
  mixOutPointMs: z.number().int().nonnegative().nullable(),
  mixOutDurationMs: z.number().int().nonnegative().nullable(),
  // Rights & credits for the airplay report (v0.5.0). From the file's tags on upload / by the metadata
  // backfill; editable. composer/lyricist hold several names joined with "; ".
  composer: z.string().nullable(),
  lyricist: z.string().nullable(),
  publisher: z.string().nullable(),
  isrc: z.string().nullable(),
  year: z.number().int().nullable(),
});
export type SongDTO = z.infer<typeof SongSchema>;

/**
 * Validates the parsed fields of a multipart `POST /library/songs` request
 * (the audio file itself, and an optional cover art file, are handled
 * separately by multer -- this only covers the text fields). Any field left
 * unset falls back to the value auto-extracted from the file's ID3 tags.
 */
export const CreateSongRequestSchema = z.object({
  title: z.string().min(1).optional(),
  artist: z.string().min(1).optional(),
  album: z.string().optional(),
  categoryIds: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
});
export type CreateSongRequestDTO = z.infer<typeof CreateSongRequestSchema>;

export const UpdateSongRequestSchema = z.object({
  title: z.string().min(1).optional(),
  artist: z.string().min(1).optional(),
  album: z.string().nullable().optional(),
  categoryIds: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
  /** Set true to remove the current cover art without uploading a new one. */
  removeCoverArt: z.boolean().optional(),
  // Crossfade points -- explicit null resets the field to "use the station
  // default" (see SongSchema above); omitted leaves the current value alone.
  mixInPointMs: z.number().int().nonnegative().nullable().optional(),
  mixInDurationMs: z.number().int().nonnegative().nullable().optional(),
  mixOutPointMs: z.number().int().nonnegative().nullable().optional(),
  mixOutDurationMs: z.number().int().nonnegative().nullable().optional(),
  // Rights & credits -- explicit null clears the field; omitted leaves it alone.
  composer: z.string().trim().max(500).nullable().optional(),
  lyricist: z.string().trim().max(500).nullable().optional(),
  publisher: z.string().trim().max(500).nullable().optional(),
  isrc: z.string().trim().max(32).nullable().optional(),
  year: SongYearSchema.nullable().optional(),
});
export type UpdateSongRequestDTO = z.infer<typeof UpdateSongRequestSchema>;

/** Counts of one run of the idempotent rights-metadata backfill (logged by the api when a run ends). */
export const SongMetadataRescanResultSchema = z.object({
  /** Songs whose file was parsed in this run. */
  scanned: z.number().int().nonnegative(),
  /** Songs where at least one empty field was filled from the tags. */
  filled: z.number().int().nonnegative(),
  /** Songs whose object could not be read or parsed (left unstamped, retried next run). */
  failed: z.number().int().nonnegative(),
});
export type SongMetadataRescanResultDTO = z.infer<typeof SongMetadataRescanResultSchema>;

/** Response (202) of `POST /library/songs/rescan-metadata`: the run was queued; its counts go to the api log. */
export const SongMetadataRescanStartedSchema = z.object({ started: z.literal(true) });
export type SongMetadataRescanStartedDTO = z.infer<typeof SongMetadataRescanStartedSchema>;
