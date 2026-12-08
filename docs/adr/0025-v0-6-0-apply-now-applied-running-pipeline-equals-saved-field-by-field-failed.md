---
spoor_id: 4a83c47e-46b6-4ccc-b86a-819b915890d9
adr: 25
title: 'v0.6.0 Apply now: "applied" = running pipeline equals saved field by field; failed reloads have fixed outcomes'
status: proposed
date: 2026-12-08
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m78]
tags: [v0-6-0, icecast, stream-settings]
anchors: [apps/encoder/src/process/outputReloader.ts, apps/api/src/modules/settings/applyStatus.ts, apps/api/src/modules/settings/streamSettings.routes.ts]
---
# v0.6.0 Apply now: "applied" = running pipeline equals saved field by field; failed reloads have fixed outcomes

## Context
The encoder's heartbeat carries the running settings and any output error, so the API can compare them with the saved settings. Comparing `updatedAt` timestamps is unreliable because an Icecast refusal leaves `updatedAt` equal while the mode differs. Each reload failure has a fixed outcome.

## Decision
We will treat settings as applied only when the running pipeline matches the saved settings field by field. The `streamPipelineDifferences` comparison always checks mode, codec, and bitrates, and checks HLS-only fields only when HLS is saved.

## Consequences
- The status reflects what the encoder is actually running, so a refused Icecast output is reported as not applied.
- Saving identical settings causes no pipeline swap and no listener drop.
- Every apply attempt is audited explicitly with its result.
- Trade-off: A new pipeline that is not healthy within 10 seconds stays in place and retries instead of rolling back.
- Trade-off: Apply requests time out after 25 seconds and return 504.

## Alternatives considered
- Comparing `updatedAt` timestamps: rejected, because an Icecast refusal leaves `updatedAt` equal while the mode differs.
- Rolling back an unhealthy new pipeline: rejected, because the new pipeline is what was saved.
