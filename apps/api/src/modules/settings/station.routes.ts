import { Router } from "express";
import { Prisma, prisma } from "@spectado/database";
import {
  parsePlayerTheme,
  StationSettingsSchema,
  UpdateStationSettingsRequestSchema,
  type Permission,
  type UpdateStationSettingsRequestDTO,
} from "@spectado/shared-types";
import { ensurePermission } from "../../middleware/auth.js";
import { stationLogoUpload } from "../../middleware/upload.js";
import { optionalStringField, parseJsonField } from "../../lib/multipartFields.js";
import { sniffImageType, UNSUPPORTED_IMAGE_ERROR } from "../../lib/safeMedia.js";
import { deleteObject, extensionFor, stationLogoKey, uploadObject } from "../../lib/storage.js";
import { ensureStationSettings, toStationSettingsDTO } from "./stationSettings.js";
import { allowAny, authOnly } from "../../middleware/routeAccess.js";

export const stationRoutes = Router();

/** Programming fields (rules.manage); everything else in the form is station/branding (settings.station). */
export const STATION_PROGRAMMING_FIELDS = [
  "queuePlanningHorizonMinutes",
  "defaultMixInDurationMs",
  "defaultMixOutDurationMs",
] as const;

/** Which permission groups a PATCH /settings/station would actually change. */
export function stationFieldsChanged(
  existing: {
    name: string;
    description: string | null;
    links: unknown;
    timeFormat: string;
    timeZone: string;
    queuePlanningHorizonMinutes: number;
    defaultMixInDurationMs: number;
    defaultMixOutDurationMs: number;
    playerTheme?: unknown;
  },
  next: UpdateStationSettingsRequestDTO,
  hasLogoFile: boolean,
): { station: boolean; programming: boolean } {
  const programming = STATION_PROGRAMMING_FIELDS.some((field) => existing[field] !== next[field]);
  const station =
    hasLogoFile ||
    !!next.removeLogo ||
    existing.name !== next.name ||
    (existing.description ?? null) !== (next.description ?? null) ||
    existing.timeFormat !== next.timeFormat ||
    existing.timeZone !== next.timeZone ||
    canonicalJson(existing.links ?? []) !== canonicalJson(next.links) ||
    (next.playerTheme !== undefined &&
      canonicalJson(parsePlayerTheme(existing.playerTheme)) !== canonicalJson(next.playerTheme));
  return { station, programming };
}

/** JSON with sorted object keys and undefined members dropped: Postgres JSONB does not keep key order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

stationRoutes.get("/", authOnly(), async (_req, res) => {
  const settings = await ensureStationSettings();
  res.json(StationSettingsSchema.parse(toStationSettingsDTO(settings)));
});

// Genuinely partial: a field left out of the request body keeps its current
// DB value rather than falling back to a hardcoded default. Needed because
// the queue-planning horizon and the crossfade defaults are each edited from
// their own form on the Queue Rules page, which only ever sends that one
// field -- not the full station form.
stationRoutes.patch("/", allowAny("settings.station", "rules.manage"), stationLogoUpload, async (req, res) => {
  const existing = await ensureStationSettings();

  let links: unknown = existing.links;
  if (req.body.links) {
    const parsedLinks = parseJsonField(req.body.links);
    if (!parsedLinks.ok) {
      res.status(400).json({ error: "links must be a JSON array" });
      return;
    }
    links = parsedLinks.value;
  }

  let playerTheme: unknown;
  if (req.body.playerTheme) {
    const parsedTheme = parseJsonField(req.body.playerTheme);
    if (!parsedTheme.ok) {
      res.status(400).json({ error: "playerTheme must be a JSON object" });
      return;
    }
    playerTheme = parsedTheme.value;
  }

  const parsed = UpdateStationSettingsRequestSchema.safeParse({
    playerTheme,
    name: optionalStringField(req.body.name) ?? existing.name,
    description:
      req.body.description === "" ? null : optionalStringField(req.body.description) ?? existing.description,
    links,
    removeLogo: req.body.removeLogo === "true",
    timeFormat: optionalStringField(req.body.timeFormat) ?? existing.timeFormat,
    timeZone: optionalStringField(req.body.timeZone)?.trim() ?? existing.timeZone,
    queuePlanningHorizonMinutes:
      optionalStringField(req.body.queuePlanningHorizonMinutes) ?? String(existing.queuePlanningHorizonMinutes),
    defaultMixInDurationMs:
      optionalStringField(req.body.defaultMixInDurationMs) ?? String(existing.defaultMixInDurationMs),
    defaultMixOutDurationMs:
      optionalStringField(req.body.defaultMixOutDurationMs) ?? String(existing.defaultMixOutDurationMs),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  // Per-field permissions (brief amendment 7): the route guard let in anyone holding either key; a
  // field only counts when it actually changes, so a form that echoes back the other group's current
  // values is fine. Programming fields need rules.manage, branding/station fields settings.station.
  const changed = stationFieldsChanged(existing, parsed.data, !!req.file);
  const needed = new Set<Permission>();
  if (changed.programming) needed.add("rules.manage");
  if (changed.station) needed.add("settings.station");
  if (!ensurePermission(req, res, ...needed)) return;

  const data: Prisma.StationSettingsUncheckedUpdateInput = {
    name: parsed.data.name,
    description: parsed.data.description ?? null,
    links: parsed.data.links as Prisma.InputJsonValue,
    timeFormat: parsed.data.timeFormat,
    timeZone: parsed.data.timeZone,
    queuePlanningHorizonMinutes: parsed.data.queuePlanningHorizonMinutes,
    defaultMixInDurationMs: parsed.data.defaultMixInDurationMs,
    defaultMixOutDurationMs: parsed.data.defaultMixOutDurationMs,
    ...(parsed.data.playerTheme ? { playerTheme: parsed.data.playerTheme as Prisma.InputJsonValue } : {}),
  };

  const logoFile = req.file;
  const oldLogoKey = existing.logoKey;
  let newLogoKey: string | null = null;
  if (logoFile) {
    // Stored under the type its bytes have, never the client's claim; the logo is served publicly (lib/safeMedia.ts).
    const logoType = sniffImageType(logoFile.buffer);
    if (!logoType) {
      res.status(400).json({ error: UNSUPPORTED_IMAGE_ERROR });
      return;
    }
    newLogoKey = stationLogoKey(extensionFor("", logoType));
    await uploadObject(newLogoKey, logoFile.buffer, logoType);
    data.logoKey = newLogoKey;
    data.logoMimeType = logoType;
  } else if (parsed.data.removeLogo) {
    data.logoKey = null;
    data.logoMimeType = null;
  }

  try {
    const updated = await prisma.stationSettings.update({
      where: { id: existing.id },
      data: { ...data, updatedById: req.user!.id },
    });
    if (newLogoKey && oldLogoKey && oldLogoKey !== newLogoKey) {
      await deleteObject(oldLogoKey).catch(() => {});
    } else if (parsed.data.removeLogo && oldLogoKey) {
      await deleteObject(oldLogoKey).catch(() => {});
    }
    res.json(StationSettingsSchema.parse(toStationSettingsDTO(updated)));
  } catch (err) {
    if (newLogoKey) await deleteObject(newLogoKey).catch(() => {});
    throw err;
  }
});
