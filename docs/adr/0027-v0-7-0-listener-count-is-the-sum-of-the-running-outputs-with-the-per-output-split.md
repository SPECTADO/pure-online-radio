---
adr: 27
title: "v0.7.0: the listener count is the sum of the running outputs, with the per-output split stored per minute (supersedes the single active source of ADR-0030/0024)"
status: accepted
date: 2026-12-08
deciders: [Ladislav Soukup (product decisions), Claude (design)]
supersedes: ["ADR-0024, the active-source rule and the `source` tag"]
tags: [v0-7-0, listeners, icecast, hls, reports]
anchors: [apps/api/src/modules/listeners/listenerCounting.ts, apps/api/src/modules/listeners/listenerService.ts, apps/api/src/modules/reports/airplayReport.ts, packages/shared-types/src/dto/listeners.ts, packages/database/prisma/migrations/20261212120000_listener_split/migration.sql]
---
# v0.7.0: the listener count is the sum of the running outputs, with the per-output split stored per minute (supersedes the single active source of ADR-0030/0024)

## Context

With 0.6.0 only one output ran, so the listener count came from one source, HLS (distinct clients that fetched a
playlist in the last 60 s, [ADR-0020](0020-listener-counting-via-caddy-playlist-log-file-tailed-by-the-api.md)) or
Icecast (open connections on both mounts,
[ADR-0030](0030-listener-counting-in-icecast-mode-polling-admin-stats-open-connections-one-series-tagged-by-source.md)),
and [ADR-0024](0024-listener-counting-with-two-sources-both-always-run-one-sampler-each-a-finished.md) made each
finished minute whole from the source active at its last reading, tagged in `ListenerSample.source`, so the two
definitions never mixed in a number. In 0.7.0
([ADR-0026](0026-v0-7-0-hls-and-icecast-become-independent-outputs-each-on-off-own-codec-and.md)) both outputs can run
at once, so "the active source" no longer exists. The owner decided that listeners are the **sum** of both outputs, with
a per-output breakdown, and rejected two separate series.

## Decision

- Both sources keep running all the time (the HLS log tailer and the shared 10 s Icecast poll), each with its own
  sampler as in ADR-0024. The heartbeat's running flags (`outputs.*.running`, else the saved settings) decide what is
  counted: the live count and each finished minute are the **sum** of the outputs that were running. An output that is
  off reads 0 and its live set is cleared, so nothing stale is counted when it is switched off or on again.
- `ListenerSample` stores the total and the split: `listeners` (= `hlsListeners + icecastListeners`), `peak`,
  `hlsListeners`, `icecastListeners`. A minute counts an output if it was running at any reading of that minute.
- `peak` is the highest **summed** 10-second reading of the minute (the real simultaneous peak, not the sum of each
  output's own peak) and is never below the minute's Icecast value (the readings trail each poll by 5 s).
- The migration `20261212120000_listener_split` fills old rows from `source` (an `ICECAST` row is all Icecast, every
  other row, HLS and the pre-0.6 rows with no source, all HLS), so the total still equals the sum for them, then drops
  `source` and the `StreamOutputMode` enum.
- The live count, `radio.control.listeners`, the history, the airplay report and its CSV carry `hls` and `icecast`
  next to the total. The header chip, the charts and the reports show the total; the chip tooltip, System Status and
  the plays view of the airplay report (and the CSV) also show the split. A 0.5/0.6 message (one count, an optional
  `source`) is read as all HLS or all Icecast.
- `PlaybackHistoryEntry.listenersAtStart` is the summed count, null while a running output's source is unavailable
  (a partial sum would undercount); with no output running it is 0.

## Alternatives considered

- **Two separate series, one per output.** Rejected by the owner: the header chip, charts and reports would each need a
  choice of series, and an operator wants one audience number.
- **Taking each minute whole from one source, as in ADR-0024.** Not possible once both outputs run: a minute has two
  valid readings that both belong in it.
- **De-duplicating a listener who is on both outputs.** Out of scope: Icecast sees only Caddy's address, and HLS
  clients are keyed by IP and User-Agent, so there is nothing reliable to match on.
- **Making the two definitions alike** (a 60 s window for Icecast, or open connections for HLS). Rejected: HLS has no
  connection to count, and Icecast's open connection is the more accurate measure for a plain stream.

## Consequences

- The total is an **approximation**: HLS counts distinct players in a 60 s window, Icecast counts open connections,
  and someone who plays both outputs is counted twice. This is documented in the README "Listener counting".
- Old history keeps reading correctly after the migration; the old `source` information survives as the split.
- A month in which an output was switched on or off mixes minutes with one and with two contributing outputs; the split
  columns show which.
- `ListenerSample` rows are about 8 bytes larger; the retention (25 months) is unchanged.
