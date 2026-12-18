# spectado-pure-online-radio

Self-hosted online radio platform (manager control panel, public player, ffmpeg-based encoder with an HLS output and (since 0.6.0) an
Icecast output, independent of each other since 0.7.0, Express API, Postgres/Redis/Garage (S3)/NATS/Icecast) orchestrated via Docker Compose. Stack: TypeScript 7, Prisma 7 (driver-adapter-based
client, no schema-level `url`, connection config lives in `packages/database/prisma.config.ts`), Express 5, Vite 8 +
React 19 + React Router 7 for the control panel, Vite 8 and plain TypeScript (one custom element, no framework) for the player, Zod 4 for the shared wire
contract, `@nats-io/*` v3 NATS clients (not the old `nats`/`nats.ws`). Toolchain: Node 24, pnpm 10.34.9 (pinned in
`packageManager` and every Dockerfile; `pnpm-workspace.yaml` holds `minimumReleaseAge` (7 days),
`onlyBuiltDependencies` and security `overrides` — see README "Toolchain and dependency policy"). **Read `README.md` first** — architecture, setup,
deployment, the full NATS subject contract, and a Troubleshooting section documenting every non-obvious bug already
hit and fixed in this stack. Don't re-derive any of that from scratch; it's current and maintained. `docs/PLAN.md`
is the original architecture plan from before any code existed — useful for *why* early structural decisions were
made, but superseded by README.md wherever the two disagree.

## Current status

