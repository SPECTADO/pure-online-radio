---
spoor_id: c20c5927-a681-4dce-b291-f36d82ded62e
adr: 29
title: "v0.7.0 encoder: one PCM FIFO per output, per-output slots, container healthcheck reads /run/encoder/healthy"
status: proposed
date: 2026-12-08
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m91]
tags: [v0-7-0, encoder, healthcheck]
anchors: [apps/encoder/src/core/pcmFanOut.ts, apps/encoder/src/process/outputHost.ts, apps/encoder/src/process/outputReloader.ts, apps/encoder/src/health/healthFile.ts, docker-compose.prod.yml, deploy/docker-compose.yml]
---
# v0.7.0 encoder: one PCM FIFO per output, per-output slots, container healthcheck reads /run/encoder/healthy

## Context
HLS and Icecast must be able to run together, and a single PCM pipe with one reader swapped between outputs cannot serve both. The 0.6 healthcheck depended on an `icecast.progress` file and a playlist check, which fails when HLS is off. Health has to reflect every enabled output, and a refused output counts as unhealthy.

## Decision
We will give each output its own PCM FIFO, written by the mixer only while that output runs, with per-output slots in `OutputHost`. The container healthcheck will test that `/run/encoder/healthy` was modified within the last minute, and the encoder will rewrite that file on each heartbeat while every enabled output is on air or no output is enabled.

## Consequences
- Each output starts, stops, and restarts independently, and reloads apply in parallel to only the outputs that differ.
- Trade-off: the mixer writes to more pipes, and each FIFO must be drained before a new ffmpeg starts.
- Trade-off: a refused output makes the whole container unhealthy, so one failing output is visible at the container level.
- Turning HLS off removes `master.m3u8`, `low/`, and `high/`, and the healthcheck no longer depends on the playlist.
- Follow-up: HLS still has to rewrite its low playlist within 60 seconds to count as healthy.

## Alternatives considered
- A single FIFO with one reader swapped between outputs: it cannot run both outputs at once.
- A playlist-based healthcheck: it fails when HLS is off.
