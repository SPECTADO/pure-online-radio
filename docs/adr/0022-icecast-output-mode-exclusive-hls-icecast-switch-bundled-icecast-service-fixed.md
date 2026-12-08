---
spoor_id: cd726461-d1c6-4ea2-ba10-e87e0d059711
adr: 22
title: 'Icecast output mode: an exclusive HLS/Icecast switch, a bundled always-on Icecast 2.5 in its own image, one ffmpeg with two fixed mounts, fixed /stream/low and /stream/high through a Caddy allowlist, optional secrets, the active mode taken from the encoder heartbeat, changes applied by a separate "Apply and Restart" (output.reload)'
status: accepted
date: 2026-12-08
deciders: [Ladislav Soukup (product decisions), Claude (design)]
drafted_from: [m69]
tags: [icecast, v0-6-0, streaming]
anchors: [docs/briefs/v0.6.0-icecast.md, infra/docker/icecast/Dockerfile, infra/docker/icecast/icecast.xml.template, docker-compose.yml, deploy/docker-compose.yml, apps/webserver/Caddyfile, apps/encoder/src/process/icecastEncoder.ts, apps/encoder/src/process/outputHost.ts, apps/encoder/src/process/outputReloader.ts, apps/api/src/modules/settings/activeOutputMode.ts, apps/api/src/modules/settings/applyStatus.ts, apps/api/src/modules/public/publicStream.ts, packages/shared-types/src/dto/stream-settings.ts, packages/shared-types/src/dto/public-stream.ts]
---
# Icecast output mode: an exclusive HLS/Icecast switch, a bundled always-on Icecast 2.5 in its own image, one ffmpeg with two fixed mounts, fixed /stream/low and /stream/high through a Caddy allowlist, optional secrets, the active mode taken from the encoder heartbeat, changes applied by a separate "Apply and Restart" (output.reload)

> **Update, 2026-12-08 (v0.7.0):** the *exclusive HLS/Icecast switch* and the single shared codec and bitrates of this ADR are superseded by [ADR-0026](0026-v0-7-0-hls-and-icecast-become-independent-outputs-each-on-off-own-codec-and.md): HLS and Icecast are independent outputs (each on/off, own codec and bitrates), "HLS and Icecast at once" below is no longer rejected, and "the active mode" became the per-output `outputs` of the heartbeat. Everything else here (the bundled Icecast service, the two fixed mounts, the Caddy allowlist, optional secrets, the separate "Apply and Restart", the listener experience) still stands.

## Context

Until 0.5 the station had one public output: HLS (standard or Low-Latency), served by Caddy as static files. Internet
radio directories, car radios, VLC and many apps expect a classic HTTP stream (MP3 or AAC with ICY metadata) and do not
play HLS. The owner asked for an Icecast output (`docs/briefs/v0.6.0-icecast.md`, agreed 2026-12-08). Constraints that
shaped the design: the stack ships as published images plus one compose file with no bind mounts and a Caddyfile baked
into the `webserver` image (so public paths cannot follow a setting); an upgrade from 0.5.x must work without new
variables; Caddy is the only public surface; a settings change must not silently restart the encoder, and a live mic
session or a playing track must survive an output change.

## Decision

- **One output at a time.** `StreamSettings.outputMode` is `HLS` (default; standard or LL-HLS, as before) or
  `ICECAST`. Codec and both bitrates are shared; the segment and low-latency values are HLS-only, hidden in Icecast
  mode and stored untouched so switching back restores them. "Both at once" is deferred, possibly for a later release.
- **A bundled Icecast.** Service `icecast` in both compose files, built from `infra/docker/icecast/` (Alpine's
  Icecast 2.5 package, config rendered from a template at start the way the nats image does), the seventh published
  image. Always running, on the `edge` network only, no published port (dev: `127.0.0.1:8100`), healthcheck. Fixed
  mounts `/low` and `/high`, both `UTF-8` and not public. No external Icecast server.
