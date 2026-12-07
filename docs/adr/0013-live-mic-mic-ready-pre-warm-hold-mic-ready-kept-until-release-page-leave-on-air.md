---
spoor_id: 4664c2d4-952a-4920-8f28-c85b64fccdc3
adr: 13
title: 'Live mic "Mic ready": pre-warm hold (mic-ready) kept until Release/page leave, ON AIR countdown when cold, warm after OFF AIR'
status: accepted
date: 2026-12-07
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m41]
tags: [live-mic, safari, ux]
anchors: [apps/control-panel/src/lib/liveMicStore.ts, apps/control-panel/src/components/LiveMicControls.tsx, docs/adr/0011-live-mic-250-ms-timeslice-with-600-ms-hold-0-9-s-latency-safari-5-5-s-capture.md]
---
# Live mic "Mic ready": pre-warm hold (mic-ready) kept until Release/page leave, ON AIR countdown when cold, warm after OFF AIR

## Context
The live mic is off by default, and on Safari the warm-up takes about 5.5 s. The presenter could not time talking over a song end because of the "Starting mic…" wait. Opening the mic on page load was rejected because it would keep the privacy indicator always on (ADR-0011). An inactivity timeout was rejected at the owner's request.

## Decision
We will add a "Mic ready" button that takes an engine hold, `mic-ready`, and keeps capture warm until the user releases it, leaves the page, or logs out. When capture is warm, ON AIR starts instantly; when it is cold, a cancellable "Mic in N…" countdown runs and then goes on air automatically. We use no inactivity timeout.

## Consequences
- The next ON AIR is instant after a warm capture, including after OFF AIR, a cancelled countdown, or a failed goLive once the mic has opened.
- Capture closes only when the last of mic-ready, live-mic, or monitor is released, and a device switch re-warms it.
- Trade-off: the mic stays open while "Mic ready" is held, with no inactivity timeout, so it runs until it is released, the page is left, the user logs out, or capture is lost.
- Follow-up: this amends ADR-0011 decision 3 (the Safari 5.5 s warm-up gate). The code is in `apps/control-panel/src/lib/liveMicStore.ts` and `apps/control-panel/src/components/LiveMicControls.tsx`.

## Alternatives considered
- Inactivity timeout on the warm capture: rejected by the owner.
- Opening the mic on page load: rejected because the privacy indicator would always be on.
