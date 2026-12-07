---
spoor_id: 4361339c-ac7b-470e-ba46-40d75e6c19a5
adr: 12
title: On-air podcast audio goes through the api's signed stream proxy; the encoder never opens a feed-supplied URL
status: accepted
date: 2026-12-07
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m34]
tags: [podcast, security, encoder]
anchors: [apps/api/src/modules/podcasts/enclosureProxy.ts, apps/api/src/modules/internal/internal.routes.ts, apps/encoder/src/sources/queueSource.ts]
---
# On-air podcast audio goes through the api's signed stream proxy; the encoder never opens a feed-supplied URL

## Context
Podcast feeds are third-party input, and the encoder sits on the data network. ffmpeg follows redirects and HLS segment URLs on its own, so a feed-supplied URL could reach private hosts (blind SSRF). A check at ingest or claim time cannot cover redirect hops inside ffmpeg. This refines ADR-0010: podcast audio is still streamed and never cached.

## Decision
We will have the encoder fetch on-air podcast audio only through a signed API endpoint, `/internal/podcast-episodes/:id/stream`, which uses an HMAC with `exp` and `sig` keyed by the encoder callback token. The API fetches the enclosure itself, so the encoder never opens a feed-supplied URL.

## Consequences
- Trade-off: audio takes an extra hop through the API, and live `icy-*` streams and playlists are refused.
- The API fetches via `safeFetch`, which applies a private-network guard on every redirect hop, and mirrors `Accept-Ranges` (`apps/api/src/modules/podcasts/enclosureProxy.ts`, `apps/api/src/modules/internal/internal.routes.ts`).
- ffmpeg runs with `-max_redirects 0`, `-format_whitelist`, and without `-reconnect_streamed`, which limits its own network behaviour (`apps/encoder/src/sources/queueSource.ts`).
- Skipping an already-played episode counts as aired and is recorded as a history row. Pending rows matter only for the fill engine's plan-time de-duplication.
- Podcasts that never produce audio are reported via `POST /internal/playback/failed`, which drops the history row and sets the row to SKIPPED.

## Alternatives considered
- Ingest- or claim-time `assertPublicHttpUrl` check only: rejected because it cannot cover redirect hops inside ffmpeg.
