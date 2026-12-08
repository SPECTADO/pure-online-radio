import { Router } from "express";
import { prisma } from "@spectado/database";
import {
  NowPlayingSchema,
  PUBLIC_STREAM_MAX_AGE_SEC,
  PublicStreamSchema,
  StationSettingsSchema,
  type NowPlayingDTO,
} from "@spectado/shared-types";
import { publicRateLimit } from "../../middleware/rateLimit.js";
import { getObjectStream } from "../../lib/storage.js";
import { getNowPlaying } from "../nowPlaying/nowPlayingCache.js";
import { ensureStationSettings, toStationSettingsDTO } from "../settings/stationSettings.js";
import { pipeObjectToResponse } from "../../lib/streamAudioResponse.js";
import { publicRoute, reviewedMiddleware } from "../../middleware/routeAccess.js";
import { getPublicStream } from "./publicStream.js";

export const publicRoutes = Router();

publicRoutes.use(reviewedMiddleware(publicRateLimit));

const FALLBACK_NOW_PLAYING: NowPlayingDTO = {
  isLive: false,
  type: "silence",
  title: null,
  artist: null,
  album: null,
  coverArtUrl: null,
  startedAt: null,
  durationMs: null,
  mode: "LIVE",
};

publicRoutes.get("/now-playing", publicRoute(), async (_req, res) => {
  const cached = await getNowPlaying();
  res.json(NowPlayingSchema.parse(cached ?? FALLBACK_NOW_PLAYING));
});

publicRoutes.get("/station", publicRoute(), async (_req, res) => {
  const settings = await ensureStationSettings();
  res.json(StationSettingsSchema.parse(toStationSettingsDTO(settings)));
});

// The output listeners should open (v0.6.0): HLS or the two Icecast mounts. The player and the panel's Stream
// Monitor poll it to follow an output switch without a page reload; the short max-age keeps that switch visible
// within their ~30 s poll while letting a browser or CDN absorb bursts.
publicRoutes.get("/stream", publicRoute(), async (_req, res) => {
  const stream = await getPublicStream();
  res.setHeader("Cache-Control", `public, max-age=${PUBLIC_STREAM_MAX_AGE_SEC}`);
  res.json(PublicStreamSchema.parse(stream));
});

// Streamed (not a direct S3 URL, which a browser can never reach) --
// same reasoning as the library's cover-art routes, just public + singleton.
publicRoutes.get("/station/logo", publicRoute(), async (_req, res) => {
  const settings = await prisma.stationSettings.findFirst({ select: { logoKey: true } });
  if (!settings?.logoKey) {
    res.status(404).json({ error: "no station logo set" });
    return;
  }

  const { body, contentType } = await getObjectStream(settings.logoKey);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "public, max-age=300");
  await pipeObjectToResponse(body, res);
});

// A song's cover art for listeners: now-playing points here (lib/publicCoverArt.ts) because the library's own
// /library/songs/:id/cover-art route needs a manager login. Cover art is public by nature (it is shown on air).
publicRoutes.get("/songs/:id/cover-art", publicRoute(), async (req, res) => {
  const song = await prisma.song.findUnique({
    where: { id: req.params.id },
    select: { coverArtKey: true },
  });
  if (!song?.coverArtKey) {
    res.status(404).json({ error: "no cover art for this song" });
    return;
  }

  const { body, contentType } = await getObjectStream(song.coverArtKey);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "public, max-age=300");
  await pipeObjectToResponse(body, res);
});

// The Garage copy of a podcast's cover image (podcastIngest.ts syncPodcastImage) -- public because the
// player renders it as coverArtUrl while an episode is on air. Same pattern as /station/logo.
publicRoutes.get("/podcasts/:id/image", publicRoute(), async (req, res) => {
  const podcast = await prisma.podcast.findUnique({
    where: { id: req.params.id },
    select: { imageKey: true, imageMimeType: true },
  });
  if (!podcast?.imageKey) {
    res.status(404).json({ error: "no podcast image" });
    return;
  }

  const { body, contentType } = await getObjectStream(podcast.imageKey);
  res.setHeader("Content-Type", podcast.imageMimeType ?? contentType);
  res.setHeader("Cache-Control", "public, max-age=300");
  await pipeObjectToResponse(body, res);
});
