import { Prisma, prisma, type ScheduleTriggerType } from "@spectado/database";
import { isEpisodePlayed, resolvePodcastEpisodeForAir } from "../lib/podcastEpisodeSelection.js";
import { logger } from "../logger.js";
import { publishAdvanceCommand } from "../nats/publishers.js";
import { isTimeTriggerDue } from "./triggerEngine.js";

const ruleWithItemsInclude = {
  items: { orderBy: { order: "asc" } },
} satisfies Prisma.ScheduleRuleInclude;

type RuleWithItems = Prisma.ScheduleRuleGetPayload<{ include: typeof ruleWithItemsInclude }>;
type RuleItem = RuleWithItems["items"][number];
type Materialized = { item: RuleItem; podcastEpisodeId: string | null };

const TIME_TRIGGERED_TYPES: ScheduleTriggerType[] = ["ONE_TIME", "WEEKLY", "INTERVAL"];

/** Advances a rule's trigger bookkeeping (lastTriggeredAt, counter reset, one-time
 * deactivation) without materializing anything -- used when a fire is skipped outright. */
async function advanceRuleWithoutFiring(rule: RuleWithItems, now: Date): Promise<void> {
  await prisma.scheduleRule.update({
    where: { id: rule.id },
    data: {
      lastTriggeredAt: now,
      playsSinceLastTrigger: 0,
      isActive: rule.triggerType === "ONE_TIME" ? false : rule.isActive,
    },
  });
}

/**
 * Which of the rule's items to queue this occurrence, in order:
 *  - library media: kept while it still has media attached (a ScheduleRuleItem whose media was deleted
 *    -- FK ON DELETE SET NULL -- would otherwise materialize as a media-less queue row every firing).
 *  - PODCAST, dynamic (podcastSelection): resolved now (also re-resolved at play time); with
 *    skipIfAlreadyPlayed an aired-or-already-queued episode skips the item (no fallback to older).
 *  - PODCAST, fixed (podcastEpisodeId): skipped while the podcast is inactive/deleted, or when
 *    skipIfAlreadyPlayed and the episode has aired.
 * A skipped podcast item only drops THAT item, never the rest of the block.
 */
async function materializeItems(rule: RuleWithItems): Promise<Materialized[]> {
  const result: Materialized[] = [];
  let orphaned = 0;
  for (const item of rule.items) {
    if (item.mediaKind !== "PODCAST") {
      if (item.songId ?? item.jingleId ?? item.adId ?? item.voiceTrackId) result.push({ item, podcastEpisodeId: null });
      else orphaned++;
      continue;
    }

    let episodeId: string | null = null;
    if (item.podcastId && item.podcastSelection) {
      const episode = await resolvePodcastEpisodeForAir(prisma, {
        podcastId: item.podcastId,
        selection: item.podcastSelection,
        skipIfAlreadyPlayed: item.skipIfAlreadyPlayed,
      });
      episodeId = episode?.id ?? null;
    } else if (item.podcastId && item.podcastEpisodeId) {
      const podcast = await prisma.podcast.findFirst({
        where: { id: item.podcastId, isActive: true, deletedAt: null },
        select: { id: true },
      });
      const skip = !podcast || (item.skipIfAlreadyPlayed && (await isEpisodePlayed(prisma, item.podcastEpisodeId)));
      episodeId = skip ? null : item.podcastEpisodeId;
    }

    if (episodeId) {
      result.push({ item, podcastEpisodeId: episodeId });
    } else {
      logger.info(
        { ruleId: rule.id, itemId: item.id, podcastId: item.podcastId },
        "podcast rule item skipped (podcast inactive / already played / no episode)",
      );
    }
  }
  if (orphaned > 0) {
    logger.warn(
      { ruleId: rule.id, skipped: orphaned },
      "schedule rule has items with no media attached (deleted?) -- skipping them",
    );
  }
  return result;
}

