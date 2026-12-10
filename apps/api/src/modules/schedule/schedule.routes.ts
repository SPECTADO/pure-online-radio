import { Router } from "express";
import { Prisma, prisma } from "@spectado/database";
import {
  PODCAST_SELECTION_LABELS,
  ScheduleRuleSchema,
  UpsertScheduleRuleRequestSchema,
  type ScheduleRuleItemDTO,
  type ScheduleRuleItemInputDTO,
} from "@spectado/shared-types";
import { findMedia } from "../../lib/media.js";
import { logger } from "../../logger.js";
import { PODCAST_FALLBACK_DURATION_MS } from "../podcasts/constants.js";
import { triggerBookkeepingOnEdit, triggerFromPrisma, triggerToPrismaData } from "../../lib/scheduleTrigger.js";
import { queueEntryInclude, toQueueEntryDTOs } from "../queue/queue.routes.js";
import { allow, authOnly } from "../../middleware/routeAccess.js";

export const scheduleRoutes = Router();

const ruleInclude = {
  items: {
    orderBy: { order: "asc" },
    include: {
      song: true,
      jingle: true,
      ad: true,
      voiceTrack: true,
      podcast: { select: { id: true, title: true } },
      podcastEpisode: true,
    },
  },
} satisfies Prisma.ScheduleRuleInclude;

type RuleWithItems = Prisma.ScheduleRuleGetPayload<{ include: typeof ruleInclude }>;

/** Its underlying Song/Jingle/Ad/VoiceTrack can be deleted out from under a still-referenced
 * ScheduleRuleItem (the FK is ON DELETE SET NULL, not a delete guard) -- an item like that is
 * dropped from the rule's DTO (with a warning) rather than throwing and 500ing the whole list;
 * the manager can still see/edit/delete the rule and just re-pick a replacement item. */
function toScheduleRuleDTO(rule: RuleWithItems) {
  const items: ScheduleRuleItemDTO[] = [];
  for (const item of rule.items) {
    if (item.mediaKind === "PODCAST") {
      // podcastId can't really go null (podcasts are only soft-deleted) -- defensive, like orphans below.
      // A fixed item shows its episode; a dynamic one its selection label + the fallback estimate.
      const podcast = item.podcast;
      const episode = item.podcastEpisode;
      if (!podcast || (!item.podcastSelection && !episode)) {
        logger.warn(
          { ruleId: rule.id, itemId: item.id },
          "podcast ScheduleRuleItem has no podcast/episode attached -- omitting from response",
        );
        continue;
      }
      items.push({
        id: item.id,
        order: item.order,
        mediaKind: item.mediaKind,
        mediaId: podcast.id,
        title: item.podcastSelection ? PODCAST_SELECTION_LABELS[item.podcastSelection] : episode!.title,
        artist: podcast.title,
        durationMs: item.podcastSelection ? PODCAST_FALLBACK_DURATION_MS : episode!.durationMs,
        podcastEpisodeId: item.podcastSelection ? null : episode!.id,
        podcastSelection: item.podcastSelection,
        skipIfAlreadyPlayed: item.skipIfAlreadyPlayed,
        durationEstimated: item.podcastSelection ? true : episode!.durationEstimated,
      });
      continue;
    }

    const media = item.song ?? item.jingle ?? item.ad ?? item.voiceTrack;
    if (!media) {
      logger.warn(
        { ruleId: rule.id, itemId: item.id },
        "ScheduleRuleItem has no song/jingle/ad/voiceTrack attached (its media was likely deleted) -- omitting from response",
      );
      continue;
    }
    items.push({
      id: item.id,
      order: item.order,
      mediaKind: item.mediaKind,
      mediaId: item.songId ?? item.jingleId ?? item.adId ?? item.voiceTrackId ?? "",
      title: media.title,
      artist: item.song?.artist ?? null,
      durationMs: media.durationMs,
      podcastEpisodeId: null,
      podcastSelection: null,
      skipIfAlreadyPlayed: false,
      durationEstimated: false,
    });
  }

  return {
    id: rule.id,
    name: rule.name,
    isActive: rule.isActive,
    lastTriggeredAt: rule.lastTriggeredAt?.toISOString() ?? null,
    items,
    ...triggerFromPrisma(rule),
  };
}

// Registered before "/:id" so it isn't shadowed as an id lookup.
scheduleRoutes.get("/upcoming", authOnly(), async (_req, res) => {
  const items = await prisma.scheduledItem.findMany({
    where: { status: "PENDING", scheduledFor: { not: null }, scheduleRuleId: { not: null } },
    include: queueEntryInclude,
    orderBy: [{ scheduledFor: "asc" }, { position: "asc" }],
    take: 50,
  });
  res.json(toQueueEntryDTOs(items));
});

