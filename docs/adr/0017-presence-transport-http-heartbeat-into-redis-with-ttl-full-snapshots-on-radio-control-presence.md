---
spoor_id: 1f6cfefa-b901-4c33-96cd-11bccce8fdea
adr: 17
title: Presence transport is a per-tab HTTP heartbeat into Redis with a TTL, published as full snapshots on radio.control.presence
status: proposed
date: 2026-12-07
deciders: [Ladislav Soukup (product decisions), Claude (design)]
drafted_from: [m52, m53]
tags: [v0-4-0, presence]
anchors: [apps/api/src/modules/presence/presenceStore.ts, apps/api/src/modules/presence/presence.routes.ts, apps/control-panel/src/lib/presenceStore.ts, packages/shared-types/src/dto/presence.ts]
---
# Presence transport is a per-tab HTTP heartbeat into Redis with a TTL, published as full snapshots on radio.control.presence

(Brief `docs/briefs/v0.4.0-multi-user.md` §7 calls this "ADR-0015"; that number was taken by the audit-event
decision, so it is recorded here as ADR-0017.)

## Context

The control panel shows who is logged in, their Mic ready state and what they can control (brief §3, §4.4). The
obvious transport, tracking NATS connections, does not work here: every browser connects to NATS with the same
shared subscribe-only credential, so the server can't tell users apart by connection, and the browser can't
publish anything. Presence also has to disappear promptly when a user is deactivated or logged out everywhere, and
must never be used for authorization.

## Decision

- **Heartbeat.** Each panel tab sends `POST /presence/heartbeat {tabId, micReady}` every 15 s
  (`PRESENCE_HEARTBEAT_MS`), at once when its Mic ready state changes, and `DELETE /presence/:tabId` (keepalive)
  on `pagehide` and before logout. `tabId` is random per page load.
- **Storage.** Redis `presence:tab:<userId>:<tabId>` with `EX 45` (`PRESENCE_TTL_SECONDS`, three missed beats) plus
  the `presence:index` sorted set (score = expiry). A sweeper on the api scheduler runs every 5 s
  (`PRESENCE_SWEEP_MS`), drops expired tabs and republishes when the snapshot changed.
- **Snapshot.** `GET /presence` and `radio.control.presence` carry the same full, idempotent object, tabs merged per
  user, with name, role and abilities read from the database (not the token) and inactive users left out. It is
  published only when it differs from the last one published. The api runs as a single instance, so the "last
  published" signature lives in memory; a second instance would publish duplicates (harmless, since snapshots are
  idempotent) and would need that signature moved to Redis.
- **Mic ready goes through presence** (display only). ON AIR is not heartbeated: the panel joins the snapshot with
  the encoder's live session on `userId`, and the encoder always wins.
- **Everyone sees everyone's abilities** (amendment 12): `canControl.{playout, queue, live}` is in every snapshot,
  for every logged-in user.
- **Background tabs.** Chrome's intensive throttling runs main-thread timers of a tab hidden for over 5 minutes
  about once a minute, which is longer than the TTL. The heartbeat clock therefore runs in a tiny dedicated worker
  (worker timers are not intensively throttled) and the main thread only sends the request; the panel also beats on
  `visibilitychange`. The TTL stays at 45 s, so a crashed browser lingers at most 45 s. Where workers are unavailable
  the panel falls back to `setInterval`, and such a tab can flicker out and back in while hidden.
- **Abuse and races.** At most 20 tabs per user (`PRESENCE_MAX_TABS_PER_USER`); a further new tab gets 429. After
  writing, the heartbeat re-reads the user's session version and active flag and removes the tab again (401) if the
  session was revoked meanwhile, so a revoked user cannot reappear for a TTL. The panel stops heartbeating from
  `pagehide` until a back/forward-cache restore, so a late heartbeat can't re-create a tab after its keepalive DELETE.

Rejected: per-NATS-connection tracking (the credential is shared, and the browser can't publish), deltas instead
of snapshots (a missed message would leave the panel wrong until the next change), and a longer TTL instead of the
worker timer (a closed tab would linger longer).

## Consequences

- Presence needs no new credentials or NATS permissions; it reuses the session cookie and the api's publish rights.
- **Read leak:** anyone holding the shared browser NATS credential (handed to every logged-in panel user) can read
  `radio.control.presence`, i.e. who is online and their abilities, including a deactivated user who kept the
  credential, until `CONTROL_PANEL_NATS_PASSWORD` is rotated (the README's "Known limitation"). Accepted: the same
  data is shown to every logged-in user anyway, and it contains no secrets.
- One Redis write per tab per 15 s, one DB read per heartbeat for the revocation check, and a snapshot build every
  5 s plus on every join, leave or Mic ready change.
- Browsers that freeze background tabs entirely (memory/energy saver, mobile) still drop out until the tab is
  visible again; that is accepted as correct ("not really there").
- The tab cap is best effort (not atomic): concurrent first heartbeats can overshoot it by the number in flight.
