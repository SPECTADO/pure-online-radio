---
spoor_id: ec8f5890-40af-403b-8627-739a862fe634
adr: 41
title: Web player (0.9.0) is one dependency-free custom element in one stable script, /embed/player.js, used by the page, the popup and embeds
status: proposed
date: 2026-12-11
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m126]
tags: [player, embed, frontend]
anchors: [apps/player/src/ui/player.ts, apps/webserver/Caddyfile, docs/briefs/v0.9.0-web-player.md, apps/api/src/middleware/cors.ts]
---
# Web player (0.9.0) is one dependency-free custom element in one stable script, /embed/player.js, used by the page, the popup and embeds

## Context
The owner asked for an embeddable player with no JavaScript libraries, shipped as one small, cached `.js` file. The popup had to be a self-contained link, colours had to be set in the admin, and HLS stays preferred over Icecast.

## Decision
We will build the player as one custom element, `<spectado-player>`, using shadow DOM and container queries with `bar` or `window` layouts. It is served from `/embed/player.js` for the page, the popup and embeds. Theme colours are two schemes (`window`, `embed`) of four `#rrggbb` values in `StationSettings.playerTheme`, and everything else is derived with `color-mix`.

## Consequences
- The script is about 12 kB gzipped. `/embed/player.js` is cached for one hour with `Access-Control-Allow-Origin: *`.
- `/public/*` now sends `Cross-Origin-Resource-Policy: cross-origin`, so covers and the logo show in embeds.
- Trade-off: the name `/embed/player.js` is in third-party embed codes and must never change.
- Trade-off: hls.js/light loads as a separate chunk on the first HLS Play in browsers without native HLS, so it is not part of the single file.
- Follow-up: only English ships. The dictionary and browser-language resolution are ready, and the station default-language setting comes with a second language. The player has been tested in Chrome only.

## Alternatives considered
- Keep React: rejected for size.
- Iframe embed: rejected because it was not requested, has a fixed height, and cannot lay out responsively to its container.
- Bundle hls.js into the single file: rejected because it adds about 115 kB gzipped for every user.
- Runtime zod in the player: rejected for size.
