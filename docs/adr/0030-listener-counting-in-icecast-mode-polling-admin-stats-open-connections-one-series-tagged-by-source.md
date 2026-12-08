---
spoor_id: ef363fdc-62b7-45c5-93e7-58dfbd82e2e1
adr: 30
title: 'Listener counting in Icecast mode: poll Icecast /admin/stats, open connections summed over both mounts, one ListenerSample series tagged with its source'
status: accepted
date: 2026-12-08
deciders: [Ladislav Soukup (product decisions), Claude (design)]
tags: [v0-6-0, listeners, icecast]
anchors: [apps/api/src/modules/icecast/icecastPoller.ts, apps/api/src/modules/listeners/listenerSource.ts, apps/api/src/modules/listeners/icecastListenerSource.ts, apps/api/src/modules/listeners/listenerSampler.ts, apps/api/src/modules/listeners/listenerCounting.ts, apps/api/src/modules/listeners/listenerService.ts, packages/database/prisma/schema.prisma, packages/shared-types/src/dto/listeners.ts]
---
# Listener counting in Icecast mode: poll Icecast /admin/stats, open connections summed over both mounts, one ListenerSample series tagged with its source

> **Update, 2026-12-08 (v0.7.0):** the count is no longer taken from one active source; it is the sum of the running outputs with a per-output split, see [ADR-0027](0027-v0-7-0-listener-count-is-the-sum-of-the-running-outputs-with-the-per-output-split.md). The Icecast measure itself (open connections, one shared `/admin/stats` poll) is unchanged.

Refines [ADR-0020](0020-listener-counting-via-caddy-playlist-log-file-tailed-by-the-api.md) (HLS counting, unchanged).

## Context

ADR-0020 counts HLS listeners from Caddy's playlist access log: a listener is a distinct client that fetched a
playlist in the last 60 s. With the Icecast output (ADR-0022) there are no playlists: a listener holds one long HTTP
connection to `/low` or `/high` through Caddy, and Icecast already knows how many are open. The header chip, the 24 h
chart, the airplay report and `listenersAtStart` must keep working in both modes, from one history, while the two
definitions stay honest. Icecast only sees Caddy's address, so it cannot tell clients apart.

## Decision

- **Signal: open connections.** The api polls `GET /admin/stats` on `ICECAST_URL` as `admin` and sums `<listeners>` over
  the `/low` and `/high` sources. No window and no distinct-client keying: a player counts while its connection is
  open and drops out at the next poll after it closes (the web player's Pause closes it). Two tabs, or a reconnect
  that overlaps, count twice. Distinct-listener counting is out of scope.
- **One shared poll.** Every 10 s, 5 s after each :00/:10/... boundary, with a 3 s timeout and the password only in the
  `Authorization` header. The same poll feeds the Icecast listener source, the System Status `icecast` component
  (which reuses a result up to 25 s old, single-flight) and the track-title sync. The source is unavailable after a
  failed poll, without an admin password (no request at all) or when its last good reading is over 25 s old; the live
  count then reads 0 and `listenersAtStart` is null, as for HLS without the log file.
- **Behind one interface.** `ListenerSource` has two implementations, the HLS log tracker (ADR-0020) and the Icecast
  poll; each has its own `ListenerSampler`. Both run in both modes; `listenerCounting.ts` publishes, serves and
  stores only the reading of the **active** output mode (the mode of a fresh encoder heartbeat, else the saved one;
  ADR-0022).
- **One series, tagged.** `ListenerSample` keeps its single series and gains `source` (`HLS` | `ICECAST`, null for rows
  written before 0.6, all of which are HLS). A finished minute is taken whole from the source that was active at the
  minute's last 10 s reading: the minute value is that source's own (HLS: distinct clients in the minute; Icecast: the
  highest reading of the minute's polls) and the peak the highest 10 s reading. History, the chart, reports and the
  CSV read the series and ignore `source`. `radio.control.listeners` carries an optional `source`, so the chip's tooltip
  can say which definition the number uses.
- **Icecast peak is never below the minute value.** Readings are taken 5 s after each poll, so the :55 poll counts for
  the minute but is read at the next :00; a listener who connected late in a minute would have produced a row like
  `listeners 2, peak 0`. The peak of an Icecast row is raised to at least its `listeners`. HLS rows are left alone
  (distinct-in-minute and active-in-60-s are different measures).

## Alternatives rejected

- **One sampler over a source that is swapped at a switch.** Rejected: a mid-minute switch would take the peak from one
  source and the minute value from the other.
- **Summing both sources, or dropping the minute of a switch.** Rejected: summing mixes two definitions and a switch
  minute with listeners must still produce a row.
- **A separate Icecast table or series.** Rejected: every consumer (chart, report, CSV, `listenersAtStart`) would need to
  merge two series; the `source` tag keeps one series and still records which definition made each row.
- **Icecast's access log.** Rejected: it holds listener IPs and User-Agents, so the image links it to `/dev/null`.
- **Counting at Caddy for `/stream/*` (log tailing as for HLS).** Rejected: a log line marks the start of a request, and a
  long-lived stream has no signal for its end; Icecast reports the open connections itself.
- **Polling faster, or asking Icecast per request.** Rejected: 10 s matches the existing 10 s readings; 6 small
  requests a minute is enough.

## Consequences

- The two numbers are not the same measure and a month with a switch mixes both: HLS counts a player for 60 s after
  its last playlist fetch, Icecast counts connections at the poll. Right after a switch the new source starts low
  while listeners reconnect over several seconds. The README says so under Listener counting.
- Icecast down or the admin password wrong in Icecast mode: minutes are still written, as 0.
- Polling runs in HLS mode too (6 small requests a minute) so a switch to Icecast has a reading at once.
- Icecast sees Caddy's address, not the listener's, so clients cannot be told apart and no address is stored anywhere
  in this path; the panel's own Stream monitor and any test client count while connected.
- The poll is bounded by its timeout, so a hung Icecast cannot stall the api's event loop (which also serves the
  encoder's queue claims). Verified with the `icecast` container paused: `GET /status` still answered in about 20 ms.