The project began as a deliberately scoped "scaffold only" pass (infrastructure first: Docker networking, NATS auth,
the HLS pipeline, the DB schema), and the station-management features have since been implemented on top of it —
queue resolution, library upload, clock wheels/scheduling, jingle/mic/relay mixing, the live mic, and podcasts (RSS
episodes queued by rotation rules or by hand, streamed on air through the api's private-network-guarded proxy --
never cached; see README "Podcasts" and ADR-0010). v0.4.0 (multi-user, `docs/briefs/v0.4.0-multi-user.md`; ADR-0014 to ADR-0018) is released
(verified by hand in the browser by the user): phase 1
(permission keys on every api route, per-request user lookup, `sessionVersion` revocation; README "Users and
permissions", ADR-0014), phase 2 (users CRUD, change password, `AuditEvent` log + Settings → Users / Audit Log),
phase 3 (panel gating: `useCan`/`<Can>`/`gateProps`/`RequirePermission` in
`apps/control-panel/src/lib/permissions.tsx`, sections hidden, inline actions disabled with a tooltip), phase 4
(presence: Redis heartbeat per panel tab, `radio.control.presence` snapshot, top-bar `PresenceIndicator`; README
"Presence (who is online)") and phase 5 (several presenters on the live mic: up to 4 sessions, one per user,
`sessions[]` + `live.levels` contract, api `sessionId → userId` issuance map; README "Several presenters on the live
mic", ADR-0018) are in. A new panel action must be gated with the same key as its api route. A new api route must be registered with a
guard from `apps/api/src/middleware/routeAccess.ts` and added to `apps/api/src/routePermissions.ts`, or the
route-matrix test fails; writes behind `allow()`/`allowAny()` are audited automatically (`apps/api/src/lib/audit.ts`).
v0.5.0 (reporting + listener counting, `docs/briefs/v0.5.0-reporting.md`; ADR-0020, ADR-0021) is released
(verified by hand in the browser by the user); 0.5.1 to 0.5.3 are small released follow-ups.
v0.6.0 (Icecast output mode, `docs/briefs/v0.6.0-icecast.md`; ADR-0022, ADR-0030) is released (the
owner confirmed by hand that AAC over Icecast plays in Safari): a bundled always-on `icecast` service, one ffmpeg
pushing `/low` and `/high`, public `/stream/low|high` through a Caddy allowlist, Icecast listener counting, ICY track
titles, a separate **Apply and Restart** (`POST /settings/stream/apply` -> `radio.encoder.cmd.output.reload`) and
`GET /public/stream` for the player and the Monitor; its exclusive HLS | Icecast switch was replaced in 0.7.0. 0.6.1 is
a small released fix (standard HLS low variant was a copy of high).
v0.7.0 (HLS and Icecast at the same time, `docs/briefs/v0.7.0-hls-and-icecast-together.md`; ADR-0026, ADR-0027) is
released (on the owner's instruction, 2026-12-08; Firefox, Safari/iOS, VLC and an upgrade of a published install were
not reported as tried, so do not write "verified by hand"):
0.7.1 is a small released follow-up (four known issues of 0.7.0 fixed). In 0.7:
two independent outputs, each with its own Enabled switch and its own codec and bitrates (`StreamSettings` has
`hlsEnabled`/`icecastEnabled` and an Icecast codec and bitrates; the wire shape is `{ hls: {...}, icecast: {...} }`), any
of both, one or none; one **Apply and Restart** that starts, stops or restarts only the outputs that differ (one PCM
FIFO and one ffmpeg per output in the encoder); with none enabled the programme keeps running, the panel, System Status
and the player say the station is not broadcasting; `GET /public/stream` returns every running output plus `preferred`
(HLS, else Icecast, else none); the listener count is HLS + Icecast with the per-output split stored per minute
(`ListenerSample.hlsListeners`/`icecastListeners`). What is **on air** is the heartbeat's `outputs.hls`/`outputs.icecast`,
never the saved settings. Nothing here is exclusive any more: do not reintroduce `outputMode` or a single active mode.

v0.8.0 (security fixes after a code review; README "Security", CHANGELOG) is released on the owner's instruction
(2026-12-09; unit tests and checks against the local dev stack only, so do not write "verified by hand"). Rules that
came out of it, keep them:
- Never send a stored or upstream `Content-Type` to a browser. Serve stored images with `streamImageResponse` and
  audio with `streamAudioResponse` (`apps/api/src/lib/streamAudioResponse.ts`); store an image only after
  `sniffImageType` (`lib/safeMedia.ts`: JPEG/PNG/WebP/GIF by bytes, never SVG), under the detected type.
- Every outbound request to a URL that a user or a remote source supplied goes through `lib/safeFetch.ts` (address
  check before each hop and at connect time). A URL handed to the encoder's ffmpeg must be http(s), checked by the
  api (`modules/externalStreams/relayUrl.ts`), and ffmpeg gets a `-protocol_whitelist`. A relay is decoded only by
  `/usr/local/bin/ffmpeg-relay` (connect-time address guard `apps/encoder/docker/relay-network-guard.c`, ranges
  kept in sync with `safeFetch.ts`), never by plain `ffmpeg`; the encoder needs `RELAY_ALLOW_PRIVATE_NETWORKS` too.
- CORS is closed (`middleware/cors.ts`): only `/public/*` is cross-origin readable. Do not bring back `origin: true`.
- A new secret gets a `${VAR:?}` guard in both compose files and a placeholder check (`config/secretCheck.ts`); no
  built-in default value.

v0.8.1 (the low findings of the same review) is released on the owner's instruction (2026-12-09; unit tests and
checks against the local dev stack only, so do not write "verified by hand"). Rules from it:
- Tokens carry a per-login `sid`; "Log out" revokes it (`modules/auth/sessionRevocation.ts`, Redis). Anything that
  authenticates from a cookie must go through `loadRequestUser`, which checks the list.
- `/realtime/*` is behind Caddy `forward_auth` to `GET /realtime/authorize`; keep it when touching that block.
- Whatever bumps a user's `sessionVersion` in the api also calls `stopLiveSessionsOf`
  (`modules/liveMic/stopLiveSessions.ts`); the seed's admin reset is a separate process and cannot.
- The panel builds the realtime websocket URL from `window.location` (`realtimeSocketUrl`), never from the api's
  `PUBLIC_BASE_URL`: the session cookies Caddy checks belong to the panel's own host.
- A non-ADMIN may take from another user (keys, active, sessions) only what `checkUpdateUser`/`checkRevokeSessions`
  allow: every key of the target must be grantable by the actor. Mirror a policy change in the panel
  (`lib/userPermissions.ts`, `UserModal`, `UsersPage`).
- Every logged-in user may read and download the audio library (owner's decision, 2026-12-09); source audio must
  never be reachable without a login.

v0.8.2 (a further security review and three CodeRabbit PRs; CHANGELOG) is released on the owner's instruction
(2026-12-09; unit tests, the relay guard checked by hand in the encoder image only, so do not write "verified by
hand"). Rules from it:
- `queuePlanningHorizonMinutes` is at most `MAX_QUEUE_PLANNING_HORIZON_MINUTES` (24 h), enforced in the schema and
  again in the fill engine; the engine keeps at most `MAX_PENDING_CLOCK_WHEEL_ITEMS` clock-wheel items pending.
- A multipart route that reads array fields refuses bracketed field names (`fieldNestingDepth: 0`, `middleware/upload.ts`).
- New passwords are at most `PASSWORD_MAX_BYTES` (72, bcrypt's limit) UTF-8 bytes; the panel checks it too.
- A login's `sid` carries a signed deadline that bounds every token of that login; a revocation lasts until it.
- A live-mic session carries the issuing `sessionVersion`; `sweepLiveSessions` (`users/liveMicRevocation.ts`)
  re-checks every reported session every 15 s. Keep both when touching the live-mic start or the users module.

v0.8.3 (SonarCloud findings; CHANGELOG) is released on the owner's instruction (2026-12-10; unit tests and production
image builds only, so do not write "verified by hand"). Rules from it:
- Every multer config in `middleware/upload.ts` carries `FIELD_LIMITS` (field and part counts) and a `files` limit;
  keep busboy's 1 MB `fieldSize`, since the panel resends stored text on every save.
- Every image installs with `pnpm install --frozen-lockfile`; do not go back to `--frozen-lockfile=false`.
- Released Prisma migrations are never edited, even to silence a scanner; suppress the finding in SonarCloud instead.
- A panel NATS handler must not be able to end the subscription loop (`dispatchMessages` in `lib/natsClient.ts`).

v0.8.4 (the rest of the SonarCloud findings; CHANGELOG) is released on the owner's instruction (2026-12-10; unit
tests, production image builds and a start of each changed image only, so do not write "verified by hand"). Rules:
- The `api` (runner stage), `nats` and `garage-init` images run as a non-root `USER`; keep it, and after a change to
  `infra/docker/nats/` check the entrypoint can still write `/etc/nats/nats-server.conf`. `encoder`, `webserver` and
  `garage` got theirs in 0.9.0 (see below).
- SonarQube Cloud runs from CI (`.github/workflows/sonar.yml`: typecheck, `pnpm run test:coverage`, scan; settings
  and the Prisma-migrations exclusion in `sonar-project.properties`). A new workspace package with tests must be
  added to the lcov lists in both files.

v0.8.5 (no service runs as root, step 1 of 2; `docs/briefs/v0.8.5-non-root-containers.md`, ADR-0038) is released on
the owner's instruction (2026-12-10; local upgrade tests from the published 0.8.4 images, no real Let's Encrypt and
no production install, so do not write "verified by hand"). Rules:
- Every service runs as **1000:1000** (or its image's own unprivileged user); that id is stored in volumes and
  must never change. (0.8.5 did the hand-over in a root phase of the entrypoints; 0.9.0 removed it, see below.)
- Do not rely on Docker copying a mount point's owner into a new volume: it depends on which container is created
  first (hit with the SPA build one-shots).

v0.8.6 (CI tests with coverage, SonarQube scan from CI, release-workflow retry, scan findings; CHANGELOG) is released
on the owner's instruction (2026-12-10; unit tests and CI runs only, so do not write "verified by hand"). Rules:
- A promise that is deliberately not awaited is written `void promise()`; pass `.map` callbacks their arguments
  explicitly when the function takes more than one. The CI scan is type-aware and reports both as bugs.
- A test must not depend on how many addresses the machine's resolver returns for `localhost`.

v0.9.0 (no image starts as root, step 2 of 2; `docs/briefs/v0.9.0-non-root-step2.md`, ADR-0040) is released on the
owner's instruction (2026-12-10; local upgrade tests from the published 0.8.4 and 0.8.6 images, no real Let's
Encrypt and no production install, so do not write "verified by hand"). Rules:
- Every image has a `USER` and no entrypoint has a root phase; keep both. The only root process is the compose
  files' `volume-owner` one-shot (`user: "0:0"`, no network, `infra/docker/common/volume-owner.sh` from the
  webserver image). A new volume written by a service goes into that one-shot in **both** compose files, with a
  `depends_on` on it; a new tmpfs volume gets `uid=1000,gid=1000` in its options instead; a new writable path
  inside an image is created and owned at build time.
