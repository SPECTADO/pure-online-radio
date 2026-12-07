---
spoor_id: 49bea978-8661-4aec-a202-26901484eeef
adr: 20
title: Listener counting via Caddy's playlist access log, written to a shared tmpfs file that an in-memory collector in the api tails
status: accepted
date: 2026-12-07
deciders: [Ladislav Soukup (product decisions), Claude (design)]
tags: [v0-5-0, listeners, reporting]
anchors: [apps/webserver/Caddyfile, apps/api/src/modules/listeners/logTailer.ts, apps/api/src/modules/listeners/listenerCollector.ts, apps/api/src/modules/listeners/listenerSampler.ts, apps/api/src/modules/listeners/listenerService.ts, packages/shared-types/src/dto/listeners.ts]
---
# Listener counting via Caddy's playlist access log, written to a shared tmpfs file that an in-memory collector in the api tails

> Revised 2026-12-07 (Claude, design; for Ladislav Soukup's acceptance with the rest of 0.5.0): the transport
> changed from Caddy's UDP `net` writer to a shared log file, after the UDP writer was shown to lose every line
> once the api was recreated onto a new IP. The UDP and TCP variants are now under Rejected, with measurements.

## Context

v0.5.0 (`docs/briefs/v0.5.0-reporting.md` §2) needs a listener count: live in the control panel's top bar, per
minute for the airplay report's listeners-over-time chart, and per played item (`listenersAtStart`). The stream is
plain HLS served as static files by Caddy (`apps/webserver/Caddyfile`), so no server component sees a "connection"
per listener. Listeners use the public web player, but also VLC, apps and other HLS clients. The count must never
put the stream at risk: playlists must keep being served when the api is down, restarting or slow. Collecting
client addresses raises a privacy question, so nothing that identifies a listener may be stored.

## Decision

- **Signal: playlist fetches.** Every HLS player re-fetches its media playlist every segment duration (a few
  seconds), so "a distinct client that fetched a `*.m3u8` with status 200/304 within the last 60 s" is a listener.
  This covers every HLS player, not only the web player.
- **Transport: a rolling log file on a shared tmpfs volume.** The `@m3u8` handle sets `log_name hls_listeners`;
  that named logger appends one JSON line per request (response headers and TLS fields dropped with
  `format filter`) to `/var/log/listeners/playlists.log` with Caddy's `file` writer: `roll_size 1MiB`, `roll_keep 1`,
  `roll_interval 10m`, `roll_compression none`, `mode 0644`. The directory is the `listener_log` named volume, a
  local-driver **tmpfs** (`size=16m`), mounted read-write on the webserver and read-only on the api, in both compose
  files (named volume, so `deploy/docker-compose.yml` still has no bind mounts). The write is a memory append that
  does not involve the api at all, and there is no hostname to resolve. The `hls_listeners` block must come before
  the plain stdout `log`, because the Caddyfile adapter makes the last `log` block the server's default logger
  (verified with `caddy adapt` on 2.11.9; in the wrong order every request went to this logger and stdout went
  silent).
- **Collector in the api** (`modules/listeners`): `LogFileTailer` (`logTailer.ts`) polls the file every second like
  `tail -F`. The first open starts at the file's **end** (older lines predate the process); a file that appears
  later, or the new file after a roll, is read from offset 0. A roll is detected by the path pointing at a new inode:
  the old handle is drained to its end first (Caddy closed it before renaming), and while the path is briefly
  missing the old handle is kept. A file shorter than the read position (truncation) restarts at 0. At most 4 MiB
  are read per poll and lines over 64 KiB are dropped, so a burst cannot stall the event loop. Each client is keyed
  as a truncated `sha256(salt + client_ip + User-Agent)`; the salt is random, in memory only and rotates every UTC
  day (the previous salt is kept for one 60 s window so a client spanning midnight is moved to its new key instead
  of counted twice). The api never stores or logs IP addresses or User-Agents. State is an in-memory
  `Map<key, lastSeen>` plus a distinct-key set per minute, capped at 200 000 clients.
- **Sampling.** Every 10 s (aligned to the wall clock) the api computes the active count, publishes
  `{listeners, at}` on `radio.control.listeners` (the presence pattern: subject + Zod schema in shared-types; the
  api already may publish `radio.control.>`, so the NATS config is unchanged), and raises the minute's peak. At the
  first reading of a new minute it upserts `ListenerSample {at, listeners (distinct in the minute), peak}`. Rows are
  kept 25 months, pruned hourly on the api scheduler. `GET /status/listeners` is auth-only. The claimed history row
  gets the live count as `listenersAtStart` through `setListenerCountProvider` (null while the tailer has no log
  file open).

Rejected:

- **Caddy's `net` writer over UDP to `api:5140`** (the first implementation). Fire-and-forget, so it never blocked a
  request, but Caddy resolves the hostname once when it dials and only re-dials after a write *error*. UDP to an IP
  nobody holds any more produces no error (a host-unreachable ICMP is not reported on a connected UDP socket without
  `IP_RECVERR`), so an api recreated onto a new IP got no lines at all and the count silently sat at 0 until the
  webserver was restarted (reproduced on the dev stack with the old IPs held by placeholder containers; the
  webserver's `/proc/net/udp` still pointed at the old IP). Portainer and `docker compose up -d` after a pull can
  recreate the api alone, so this was not acceptable.
- **Caddy's `net` writer over TCP**, which redials (and so re-resolves) on a write error. Caddy writes the access
  log synchronously in the request goroutine (`server.go` defers `logRequest` inside `ServeHTTP`), and
  `redialerConn.Write` (`modules/logging/netwriter.go`) has no write deadline; the redial `dial()` runs under the
  writer's mutex, with no timeout unless `dial_timeout` is set, and only once per 10 s (otherwise the line goes to
  stderr). Measured with a throwaway Caddy 2.11.9 container and a receiver on the compose network (sequential
  baseline ~2 ms): with the receiver **paused** (a stalled api), requests stayed fast until the socket buffers held
  ~450 KB, then every playlist request hung (5 s client timeout, all 10 parallel clients). With the receiver
  **killed** (container stopped, IP gone), the connection sat in CLOSE_WAIT retransmitting to a vanished address
  and playlist requests hung for minutes (p99 15 s, max 156 s in a 3000-request run). Lines are neither buffered
  nor dropped while blocked: the request simply waits. That breaks the "stream never depends on the api" rule.
- **A fixed IP for the api** (compose `ipam` subnet + `ipv4_address`), keeping UDP. No code, but every deployment
  would hard-code a subnet that can collide with the host's LAN or other Docker networks, and Portainer users
  would have to edit it.
- **The api triggering a Caddy reload** (admin API) when its IP changes. Needs the admin endpoint reachable from
  the api (full control over Caddy's config from another container), and reloads reuse pooled log writers by key,
  so they wouldn't even re-dial.
- **Caddy `forward_auth` (or a similar per-request hook) to the api for playlists.** Exact and synchronous, but it
  puts the api in the path of every playlist request: an api restart, a slow database or a crash would stall or
  break the stream for everyone. The count is not worth that coupling.
- **Counting in the web player only** (a heartbeat from the player page). Simple and could carry richer data, but
  it misses every other HLS client (VLC, apps, smart speakers, the panel monitor), and a beacon endpoint is easy to
  inflate from outside.
- **The api proxying playlists** (Caddy reverse-proxies `*.m3u8` to the api, which counts and serves them). Same
  availability coupling as `forward_auth`, plus extra latency on every LL-HLS blocking reload and a second
  implementation of what `file_server` already does correctly.

## Consequences

- The stream does not depend on the api, and nothing depends on the api's address: measured on the dev stack with
  the api stopped, playlists answered 200 (100 sequential: median 1.7 ms, max 9.6 ms; 300 with 10 in parallel: max
  7.8 ms, the same as with the api up). With two clients polling every 2 s, the api was removed, its old IPs were
  held by placeholder containers, and it came back on new IPs (edge 172.20.0.5 -> .8, data .6 -> .8) without the
  webserver being restarted: `/status/listeners` read 2 on the first request after start and every minute after
  had a `ListenerSample` of 2.
- Playlist requests no longer appear in the webserver's stdout access log; segments and everything else still do.
- Raw client IPs and User-Agents now sit briefly in Caddy's rolling file. It is tmpfs (never on disk), capped at
  two files of at most 1 MiB, each rolled at least every 10 minutes while requests arrive, and readable only inside
  the two containers that mount it. The api still hashes on arrival and stores nothing identifying.
- One more named volume, in both compose files; no env vars, no ports. A user who copied an older
  `deploy/docker-compose.yml` must add the volume and its two mounts, otherwise the count is unavailable (the api
  logs `playlist log not found yet`) while the stream is unaffected. Caddy and the api run as root in their images;
  `mode 0644` keeps the file readable if either ever drops privileges.
- Polling adds up to one second of latency to a hit, irrelevant against the 60 s window and 10 s readings. An api
  that is down misses nothing it needs: it starts at the file's end and listeners re-fetch within seconds.
- Known limits, documented in the README: behind a reverse proxy or CDN all clients collapse into the proxy's
  address unless Caddy's `trusted_proxies` is configured; clients behind one NAT with the same User-Agent count as
  one; an api restart loses the in-memory state, so the minute it falls in is upserted as a partial, undercounted
  row (not a gap); the panel's own Stream monitor counts.
- The count can be inflated by clients faking requests (any User-Agent, any number of fetches). It is bounded: at
  most 8 distinct User-Agents per client IP are counted, and at most 200 000 clients are tracked. When the set is
  full a new client's hit is dropped; `record()` never scans the set, expiry runs only on the 10-second reading, so
  a flood costs O(1) per line and cannot stall the api's event loop (which also serves the encoder's queue claims,
  i.e. a stall would mean dead air). Many source addresses can still inflate the count; an operator who cares can
  rate-limit `*.m3u8` at the edge (CDN/proxy, or a Caddy build with a rate-limit plugin -- not shipped).
- Under extreme load (more than ~2 MiB of playlist lines between two polls) a rolled file can be replaced before the
  api drains it and some lines are lost; at a few hundred bytes per line that is thousands of requests per second,
  and a lost line only matters if every fetch of a client within 60 s is lost.
- Single api instance: the state is per process. A second instance would need to tail on one of them only, or the
  state moved to Redis.
- The published webserver image bakes the Caddyfile in; the log path is fixed in it and in the api
  (`LISTENER_LOG_FILE` in `listenerService.ts`), so deployments need no configuration.
