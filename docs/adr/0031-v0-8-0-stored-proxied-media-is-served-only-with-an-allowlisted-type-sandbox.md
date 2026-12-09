---
spoor_id: 724639e9-e45e-4cf9-9bf8-624086c9ecd1
adr: 31
title: "v0.8.0: stored/proxied media is served only with an allowlisted type + sandbox headers; images stored only when their bytes are JPEG/PNG/WebP/GIF"
status: proposed
date: 2026-12-09
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m101]
tags: [v0-8-0, security]
anchors: [apps/api/src/lib/safeMedia.ts, apps/api/src/lib/streamAudioResponse.ts, apps/api/src/modules/podcasts/enclosureProxy.ts]
---
# v0.8.0: stored/proxied media is served only with an allowlisted type + sandbox headers; images stored only when their bytes are JPEG/PNG/WebP/GIF

## Context
Cover art, logos and podcast images are served from the station's own origin on public routes. Their content type came from outside sources: the ID3 APIC `picture.format`, the multipart header, or the publisher's Content-Type. A `text/html` or `image/svg+xml` response from that origin was stored XSS that could lead to admin takeover. This was a finding from the 0.8.0 security review.

## Decision
We will sniff image bytes at every store site in `apps/api/src/lib/safeMedia.ts` and store only JPEG, PNG, WebP and GIF, under the detected type, never SVG. We will serve stored and proxied media only with an allowlisted type (otherwise `application/octet-stream`), `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`. The podcast preview proxy will use `safeAudioContentType`.

## Consequences
- Trade-off: SVG logos are no longer shown.
- Trade-off: legacy objects stored with another type are served as a download instead of displayed.
- The type check and the sandbox headers now live in one set of helpers, so new serve sites have one rule to follow.

## Alternatives considered
- Trust the declared type with an `image/*` prefix check; rejected because SVG passes that check.
- Sanitise SVG instead of rejecting it.
- Serve media from a separate origin; rejected because it is a bigger deployment change.
