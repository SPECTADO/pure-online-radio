---
spoor_id: f43da79d-2acb-4ee0-8cfc-48ac2233004b
adr: 15
title: Generic AuditEvent writes come from the allow()/allowAny() route guards (successful writes, field names only), explicit audits for auth/users
status: accepted
date: 2026-12-07
deciders: [ladislav.soukup@gmail.com]
drafted_from: [m46]
tags: [v040, audit, auth]
anchors: [apps/api/src/lib/audit.ts, apps/api/src/middleware/routeAccess.ts, apps/api/src/modules/users/users.routes.ts]
---
# Generic AuditEvent writes come from the allow()/allowAny() route guards (successful writes, field names only), explicit audits for auth/users

## Context
Writes through the API need an audit trail, but adding an audit call to each handler is easy to forget across the roughly 60 write routes. The route-matrix test already forces every write through `allow()`, so the guards are a reliable place to hook in. Audit entries must not store request values, so they record only field names and identifiers.

## Decision
We will write generic `AuditEvent` records from the `allow()` and `allowAny()` route guards for successful non-GET responses, named `<targetType>.<verb>`. The record includes body field names, uploaded file names, batch ids, and the target id, but never values. Handlers that write their own event call `auditRequest()` to suppress the generic record. Auth and user changes are audited explicitly.

## Consequences
- Trade-off: audit entries show which fields changed but not their old or new values, so they cannot reconstruct what a write did.
- Easier: every guarded write is audited without per-route code, and the route-matrix test keeps coverage complete.
- Trade-off: `POST /live-mic/music-volume` is excluded to avoid flooding the log from fader movements, so those writes are not audited.
- Audit events are pruned hourly to 90 days by a scheduled job.

## Alternatives considered
- Per-handler audit calls in about 60 routes: rejected because they are easy to forget.
