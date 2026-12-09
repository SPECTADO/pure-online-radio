---
spoor_id: 8b4b0ab9-c3ca-4277-81ee-00e306c4e127
adr: 36
title: Live-mic sessions carry the issuing sessionVersion; the api sweeps every reported session every 15 s and re-sends stops
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m111]
tags: [security, live-mic, auth]
anchors: [apps/api/src/modules/users/liveMicRevocation.ts, packages/shared-types/src/nats/messages.ts, apps/encoder/src/controllers/liveMicController.ts]
---
# Live-mic sessions carry the issuing sessionVersion; the api sweeps every reported session every 15 s and re-sends stops

## Context
Revoking a user previously stopped live-mic sessions only through in-memory state (a mirror and an issuance map). The later check looked only at `isActive` and `live.broadcast`, so a lost stop left a logged-out presenter on air. This is tracked as CWE-613. The encoder still has no database, so it cannot check revocation itself.

## Decision
We will add an optional `sessionVersion` to `live.start` and `LiveSessionInfo`, recording the version that issued each session. We use a sweep in the api that runs every 15 seconds with one `findMany` over all reported sessions and re-sends the stop until the encoder drops the session.

## Consequences
- A lost stop message is recovered on the next sweep, so a revoked presenter cannot stay on air indefinitely.
- The field is optional, so mixed api and encoder versions keep working, and an unknown version is never compared.
- Trade-off: revocation takes effect within one sweep, so latency can be up to 15 seconds.
- Trade-off: the sweep adds one `findMany` query every 15 seconds, and the encoder continues to depend on the api for the authoritative session state.
