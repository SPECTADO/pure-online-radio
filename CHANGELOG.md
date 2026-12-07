# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each release has a matching git tag (`vX.Y.Z`), and pushing that tag
publishes Docker images tagged with the same version to GHCR (see `.github/workflows/docker-publish.yml`).

## [Unreleased]

## [0.3.0] - 2026-12-07

### Added

- **Podcasts as a playable source** (ADR-0010). Add an RSS feed on the new Podcasts page; the api refreshes it on a
  schedule. Episodes can be queued:
  - by clock-wheel steps and schedule-rule items: the latest, the second-latest (newest − 1) or a random episode;
  - by hand: "Queue latest" / "Play latest next", or any episode from the list (including ones no longer in the
    feed), and a fixed episode in a schedule rule.
  - Each rule/step/item has a "skip if already played" toggle: an episode that has already aired is skipped, never
    replaced by an older one.
- Episode audio is not stored: it is streamed on air through the api's stream proxy, which applies the
  private-network guard to every redirect hop. New optional variables `PODCAST_ALLOW_PRIVATE_NETWORKS` (default
  `false`) and `INTERNAL_API_URL` (default `http://api:3000`).
- **Live mic "Mic ready"** (ADR-0013): warms the mic up without going on air and keeps it ready until released or
  the page is left, so ON AIR is instant even in Safari. ON AIR on a cold mic shows a cancellable countdown and then
  goes on air by itself; after OFF AIR the mic stays ready.
- **Collapsible "Mic settings"** on the Dashboard, closed by default, with a one-line summary (device, mic and music
  volume, voice processing). ON AIR, Mic ready and the level meter stay visible.

### Fixed

- **Public player showed no song cover art**: now-playing pointed at the login-only library route (401 for
  listeners); it now uses a public `/public/songs/:id/cover-art` route.
- **Public player started at volume 0** for first-time visitors.
- **Live mic in Safari started ~25–30 dB too quiet for the first seconds** (WebKit warms the capture up for ~5 s
  with echo cancellation off). Going ON AIR in Safari/WebKit now waits until the capture is 5.5 s old (a cancellable
  countdown); a warm capture (Mic ready, Test microphone, Hear my mic) goes live at once (ADR-0011).
- **The next song started ~2.5 s before the presenter finished.** Skip/Start now waits for the mic audio still
  buffered or in flight (at most 3 s); natural ends, mix-out and scheduled advances never wait.

### Changed

- **Live mic latency ~2.6 s → ~0.9 s:** 250 ms MediaRecorder chunks instead of 2 s (600 ms playout hold kept),
  a fixed 6 s decoder stall watchdog, a 1 s trim threshold and a 2 s cap on waiting for a previous session's tail.

## [0.2.0] - 2026-12-06

### Added

- **Monitor in the control panel header.** It is available on every page, for MANAGER and ADMIN users (ADR-0008).
  It has three modes:
  - **Off.**
  - **Stream:** the real HLS stream through hls.js. It shows how far it is behind; measured about 12–16 s.
  - **Realtime:** the browser approximates what the encoder is mixing right now. It plays the current track at the
    encoder's position, crossfades, the jingle overlay with ducking, the relay and the live-mic duck. Measured
    against on-air audio: within about ±0.15 s for mp3/m4a. Large FLAC files can run up to about 0.4 s early.
- **"Hear my mic" (headphones only).** A low-latency monitor of your own microphone in a separate AudioContext. It
  uses the same capture as the broadcast, with no second `getUserMedia`. Going on air without confirming headphones
  switches the Monitor off.
- **Mix state for the monitor.**
  - The encoder publishes its resolved mix state on `radio.encoder.status.monitor`.
  - The api caches it and serves it with its server time on `GET /status/monitor`.
- **`CHANGELOG.md` and version tags.**

### Changed

- **Live mic v3: the voice transport proven in LiveSport is ported here** (ADR-0007, ADR-0009). It replaces the v2
  raw-PCM transport and is a breaking protocol change: hello `v:3`, and there is no v2 compatibility.
  - The browser records Opus with MediaRecorder: 96 kbit/s, 2 s chunks, WebM or Ogg. Before, it sent 768 kbit/s of
    raw PCM.
  - The capture engine is a TypeScript port of LiveSport's `BroadcastAudioEngine`.
  - The encoder decodes each websocket connection with its own ffmpeg (pinned to Opus, `pipe:` only) into a fixed
    600 ms playout buffer. This replaces the adaptive jitter buffer, the resampler and the time-stretching.
  - Measured on the dev stack:
    - voice reaches the mix about 2.6 s after it is spoken, by design (v2 took about 0.2 s);
    - a 10-minute run had 0 underruns;
    - the level is exact for both mono and dual-mono capture.
  - Takeover from another page leaves the new presenter's line pending until its first valid chunk.
  - New close codes: 4400 (bad stream) and 4500 (decoder error, then a reconnect with backoff).
  - The reconnect grace is cleared only by decoded audio.
- The dev compose sets `VITE_DEV_HLS_PROXY_TARGET` for `control-panel-dev`.

### Fixed

- The api no longer logs a warning when a browser aborts a Range request for library audio.

### Removed

- The live mic v2 PCM path: the frame codec, the jitter buffer, arrival-jitter estimation, the Hermite resampler and
  the sample ring.

### Known issues

- Safari logs one underrun at the start of each session. The suspected cause is a short first MediaRecorder chunk;
  this is not confirmed.
- The relay in Realtime mode has not been verified end to end, and Firefox has not been tested.

## [0.1.0] - 2026-12-06

The first tagged release. It covers everything up to the public deployment.

### Added

- **Library.** Upload, edit and delete songs, jingles, ads and voice tracks, all stored in Garage (S3). ID3 tags and
  cover art are extracted on upload. Categories are many-to-many, and ads have active windows.
- **Playback queue.** A manual queue with drag-and-drop reordering, plus scheduled blocks (recurring and one-off
  rules). Clock wheels fill the queue from category/tag pick rules, with artist, album and song separation.
- **Encoder.** One continuous PCM mixing bus with a look-ahead limiter, encoded by ffmpeg to multi-bitrate HLS
  (optionally Low-Latency HLS via GPAC).
  - Mixing: song-to-song crossfades with per-song mix points, a jingle overlay with ducking, and external stream
    relays.
- **Live mic (v2).** A raw-PCM websocket transport from the manager's browser to the encoder. The encoder owns the
  session, and music ducks while the mic is live (ADR-0001, ADR-0002, ADR-0005).
- **Control panel.**
  - Pages: Dashboard, Queue, libraries, Schedule, Clock wheels, External streams, Scratch pad, System status.
  - Settings: station, stream and queue rules.
- **Public player.** HLS playback with now-playing data.
- **Deployment.** Caddy is the only public entry point, with optional TLS. A self-contained
  `deploy/docker-compose.yml` runs the GHCR images, and `install.sh` generates the secrets (ADR-0006).

### Changed

- MinIO is replaced by Garage as the object store (ADR-0003).
- Toolchain: Node 24, pnpm 10.34.9, TypeScript 7, Prisma 7, Vite 8, React 19, `@nats-io` v3 clients (ADR-0004).
- nginx is replaced by Caddy.

### Security

- `cross-spawn` is overridden to `^7.1.1` (Windows-only command injection).

[Unreleased]: https://github.com/SPECTADO/pure-online-radio/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/SPECTADO/pure-online-radio/releases/tag/v0.1.0