- Changing the options of a volume means a new volume name (`listener_log` became `listener_log_v2`): Compose
  keeps an existing volume's options.
- With an older compose file the encoder and the web server stop with a message naming the directory, except the
  listener log: the web server then logs to a private path (`LISTENER_LOG_FILE`, set by its entrypoint) and the api
  treats HLS listeners as unknown (`hlsLogUnusable` in `listenerService.ts`: no `listenersAtStart`, no minute rows).
  Keep that pair in step.
- `volume-owner` must not fail on a file that vanishes while it runs (HLS segments).

Also in 0.9.0: the new web player (`docs/briefs/v0.9.0-web-player.md`, README "Web player"; tried in Chrome only,
so do not write "verified by hand"). Rules:
- `apps/player` is one custom element (`<spectado-player>`, shadow DOM) built into one stable file,
  `/embed/player.js`, that the page at `/`, the popup and every embed load. No framework and no runtime import from
  `@spectado/shared-types` (types only): keep it small (about 12 kB gzipped). `hls.js/light` is a separate chunk
  imported on the first HLS Play only.
- The name `/embed/player.js` is in embed codes on other people's websites: never rename it, and keep its Caddy
  block's `Access-Control-Allow-Origin: *` and one-hour cache.
- The player may run on any origin: every address it uses is built from the station origin (`lib/api.ts`), storage
  access is wrapped in try/catch, links go through `safeHref`, theme colours must match `#rrggbb` (api and player).
