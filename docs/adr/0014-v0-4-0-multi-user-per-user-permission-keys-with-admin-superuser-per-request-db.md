---
spoor_id: 8d07dac2-c421-413b-880c-b7e61c0f457d
adr: 14
title: "Permission model: per-user permission keys with ADMIN as superuser, code-only templates, per-request DB authz and sessionVersion revocation"
status: proposed
date: 2026-12-07
deciders: [Ladislav Soukup (product decisions), Claude (design)]
drafted_from: [m43]
tags: [auth, permissions, v0-4-0]
anchors: [docs/briefs/v0.4.0-multi-user.md, packages/shared-types/src/auth/permissions.ts, apps/api/src/middleware/auth.ts, apps/api/src/middleware/routeAccess.ts, apps/api/src/routePermissions.ts, apps/api/src/modules/users/userPolicy.ts, packages/database/prisma/schema.prisma]
---
# Permission model: per-user permission keys with ADMIN as superuser, code-only templates, per-request DB authz and sessionVersion revocation

Spec: `docs/briefs/v0.4.0-multi-user.md` §2 with the binding amendments in §8 (1-5, 7-9, 11). Related records:
ADR-0015 (generic `AuditEvent`), ADR-0016 (who a non-ADMIN may reset/reactivate), ADR-0017 (presence) and ADR-0018
(several live-mic sessions). The brief's §7 planned presence and multi-mic as "ADR-0015/0016"; those numbers were
taken by the audit and password-reset decisions, so they are ADR-0017/0018.

## Context

Up to 0.3.0 the stack had one seeded admin and authorization was "is logged in": every protected router used
`requireRole("MANAGER","ADMIN")`, no route told the roles apart, and `requireAuth` trusted the JWT claims without
reading the database, so a deactivated user kept working until the 15-minute access token expired. The owner asked
for several users with permissions for upload/delete per library kind (music, jingles, ads, podcasts, voice
tracks), rules and scheduling, going live only if allowed, settings and scratch pad, and queue manipulation.

## Decision

1. **Permission keys** are one Zod enum in `packages/shared-types/src/auth/permissions.ts` (with `PERMISSION_GROUPS`
   for the UI): `upload`/`edit`/`delete` per media kind (podcasts: `subscribe`/`edit`/`delete`),
   `library.categories.manage`, `queue.manage` split from `playout.control`, `scratchpad.play`/`scratchpad.edit`,
   `rules.manage`, `relays.manage`, `live.broadcast` + `live.manageOthers`, `settings.station`, `settings.stream`,
   `system.view`, `users.manage`, `audit.view`.
2. **Roles.** `Role.ADMIN` is a superuser that implicitly holds every key, including keys added later, so a new key
   can never lock the admin out. `Role.MANAGER` holds the stored per-user set `User.permissions String[]` (amendment
   4: plain text array validated by the shared enum, unknown stale keys ignored; no Postgres enum, no join table).
3. **Templates are code-only presets** (Admin, Station manager, Program director, Presenter, Music editor, Read-only)
   that pre-fill the user dialog's checkboxes. They are not stored, so changing a template never silently changes
   existing users.
4. **Reads are open, writes are gated.** Every logged-in user may read the library, previews, queue, schedule,
   live-mic state, monitor and presence. Only stream settings, system status, users and the audit log are gated for
   reading. Scheduler-originated commands bypass permissions; enforcement lives on HTTP routes, never in the NATS
   publishers.
5. **Per-request authz, no cache** (amendment 3). `requireAuth` does one primary-key `findUnique` on `User` per
   request (role, permissions, isActive, sessionVersion, username, displayName) and fills `req.user`. Permissions are
   never read from the token. Permission edits therefore apply on the next request.
6. **Session revocation** (amendment 2). Access and refresh tokens carry only `{id, typ, sv}`; `sv` must equal
   `User.sessionVersion` on every request and on refresh. It is bumped on password change/reset, deactivation, role
   change, seed reset and "log out everywhere". Tokens without `sv` (pre-0.4.0) are refused, so everyone logs in once
   after the upgrade. `/auth/change-password` requires the current password, is rate-limited like login, bumps `sv`
   and re-issues the caller's cookies.
7. **Route coverage** (amendment 9). Every route is registered with a declarative guard from
   `apps/api/src/middleware/routeAccess.ts` (`allow`, `allowAny`, `authOnly`, `publicRoute`, internal) as its first
   handler. `apps/api/src/routePermissions.ts` is the reviewed matrix; `routeAccess.test.ts` fails if the registered
   routes differ from it, if a handler was registered without a guard, and calls every guarded route as a user
   lacking the key, expecting 403. Refinements inside handlers: PATCH with an audio `file` also needs the kind's
   `upload`; `PATCH /settings/station` is gated per field (programming fields `rules.manage`, station/branding
   `settings.station`; the live music volume is its own route under `live.broadcast`); `/queue/jingle/play` needs
   `queue.manage`, or `scratchpad.play` for a jingle on the scratch pad; someone else's live-mic session needs
   `live.manageOthers`.
8. **No escalation, no lockout** (amendment 1). Only an ADMIN may create or edit ADMINs, change `role` or grant
   `users.manage`; a non-ADMIN grants only keys it holds and may not touch an ADMIN (ADR-0016 for resets and
   reactivation). Nobody may demote, deactivate or remove `users.manage` from themselves, and at least one active
   ADMIN must remain. The check runs in one serializable transaction, retried on Prisma `P2034`. No hard delete:
   about 25 authorship foreign keys point at users, so users are deactivated, which also stops their live-mic
   sessions and removes their presence.
9. **Lockout recovery** (amendment 11) is the seed: `SEED_ADMIN_RESET_PASSWORD=true` resets the seeded admin's
   password, re-activates it, restores ADMIN and bumps `sv`. Because the deploy runs the seed on every `up`, the docs
   say to set it back to `false` afterwards.
10. **Migration backfill.** Every existing MANAGER gets every key except `users.manage`, `audit.view` and
    `settings.stream`, so daily work keeps working and only the new administration powers are withheld.

## Consequences

- Revocation (deactivation, permission removal, password reset) is immediate, at the cost of one primary-key lookup
  per authenticated request. Fine for a single-instance api and a handful of users.
- Adding a route forces a decision about its permission: the route-matrix test fails until the matrix is updated.
- A new panel action must use the same key as its api route; the panel only hides or disables, the api decides.
- **Known limitation** (amendment 5): the browser's NATS credential stays shared and subscribe-only. Anyone who
  ever held it, including a deactivated user, can still read status, control and presence messages until
  `CONTROL_PANEL_NATS_PASSWORD` is rotated. All writes go through gated HTTP, so this is a read leak only.
  Per-session NATS credentials are future work.
- Every user must log in again after upgrading to 0.4.0.

## Alternatives considered

- **Named roles stored in the DB and edited centrally:** more schema and UI work; per-user keys plus code templates
  cover the use case.
- **Two keys per kind (manage/delete):** the owner chose three (upload/edit/delete).
- **Permissions in the JWT, or a Redis authz cache with `authVersion`** (the brief's original §2.4): rejected in
  review; a per-request primary-key read is simpler and revokes at once.
- **Postgres enum array for permissions:** every new key would need a migration; a validated `String[]` does not.
- **Hard delete of users:** would break authorship history.
