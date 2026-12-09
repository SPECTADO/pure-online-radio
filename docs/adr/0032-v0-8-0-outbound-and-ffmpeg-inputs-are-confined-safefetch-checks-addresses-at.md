---
spoor_id: 12c1bb94-79cc-49a6-a452-abb44bc4fb3f
adr: 32
title: "v0.8.0: outbound and ffmpeg inputs are confined: safeFetch checks addresses at connect time (node:http lookup), relays http(s)-only with own LAN switch, library/relay ffmpeg whitelisted, CORS closed"
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m102]
tags: [v0-8-0, security]
anchors: [apps/api/src/lib/safeFetch.ts, apps/api/src/modules/externalStreams/relayUrl.ts, apps/encoder/src/sources/relaySource.ts, apps/encoder/src/sources/queueSource.ts, apps/api/src/middleware/cors.ts, apps/encoder/src/ws/liveMicServer.ts, apps/api/src/config/secretCheck.ts]
---
# v0.8.0: outbound and ffmpeg inputs are confined: safeFetch checks addresses at connect time (node:http lookup), relays http(s)-only with own LAN switch, library/relay ffmpeg whitelisted, CORS closed

## Context
A code review of the security fixes flagged seven findings for release 0.8.0, and an independent verification then found gaps that were fixed in the same release. `fetch()` cannot have its address resolver hooked without adding undici, so the DNS-rebinding residual risk accepted in ADR-0010 remained open. The fixes also cover relay URL schemes, ffmpeg protocol and format handling, CORS, live-mic socket slots, and production secret checks.

## Decision
We will send outbound requests through `node:http(s)` with a `lookup` hook that checks addresses at connect time. We will accept only http(s) relay URLs and whitelist ffmpeg protocols and formats for relay and library inputs. We will also close CORS by default and refuse production startup with placeholder secrets.

## Consequences
- Trade-off: `safeFetch` now depends on `node:http` plumbing, and its response callback must reject on hostile responses rather than crash the api.
- Relay URLs get their own `RELAY_ALLOW_PRIVATE_NETWORKS` switch, separate from the podcast one. Private addresses are checked on save and again before start.
- Trade-off: ffmpeg still follows redirects and re-resolves hosts for relays. This residual risk is accepted.
- Live-mic newcomers evict the oldest unauthenticated socket, but a multi-address flood can still break a presenter's reconnect. The real fix is a token in the websocket handshake, which is a protocol change and is not yet done.

## Alternatives considered
- Proxy relays through the api, as podcasts do (ADR-0012): rejected for now as too large.
- Add undici to hook `fetch()`'s resolver: not taken, because `node:http`'s `lookup` hook avoids the dependency.