- `/public/*` carries `Cross-Origin-Resource-Policy: cross-origin` (`publicResourcePolicy`, after helmet); nothing
  else does.
- A new player text goes into the dictionary (`lib/i18n.ts`), not into the markup.

v0.9.1 (Listeners page, dialog title bar and discard question, System Status on an outage; CHANGELOG) is released on
the owner's instruction (2026-12-12; unit tests and a route check against the local dev stack only, not tried in a
browser, so do not write "verified by hand"). Rules:
- Every panel popup is `components/Modal.tsx`. A form dialog passes `dirty` from `useFormDirty({...every editable
  field})` (`lib/formDirty.ts`) and closes through `<ModalCancelButton />`; only a successful save calls `onClose`
  directly.
- System Status must never show the last good `GET /status` answer as current while the request fails:
  `lib/statusFallback.ts` draws the outage (keep its component list in step with `status.routes.ts`).
- The Listeners page (`/listeners`) and `GET /status/played` are behind `system.view`, like the listener history.

v0.10.0 (two-step login and passkeys, `docs/briefs/v0.10.0-account-security.md`, ADR-0046; README "Two-step login and
passkeys") is released on the owner's instruction (2026-12-18; unit tests, a scripted run in headless Chrome with a
virtual authenticator, and the owner tried OTP and a passkey in Safari on macOS with Apple Passwords on the local dev
stack over `localhost`; no HTTPS or production install, so do not write "verified by hand"). Rules:
- A session starts only in `completeLogin` (`modules/auth/session.ts`); before that the browser holds at most the
  `pending_login` cookie. A password change goes through `renewSessionCookies`, which keeps the login's `sid` and so
  its deadline: nothing may prolong a running login, or the station-wide requirement never reaches it.
- The login state store (`loginState.ts`, Redis) fails closed (503), unlike the revocation list. Count an attempt
  before checking a code.