- **One ffmpeg, two mounts.** `IcecastEncoder` reads the master PCM FIFO and, with `asplit`, pushes both mounts from
  one process: low mono 44.1 kHz and high stereo 48 kHz (the intended HLS variants; standard HLS currently encodes both
  alike, a known issue in the README's Implementation status), MP3 as `audio/mpeg` or AAC as ADTS `audio/aac`.
  Reconnect is the existing `ProcessSupervisor` backoff (ffmpeg exits when Icecast drops the source). Health is
  ffmpeg's `-progress` time advancing, not HLS files. The source password goes in `-password`, never the URL, and is
  masked in every log line. Starting the Icecast output deletes the HLS playlists so `/master.m3u8` answers 404 rather
  than a frozen stream.
- **Fixed public addresses through an allowlist.** `/stream/low` and `/stream/high`, extensionless. In the Caddyfile
  one `handle /stream/*` answers `GET`/`HEAD` on exactly those two paths (the upstream path is rebuilt as the literal
  `/low` or `/high`) by proxying to `icecast:8000` unbuffered and ungzipped; every other `/stream/*` path or method is
  a 404 from Caddy, so Icecast's admin, stats and source endpoints are never public. Mirrored in
  `apps/control-panel/src/lib/webRouting.ts` (a test parses the Caddyfile) and in both Vite dev proxies.
- **Optional secrets.** `ICECAST_SOURCE_PASSWORD` and `ICECAST_ADMIN_PASSWORD` are optional in the compose files;
  `install.sh` generates them (also on a re-run over an existing install). Left empty, the container picks random
  passwords on every start, so it never runs with Icecast's stock ones and the output is simply unavailable:
  `icecastAvailable` is false (api without the admin password), saving Icecast is a 409, and an encoder without the
  source password refuses Icecast mode, publishes a critical `status.error` and runs HLS.
- **The active mode is what the encoder runs.** The encoder heartbeat carries `outputMode`, `runningSettings`,
  `appliedSettingsUpdatedAt` and `outputError`. The api treats a fresh heartbeat's mode as the **active** mode and
  falls back to the saved one only while the encoder is silent. `GET /public/stream`, the listener source, the
  System Status component and the track-title push all use it, so nothing announces an output that is not on air.
- **A separate "Apply and Restart".** Saving stores the settings and changes nothing that runs. `POST /settings/stream/apply`
  (permission `settings.stream`, audited) sends `radio.encoder.cmd.output.reload` and waits up to 25 s for the ack; the
  encoder re-reads the settings and swaps only the output pipeline behind its `OutputHost` (old process stopped and the
  FIFO released before the new one starts; the mixer, queue, live mic and relays keep running). "Applied" means the
  running pipeline equals the saved settings field by field (not `updatedAt`) and the new output stayed healthy for
  1.5 s. Each failure has a fixed outcome: unreadable settings change nothing, a throwing `start()` restores the
  previous pipeline, an Icecast refusal runs HLS from the new settings, an output that does not become healthy stays
  and keeps retrying. The panel shows a "saved settings are not applied" banner with the button.
- **Listener experience.** `GET /public/stream` tells the web player and the panel Monitor which engine to use; the
  player gets a Low/High toggle (starts on High) and picks up a mode change within about 30 s without a reload.

## Alternatives rejected

- **HLS and Icecast at once.** Rejected for 0.6: a second encode, two listener definitions that would have to be
  summed, and an HLS-only feature set (time-shift, LL-HLS) mixed with a progressive one. Revisit later.
- **Applying on save, or applying only by an encoder restart.** Rejected: a save mid-show would drop every listener
  without a warning; a restart also resets the live mic and the mixer, and the owner wanted an explicit, confirmed
  step with a visible "not applied" state.
- **Editable mount names, or extensioned paths (`/stream.mp3`).** Rejected: the Caddyfile is baked into the release
  image, so the paths cannot follow a database setting, and one fixed pair keeps third-party links stable.
- **Required Icecast secrets (compose `${VAR:?}`).** Rejected: an existing 0.5.x install would stop starting after a
  pull. Optional with an unusable-but-safe fallback keeps upgrades working.
- **Taking the active mode from the saved setting.** Rejected: between a save and "Apply and Restart" (or while the encoder
  is down) the player would announce a stream that is not on air.
- **Exposing Icecast directly (a published port or a public `/stream/*` proxy).** Rejected: its admin and source
  endpoints must not be public, and Caddy remains the only public entry point and TLS terminator.
- **An external Icecast server, or Icecast inside another image.** Out of scope for 0.6: the bundled service is the one
  unit Compose can restart and health-check by itself, and the Icecast image is a plain Alpine package with a config template.
- **One ffmpeg per mount.** Rejected: two processes would both have to read the one master PCM FIFO and encode it
  twice; one process with `asplit` keeps both mounts in step (verified in the spike: one ffmpeg 5.1.9 creates both mounts).
- **Ogg/Opus, distinct-listener counting, listing in public directories.** Out of scope for 0.6.

## Consequences

- Third-party links break on a switch: `/master.m3u8` answers 404 in Icecast mode and `/stream/*` answers 404 (no
  source) in HLS mode. The README troubleshooting says so.
- A webserver restart cuts every Icecast listener (a plain HTTP stream has to reconnect); an HLS player just
  re-fetches. Latency in Icecast mode is roughly 5 to 15 s and there is no time-shift.
- Applying drops listeners for a few seconds (measured: HLS to Icecast acked in about 3 s, Icecast to HLS in about
  1.5 s); the playing item keeps playing.
- Icecast is always running (a small container, idle in HLS mode); until its passwords are set the Icecast output is
  unavailable. `ICECAST_MAX_LISTENERS` (default 1000) caps the clients Icecast accepts.
- Icecast answers `HEAD` on a mount with 405, and a mount with no source answers its own 404.
- ICY titles are pushed by the api over `/admin/metadata` (ffmpeg cannot change one mid-stream); a browser `<audio>`
  cannot read ICY, so the web player keeps using `/public/now-playing`.
- Icecast 2.5.0 is a young release; the image is `alpine:3.24.4` with the `icecast~2.5` package (any 2.5.x revision).
- **Not verified by the owner yet:** playback in Firefox, Safari and iOS Safari (AAC in Safari is an open question: if
  it fails there, Icecast mode is limited to MP3, as the brief says) and VLC. Chrome was exercised with a scripted
  headless browser, the rest with curl and ffprobe.
- Listener counting in this mode is [ADR-0023](0023-listener-counting-in-icecast-mode-polling-admin-stats-open-connections-one-series-tagged-by-source.md).
