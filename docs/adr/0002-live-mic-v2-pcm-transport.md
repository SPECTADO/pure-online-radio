---
spoor_id: ca48dc5b-6063-445a-84fa-4c36b08cb3fa
---
# ADR-0002: Live mic v2 — raw PCM transport, encoder-owned sessions

- **Date:** 2026-12-05
- **Status:** Accepted (pending owner review); superseded in part by [ADR-0007](0007-live-mic-v3-opus-chunks-per-connection-decoder.md) and by [ADR-0018](0018-several-live-mic-sessions-at-once.md) (decision 5's single-session rule: several sessions, one per user, cap 4; see below)
- **Deciders:** Claude (agent, multi-agent implement/review workflow), requested by Ladislav Soukup, who granted a
  free hand to replace the transport and asked for no v1 backward compatibility
- **Supersedes:** ADR-0001 decision 1 entirely, and the `wsUrl` / `live.ended` parts of decision 3

> **Superseded in part by ADR-0007 (2026-12-06).** Replaced: decision 1 (raw PCM, no codec, no ffmpeg), the frame header
> and `sampleRate` in decision 2's hello (now `v:3` with `format`), decision 3 (adaptive jitter buffer, Hermite
> resampler, drift compensation, backlog shedding; now a fixed playout buffer), and amendments 1-3 as far as they
> concern that buffer: the replay queue (3), the jitter estimate (2) and the draining-tail rule (1, now a splice
> between decoders). The "Uplink is ~768 kbit/s", "Latency ~220 ms" and "resampler has no anti-alias filter"
> consequences no longer apply. Still in force: the URL without a token, hello/ready, close codes 4001/4008/4009,
> decisions 4 and 6-8 (limiter and duck, persisted music volume, panel store, browser processing off), decision 5
> except its single-session rule (see the ADR-0018 note below) and amendments 4 (peak limiter, now in
> `micLimiterWorklet.js`), 5 and 6.
>
> **Superseded in part by ADR-0018 (2026-12-07).** Replaced: decision 5's "a second start is refused unless
> `takeOver` is set". Several sessions may now be on air at once (at most 4, one per user); a user's new session
> replaces their own older one, and `takeOver` is only a compatibility flag for a pre-0.4.0 encoder. The rest of
> decision 5 (encoder-owned session state, the api mirror, the token digest) still applies, now as a list of
> sessions.

## Context

The owner reported audio dropouts, delay, and quality/volume problems with live mic v1 (browser `MediaRecorder`
WebM/Opus chunks → websocket → a per-session `ffmpeg -i pipe:0` decode in the encoder). An end-to-end repro and a code
audit found defects that tuning could not fix:

- `MediaRecorder` delivers audio in ~250–320 ms bursts, so the encoder needed a ≥1 s jitter buffer, and ffmpeg's
  container probing added a silent start delay of its own.
- Every underrun caused a full silent re-buffer. The buffer target only ever grew, a backlog was hard-trimmed by
  about 4 s at once, and there was no compensation for clock drift between the browser and the encoder.
- Music ducked as soon as the session was authorized, before any mic audio arrived. The mixer's `Math.tanh` soft
  clip coloured the whole bus, and mic edges (start, stop, gaps) were not faded.
- The api's one-broadcast guard was a wall-clock guess, so it went stale after api/encoder restarts. A route change
  in the panel could orphan a broadcast. The command ack was sent before the handler ran. The session token was in
  the websocket URL and in logs.

## Decisions

1. **Raw PCM over the websocket, no codec.** The browser captures with an AudioWorklet at the AudioContext's
   default rate and sends one binary message per 20 ms frame: a uint32 LE `seq` followed by s16le mono samples. The
   encoder resamples in-process (4-point Hermite) to 48 kHz. There is no ffmpeg in the mic path.
2. **Hello handshake instead of a URL token.** The URL is `ws(s)://<page host>/live-mic/<sessionId>`. The first
   message is `{type:"hello", v:2, token, sampleRate}`, sent within 5 s, and the server answers `ready`. Close codes
   4001 (unauthorized), 4008 (session ended) and 4009 (replaced; the newer socket wins) are terminal. On any other
   close the client reconnects with the same session id and token for up to 20 s. All wire constants and schemas
   live in `packages/shared-types/src/live-mic/protocol.ts`.
3. **Adaptive jitter buffer with drift compensation and gradual backlog shedding.** Playback starts at 250 ms. The
   target is clamp(2.5 × jitter, 200 ms, 2 s); it grows on underruns and decays while playback is clean. The
   resampling ratio absorbs drift (±1 %). A backlog is shed through near-silent frame drops plus up to +3 % speed-up,
   and is hard-trimmed only above target + 4 s. Every edge of mic audio is faded, and a stop drains the buffered
   audio. This replaces ADR-0001 decision 1.