- `hasSecondFactor` (a dead factor counts) decides whether the second step is on; `hasUsableFactor` decides whether
  somebody could still log in (last-factor rule, switching the requirement on). Do not swap them. The panel mirrors
  the last-factor rule in `removalBlocked` (`lib/twoFactor.ts`).
- What depends on "first" or "last" factor runs in `inSerializableTransaction`.
- WebAuthn's domain and origin come only from `PUBLIC_BASE_URL`; an attestation with certificates is refused before
  the library sees it (it would fetch addresses from them).
- An OTP secret or recovery codes never go through react-query, storage, a log or an audit row.
- A wrong current password is a `400 wrongPassword`, never a 401 (the panel takes a 401 for an expired session).
- `DUMMY_HASH` (`modules/auth/passwordHash.ts`) is made at start with `BCRYPT_COST`; never put a hash into the code.
- Every `/auth/*` route has a rate limiter (`middleware/rateLimit.ts`): a logged-in one `accountRateLimit` after the
  auth guard, a public one an address-based limit; `authRateLimits.test.ts` fails otherwise.

User help (released in 0.9.1): operator docs are Markdown in `docs/help/` (readable on GitHub, linked from README) and
rendered in the panel at `/manage/help` (`apps/control-panel/src/help/`, own small renderer, no Markdown dependency).
When a panel screen or on-air behaviour changes, update its help page in the same work. A new page also needs an
entry in `help/manifest.ts` (section + panel routes for the top-bar Help link) and in `docs/help/README.md`; keep to
the Markdown subset the renderer supports, link pages with relative `x.md` links and name panel places in bold
instead of linking them — `helpContent.test.ts` fails otherwise. Screenshots live in `docs/help/images/` and are taken
only from a fictional demo install (`scripts/help-screenshots/README.md`), never from real or dev data; retake the
affected ones when a screen changes visibly.

Check README.md's "Implementation status" section for the current real-vs-stub breakdown before assuming a feature
works — that's the source of truth and will keep changing; update it (and this file, if the scope framing changes)
whenever the status of a feature changes.

## Before you touch anything

