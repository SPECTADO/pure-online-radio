---
spoor_id: 44ca4be9-eb21-42f4-a8d9-364f3f27a86c
---
# ADR-0007: Live mic v3 — Opus chunks over the websocket, one ffmpeg decoder per connection

- **Date:** 2026-12-06
- **Status:** Accepted (pending owner review)
- **Deciders:** Ladislav Soukup asked for the LiveSport transport to be ported and for the header monitor; design choices by Claude (agent workflow), pending owner review
- **Supersedes in part:** ADR-0002 (decision 1, the hello's `sampleRate` and frame header, decision 3, and the buffer-related amendments 1-3; see the note at the top of ADR-0002)
- **Superseded in part by:** [ADR-0011](0011-live-mic-250-ms-timeslice-with-600-ms-hold-0-9-s-latency-safari-5-5-s-capture.md) (2026-12-07): the
  timeslice is now 250 ms (latency ~0.85-0.95 s instead of ~2.6 s), the decoder watchdog a fixed 6 s, the trim
  threshold 1 s; Safari's capture warm-up explains the open Safari underrun below. Also by
  [ADR-0018](0018-several-live-mic-sessions-at-once.md) (2026-12-07): its assumption of a single live session no longer
  holds; up to 4 sessions (one per user) may be on air, each with its own connection and decoder.

## Context

Live mic v2 (ADR-0002) sent raw PCM from an AudioWorklet and resampled it in the encoder behind an adaptive jitter
buffer. The owner asked for the transport of the LiveSport HLS uploader instead (`/Users/ladasoukup/PROJECTS/LiveSportCMS`,
read-only reference): the browser's `MediaRecorder` produces Opus chunks, they go over a websocket, and the encoder
decodes them with ffmpeg. LiveSport runs that in production with a 2 s timeslice. It is also the v1 architecture
that ADR-0002 replaced, so this decision has to say why it is acceptable now: v1's problems were its tuning (a
1 s+ jitter buffer with silent re-buffers, a hard-trimmed backlog, no drift handling, music ducked before audio
arrived), and most of those fixes sit outside the transport and are kept (see Decisions 6).

## Decisions

1. **MediaRecorder Opus chunks, one binary websocket message per chunk, no header of our own.** The client picks the
   first supported format of `opus-webm` (`audio/webm;codecs=opus`), then `opus-ogg` (`audio/ogg;codecs=opus`),
   at 96 kbit/s (`LIVE_MIC_OPUS_BITRATE`, radio voice) with a 2 s timeslice (`LIVE_MIC_TIMESLICE_MS`, as in
   LiveSport). There is **no PCM, mp3 or mp4 fallback**; a browser that records neither format gets an "unsupported
   browser" reason. `LIVE_MIC_PROTOCOL_VERSION` is 3 and `hello` is `{type:"hello", v:3, token, format}` (no
   `sampleRate`). The first binary message of a connection must start with the container magic of `format`
   (`firstChunkMatchesFormat`), otherwise the server closes with **4400** (terminal). **4500** (the connection's
   decoder died or produced no audio) is retryable: the client reconnects with a fresh recorder, at once when the
   connection had carried audio and with its normal backoff otherwise; its backoff and its 20 s give-up start over
   only when `stats` show audio from the link (`bufferMs` > 0 or a level above the floor), not at `ready`. The messages `ready`/`stats`/`ending`/`bye`, the token digest, the URL without a token
   and close codes 4001/4008/4009 are unchanged. The largest accepted message is 512 KiB.