4. **One always-on look-ahead limiter on a linear sum** (ceiling 0.98, 5 ms look-ahead, 150 ms release), transparent
   below the ceiling. `Math.tanh` is removed everywhere. Music ducks only while the mic is *delivering* audio (dB
   ramps: 300 ms attack, 1 s release, 2 s hold); a jingle duck combines with it as `min()`.
5. **The encoder owns the session state.** The states are `connecting`, `live`, `reconnecting` and `ending`. Every
   change is published on `radio.encoder.status.live.state` and embedded in the heartbeat; this replaces
   `live.started` / `live.ended`. The api only mirrors that snapshot (no wall-clock guard) and treats the encoder
   as offline after 15 s without status. A second start is refused unless `takeOver` is set. The token is kept as a
   SHA-256 digest, never logged, and redacted from `CommandAuditLog`.
6. **The music volume is persisted** in `StationSettings.liveMusicVolume` (migration
   `20261205120000_add_station_live_music_volume`). It is sent in every `live.start`, and the api re-sends it whenever
   the encoder reports a different value (e.g. after a restart).
7. **The panel owns the broadcast in a module-level store** (`liveMicStore.ts`), not a page component. Go-live
   order: mic first, then the session, then the handshake. Every tab shows who is on air and offers Stop / Take over.
8. **Browser voice processing stays off** (ADR-0001 decision 2 still holds). An optional, gentle in-page chain
   (80 Hz highpass + 3:1 compressor) replaces it.

## Consequences

- **Uplink is ~768 kbit/s** at 48 kHz mono (~706 kbit/s at 44.1 kHz), against roughly 32–64 kbit/s for Opus. That is
  fine on LAN or broadband. On a weak uplink Chrome keeps queueing in its network stack (`bufferedAmount` stays ~0),
  so the symptom is late audio: encoder underruns, then a backlog the jitter buffer sheds; the panel shows "weak
  connection" on new underruns. If this becomes a problem, add Opus via WebCodecs; the frame header and handshake can
  stay.
- **Latency:** measured send → mixer latency on a clean link is ~220 ms median (184–270 ms), and click → first mic
  audio in the mixer ~0.34 s, against v1's 1.33 s; plus 5 ms from the limiter. Listeners are still many seconds behind
  because of HLS.
- **The resampler has no anti-alias filter.** Downsampling from 88.2/96 kHz contexts (rare) can fold content above
  24 kHz into the audible band. Add a short low-pass before decimation if it ever matters.
- **Replay buffer (amended, see below):** audio captured while (re)connecting is queued, up to 1 s, and sent after the
  next `ready`. A longer outage drops the oldest audio, and the server sees the gap in `seq`.
- **An encoder restart ends a broadcast.** Sessions live only in encoder memory, and the reconnect is refused with
  4001.
- **Verification:** unit, protocol and property tests (including 30 min simulated drift), plus an end-to-end
  measurement run on 2026-12-05 against the dev stack in headless Chrome with a fake-mic WAV (numbers in README,
  "Live Mic" → *Measured end-to-end*). A real hardware mic, Safari/Firefox capture and HTTPS/remote networks are
  still unverified.

## Amendments after the end-to-end measurement (2026-12-05)

Decided by Claude (agent, measurement workflow), pending owner review. Each was a defect the measurement found:

1. **Quick restart waits for the previous tail.** A new session no longer fades a still-draining session out within
   one frame, because that cut up to 180 ms of the previous presenter's last words. Instead it starts right after
   the tail (one-frame crossfade) when the tail is at most 1 s; a longer backlog is still faded out. This replaces
   "a new session fades a still-draining old one" in decision 3.
2. **The jitter estimate ignores one-off stalls.** It ignores the two worst one-second buckets of its 10 s window.
   One 500 ms stall used to lift the target from 250 to 1000 ms, and the slow decay (20 ms per 10 s) kept latency
   about 0.75 s higher for many minutes. Now it costs one +100 ms underrun step. Recurring jitter is still measured.
3. **Client replay queue and an immediate first reconnect.** This reverses the "no replay buffer" consequence. A
   short blip (page-side close, proxy restart) now loses no audio; the encoder's backlog shedding absorbs the burst.
4. **A peak limiter in the capture worklet** (−1 dBFS, instant attack, 200 ms release, bit-exact below the
   ceiling). Mic gain 400 % on a hot voice used to hard-clip 25 % of the samples before the encoder's limiter could
   act.
5. **Duck ramps cover the distance of a music-volume change.** The rate used to come from the new depth only, so
   0 % → 60 % while live took about 13 s.
6. **Panel:** when the link gives up after the reconnect grace, the panel forgets the dead session instead of
   showing a stale "ON AIR" until the next poll. The panel's own draining session reads "you", not the user name.