- **`pnpm run dev` (repo root) is the only supported way to run `apps/api`/`apps/encoder` for development** — the
  user explicitly confirmed this (asked directly whether they wanted raw host-dev support added instead; they
  didn't). It runs `docker compose --profile dev-hmr up --build` — hot reload for every component. Do not run their
  own `dev`/`start` scripts directly on the host: `DATABASE_URL`/`REDIS_URL`/`NATS_URL` use Docker-internal
  hostnames that don't resolve outside the Compose network, and the containers already occupy the same ports.
  `apps/control-panel` and `apps/player` are fine to run raw on the host if you want (their Vite dev server just
  proxies to `localhost:3000`, which is reachable) — the constraint is specific to api/encoder's networking, not a
  blanket rule against host-side dev tooling in general.
- If you edit source in `apps/api`/`apps/encoder` while the stack is running and the change doesn't seem to apply,
  don't assume the fix is wrong first — run `docker compose restart <service>`. Docker Desktop's bind-mount file
  watching doesn't always propagate host-side edits into `tsx watch` reliably.
- Object storage is **Garage** (not MinIO — those images are gone from Docker Hub): `garage` + the idempotent one-shot
  `garage-init` (`infra/docker/garage/`). `S3_ACCESS_KEY_ID` must be `GK`+24 hex and `S3_SECRET_ACCESS_KEY` 64 hex
  (Garage's key format), plus `GARAGE_RPC_SECRET`/`GARAGE_ADMIN_TOKEN` — see README "Object storage (Garage)". Never
  `docker compose down -v` (named volumes hold the library and Postgres data).
- After changing anything in `infra/docker/nats/`, rebuild the image (`docker compose build nats`) — it isn't fully
  bind-mounted, so a plain restart can silently run stale config. `apps/webserver/Caddyfile` is the opposite: it's
  bind-mounted directly (not baked into the image), so editing it only needs `docker compose restart webserver` —
  no rebuild.
- Rotating a secret in `.env` does **not** retroactively update an already-initialized Postgres/Garage container —
  see the README's "Rotated a password..." troubleshooting entry before assuming a fresh `.env` value is live
  everywhere.
- The dev stack builds only the `builder` stages of api/encoder, so a broken production stage (e.g. pnpm 10's
  `deploy` needing `--legacy`) goes unnoticed. After toolchain or Dockerfile changes, also run
  `docker build -f apps/encoder/Dockerfile --target runtime .` and `docker build -f apps/api/Dockerfile --target runner .`.
- After bumping a dependency and rebuilding an image, if `api`/`encoder` still can't resolve the new package inside
  the dev container, the anonymous `node_modules` volumes in `docker-compose.override.yml` are almost certainly
  stale (they survive plain rebuilds/restarts) — `docker compose up -d --force-recreate --renew-anon-volumes
  api encoder` before assuming the dependency itself is broken. Hit this for real during the TS7/Prisma7/Vite8/
  React19 upgrade.

## Where things live

- `docs/PLAN.md` — the original pre-code architecture plan (historical, see note at top of this file).
- `deploy/` — what end users deploy: `docker-compose.yml` (published GHCR images only, **no bind mounts, no
  `build:`** — keep it that way so it works pasted into Portainer) and `install.sh` (generates secrets + `.env`).
  A new env var or service in `docker-compose.yml` must be mirrored there (and in `install.sh` if it is a secret).
  Images are built by `.github/workflows/docker-publish.yml`; the `webserver` release image is the default stage of
  `apps/webserver/Dockerfile` (SPAs baked in), while the dev stack uses its `base` target.
- `infra/docker/icecast/` — the Icecast image (Alpine package, config template + entrypoint that fills in the
  optional passwords; seventh published image). The api's Icecast code is `apps/api/src/modules/icecast/` and
  `modules/listeners/`, the encoder's push `apps/encoder/src/process/icecastEncoder.ts` in its own slot of
  `outputHost.ts` (next to HLS's; per-output reload in `outputReloader.ts`, one PCM FIFO per output via
  `core/pcmFanOut.ts`, container health via `health/healthFile.ts`). A new env var or service for it is mirrored in `deploy/docker-compose.yml` and `install.sh`.
  In the dev stack only `icecast.xml.template` is bind-mounted (`docker compose restart icecast` picks it up); a
  change to its Dockerfile or `docker-entrypoint.sh` needs `docker compose build icecast`.
- `packages/shared-types` — the wire contract (DTOs + NATS subjects/Zod schemas) shared by api/control-panel/encoder.
  Change here first when adding an endpoint or message shape; don't redefine types locally in an app.
- `packages/database/prisma/schema.prisma` — the full data model; migrations are real and committed under
  `prisma/migrations/` (not just a schema file waiting to be migrated).
- `apps/webserver/Caddyfile` — the only public HTTP(S) surface (Caddy, replacing an earlier nginx setup). Has several
  deliberately non-obvious patterns (the site address must be a hostname-less `:80` to match every `Host` header
  this stack legitimately sees, not just "localhost"; an internal loopback server + `reverse_proxy` hop exists
  solely so `.m4s` byte-range errors can be remapped, since `file_server`'s own errors bypass `handle_errors`;
  `encode gzip` is scoped per-route, not global, because it silently breaks Range requests) — read the comments
  in-file and the matching README Troubleshooting entries before changing it.
  Adding/removing/renaming a `handle`/`handle_path`/`redir` there also means updating the System Status routing
  table `apps/control-panel/src/lib/webRouting.ts` (`webRouting.test.ts` parses the Caddyfile and fails on drift).
  `handle /stream/*` is the Icecast allowlist: only `GET`/`HEAD` on exactly `/stream/low` and `/stream/high` reach
  Icecast (the upstream path is rebuilt as `/low` or `/high`), everything else under `/stream/` is a 404 so Icecast's
  admin/stats/source endpoints stay private; it is mirrored in `webRouting.ts` and both Vite dev proxies. A webserver
  restart cuts every Icecast listener.

@AGENTS.md
