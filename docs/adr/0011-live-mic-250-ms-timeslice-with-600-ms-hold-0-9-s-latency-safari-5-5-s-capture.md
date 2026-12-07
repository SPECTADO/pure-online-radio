---
spoor_id: da7d5cc6-fe41-439b-a747-a4b6754004a1
adr: 11
title: "Live mic: 250 ms timeslice with 600 ms hold (~0.9 s latency), Safari 5.5 s capture warm-up gate, presenter Skip/Start waits for the mic tail"
status: accepted
date: 2026-12-07
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m32]
tags: [live-mic, latency, safari, adr]
anchors: [packages/shared-types/src/live-mic/protocol.ts, apps/encoder/src/controllers/queueController.ts, apps/encoder/src/sources/micSource.ts, apps/control-panel/src/lib/audio/captureConstraints.ts, docs/adr/0011-live-mic-250-ms-timeslice-with-600-ms-hold-0-9-s-latency-safari-5-5-s-capture.md]
---
# ADR-0011: Live mic latency pass — 250 ms chunks, Safari capture warm-up, song start waits for the presenter

- **Date:** 2026-12-07
- **Status:** Accepted (owner, 2026-12-07)
- **Deciders:** Ladislav Soukup reported the three problems (quiet start in Safari, the next song starting ~2.5 s
  before the presenter finished, ~2.6 s mic latency) and suggested delaying the song start by the mic latency; the
  design and the constants were chosen by Claude (agent), pending owner review
- **Supersedes in part:** ADR-0007 (decision 1's 2 s timeslice, decision 2's "three timeslices" watchdog, decision
  4's 1.5 s trim threshold, and the ~2.6 s latency consequence)
- **Superseded in part by:** [ADR-0018](0018-several-live-mic-sessions-at-once.md) (2026-12-07): its assumption of a
  single live session no longer holds; up to 4 sessions (one per user) may be on air, and decision 4's song-start
  wait uses the largest playout lag of every session on air or draining.

## Context

Live mic v3 (ADR-0007) used LiveSport's 2 s `MediaRecorder` timeslice and a 600 ms playout hold: ~2.6 s from speech
to the mixer. The owner broadcasts from Safari 27 (macOS) and reported, on the public stream:

1. the first ~2.5 s after going on air are quiet, then the volume jumps;
2. after talking, clicking the next song starts it ~2.5 s before the presenter's last words have played;
3. the latency should be about 1 s.

Measurements on 2026-12-07 (method in the README Live Mic "Latency pass"): WebKit (the system WebKit of Safari 27.2,
driven from a WKWebView) with the panel's getUserMedia constraints delivers the microphone ~25-30 dB too quiet until
4.89-4.99 s after getUserMedia when `echoCancellation` is false, then switches to the real signal; the AudioContext
stalls ~0.35 s at +0.4-0.9 s and ~0.5 s at +4.0-4.6 s, so the first chunks hold ~1 s less audio than wall time (the
one underrun per Safari session in the encoder logs, Spoor m25). It happens on every capture open, with no event to
detect it. WebKit emits exact 100/250/500 ms chunks, Chrome rounds up to 60 ms Opus packets (300 ms at a 250 ms
timeslice); both are regular to a few ms, and the encoder's ffmpeg (5.1.9 in the image) answers each chunk within
2-8 ms without any probe/buffer flags.

## Decisions

1. **`LIVE_MIC_TIMESLICE_MS` = 250 ms; `LIVE_MIC_PLAYOUT_HOLD_MS` stays 600 ms.** In steady state the playout buffer's
   depth floor just before each chunk equals the hold whatever the chunk length, so the hold alone is the margin for
   a late chunk; keeping 600 ms keeps the jitter tolerance that gave 0 underruns in the 10-minute e2e run (floor
   540-560 ms). Latency becomes chunk interval + hold: 0.86 s (Safari), ~0.91 s (Chrome, 300 ms chunks + its ~60 ms
   encoder delay). Rejected: 100 ms chunks (4x the messages for 150 ms), a smaller hold (would trade robustness
   for ~0.1-0.2 s), probe/buffer flags on the decoder (nothing to gain: output is already immediate).
2. **Constants that assumed 2 s chunks:** the decoder's output watchdog becomes a fixed 6 s
   (`LIVE_MIC_DECODER_STALL_MS`) instead of 3 timeslices (750 ms would fail a decoder on a short hiccup); the
   playout trim threshold drops from 1.5 s to 1 s above the hold (so a stall leaves at most ~1 s of extra latency
   beyond one 10 s window); a new session waits for a previous session's tail up to 2 s instead of 3.5 s (normal
   tail ~0.85 s). The no-audio watchdog (5 s), the drain allowance (one timeslice) and the client flush timeout
   (1.5 s) are unchanged.
