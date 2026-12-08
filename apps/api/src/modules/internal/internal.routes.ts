import { randomUUID } from "node:crypto";
import { publicSongCoverArtUrl } from "../../lib/publicCoverArt.js";
import { Router } from "express";
import { Prisma, prisma } from "@spectado/database";
import {
  PlaybackDirectiveSchema,
  PlaybackFailedReportSchema,
  StreamSettingsSchema,
  resolveMixPoints,
  type PlaybackDirectiveDTO,
  type SilenceDirectiveDTO,
  type TrackDirectiveDTO,
} from "@spectado/shared-types";
import { isEpisodePlayed, resolvePodcastEpisodeForAir } from "../../lib/podcastEpisodeSelection.js";
import { getPresignedGetUrl } from "../../lib/storage.js";
import { proxyEpisodeAudio, signedEpisodeStreamUrl, verifyEpisodeStreamSignature } from "../podcasts/enclosureProxy.js";
import { logger } from "../../logger.js";
import { historySnapshot } from "./historySnapshot.js";
import { incrementSongPlayCountAndFire } from "../../scheduler/scheduleRuleScheduler.js";
import { ensureStreamSettings, toInternalStreamSettings } from "../settings/streamSettings.js";
import { ensureStationSettings } from "../settings/stationSettings.js";
import { internalBearer, internalSigned } from "../../middleware/routeAccess.js";

export const internalRoutes = Router();

// The encoder's on-air podcast stream (a plain ffmpeg input, so it can't send the bearer token): guarded
// by its own HMAC signature instead (internalSigned), every other /internal route by internalBearer(). The webserver refuses
// /api/internal/* outright, so only the compose network reaches it. See enclosureProxy.ts (ADR-0010).
internalRoutes.get("/podcast-episodes/:episodeId/stream", internalSigned(), async (req, res) => {
  const { episodeId } = req.params;
  if (!verifyEpisodeStreamSignature(episodeId, req.query.exp, req.query.sig)) {
    res.status(403).json({ error: "invalid or expired stream signature" });
    return;
  }
  const episode = await prisma.podcastEpisode.findUnique({
    where: { id: episodeId },
    select: { id: true, enclosureUrl: true, mimeType: true },
  });
  if (!episode) {
    res.status(404).json({ error: "episode not found" });
    return;
  }
  await proxyEpisodeAudio(episode, req, res, "encoder");
});

const claimInclude = {
  song: true,
  jingle: true,
  ad: true,
  voiceTrack: true,
  podcastEpisode: { include: { podcast: true } },
} satisfies Prisma.ScheduledItemInclude;
type ClaimedItem = Prisma.ScheduledItemGetPayload<{ include: typeof claimInclude }>;

const TRACK_URL_BUFFER_SECONDS = 120;
/** Bounds the cancelled (media-less) + skipped (podcast no longer eligible) rows per claim. */
const MAX_ORPHANS_CANCELLED_PER_CLAIM = 20;
/** Lifetime of a PODCAST directive's signed stream URL beyond the episode's own length -- ffmpeg reconnects
 * mid-episode reuse it, and the encoder's backstop can outlast durationMs (dynamic ad insertion). */
const PODCAST_STREAM_URL_EXTRA_TTL_MS = 24 * 3_600_000;

const PLAYBACK_MEDIA_KIND: Record<
  ClaimedItem["mediaKind"],
  "SONG" | "JINGLE" | "AD" | "VOICE_TRACK" | "PODCAST"
> = {
  SONG: "SONG",
  JINGLE: "JINGLE",
  AD: "AD",
  VOICE_TRACK: "VOICE_TRACK",
  PODCAST: "PODCAST",
};

function mediaOf(item: ClaimedItem) {
  return item.song ?? item.jingle ?? item.ad ?? item.voiceTrack ?? item.podcastEpisode;
}

/**
 * Claim-time re-validation of a PODCAST row (ADR-0010): the fill engine / schedule rule / manual add
 * planned a concrete episode, but "latest" must mean latest at air time and skipIfAlreadyPlayed must
 * catch an episode that aired via another path since planning. Returns the (possibly re-pointed) row,
 * or null = skip it.
 *  - podcast deactivated/deleted -> skip (fixed and dynamic alike)
 *  - fixed episode: skip only when skipIfAlreadyPlayed and it has aired (an unavailable one still plays)
 *  - RANDOM: keep the planned episode while it is still available (and unplayed under skip), else re-draw
 *  - LATEST / SECOND_LATEST: always re-resolve
 */
