---
spoor_id: 27223710-34eb-4743-9181-dd7e722cfa6c
---
# ADR-0008: Control panel header Monitor (Stream, Realtime, own mic)

- **Date:** 2026-12-06
- **Status:** Accepted (pending owner review)
- **Deciders:** Ladislav Soukup asked for the LiveSport transport to be ported and for the header monitor; design choices by Claude (agent workflow), pending owner review

## Context

A manager can only hear the station by opening the public player, which plays the HLS stream a few segments behind the
live mix, and cannot hear their own voice at all without going on air. The owner asked for a monitor in the control
panel's header. Because the live mic (ADR-0007) is now about 2.6 s behind by design, a way to hear oneself without that
delay matters more than before.

## Decisions

1. **One header control, three modes, Off by default.** `Off`, `Stream` and `Realtime` are a single switch so the two
   playback engines can never run together. The mode **always starts Off after a reload** (playback must start inside a
   click); the volume and the output device are remembered in `localStorage`.
2. **Stream = the real public HLS** (`/master.m3u8` through `hls.js`, a framework-free port of the player's element,
   with the same retry backoff and Safari fallback). It is exactly what listeners hear, a few segments behind. `hls.js`
   is the only new dependency of the panel, added at the version range the player app already uses (already in the lockfile, so
   the 7-day release-age rule holds), and it is loaded lazily. The panel's dev server proxies `/master.m3u8`, `/high/`
   and `/low/` to the webserver (`VITE_DEV_HLS_PROXY_TARGET`, default `http://localhost:8000` for a host-side Vite;
   `docker-compose.override.yml` sets `http://webserver:80` for the `control-panel-dev` container).
3. **Realtime = an approximate browser-side re-creation of the mix, no HLS delay.** The encoder publishes its resolved
   mixer state on the new subject `radio.encoder.status.monitor` (`MonitorState` in `packages/shared-types/src/nats/monitor.ts`)
   on every change and on every heartbeat tick; the api caches the latest in Redis and serves it with its clock at
   `GET /status/monitor` (MANAGER and ADMIN). The panel loads the same library files, positions them with the
   encoder clock (an NTP-style offset against the api's `serverTime`), replays the crossfade, jingle-overlay and mic-duck
   curves from the shared `mixConstants`, and corrects drift by small seeks. The mic duck is not guessed from the
   session state: `MonitorState.mic.ducked` is the mixer's own duck flag (delivering or holding), republished when it
   flips, and the panel ramps on its transitions with the shared attack and release times. Accuracy is roughly +/-0.3 s and the
   final limiter is not modelled; this is orientation, not verification. Measured 2026-12-06 (headless Chrome, the
   panel's output recorded in the page and cross-correlated with the decoded HLS mapped to mixer time): +145 to +151 ms
   for mp3/m4a mounts, -250 to -312 ms for a 50 MB FLAC mount and -432 ms for that FLAC joined mid-track. The spread
   is the encoder's ffmpeg start lag (114-116 ms mp3/m4a, 519-525 ms FLAC on air) against the panel's fixed
   `ENCODER_START_LAG_MS` = 200; a deck mounted inside that lag waits for it rather than starting early (it used to
   start at once and then spend about 8 s at playbackRate 0.97). Publishing the first-frame time of each mount would
   remove the spread; not done. It deliberately does **not** include any
   presenter's voice. A relay plays from its upstream URL directly, so it can fail (mixed content on an HTTPS panel,
   unreachable upstream) and the monitor then says to use Stream.
4. **Own-mic monitoring uses the panel's `BroadcastAudioEngine` monitor API**, not a separate module: its own low-latency
   `AudioContext`, the selected output via `setSinkId`, and it never falls back to another output. The monitor
   opens the capture without going on air and works in any mode, including Off; going on air reuses the same
   capture (holds, no second `getUserMedia`). Monitor audio uses its own context and never reaches the ingest taps.
5. **Headphone rule.** The capture runs without echo cancellation (ADR-0001/0002), so a monitor on speakers would feed
   back to air. "Hear my mic" needs an "I'm on headphones" confirmation, once per page session; going on air while the
   monitor is audible without that confirmation switches the monitor Off with a toast. Own mic in Stream mode is
   allowed with a warning (the voice also returns from the broadcast a few seconds later).
6. **State** follows the panel's existing zustand store convention (`monitorStore.ts`, already a dependency used by
   `liveMicStore.ts`). A library preview mutes the monitor while it plays. The control is available to every panel user
   (the panel is for MANAGER and ADMIN; the snapshot route enforces both roles).

## Consequences

- Realtime depends on the encoder's state messages, the api's Redis cache, a clock offset estimate and the browser
  fetching library audio; any of them can be off, and the status shows "Encoder silent" after 15 s without a message.
  The encoder republishes on each heartbeat tick, which adds one small NATS message per tick.
- The browser downloads songs for Realtime in addition to the encoder's own reads (more traffic on the api/Garage
  path; media URLs are the existing `/library/.../audio` routes).
- Stream mode costs listener-grade latency by definition; Realtime is the only low-latency option and is explicitly
  not authoritative.
- `liveMicStore.ts`, `monitorStore.ts` and the DOM components have no unit tests; the pure model, the clock sync,
  the engine adapter (against a fake engine) and the schemas do.
- **Unverified:** Stream playback through Caddy, Realtime with real encoder messages over NATS/Redis/the api, range
  requests on library audio through Caddy, the setSinkId and media-element fallback behaviour, browser autoplay and
  user-activation rules, and whether "Hear my mic" really reuses the open capture without a second permission prompt
  (only fake-engine tests cover it). The control-panel image needs a rebuild for `hls.js` and possibly refreshed
  anonymous `node_modules` volumes.

## Note, 0.6.0 (2026-12-08): Stream mode follows the output

Decision 2 above describes the Stream mode of the HLS-only station. Since 0.6.0 the station has an Icecast output
too ([ADR-0022](0022-icecast-output-mode-exclusive-hls-icecast-switch-bundled-icecast-service-fixed.md)), and Stream
mode plays whatever is *active*: it reads `GET /public/stream`, plays `/master.m3u8` through `hls.js` in HLS mode and,
in Icecast mode, a plain `<audio>` on `/stream/high` (same retry backoff, volume and output device; the pill shows
"Stream · delayed" with no latency figure, as a progressive stream has no live edge). The panel's dev server proxies
`/stream/` too. Realtime mode is unchanged. The decisions above are otherwise left as written.
