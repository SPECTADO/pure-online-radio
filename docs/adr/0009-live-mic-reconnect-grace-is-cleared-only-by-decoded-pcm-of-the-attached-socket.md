---
spoor_id: 9019c6d3-8530-4545-8f3b-0bba951a2bd3
adr: 9
title: Live-mic reconnect grace is cleared only by decoded PCM of the attached socket, not by a received chunk; decoder pinned to Opus with a 6 s output watchdog
status: proposed
date: 2026-12-06
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m21]
tags: [live-mic]
anchors: [apps/encoder/src/controllers/liveMicController.ts, apps/encoder/src/sources/mic/micDecoder.ts, apps/control-panel/src/lib/liveMicBroadcast.ts]
---
# Live-mic reconnect grace is cleared only by decoded PCM of the attached socket, not by a received chunk; decoder pinned to Opus with a 6 s output watchdog

## Context
A review of live mic v3 found that a chunk which passed the container magic check but was undecodable by ffmpeg cleared the reconnect grace, so the 4500 reconnect loop ran until the 6 h expiry. The 1 MiB stdin cap only bounds memory and does not validate input. On ffmpeg 5.1.9, WebM Opus and Ogg Opus decode fully, but FLAC-in-Matroska yields 0 bytes while ffmpeg keeps running.

## Decision
We will clear the reconnect grace only once the current line's decoder emits PCM. We use a decoder pinned to Opus input, with a stall watchdog that fails the line to 4500 when no PCM appears for 3 timeslices after a write.

## Consequences
- Reconnect loops end on real decode failure instead of running until the 6 h expiry.
- A silently stalled decoder is reported as a failure rather than hanging.
- Trade-off: the client keeps its backoff until stats show audio, so a `ready` signal alone no longer counts as recovery.
- Trade-off: the pinned decoder accepts Opus only, so other codecs such as FLAC-in-Matroska fail.

## Alternatives considered
- Shrinking the stdin byte cap: rejected, because one legal message can be up to 512 KiB.
- A separate failure counter: rejected.
