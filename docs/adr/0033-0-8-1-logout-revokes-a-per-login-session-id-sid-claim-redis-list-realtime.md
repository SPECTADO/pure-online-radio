---
spoor_id: 3c932459-3d30-47d2-82df-a2bcf4af2d70
adr: 33
title: "0.8.1: logout revokes a per-login session id (sid claim + Redis list); realtime websocket gated by Caddy forward_auth"
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m105]
tags: [security, auth, v0-8-1]
anchors: [apps/api/src/modules/auth/sessionRevocation.ts, apps/api/src/modules/realtime/realtime.routes.ts, apps/webserver/Caddyfile, apps/api/src/modules/users/userPolicy.ts, apps/api/src/modules/liveMic/stopLiveSessions.ts]
---
# 0.8.1: logout revokes a per-login session id (sid claim + Redis list); realtime websocket gated by Caddy forward_auth

## Context
The low-severity findings of the 0.8.0 review needed fixing. Logout must end one login without signing the user out on every other device. The NATS read path uses one shared static password, and per-user NATS credentials would be a large change. The owner decided that every logged-in user may read and download the audio library, but a listener without a login must never reach source audio.

## Decision
We use a per-login `sid` claim in access and refresh JWTs. `POST /auth/logout` puts the sid on a Redis revocation list for the refresh-token lifetime, and `loadRequestUser` refuses revoked sids. We will gate `/realtime/*` with Caddy `forward_auth` against `GET /realtime/authorize` before proxying to NATS.

## Consequences
- Logout ends only the current login, and other devices stay signed in.
- Anything that bumps `sessionVersion` also stops that user's live-mic session (`stopLiveSessionsOf`), because the mic websocket token is separate.
- A non-ADMIN holder of `users.manage` may remove keys from, deactivate, or log out only users whose every current key it could grant. This extends ADR-0016.
- Trade-off: a Redis error fails open with a warning, so a revoked sid may still work during an outage.
- Trade-off: an already-open websocket is not cut, and inside the stream every logged-in user sees everything.

## Alternatives considered
- Refresh-token rotation with a server-side token table: more state and a migration, and reuse detection logs people out on races.
- Bumping `sessionVersion` on logout: logs out every other device.
- Per-user NATS credentials (nkeys/JWT): a large change.
