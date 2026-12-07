---
spoor_id: 97287912-efb2-4a13-bcdf-61aa43acc06b
adr: 10
title: Podcast episodes are streamed directly from the publisher's enclosure URL, not cached in Garage
status: accepted
date: 2026-12-07
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m28]
tags: [podcast, encoder, playback]
anchors: [packages/database/prisma/schema.prisma, packages/shared-types/src/dto/playback-directive.ts, apps/api/src/modules/podcasts/enclosureProxy.ts, apps/api/src/lib/safeFetch.ts]
---
# Podcast episodes are streamed directly from the publisher's enclosure URL, not cached in Garage

## Context
The owner asked for podcasts (RSS feeds) as a source that can go into the playlist: the newest episode through
rotation rules or a direct "add to queue", a random episode and the second-newest (newest - 1) through rotation
rules, and any episode added to the queue by hand. "Rotation rules" means both clock-wheel steps and Schedule rules.
Every other on-air source (songs, jingles, ads, voice tracks) is an uploaded file in Garage that the encoder reads
through a presigned URL. A podcast episode is a file on a third-party CDN, often 30-60 min and 30-100 MB, published
on the podcast's own schedule. Its duration is only what the feed claims (`itunes:duration`) or an estimate.

Decided by the owner (Ladislav Soukup) on 2026-12-07: episodes are streamed from the publisher, rules and steps get a
per-item "skip if already played" toggle, and both clock wheels and Schedule rules can use podcasts. The proxy
refinement below was made by the agent workflow after review, on the basis of that decision.

## Decision
We will stream podcast episodes directly from the publisher's enclosure URL and will not cache them in Garage.

Selection modes (`PodcastEpisodeSelection`): `LATEST`, `SECOND_LATEST` (newest - 1) and `RANDOM` in clock-wheel steps
and schedule-rule items. A fixed `podcastEpisodeId` is possible in schedule-rule items and manual adds, and a manual
add can also use a selection mode (the panel offers `LATEST`). Only episodes still in the feed count for the dynamic modes. Each step, rule item and
queue row carries its own `skipIfAlreadyPlayed` flag. When it is on and the resolved episode has already aired, the
item is skipped. It never falls back to an older episode. `RANDOM` with the flag on picks only from unplayed episodes.

The stream goes through the api: the encoder is handed a signed URL of the api's stream proxy
(`GET /internal/podcast-episodes/:id/stream`, HMAC with `ENCODER_CALLBACK_TOKEN`), which fetches the enclosure through
`safeFetch`. The encoder never opens a feed-supplied URL itself. (Refined 2026-12-07 after review: a feed is
third-party input and the encoder sits on the internal `data` network, where ffmpeg would follow redirects and HLS
playlist segment URLs on its own -- a blind SSRF into Postgres/Redis/Garage/NATS. Nothing is cached either way.)

## Consequences
- Easier: no episode files are stored, so podcasts consume no Garage storage.
- Trade-off: on-air playback depends on the publisher's CDN being available.
- Trade-off: durations may be estimates rather than exact values.
- Trade-off: the encoder needs remote-URL reconnect and fallback handling.
- Every publisher fetch (feed, cover image, preview, on-air audio) passes one private-network guard on every
  redirect hop (`PODCAST_ALLOW_PRIVATE_NETWORKS`, default off). The proxy forwards byte ranges and mirrors the
  publisher's range support; it refuses live streams (`icy-*` headers) and playlists. ffmpeg runs with
  `-max_redirects 0`, a demuxer whitelist and without `-reconnect_streamed` (a non-seekable episode would restart from
  byte 0 after a drop). Residual risk: DNS rebinding between the guard's lookup and undici's own resolution.
- Episode audio passes through the api process (a few hundred kbit/s per on-air stream); an api restart mid-episode
  makes ffmpeg reconnect by byte range (or end the episode when the publisher has no range support).
- Durations are only the feed's claim or an estimate: an episode plays to its natural EOF, now-playing always flags a
  podcast `durationEstimated`, ASAP external streams wait for it to end, and the backstop is bounded (claimed
  duration + max(10 min, 25 %); estimated: 3x within 90 min - 4 h).
- "Skip if already played" means *aired* (a `PlaybackHistoryEntry` exists) and never falls back to an older episode.
  Only the clock-wheel fill engine also counts pending rows, for its own plan-time de-dup; schedule rules firing,
  manual adds and the claim do not. Dynamic picks are re-resolved at claim time. A stream that never produced audio
  is reported back by the encoder (`POST /internal/playback/failed`), which drops its history row and marks the row
  SKIPPED, so a publisher hiccup can't make the newest episode count as aired.
- Episodes that leave the feed are kept (unavailable: excluded from rotations, still queueable by hand); the newest
  1000 such per podcast are kept, older unreferenced ones pruned. Podcasts are soft-deleted so history keeps them.

## Alternatives considered
- Download the newest N episodes into Garage. Rejected by the owner: playback would not depend on the CDN and
  durations would be exact, but it costs storage (tens of MB per episode per podcast) and needs a download worker,
  retention rules and a "not downloaded yet" state. RANDOM over the whole back catalogue and hand-picked old episodes
  would also need on-demand downloads.
- Hybrid cache-on-demand (download when first queued, evict later). Rejected: it has all the storage and lifecycle
  machinery of the download option, and a "latest" pick re-resolved at claim time can still miss the cache, so the
  CDN dependency remains anyway.
- Encoder fetches the enclosure URL itself (the first implementation): no api in the audio path, but no way to
  guard redirect hops or playlist fan-out from inside the trust boundary.