scheduleRoutes.get("/", authOnly(), async (_req, res) => {
  const rules = await prisma.scheduleRule.findMany({ include: ruleInclude, orderBy: { createdAt: "desc" } });
  res.json(rules.map((rule) => ScheduleRuleSchema.parse(toScheduleRuleDTO(rule))));
});

scheduleRoutes.get("/:id", authOnly(), async (req, res) => {
  const rule = await prisma.scheduleRule.findUnique({ where: { id: req.params.id }, include: ruleInclude });
  if (!rule) {
    res.status(404).json({ error: "schedule rule not found" });
    return;
  }
  res.json(ScheduleRuleSchema.parse(toScheduleRuleDTO(rule)));
});

/** Validates every item's media exists and is active (PODCAST: the podcast exists, isn't deleted, is
 * active, and a fixed episode belongs to it); returns false after sending the first validation error
 * response, true if everything checked out. */
async function validateItems(items: ScheduleRuleItemInputDTO[], res: import("express").Response): Promise<boolean> {
  for (const item of items) {
    if (item.mediaKind === "PODCAST") {
      const podcast = await prisma.podcast.findFirst({ where: { id: item.mediaId, deletedAt: null } });
      if (!podcast) {
        res.status(404).json({ error: `podcast not found: ${item.mediaId}` });
        return false;
      }
      if (!podcast.isActive) {
        res.status(400).json({ error: `podcast is not active: ${item.mediaId}` });
        return false;
      }
      if (item.podcastEpisodeId) {
        const episode = await prisma.podcastEpisode.findFirst({
          where: { id: item.podcastEpisodeId, podcastId: podcast.id },
          select: { id: true },
        });
        if (!episode) {
          res.status(404).json({ error: `episode not found: ${item.podcastEpisodeId}` });
          return false;
        }
      }
      continue;
    }

    const media = await findMedia(item.mediaKind, item.mediaId);
    if (!media) {
      res.status(404).json({ error: `${item.mediaKind.toLowerCase()} not found: ${item.mediaId}` });
      return false;
    }
    if (!media.isActive) {
      res.status(400).json({ error: `${item.mediaKind.toLowerCase()} is not active: ${item.mediaId}` });
      return false;
    }
  }
  return true;
}

function toRuleItemCreate(item: ScheduleRuleItemInputDTO, index: number) {
  const isPodcast = item.mediaKind === "PODCAST";
  return {
    order: index,
    mediaKind: item.mediaKind,
    songId: item.mediaKind === "SONG" ? item.mediaId : undefined,
    jingleId: item.mediaKind === "JINGLE" ? item.mediaId : undefined,
    adId: item.mediaKind === "AD" ? item.mediaId : undefined,
    voiceTrackId: item.mediaKind === "VOICE_TRACK" ? item.mediaId : undefined,
    podcastId: isPodcast ? item.mediaId : undefined,
    podcastEpisodeId: isPodcast ? item.podcastEpisodeId : undefined,
    podcastSelection: isPodcast ? item.podcastSelection : undefined,
    skipIfAlreadyPlayed: isPodcast ? item.skipIfAlreadyPlayed : false,
  };
}

scheduleRoutes.post("/", allow("rules.manage"), async (req, res) => {
  const parsed = UpsertScheduleRuleRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const { name, isActive, items, ...trigger } = parsed.data;
  if (!(await validateItems(items, res))) return;

  const rule = await prisma.scheduleRule.create({
    data: {
      name,
      isActive,
      ...triggerToPrismaData(trigger),
      createdById: req.user!.id,
      items: {
        create: items.map((item, index) => toRuleItemCreate(item, index)),
      },
    },
    include: ruleInclude,
  });

  res.status(201).json(ScheduleRuleSchema.parse(toScheduleRuleDTO(rule)));
});

scheduleRoutes.patch("/:id", allow("rules.manage"), async (req, res) => {
  const existing = await prisma.scheduleRule.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: "schedule rule not found" });
    return;
  }

  const parsed = UpsertScheduleRuleRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const { name, isActive, items, ...trigger } = parsed.data;
  if (!(await validateItems(items, res))) return;

  const rule = await prisma.$transaction(async (tx) => {
    await tx.scheduleRuleItem.deleteMany({ where: { scheduleRuleId: existing.id } });
    return tx.scheduleRule.update({
      where: { id: existing.id },
      data: {
        name,
        isActive,
        ...triggerToPrismaData(trigger),
        ...triggerBookkeepingOnEdit(existing, trigger),
        items: {
          create: items.map((item, index) => toRuleItemCreate(item, index)),
        },
      },
      include: ruleInclude,
    });
  });

  res.json(ScheduleRuleSchema.parse(toScheduleRuleDTO(rule)));
});

scheduleRoutes.delete("/:id", allow("rules.manage"), async (req, res) => {
  const existing = await prisma.scheduleRule.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ error: "schedule rule not found" });
    return;
  }

  await prisma.scheduleRule.delete({ where: { id: existing.id } });
  res.status(204).send();
});