async function revalidatePodcastItem(tx: Prisma.TransactionClient, item: ClaimedItem): Promise<ClaimedItem | null> {
  const episode = item.podcastEpisode;
  if (!episode) return null;
  const podcast = episode.podcast;
  if (!podcast.isActive || podcast.deletedAt) return null;

  const selection = item.podcastSelection;
  if (selection === null) {
    if (item.skipIfAlreadyPlayed && (await isEpisodePlayed(tx, episode.id))) return null;
    return item;
  }

  if (
    selection === "RANDOM" &&
    episode.isAvailable &&
    !(item.skipIfAlreadyPlayed && (await isEpisodePlayed(tx, episode.id)))
  ) {
    return item;
  }

  const resolved = await resolvePodcastEpisodeForAir(tx, {
    podcastId: podcast.id,
    selection,
    skipIfAlreadyPlayed: item.skipIfAlreadyPlayed,
  });
  if (!resolved) return null;
  if (resolved.id === episode.id) return item;

  logger.info(
    { scheduledItemId: item.id, plannedEpisodeId: episode.id, episodeId: resolved.id, selection },
    "podcast item re-resolved at play time",
  );
  return tx.scheduledItem.update({
    where: { id: item.id },
    data: { podcastEpisodeId: resolved.id },
    include: claimInclude,
  });
}

/**
 * Atomically pops the next item to play and marks it PLAYED. There is no
 * separate "now playing" queue-row state (ScheduledItemStatus has no
 * PLAYING) -- being handed out for playback *is* "played" as far as the
 * queue table is concerned; the encoder/NATS status stream is the source of
 * truth for what's actually audible right now. Only one caller may ever
 * invoke this (the encoder's own advance-driven fetch) since it has a real
 * side effect -- see apps/encoder/src/api/apiClient.ts.
 *
 * Claim priority: due schedule-block items (`scheduledFor <= now`,
 * materialized by a ScheduleRule firing -- see apps/api/src/scheduler/) outrank
 * the manual queue (`scheduledFor: null`), which outranks clock-wheel-filled
 * items (`clockWheelStepId` set -- see apps/api/src/scheduler/clockWheelEngine.ts).
 * The clock-wheel tier is claimed strictly FIFO by `position`, deliberately NOT
 * gated on `scheduledFor <= now`: that field is only an *estimate* used when the
 * item was planned (for wheel-matching/horizon accounting), and real playback
 * timing drifts from the estimate (skips, manual queue insertions, etc.) --
 * gating on it here would risk a real silence gap the moment actual playback
 * runs ahead of the plan.
 */
async function findClaimCandidate(tx: Prisma.TransactionClient): Promise<ClaimedItem | null> {
  const due = await tx.scheduledItem.findFirst({
    where: { status: "PENDING", scheduledFor: { lte: new Date() }, clockWheelStepId: null },
    orderBy: [{ scheduledFor: "asc" }, { position: "asc" }],
    include: claimInclude,
  });
  const manual =
    due ??
    (await tx.scheduledItem.findFirst({
      where: { status: "PENDING", scheduledFor: null },
      orderBy: { position: "asc" },
      include: claimInclude,
    }));
  return (
    manual ??
    (await tx.scheduledItem.findFirst({
      where: { status: "PENDING", clockWheelStepId: { not: null } },
      orderBy: { position: "asc" },
      include: claimInclude,
    }))
  );
}