2. **One disposable ffmpeg decoder per websocket connection** (`apps/encoder/src/sources/mic/micDecoder.ts`). The first
   WebM chunk carries the container header and later chunks do not, so a decoder cannot be reused across
   connections and a client must never send chunks recorded for one socket on another. Every connection therefore
   starts a **fresh MediaRecorder after `ready`**, and the encoder spawns a fresh decoder. Handlers are bound to
   their own process, so an old decoder closing cannot affect a newer one. Input flags follow LiveSport (explicit
   demuxer, `-use_wallclock_as_timestamps 1`, `+genpts`); output is mono f32le 48 kHz on stdout. The decoder is
   **pinned to Opus** (`-c:a libopus` as an input option, `-map 0:a:0`, `-protocol_whitelist pipe`), because the
   server checks only the container magic: another codec inside a valid container yields no PCM instead of being
   decoded and aired (checked on the image's ffmpeg 5.1.9 with WebM Opus, Ogg Opus and FLAC-in-Matroska). The
   decoder is failed (4500) when it exits unexpectedly, when it has produced **no PCM for 6 s** (three timeslices)
   after a chunk was written to it (an output watchdog: it covers a process that stopped reading and one that reads
   without decoding), or when more than 1 MiB waits in its stdin pipe (a memory bound only), instead of dropping a
   chunk mid-stream.
3. **Downmix filter chosen for both recording layouts.** Chrome records the mic as dual mono if the tap is stereo; a
   true mono track is also possible. LiveSport's `pan=mono|c0=0.5*c0+0.5*c1` is right for stereo but would halve a
   mono track. The decoder uses `aresample=rematrix_maxval=1,aformat=channel_layouts=mono,asetpts=N/SR/TB`: a mono input is
   not rematrixed, a stereo input becomes 0.5*L + 0.5*R (unity for dual mono), and the container timestamps are
   replaced by the sample count. Real-ffmpeg tests generate a mono and a stereo fixture at test time and check the
   level. The mic is duplicated to stereo at unity gain in `MicSource`.
4. **A fixed playout buffer replaces the adaptive jitter buffer** (`sources/mic/playoutBuffer.ts`), standing in for the
   PulseAudio stream buffer of the LiveSport encoder. Playback starts `LIVE_MIC_PLAYOUT_HOLD_MS` = 600 ms after the
   first decoded samples arrive, and again after an underrun (fade out, silence, one re-hold; no target growth). A
   latency bound trims the excess (with a 5 ms crossfade) when the minimum depth stayed more than 1.5 s above the hold
   for a 10 s window. A new connection's decoder is spliced in after the previous one's tail. There is no resampler
   and no drift compensation: decoded audio at 48 kHz is played at 48 kHz.
5. **Client backpressure never drops a mid-stream chunk.** When `socket.bufferedAmount` exceeds 64 KiB
   (`LIVE_MIC_CLIENT_WATERMARK_BYTES`) the client closes the socket and reconnects with a fresh recorder through the
   normal reconnect path. Audio captured while disconnected is not queued or replayed (this reverses ADR-0002
   amendment 3).
6. **Kept unchanged, because they do not depend on the transport:** the HTTP routes, the NATS subjects and payloads,
   the DTOs, the session states, the token digest and its redaction, takeover, the reconnect grace that only audio
   clears (ADR-0005; "audio" now means the first samples **decoded** from the new connection, not a received chunk,
   since a chunk can pass the magic check and still be undecodable), the persisted music volume, the music duck (`MicDuck`), the always-on limiter and the mixer
   (the `Math.tanh` soft clip stays gone). The panel's peak limiter moved from the capture worklet to
   `micLimiterWorklet.js`, which now only limits and meters (no PCM output mode).
7. **The panel's `BroadcastAudioEngine`** (ported to TypeScript from LiveSport, `lib/audio/broadcastAudioEngine.ts`) owns the
   microphone and the Web Audio graph for the mic test, the broadcast and the header Monitor's "Hear my mic" (ADR-0008).
   The capture is opened once and shared through named holds. The MediaRecorder reads a stereo tap, so the
   recording is dual mono. The v2 files (`micCaptureWorklet.*`, jitter buffer, arrival-jitter estimator, Hermite
   resampler, sample ring) and their tests are deleted; there is no dual transport.

## Consequences

- **Latency is by design about 2.6 s from speech to the mixer** (up to a 2 s chunk, plus the 600 ms hold), against
  ~220 ms measured for v2. This is the main cost of the decision, accepted because the owner asked for LiveSport's
  transport and parameters. The music ducks only when the mic audio arrives, so the presenter hears the music bed that
  long ahead of their own voice; the Monitor's "Hear my mic" gives a local, low-latency return on headphones. This returns to the
  v1 architecture (MediaRecorder + per-connection ffmpeg) with LiveSport's parameters instead of v1's tuning; v1's
  complaints about delay were measured at 1.33 s click-to-audio, and v3 is expected to be worse on that measure.
- **Uplink drops** from ~768 kbit/s to about 96 kbit/s plus overhead.
- **A reconnect loses the speech around the drop** (a fresh recorder and a fresh decoder; nothing is replayed), and an
  underrun is a gap followed by a 600 ms re-hold.
- **One ffmpeg process per connection** is added to the encoder, and `ffmpeg` must be able to demux WebM and Ogg Opus in
  the encoder image. Reconnect loops can spawn processes repeatedly. What bounds them is the reconnect grace: it is
  cleared only by decoded audio, so a session whose connections never produce any (the decoder dies or stalls every
  time and the socket is closed with 4500) ends 20 s after the first failure; within that time the client backs off
  (250 ms → 2 s) because a connection that carried no audio does not reset its backoff. The 32-connection cap and
  the 5 s hello timeout limit sockets, not this loop.
- **Container magic is checked only on the first message**; a corrupt later chunk is handled by ffmpeg and shows up as a
  decoder exit (4500) or a gap.
- **Measured on 2026-12-06** (headless Chrome 158 with a fake-mic WAV against the dev stack; method and full numbers in
  the README "Live Mic" entry):
  - Chrome records dual-mono WebM Opus. The level is unity from the WAV to both HLS variants (-15.05 dBFS RMS in,
    -14.86 to -15.19 on air).
  - Capture to mixer: 2.64 s median. Click to first mic audio in the mixer: 2.75-2.81 s.
  - A 10-minute run had 0 underruns, trims or decoder restarts, and no gaps on air.
  - The duck and the stop tail behave as designed.
  - Restart of the proxy, decoder kill (4500), a 3 s stall, takeover and hostile clients (4400, 4500 loop bounded at
    20 s) recover or end as described above.
  - The production targets `encoder:runtime` and `api:runner` build.
  - Three Safari 27.2 sessions logged one underrun each, plus about 1.1 s less decoded audio than wall time; the
    cause is open.
- **Still unverified:** Firefox, a Chrome hardware mic, real packet loss, and HTTPS/remote networks.
