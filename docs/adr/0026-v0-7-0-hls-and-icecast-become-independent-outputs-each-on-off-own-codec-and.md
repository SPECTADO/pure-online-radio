---
spoor_id: 82da7ed0-58b5-4ee6-bfe3-d082e5532b3b
adr: 26
title: "v0.7.0: HLS and Icecast become independent outputs (each on/off, own codec and bitrates); both, one or none may run"
status: accepted
date: 2026-12-08
deciders: [Ladislav Soukup (product decisions), Claude (design)]
drafted_from: [m88]
supersedes: ["ADR-0022, the exclusive-switch part only"]
tags: [v0-7-0, icecast, hls, stream-settings]
anchors: [docs/briefs/v0.7.0-hls-and-icecast-together.md, packages/shared-types/src/dto/stream-settings.ts, packages/shared-types/src/dto/public-stream.ts, packages/shared-types/src/nats/messages.ts, packages/database/prisma/migrations/20261211120000_independent_outputs/migration.sql, apps/encoder/src/core/pcmFanOut.ts, apps/encoder/src/process/outputHost.ts, apps/encoder/src/process/outputReloader.ts, apps/encoder/src/health/healthMonitor.ts, apps/api/src/modules/settings/activeOutputs.ts, apps/api/src/modules/settings/applyStatus.ts, apps/api/src/modules/status/status.routes.ts]
---
# v0.7.0: HLS and Icecast become independent outputs (each on/off, own codec and bitrates); both, one or none may run

## Context

0.6.0 ([ADR-0022](0022-icecast-output-mode-exclusive-hls-icecast-switch-bundled-icecast-service-fixed.md)) added
Icecast as a second way to send the stream, but as an exclusive switch (`StreamSettings.outputMode`: HLS or Icecast,
one shared codec and pair of bitrates), and listed "HLS and Icecast at once" as rejected for that release. The owner
(Ladislav Soukup) decided on 2026-12-08 to lift that limit in 0.7.0: a station wants HLS for its web and mobile
players and Icecast for internet and car radios at the same time, and wants to tune them separately. The agreed scope
is `docs/briefs/v0.7.0-hls-and-icecast-together.md`.

## Decision

- **Two independent outputs.** Each output has its own Enabled switch and its own settings: HLS keeps codec, low and
  high bitrate, segment length and count and Low-Latency; Icecast has its own codec and low and high bitrate. Both may
  be on, one, or none. A disabled output keeps its settings. The wire contract is
  `{ hls: { enabled, codec, … }, icecast: { enabled, codec, … }, updatedAt }`
  (`packages/shared-types/src/dto/stream-settings.ts`); the table keeps HLS's old column names and gains `hlsEnabled`,
  `icecastEnabled`, `icecastCodec` and the two Icecast bitrates. The migration turns `outputMode = HLS` into HLS on /
  Icecast off and `ICECAST` into the opposite, copies the shared codec and bitrates to Icecast, and drops
  `outputMode`, so nothing changes on air after an upgrade. The settings route stays `PATCH /settings/stream`
  (part of either group; the api merges it into the saved row and validates the result).
- **No output is a valid, loudly signalled state.** The programme (queue, schedule, mix, play history) keeps running
  and nothing is sent out. The panel shows a persistent banner on every page, System Status shows the encoder
  component as *Degraded* ("No output enabled: the station is not broadcasting"; a warning, not an outage, because it is
  the saved choice), and the web player says "The station is not broadcasting right now." and retries every 10 s. The
  encoder container stays healthy. Saving or applying with both off asks for confirmation.
- **Independent operation in the encoder.** The mixer's PCM is fanned out to **one FIFO per output**
  (`core/pcmFanOut.ts`), each read only by that output's ffmpeg and written non-blocking, so a stalled or restarting
  output only fills its own pipe. `OutputHost` holds two slots with their own pipeline, supervisor, health and error.
  "Apply and Restart" (`output.reload`) compares saved and running settings **per output** and starts, stops or
  restarts only the outputs that differ; the ack carries each output's outcome. Turning HLS off removes its playlists
  and segments so `/master.m3u8` is a 404. Two encodes at once cost roughly twice the encoder CPU, documented and not
  limited.
- **What is on air comes from the heartbeat, per output.** The heartbeat's `outputs.hls` and `outputs.icecast`
  (`{ running, healthy, runningSettings, error }`) replace `outputMode` / `runningSettings` / `outputError`;
  `GET /public/stream`, the listener sources, System Status, the apply status and the Icecast track-title push all
  follow it, never the saved row. A 0.6 heartbeat, settings object, request and listener message are converted on
  read, and the api still sends a 0.6 encoder the flat settings it understands, so the two sides survive each other
  during a rolling upgrade.
- **Public surface.** `GET /public/stream` returns every running output (`hls?`, `icecast?`) and `preferred`: `HLS`
  when it runs, else `ICECAST`, else `null`. The web player and the Monitor use `preferred`.
- **Container health.** The encoder rewrites a health file while every enabled output is on air or none is enabled;
  the compose healthcheck only asks that it is fresh, so it is the same check for all four combinations (the 0.6 check
  required an HLS playlist or an Icecast progress file and would have flagged "none").
- **Refusing Icecast** (no `ICECAST_SOURCE_PASSWORD` on the encoder) now leaves Icecast off and reports why; HLS is not
  involved (in 0.6 the encoder fell back to HLS because it was the only other output).

## Alternatives considered

- **Keep the exclusive switch and add a third "both" mode.** Rejected: it would keep one shared codec and bitrate pair,
  which is exactly what a station running HLS for players and MP3 for radios cannot live with, and every combination
  would stay a special case.
- **One shared codec and bitrate for both outputs.** Rejected by the owner: the outputs serve different clients.
- **A separate ffmpeg input per output instead of FIFOs per output, or one ffmpeg for both outputs.** Rejected: one
  process would make a restart of one output restart the other, which is the thing the release is meant to avoid.
  One FIFO per output with one ffmpeg per output isolates them.
- **Stopping the playout when no output is enabled.** Rejected: it would make the queue, schedule and play history
  depend on listener-facing settings; the station is silent but the programme is intact, and the warnings say so.
- **Applying on save.** Still rejected, as in ADR-0022: a save mid-show would drop listeners without warning.
- **Taking the active outputs from the saved settings.** Still rejected, as in ADR-0022.

## Consequences

- Each combination (HLS only, Icecast only, both, none) is a supported state, and the settings, panel, System Status
  and tests handle all four.
- Changing or restarting one output does not interrupt the listeners of the other; only the changed output's
  listeners drop for a few seconds.
- With both on, the encoder runs two encodes (roughly twice the CPU of one).
- A third-party link to an output that is switched off stops working (HLS: `/master.m3u8` 404; Icecast: the mounts
  have no source), as it did on a 0.6 switch.
- The listener count is the sum of both outputs with the per-output split, see
  [ADR-0027](0027-v0-7-0-listener-count-is-the-sum-of-the-running-outputs-with-the-per-output-split.md).
- The panel has more states to show (an HLS and an Icecast card, a per-output "not applied" banner, a no-output banner).
- **Not verified by the owner yet:** the browser pass (panel, player, Firefox, Safari and iOS Safari, VLC) and an upgrade
  of a published 0.6.1 install; see the README "Implementation status".