async function claimNextQueueItem(): Promise<ClaimedItem | null> {
  return prisma.$transaction(async (tx) => {
    // A media-less row (its Song/Jingle/Ad/VoiceTrack was deleted out from under it -- the FK is
    // ON DELETE SET NULL) must not be thrown on: that rolls back and leaves it PENDING as the queue
    // head forever (permanent dead air). Cancel it and move on to the next candidate instead. A PODCAST
    // row that is no longer eligible (podcast deactivated, skip-if-already-played, no episode left) is
    // marked SKIPPED the same way. Bounded so a pile of them can't blow the interactive-transaction
    // timeout -- past the cap the encoder just gets silence and retries, which handles the next batch.
    let next: ClaimedItem | null = null;
    for (let dropped = 0; ; dropped++) {
      const candidate = await findClaimCandidate(tx);
      if (!candidate) return null;
      if (!mediaOf(candidate)) {
        logger.warn({ scheduledItemId: candidate.id }, "queue item has no media attached (deleted?) -- cancelling it");
        await tx.scheduledItem.update({ where: { id: candidate.id }, data: { status: "CANCELLED" } });
      } else if (candidate.mediaKind === "PODCAST") {
        next = await revalidatePodcastItem(tx, candidate);
        if (next) break;
        logger.info(
          {
            scheduledItemId: candidate.id,
            podcastId: candidate.podcastEpisode?.podcastId,
            selection: candidate.podcastSelection,
            skipIfAlreadyPlayed: candidate.skipIfAlreadyPlayed,
          },
          "podcast item skipped at play time (podcast inactive / already played / no episode)",
        );
        await tx.scheduledItem.update({ where: { id: candidate.id }, data: { status: "SKIPPED" } });
      } else {
        next = candidate;
        break;
      }
      if (dropped + 1 >= MAX_ORPHANS_CANCELLED_PER_CLAIM) return null;
    }
    const media = mediaOf(next)!;

    const now = new Date();
    await tx.scheduledItem.update({
      where: { id: next.id },
      data: { status: "PLAYED", playedAt: now },
    });

    // Durable history for separation-rule / least-recently-played lookups (see
    // clockWheelEngine.ts) -- the only writer of this table. Playback here is
    // deterministic (no separate "still playing" state elsewhere tracks actual
    // completion), so endedAt/durationMs are derived from the media's own known
    // duration rather than closed out later by some other event.
    await tx.playbackHistoryEntry.create({
      data: {
        mediaKind: PLAYBACK_MEDIA_KIND[next.mediaKind],
        songId: next.songId,
        jingleId: next.jingleId,
        adId: next.adId,
        voiceTrackId: next.voiceTrackId,
        podcastEpisodeId: next.podcastEpisodeId,
        source: next.clockWheelStepId ? "CLOCK_WHEEL" : next.scheduleRuleId ? "SCHEDULED_ITEM" : "MANUAL",
        clockWheelStepId: next.clockWheelStepId,
        scheduledItemId: next.id,
        startedAt: now,
        endedAt: new Date(now.getTime() + media.durationMs),
        durationMs: media.durationMs,
        // title/artist plus the rights snapshots for the airplay report and listenersAtStart
        // (null until the listener collector registers -- see historySnapshot.ts).
        ...historySnapshot(next, media.title),
      },
    });

    return next;
  });
}

/** `settings` is fetched by the caller *before* the queue item is claimed: the claim commits
 * status=PLAYED + a history row, so nothing that can fail on the DB may run between claim and
 * response (otherwise the item is recorded as aired without ever being delivered). What remains
 * here is a pure local computation (SigV4 presigning does no I/O). */
async function toTrackDirective(
  item: ClaimedItem,
  settings: Awaited<ReturnType<typeof ensureStationSettings>>,
): Promise<TrackDirectiveDTO> {
  // PODCAST: a signed URL of this api's guarded stream proxy (pure HMAC, no I/O) -- never the publisher's
  // URL itself, so the encoder can't be pointed at an internal host (ADR-0010). Never crossfaded (hard
  // cut, like jingles/ads/voice tracks), so no mix points.
  if (item.mediaKind === "PODCAST" && item.podcastEpisode) {
    const episode = item.podcastEpisode;
    const expiresAt = new Date(Date.now() + 2 * episode.durationMs + PODCAST_STREAM_URL_EXTRA_TTL_MS);
    return {
      type: "track",
      requestId: randomUUID(),
      mediaKind: "PODCAST",
      mediaId: episode.id,
      title: episode.title,
      artist: episode.podcast.title,
      coverArtUrl: episode.podcast.imageKey ? `/public/podcasts/${episode.podcast.id}/image` : null,
      durationMs: episode.durationMs,
      durationEstimated: episode.durationEstimated,
      url: signedEpisodeStreamUrl(episode.id, expiresAt),
      urlExpiresAt: expiresAt.toISOString(),
      scheduledItemId: item.id,
      mixInPointMs: null,
      mixInDurationMs: null,
      mixOutPointMs: null,
      mixOutDurationMs: null,
    };
  }

  const media = item.song ?? item.jingle ?? item.ad ?? item.voiceTrack;
  if (!media) {
    throw new Error(`ScheduledItem ${item.id} has no song/jingle/ad/voiceTrack attached`);
  }

  const ttlSeconds = Math.ceil(media.durationMs / 1000) + TRACK_URL_BUFFER_SECONDS;
  const url = await getPresignedGetUrl(media.fileKey, ttlSeconds);

  // Only songs crossfade (see QueueController.beginCrossfade) -- jingles/ads
  // have their own hard-cut/ducking behavior, so they carry no mix points.
  const mixPoints =
    item.mediaKind === "SONG" && item.song
      ? resolveMixPoints(
          {
            durationMs: item.song.durationMs,
            mixInPointMs: item.song.mixInPointMs,
            mixInDurationMs: item.song.mixInDurationMs,
            mixOutPointMs: item.song.mixOutPointMs,
            mixOutDurationMs: item.song.mixOutDurationMs,
          },
          settings,
        )
      : null;

  return {
    type: "track",
    requestId: randomUUID(),
    mediaKind: item.mediaKind,
    mediaId: item.songId ?? item.jingleId ?? item.adId ?? item.voiceTrackId ?? "",
    title: media.title,
    artist: item.song?.artist ?? null,
    // Only songs carry cover art in the schema -- streamed (not a direct S3 URL). This ends up in the
    // public now-playing, so it must be the public route: the library's /library/songs/:id/cover-art
    // needs a manager login and the player got a 401 for it.
    coverArtUrl: item.song?.coverArtKey && item.songId ? publicSongCoverArtUrl(item.songId) : null,
    durationMs: media.durationMs,
    url,
    urlExpiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    scheduledItemId: item.id,
    mixInPointMs: mixPoints?.mixInPointMs ?? null,
    mixInDurationMs: mixPoints?.mixInDurationMs ?? null,
    mixOutPointMs: mixPoints?.mixOutPointMs ?? null,
    mixOutDurationMs: mixPoints?.mixOutDurationMs ?? null,
  };
}