/** Materializes one ScheduledItem per ScheduleRuleItem (in order), then -- for AT_TIME
 * insertion -- forces an immediate advance so the encoder pulls it right away instead of
 * waiting for the current item to finish. Reuses the exact same claim/advance machinery
 * the manual queue already relies on (see internal/playback/next).
 *
 * If the *previous* firing's items are still sitting PENDING (unclaimed -- e.g. a recurring
 * INTERVAL rule outpacing actual playback), this occurrence is skipped rather than piling up
 * a second batch behind the first: the rule's bookkeeping still advances (so it doesn't retry
 * every tick and doesn't fall permanently behind either), it just doesn't materialize anything
 * this time. ExternalStream doesn't need the equivalent check -- its own status machine
 * (only SCHEDULED/STOPPED rows are re-evaluated, never PLAYING) already prevents overlap. */
async function fireScheduleRule(rule: RuleWithItems, now: Date): Promise<void> {
  const stillPending = await prisma.scheduledItem.findFirst({
    where: { scheduleRuleId: rule.id, status: "PENDING" },
    select: { id: true },
  });
  if (stillPending) {
    logger.warn(
      { ruleId: rule.id, ruleName: rule.name },
      "schedule rule due again before its previous occurrence was played -- skipping this occurrence",
    );
    await advanceRuleWithoutFiring(rule, now);
    return;
  }

  const items = await materializeItems(rule);
  if (items.length === 0) {
    // Nothing to play this occurrence (deleted media, or every podcast item skipped) -- return before
    // the AT_TIME advance below: an all-skipped rule must not cut what's currently on air.
    await advanceRuleWithoutFiring(rule, now);
    return;
  }

  await prisma.$transaction(async (tx) => {
    for (const [index, { item, podcastEpisodeId }] of items.entries()) {
      await tx.scheduledItem.create({
        data: {
          scheduledFor: now,
          position: index,
          mediaKind: item.mediaKind,
          songId: item.songId,
          jingleId: item.jingleId,
          adId: item.adId,
          voiceTrackId: item.voiceTrackId,
          podcastEpisodeId,
          podcastSelection: item.mediaKind === "PODCAST" ? item.podcastSelection : null,
          skipIfAlreadyPlayed: item.mediaKind === "PODCAST" ? item.skipIfAlreadyPlayed : false,
          status: "PENDING",
          scheduleRuleId: rule.id,
          createdById: rule.createdById,
        },
      });
    }

    await tx.scheduleRule.update({
      where: { id: rule.id },
      data: {
        lastTriggeredAt: now,
        playsSinceLastTrigger: 0,
        isActive: rule.triggerType === "ONE_TIME" ? false : rule.isActive,
      },
    });
  });

  logger.info({ ruleId: rule.id, itemCount: items.length }, "schedule rule fired");

  if (rule.insertionMode === "AT_TIME") {
    await publishAdvanceCommand({ requestedBy: null, reason: "scheduled", userId: null });
  }
}

/** Checked on every scheduler tick for the 3 time-based trigger types. */
export async function evaluateScheduleRules(now: Date): Promise<void> {
  const rules = await prisma.scheduleRule.findMany({
    where: { isActive: true, triggerType: { in: TIME_TRIGGERED_TYPES } },
    include: ruleWithItemsInclude,
  });

  for (const rule of rules) {
    if (!isTimeTriggerDue(rule, now)) continue;
    try {
      await fireScheduleRule(rule, now);
    } catch (err) {
      logger.error({ err, ruleId: rule.id }, "failed to fire schedule rule");
    }
  }
}

/** Event-driven (not tick-based): called from internal/playback/next after every claimed
 * SONG, per the user-confirmed scope ("each X songs played" counts SONG media kind only). */
export async function incrementSongPlayCountAndFire(now: Date): Promise<void> {
  const rules = await prisma.scheduleRule.findMany({
    where: { isActive: true, triggerType: "PLAY_COUNT" },
    include: ruleWithItemsInclude,
  });

  for (const rule of rules) {
    const playsSinceLastTrigger = rule.playsSinceLastTrigger + 1;
    if (rule.everyNPlays !== null && playsSinceLastTrigger >= rule.everyNPlays) {
      try {
        await fireScheduleRule(rule, now);
      } catch (err) {
        logger.error({ err, ruleId: rule.id }, "failed to fire play-count schedule rule");
      }
    } else {
      await prisma.scheduleRule.update({ where: { id: rule.id }, data: { playsSinceLastTrigger } });
    }
  }
}
