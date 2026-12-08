---
spoor_id: 4481765a-a306-4a1d-a463-ab0033c39785
adr: 28
title: "v0.7.0 stream contract names: settings/apply/heartbeat grouped by output key `hls`/`icecast`; PATCH body is a deep-partial merged into the saved row"
status: proposed
date: 2026-12-08
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m90]
tags: [v0-7-0, stream-settings, contract]
anchors: [packages/shared-types/src/dto/stream-settings.ts, packages/shared-types/src/nats/messages.ts, packages/shared-types/src/dto/public-stream.ts]
---
# v0.7.0 stream contract names: settings/apply/heartbeat grouped by output key `hls`/`icecast`; PATCH body is a deep-partial merged into the saved row

## Context
Version 0.7.0 delivers HLS and Icecast together, following the brief in `docs/briefs/v0.7.0-hls-and-icecast-together.md`. The 0.6 contract used a single `outputMode` column, and the database keeps the old HLS column names alongside the new Icecast fields. Existing 0.6 clients and encoders still send and expect the old shapes, so the new contract has to accept them during the transition.

## Decision
We will group the stream settings, apply status, heartbeat, and public stream payloads under `hls` and `icecast` keys. We will make `PATCH /settings/stream` accept a deep-partial body that is merged into the saved row, then validated as a whole.

## Consequences
- Each output's settings, state, and errors are reported and changed independently, and a PATCH can change one output without resending the other.
- `hlsWriterHealthy` is kept and now means every running output is healthy, so existing consumers still work.
- Trade-off: `z.preprocess` converts 0.6 shapes for settings, requests, heartbeats, and the public stream, and the API sends a flat 0.6 projection to 0.6 encoders, which adds compatibility code to maintain.
- Trade-off: the database holds both the old HLS column names and the new Icecast columns, and the `outputMode` column is dropped while the `StreamOutputMode` enum remains until phase 4.
- Follow-up: remove `dto/stream-settings-legacy.ts` in phase 2, once the encoder no longer needs to run a single output.