/**
 * The encoder reports a claimed PODCAST item whose stream never produced audio (QueueSource "ended" with
 * failed=true: publisher 503, DNS failure, the proxy refusing a live stream, ...). The claim already wrote
 * a history row, which would make every later skip-if-already-played rule treat the episode as aired --
 * and LATEST never falls back, so the newest episode would never air. Undo it: delete the row's history
 * entry and mark it SKIPPED. Idempotent; anything but a PLAYED PODCAST row is ignored.
 */
internalRoutes.post("/playback/failed", internalBearer(), async (req, res) => {
  const parsed = PlaybackFailedReportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }
  const { scheduledItemId } = parsed.data;
  const undone = await prisma.$transaction(async (tx) => {
    const item = await tx.scheduledItem.findUnique({
      where: { id: scheduledItemId },
      select: { mediaKind: true, status: true },
    });
    if (!item || item.mediaKind !== "PODCAST" || item.status !== "PLAYED") return false;
    await tx.playbackHistoryEntry.deleteMany({ where: { scheduledItemId } });
    await tx.scheduledItem.update({ where: { id: scheduledItemId }, data: { status: "SKIPPED" } });
    return true;
  });
  if (undone) logger.info({ scheduledItemId }, "podcast item never produced audio -- history row dropped, marked SKIPPED");
  res.status(204).end();
});

// Fetched by the encoder (apps/encoder/src/api/apiClient.ts) at boot and on
// "Apply and Restart" (radio.encoder.cmd.output.reload) to build its output pipeline --
// an on-demand read, not a poll. The body is validated against the 0.7 schema but sent with the 0.6 flat projection
// next to the groups (toInternalStreamSettings), for an encoder that is still 0.6 during an upgrade.
internalRoutes.get("/stream-settings", internalBearer(), async (_req, res) => {
  const body = toInternalStreamSettings(await ensureStreamSettings());
  StreamSettingsSchema.parse(body);
  res.json(body);
});

internalRoutes.get("/playback/next", internalBearer(), async (_req, res) => {
  const settings = await ensureStationSettings();
  const claimed = await claimNextQueueItem();

  let directive: PlaybackDirectiveDTO;
  if (claimed) {
    directive = await toTrackDirective(claimed, settings);

    // Best-effort: a scheduler hiccup here must never break the encoder's next-track
    // fetch. Songs only, per the confirmed "each X songs played" scope.
    if (claimed.mediaKind === "SONG") {
      incrementSongPlayCountAndFire(new Date()).catch((err: unknown) => {
        logger.error({ err }, "failed to increment play-count schedule rules");
      });
    }
  } else {
    const silence: SilenceDirectiveDTO = {
      type: "silence",
      requestId: randomUUID(),
      reason: "queue-empty",
      retryAfterMs: 5000,
    };
    directive = silence;
  }

  res.json(PlaybackDirectiveSchema.parse(directive));
});
