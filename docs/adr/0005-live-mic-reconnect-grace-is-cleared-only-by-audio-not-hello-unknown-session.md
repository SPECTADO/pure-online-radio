---
spoor_id: 2c097317-c76e-4e39-b13c-dea267e4474b
adr: 5
title: Live-mic reconnect grace is cleared only by audio, not hello; unknown-session sockets rejected before taking a slot
status: proposed
date: 2026-12-05
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m14]
anchors: [apps/encoder/src/controllers/liveMicController.ts, apps/encoder/src/ws/liveMicServer.ts, apps/api/src/modules/liveMic/liveMic.routes.ts, docker-compose.override.yml, .env.example]
---
# Live-mic reconnect grace is cleared only by audio, not hello; unknown-session sockets rejected before taking a slot

## Context
Live-mic sessions let an encoder socket reconnect after a drop within a grace period. Review found that `LiveMicController.attach` cleared the grace timer without any audio arriving, and that unknown session IDs counted against `MAX_CONNECTIONS`, so anonymous floods could lock out other clients. A `live.start` for an already active live mic also needed a clear response.

## Decision
We will clear the reconnect grace timer only when the first audio frame arrives, and keep the first drop's deadline across repeated drops. We will close sockets with unknown session IDs using code 4001 before they take a connection slot. The encoder will re-publish `live.state` before refusing `live.start` with `LIVE_MIC_START_ALREADY_ACTIVE_ERROR`, and the API will wait up to 1 s for it and answer 409.

## Consequences
- Trade-off: A socket that reconnects without sending audio ends 20 s after the first drop, so a silent reconnect gets no extra time.
- Unknown session IDs can no longer exhaust `MAX_CONNECTIONS`, which removes the anonymous flood lockout.
- Trade-off: A conflicting `live.start` may take up to 1 s before the API returns 409.
- Follow-up: The dev API and encoder ports are bound to 127.0.0.1, and `.env.example` leaves Garage keys empty with `:?` guards in compose. These were fixed in the same review pass but are not covered by this decision.
