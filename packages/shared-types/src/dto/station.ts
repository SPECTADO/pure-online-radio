import { z } from "zod";
import { isValidTimeZone } from "../lib/timeZone.js";
import { PlayerThemeSchema } from "./player-theme.js";

/** The longest queue planning horizon (24 hours). The clock-wheel fill engine plans this far ahead at most, and a
 * request asking for more is refused -- a bigger horizon only grows the pending queue the scheduler re-reads every
 * tick (security review, CWE-400). */
export const MAX_QUEUE_PLANNING_HORIZON_MINUTES = 24 * 60;

export const StationLinkPlatformSchema = z.enum([
  "WEBSITE",
  "FACEBOOK",
  "INSTAGRAM",
  "TWITTER",
  "YOUTUBE",
  "TIKTOK",
  "EMAIL",
  "OTHER",
]);
export type StationLinkPlatform = z.infer<typeof StationLinkPlatformSchema>;

export const StationLinkSchema = z.object({
  platform: StationLinkPlatformSchema,
  url: z.string().min(1),
  // Only really used (and shown) for OTHER, where the platform name alone isn't descriptive.
  label: z.string().optional(),
});
export type StationLinkDTO = z.infer<typeof StationLinkSchema>;

export const TimeFormatSchema = z.enum(["12h", "24h"]);
export type TimeFormat = z.infer<typeof TimeFormatSchema>;

/** IANA time zone name ("Europe/Prague", "UTC"), validated against the runtime's ICU data. */
export const TimeZoneSchema = z.string().refine(isValidTimeZone, { message: "unknown IANA time zone" });

export const StationSettingsSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  // API-relative streaming path (e.g. "/public/station/logo"), same
  // never-a-direct-S3-URL convention as song/jingle cover art.
  logoUrl: z.string().nullable(),
  links: z.array(StationLinkSchema),
  // Station-wide display preference (not per-manager) -- read by every clock
  // time shown in the control panel, e.g. lib/format.ts's formatTimeOfDay.
  timeFormat: TimeFormatSchema,
  // Station time zone (IANA). The airplay report's month boundaries are computed in it (v0.5.0).
  timeZone: z.string(),
  // How far ahead the clock-wheel fill engine keeps the queue planned -- see
  // apps/api/src/scheduler/clockWheelEngine.ts.
  queuePlanningHorizonMinutes: z.number().int().positive(),
  // Fallback crossfade lengths for songs that don't set their own mix-in/out
  // duration -- see Song.mixInDurationMs/mixOutDurationMs and
  // packages/shared-types/src/lib/mixPoints.ts.
  defaultMixInDurationMs: z.number().int().nonnegative(),
  defaultMixOutDurationMs: z.number().int().nonnegative(),
  // The public web player's colours (v0.9.0); always complete, the defaults when none were saved.
  playerTheme: PlayerThemeSchema,
  updatedAt: z.string().datetime(),
});
export type StationSettingsDTO = z.infer<typeof StationSettingsSchema>;

export const UpdateStationSettingsRequestSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  links: z.array(StationLinkSchema),
  removeLogo: z.boolean().optional(),
  playerTheme: PlayerThemeSchema.optional(),
  timeFormat: TimeFormatSchema.default("12h"),
  timeZone: TimeZoneSchema.default("UTC"),
  queuePlanningHorizonMinutes: z.coerce.number().int().positive().max(MAX_QUEUE_PLANNING_HORIZON_MINUTES).default(240),
  defaultMixInDurationMs: z.coerce.number().int().nonnegative().default(5000),
  defaultMixOutDurationMs: z.coerce.number().int().nonnegative().default(5000),
});
export type UpdateStationSettingsRequestDTO = z.infer<typeof UpdateStationSettingsRequestSchema>;
