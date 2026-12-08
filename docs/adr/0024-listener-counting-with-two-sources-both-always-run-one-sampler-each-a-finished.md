---
spoor_id: 38326089-0e09-43ef-911b-25bfaf1f04d7
adr: 24
title: "Listener counting with two sources: both always run, one sampler each; a finished minute is taken whole from the source active at its last reading"
status: proposed
date: 2026-12-08
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m76]
tags: [listeners, icecast, v0-6-0]
anchors: [apps/api/src/modules/listeners/listenerCounting.ts, apps/api/src/modules/listeners/icecastListenerSource.ts, apps/api/src/modules/icecast/icecastPoller.ts, apps/api/src/modules/listeners/listenerService.ts]
---
# Listener counting with two sources: both always run, one sampler each; a finished minute is taken whole from the source active at its last reading

> **Update, 2026-12-08 (v0.7.0):** the rule that a finished minute is taken whole from the source active at its last reading, and the `ListenerSample.source` tag, are superseded by [ADR-0027](0027-v0-7-0-listener-count-is-the-sum-of-the-running-outputs-with-the-per-output-split.md). Both sources still run all the time with one sampler each.

## Context
Listeners can be counted from two sources. The HLS log tracker reports distinct listeners in a 60 s window, while Icecast reports open connections with both mounts summed. Both run in both modes. The Icecast figure comes from one shared 10 s `/admin/stats` poll, which System Status also uses (25 s cache, single-flight). Mixing the two definitions in one minute or one peak would make the numbers inconsistent, and a mid-minute mode switch would combine values from different sources.

## Decision
We will run both sources at all times, with one `ListenerSampler` per source. `ListenerCounting` reports the active mode's reading. Each finished minute row is taken whole from the source active at that minute's last reading and tagged in `ListenerSample.source`.

## Consequences
- Listeners and peak never mix the two definitions, including on a switch minute.
- Trade-off: both sources are tracked even when only one mode is active, and the Icecast poll is shared with System Status.
- When Icecast is unavailable (failed or stale poll, or not configured), live shows 0 and `listenersAtStart` is null. Minute rows are still written as 0.
- An Icecast row's peak is raised to at least its listeners in `ListenerCounting.tick`, because readings trail each poll by 5 s. HLS rows are left unchanged because their measures differ.

## Alternatives considered
- One sampler over a swapped source: a mid-minute switch would give the peak from one source and the minute value from the other.
- Summing both sources.
- Dropping the switch minute.
