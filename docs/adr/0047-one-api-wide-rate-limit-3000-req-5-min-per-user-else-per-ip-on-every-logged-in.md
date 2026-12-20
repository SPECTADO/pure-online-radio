---
spoor_id: 5b76b265-f5fe-4c36-87a9-7593e4ba0cea
adr: 47
title: One api-wide rate limit (3000 req / 5 min per user, else per IP) on every logged-in route outside /auth, /public, /internal, /healthz
status: proposed
date: 2026-12-20
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m142]
tags: [security, codeql, rate-limit]
anchors: [apps/api/src/middleware/rateLimit.ts, apps/api/src/app.ts]
---
# One api-wide rate limit (3000 req / 5 min per user, else per IP) on every logged-in route outside /auth, /public, /internal, /healthz

## Context
CodeQL reported 38 alerts for `js/missing-rate-limiting`. Dismissing them was the other option. Users behind a shared office NAT would otherwise share one IP-based budget. The `/internal` routes must never be throttled mid-broadcast, because the encoder calls them.

## Decision
We use one API-wide rate limit, `createApiRateLimit` in `apps/api/src/middleware/rateLimit.ts`, of 3000 requests per 5 minutes. It counts per user, using the ID from a valid access token checked by `verifyToken` without a database read, and falls back to per IP. It is mounted after `cookieParser` in `apps/api/src/app.ts` and covers logged-in routes outside `/auth`, `/public`, `/internal`, and `/healthz`.

## Consequences
- Users behind a shared office NAT get their own budget, since the key is the user ID from the access token.
- The per-user check reads only the token, so it adds no database lookup per request.
- Trade-off: `/internal` is exempt, so those routes have no limit from this change.
- The other CodeQL alerts were not fixed here. Alerts #80, #26, and #74 were dismissed, with #74 as a false positive. Alerts #83 and #75 were dismissed as used in tests.

## Alternatives considered
- Dismiss the 38 `js/missing-rate-limiting` CodeQL alerts instead of adding a limit.