3. **Safari capture warm-up gate (client).** `BroadcastAudioEngine` records when each capture's getUserMedia
   resolved; in WebKit browsers (`isWebKitUserAgent`) going live waits until the capture is
   `WEBKIT_CAPTURE_WARMUP_MS` = 5.5 s old (button "Starting mic…", cancellable) before creating the session. A
   capture opened earlier by the mic test or the header Monitor is already warm. Rejected: echo cancellation on in
   Safari (1.2 s of silence instead, plus voice processing and ducking of other audio), level-based detection (a
   good interface's noise floor can be as low as the attenuated signal), opening the mic on page load (privacy
   indicator always on), and accepting the quiet start.
4. **Song start waits for the presenter (encoder).** `MicSource.playoutLagMs()` estimates how long until audio
   captured now is played: hold still to run + buffered audio + (while a socket is attached) time since the newest
   decoded samples arrived, capped at 1 s. `LiveMicController.micPlayoutLagMs()` takes the maximum over the live and
   the draining sessions. `QueueController` waits that long plus 100 ms, at most 3 s, before a `skip` or
   `manual-start` advance (inside its serialized advance chain, so a concurrent trigger queues behind and turns
   stale). This covers "next while ON AIR" (~0.95 s) and "OFF AIR, then next" (the draining tail only). Natural ends,
   mix-out triggers and `scheduled` advances never wait. The duck is unchanged: it follows mic delivery and
   releases when the drained mic is unmounted. Rejected: a fixed delay in the panel (wrong once the presenter is
   off air or the link stalls), delaying in the api (it does not know the encoder's buffer).

## Consequences

- Mic latency drops from ~2.6 s to ~0.85-0.95 s with the same jitter margin; four websocket messages per second
  instead of one half (negligible overhead: ~3.6-4.3 KiB per chunk).
- In Safari, the first go-live after opening the microphone takes ~5.5 s longer (click to first mic audio ~6.6 s
  instead of ~3.1 s), but nothing quiet goes on air and the music no longer ducks under the quiet warm-up. The 5.5 s
  was measured on one machine with the built-in microphone; other microphones may need retuning.
- A presenter's Skip/Start is acknowledged up to ~1-3 s later; now-playing reports the real mount time.
- Still to verify on the full stack: a real Safari session end to end, a Chrome hardware mic, Chrome in a background
  tab, and Skip ON AIR / after OFF AIR by ear.

## Amendment (2026-12-07): "Mic ready" pre-warm and an ON AIR countdown

- **Decided by:** Ladislav Soukup (owner), 2026-12-07; implemented by Claude (agent).
- **Why:** the warm-up gate works, but a presenter in Safari could only start speaking after "Starting mic…" ended,
  which made talking over the end of a song hard to time.
- **Decision:** the microphone is still off by default. A new **Mic ready** button opens it under its own engine hold
  (`READY_HOLDER` = `"mic-ready"`, next to `live-mic` and `monitor`) without going on air; it shows "Warming up… ready
  in N s" until the capture is past `WEBKIT_CAPTURE_WARMUP_MS`, then "Mic ready ✓", and stays open until the presenter
  releases it (same button), leaves/reloads the page or logs out -- no inactivity timeout (in-app route changes keep
  it; the engine is a singleton). ON AIR with a warm capture goes on air at once; with a cold one it shows a
  countdown ("Mic in 5… 4…", updated every 250 ms, cancellable) and then goes on air by itself (outside WebKit the
  warm-up is 0, so no countdown). OFF AIR -- and cancelling a countdown or a failed start once the mic was open --
  leaves the capture held as Mic ready, so the next ON AIR is instant. A device switch re-warms with a new countdown.
  The capture closes only when the last hold (`mic-ready`, `live-mic`, `monitor`) is released.
- **Consequences:** the OS microphone indicator stays on while the mic is ready (accepted by the owner); presenters
  who used "Test microphone" as a pre-warm workaround no longer need to.
