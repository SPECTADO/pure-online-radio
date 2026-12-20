# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each release has a matching git tag (`vX.Y.Z`), and pushing that tag
publishes Docker images tagged with the same version to GHCR (see `.github/workflows/docker-publish.yml`).

## [Unreleased]

### Security

- One request ceiling for every logged-in api route outside `/auth` (3000 per user per 5 minutes, by address
  without a valid login); `/internal/*` and `/healthz` are exempt, `/public/*` and `/auth/*` keep their own limits.
  Answers CodeQL's "missing rate limiting" alerts.

## [0.10.0] - 2026-12-18

Two-step login and passkeys, rate limits on every login and account route, and `install.sh` options for running
behind your own proxy. Nobody's login changes until they turn a second factor on. One database migration (adds
tables and columns only; the `api-migrate` one-shot applies it), no new secret, no required variable:
`docker compose pull && docker compose up -d`. The new compose variables `TRUSTED_PROXIES` and
`WEBSERVER_HTTPS_PUBLISH` are optional; take the new `deploy/docker-compose.yml` (or re-run `install.sh`) to use them.
A rollback to 0.9.1 runs on the new database but turns the second step off: the password alone is enough again.

### Added

- Two-step login and passkeys. Every user can add an authenticator app (OTP) and passkeys on the new **Account
  security** page (user menu). Any of them turns the second step after the password on; a passkey also logs in alone.
  10 single-use recovery codes, and browsers that can be trusted for 30 days. Nobody's login changes until they opt in.
- **Require two-step login for everyone** (Settings → Users, ADMIN only, off by default): applies at each user's next
  login, which then asks for the setup. **Reset two-step login** for a user who lost theirs. README "Two-step login
  and passkeys".
- Rate limits on every `/auth/*` route: 120 requests per user per 5 minutes for the logged-in ones (Account security,
  `/auth/me`, Log out everywhere), 300 per address per 5 minutes for refresh, logout and the login page's settings. The
  failure limits of the password and code steps stay as they were.
- New packages: `@simplewebauthn/server`, `@simplewebauthn/browser`, `uqr`. One additive migration, no new variable.
- `install.sh` asks where to keep the settings and secrets: in `.env` (a hidden file, now said so) or inside
  `docker-compose.yml` with no `.env` at all (`--settings env|compose`; `--single-file` is the same as `compose`). In
  the second case the script reads its values back from a `# setting: KEY=value` block at the top of the compose file.
  A re-run keeps the mode an install uses; switching moves the values (an old `.env` is renamed, not deleted).
- `install.sh` can keep the database and the media storage in a host directory (`--data-dir`, new installs only):
  `PG_DATA_DIR`, `GARAGE_META_DIR` and `GARAGE_DATA_DIR` in `deploy/docker-compose.yml` replace the `pg_data`,
  `garage_meta` and `garage_data` volumes when set. When Docker runs on another machine, `--no-create-data-dir`
  (or "n" to "Create it on this machine?") records the absolute path without creating or checking it locally.
  README "Data in a host directory".
- `install.sh` asks how the site is served: HTTPS with Let's Encrypt, plain HTTP behind your own TLS proxy
  (`--behind-proxy`), or plain HTTP on a LAN. Behind a proxy it detects Cloudflare from the public address
  (`--cloudflare`/`--no-cloudflare`) and lists what to check there (Icecast through Cloudflare, SSL mode, origin
  ports, WebSockets, upload size, caching).
- Real client address behind your own proxy: `TRUSTED_PROXIES` (webserver; comma-separated IPs/CIDRs or
  `private_ranges`) makes Caddy take the client from `X-Forwarded-For`, read right to left past trusted hops
  (`trusted_proxies_strict`), and pass it to the api as the only `X-Forwarded-For` entry. The rate limits, the audit
  log and the HLS listener count then see the listener, not the proxy. Unset = unchanged. `install.sh` asks for it
  with the proxy question (`--trusted-proxies`; default `private_ranges`, plus Cloudflare's ranges for Cloudflare).

### Changed

- `POST /auth/login` answers `{status: "ok", user}`, `{status: "secondFactor", methods}` or `{status: "setupRequired"}`
  instead of the user, and a wrong current password is a `400` with the code `wrongPassword` (it was a `401`, which
  the panel took for an expired session). Relevant only to scripts that call the api.
- Changing your own password no longer prolongs the login: this browser stays logged in until its login would have
  ended anyway.
- `SEED_ADMIN_RESET_PASSWORD=true` also removes the admin's two-step login.
- Without a domain the HTTPS port is no longer opened on the host: `install.sh` writes
  `WEBSERVER_HTTPS_PUBLISH=127.0.0.1::443` (new, both compose files; replaces the whole HTTPS mapping), so 443 stays free
  for a proxy on the same machine. The HTTPS port is asked only together with a domain.

### Fixed

- The response time of a login no longer shows whether a username exists (the hash compared for an unknown one was
  cheaper than a real one).
- A write conflict that Postgres reports only when a transaction commits is retried like any other instead of ending
  in a `500` (user management, second factors).

## [0.9.1] - 2026-12-12

A small panel update: a Listeners page, dialogs that keep their title bar and ask before dropping unsaved changes,
and a System Status page that shows an outage instead of the last good answer. No database migration, no new
secret, no new environment variable, no compose file change: `docker compose pull && docker compose up -d`.

### Added

- User guide for station operators in `docs/help/` (getting started, how the station decides what plays, library,
  podcasts, queue, live mic, queue rules, clock wheels, schedule, external streams, stream settings, station and web
  player, users and permissions, reports and status, troubleshooting, glossary), linked from the README.
- In-panel **Help** at `/manage/help` showing the same pages, with search; readable without signing in. The top bar
  has a **Help** link that opens the page for the current screen in a new tab, and the sign-in page links to it.
- Screenshots in the help pages (`docs/help/images/`), taken from a fictional demo install; the tooling to retake them
  is in `scripts/help-screenshots/`. The README's control-panel screenshots now use the same images (the old
  `screenshots/` folder is gone).
- **Listeners** page (`/listeners`, `system.view`; also in the sidebar): listeners over the last 24 hours and the last
  30 days, and what played in the last 6 hours (new `GET /status/played`). The top-bar listener count links to it for
  users with `system.view`. `GET /status/listeners/history` now serves up to 30 days (hourly buckets above 48 h).

### Changed

- Every panel dialog keeps its title bar (title and ✕) fixed while the body scrolls. A form dialog with unsaved
  changes asks before ✕, **Cancel** or Escape closes it (**Keep editing** / **Discard changes**).

### Fixed

- System Status no longer keeps showing the last good (all green) status when `GET /status` fails: with no answer
  the web server and the API are marked down, with a 502–504 the API, with another server error the API and,
  as possibly down, the database and Redis (they back every request's login check); every other component is
  Unknown. The Outputs card no longer shows a stale encoder heartbeat as current.

## [0.9.0] - 2026-12-10

No image starts as root any more. This is step 2 of two (`docs/briefs/v0.9.0-non-root-step2.md`); 0.8.5 made the
service processes unprivileged, this release removes the root start from the images. **It needs the new compose
file.**

**Upgrading: take the new compose file first**, then start: re-run `install.sh` (it keeps your `.env`), or copy
`deploy/docker-compose.yml` over yours, then `docker compose pull && docker compose up -d`. Its one-shot
`volume-owner` service hands every volume to uid/gid 1000:1000 (ownership only, nothing is rewritten; a library of
60 000 files took under a second in the 0.8.5 tests) and the services start after it. One database migration (a
column for the web player's colours), applied automatically on start as always; no new secret, no new environment
variable. What happens **with an older compose file**:

- *Older than 0.8.5* (you only ever pulled images): **the stack does not come up.** `garage` now runs as uid 1000,
  its volumes are still root-owned, it logs "Cannot open LMDB database: Permission denied", stays unhealthy, and the
  api, the encoder and the web server wait for it. Nothing is damaged: take the new compose file and run
  `docker compose up -d`. No manual `chown`.
- *From 0.8.5 or 0.8.6*: everything works except **HLS listener counting**, which is off until you take the new
  file. The web server says so in its log (`WARNING: HLS listeners are NOT counted`). While it is off, HLS listeners
  read 0, and no per-minute listener samples are stored while HLS is on air.

Also: the old `listener_log` volume is replaced by `listener_log_v2` and left behind empty
(`docker volume rm <project>_listener_log`, optional). `docker compose exec encoder|webserver|garage` is now
unprivileged; use `exec -u 0` for a root shell. A volume that cannot be handed over (a read-only mount, a network
filesystem that squashes root) now stops `up` at `volume-owner` with the reason; in 0.8.5 the service fell back to
running as root. If you mounted a host directory in place of a named volume, that directory is given to uid 1000.

Tried locally, on installs created from the published 0.8.4 and 0.8.6 images with songs uploaded and HLS on air:
0.8.4 with its old compose file (fails at Garage as described, data untouched) and then with the new one; 0.8.6
with its own compose file (counting off, the rest works) and then with the new one (counting back); a fresh
install; HTTPS with a certificate from Caddy's internal CA written by a root Caddy (same certificate after the
upgrade, and a new one issued); Low-Latency HLS; the encoder and the web server on root-owned volumes (the error
message, and the printed command fixes it); the development stack. The library checksum was identical before and
after every upgrade. **Not tried:** a real Let's Encrypt issuance or renewal behind a public domain, and an upgrade
of a long-running production install.

### Added

- **A new web player** ([README "Web player"](README.md#web-player), `docs/briefs/v0.9.0-web-player.md`). The
  public player was rewritten as one custom element, `<spectado-player>`, in one script (`/embed/player.js`, about
  12 kB gzipped, no framework). The station's page at `/` shows it as a card
  centred in the page; it has a volume slider, the station's links and social icons, and marks a podcast episode.
- **The player can be embedded in other websites**: a `<script type="module">` and the `<spectado-player>` tag, as
  a bar (default) or a card (`layout="window"`), responsive to its container.
- **Settings → Web Player** (permission `settings.station`): the player's colours (two schemes, *Window* and
  *Embed bar*, four colours each) with a live preview, and a generator of the embed code and of a popup link (a
  self-contained `<a>` that opens the player in a Tall or Wide window).
- `GET /public/station` returns `playerTheme`; `GET /public/now-playing` returns `isPodcast` for the current item.

### Security

- `/api/public/*` now answers with `Cross-Origin-Resource-Policy: cross-origin` (cover art and the logo have to show
  in a player embedded on another site); it was already readable cross-origin through CORS. Every other route keeps
  `same-origin`. `/embed/*` is served with `Access-Control-Allow-Origin: *`.
- **Every image has an unprivileged default user.** `encoder` (`node`), `webserver` (`caddy`) and `garage` now
  have a `USER` (1000:1000), like `api`, `nats`, `icecast` and `garage-init` before them. The entrypoints of the
  encoder and the web server no longer have a root phase, and `su-exec` is gone from the web server image.
- **The only root process is the `volume-owner` one-shot** of the compose files (`user: "0:0"`, no network). It now
  covers every volume a service writes (`garage_meta`, `garage_data`, `hls_output`, `caddy_data`, `caddy_config`),
  and `garage`, `encoder` and `webserver` wait for it. It no longer fails when a file disappears while it runs
  (the encoder deletes old HLS segments all the time).

### Changed

- The player's script is served from `/embed/` (`player.js` cached for an hour, the `hls.js` chunk for good);
  `/assets/*` at the site root is gone. `hls.js` is downloaded only when a browser needs it for HLS (not in Safari,
  not for Icecast), in its light build.
- The web player was tried in Chrome only (HLS through `hls.js`, Icecast, a switch of the output while playing, an
  embed on another origin). **Not tried:** Firefox, Safari and iOS playback, the popup link by a click.
- The listener log tmpfs is mounted owned by uid 1000 (`uid=1000,gid=1000`) under a new volume name,
  `listener_log_v2`: Compose does not change the options of an existing volume.
- **A web server that cannot write the listener log keeps serving.** It writes that log to a private in-memory path
  instead and warns at start. The api notices that the shared log directory is not writable by the stack's user
  (another owner, or no write bit for its owner) and treats HLS listeners as unknown: no `listenersAtStart` on
  history entries and no sample for a minute in which HLS was on air, instead of a false zero.
- The encoder and the web server check their volumes at start and, when one is not writable, stop with a message
  that names the directory, its owner and the fix.
- **Reports: a play is counted by its highest listener count, not by the count at its start.** The summary view's
  sum and average per play, and the average in the totals, now take for every play the highest count seen while it
  was on air (the highest minute peak, or the reading at the start when that is higher or no sample covers the
  play). The count at the start said little about a podcast episode or a relay. Reports of past months change with
  it, since they are computed from the stored samples. In the summary CSV the column `Listeners at start (sum)` is
  now `Listeners (sum)`; the plays view and its CSV are unchanged. In `GET /reports/airplay`,
  `listenersAtStartSum` is now `listenersSum` and `totals.avgListenersAtStart` is `totals.avgListenersPerPlay`.
- System Status: in the web server routing diagram, the target of a stream output that is switched off (HLS stream
  files, Icecast streams) is grey with an "Off" tag instead of green or blue. A fault still shows in its own colour.

## [0.8.6] - 2026-12-10

A maintenance release: the tests now run in CI and SonarQube Cloud gets their coverage, the release workflow
survives a registry hiccup, and the findings the new scan reported are fixed. Nothing changes for a running
station; there is nothing to do on upgrade. Checked with the unit tests, a typecheck and the CI runs on `main`.

### Fixed

- **A slow registry answer no longer fails a release.** The image workflow reads each tag back right after pushing
  or retagging it, and GHCR sometimes answers "not found" for a few seconds; that failed the 0.8.5 build of one
  image and, with it, the release job. Both checks now try six times, 10 seconds apart.
- 46 calls whose promise is deliberately not awaited (query refreshes after a save, navigation, refetches, the NATS
  "connection closed" watchers) are marked with `void`, and four `.map(...)` calls in the api pass their arguments
  explicitly (SonarQube `S9383`, `S7727`). No change in behaviour.
- An api test (`guardedLookup`) expected `localhost` to resolve to exactly one address and failed on GitHub's
  runners, where the resolver lists it twice.

### Changed

- **Tests run in CI, with coverage sent to SonarQube Cloud.** New workflow `.github/workflows/sonar.yml`: on every
  push to `main` and every pull request it installs from the lockfile, typechecks, runs all unit tests with
  coverage (`pnpm run test:coverage`, `@vitest/coverage-v8`) and scans with the SonarQube scanner (settings in
  `sonar-project.properties`, which replaces `.sonarcloud.properties`). The scan needs the `SONAR_TOKEN` repository
  secret and Automatic Analysis switched off in SonarQube Cloud; without the secret the tests still run and the scan
  is skipped. Before this, no workflow ran the tests.
- The encoder's 30-minute playout-buffer simulation test has a 30 s timeout: it could exceed the 5 s default on a
  busy machine.

## [0.8.5] - 2026-12-10

No service runs as root any more. This is step 1 of two (`docs/briefs/v0.8.5-non-root-containers.md`): the volumes
of existing installs are handed over to an unprivileged user on the first start; 0.9.0 will then put a `USER` line
into the images. Tried locally on installs created from the published 0.8.4 images: an upgrade with the old and
with the new compose file, a fresh install, HTTPS with a certificate from Caddy's internal CA (reused after the
upgrade, and a new one issued), Low-Latency HLS, a start that cannot change ownership, and the development stack.
**Not tried:** a real Let's Encrypt issuance or renewal behind a public domain, and an upgrade of a long-running
production install.

**Upgrading:** pull and recreate; nothing to do by hand. On the first start the `encoder` and `webserver`
containers hand their volumes (`hls_output`, `caddy_data`, `caddy_config`) to uid/gid 1000:1000 and say so in their
log. **Take the new compose file** (re-run `install.sh`, or copy `deploy/docker-compose.yml`) to move Garage off root
as well: its one-shot `volume-owner` service hands the library volumes over (60 000 files took under a second
here; a library on slow storage takes longer, `docker compose logs volume-owner` shows it). With the old compose
file Garage simply stays as it was. Only ownership changes, no file is rewritten, but a backup of the `garage_*`
volumes before an upgrade is never wrong. If you mounted a host directory in place of a named volume, that
directory is given to uid 1000. No migration, no new secret, no new setting.

### Security

- **The `encoder` and `webserver` (Caddy) processes run as 1000:1000.** Their containers start as root, hand over
  the volumes that older versions wrote as root, and drop to the unprivileged user before the service starts. If a
  volume cannot be handed over they log a `WARNING` and keep running as root, as before.
- **Garage runs as 1000:1000** with the new compose files (`user:` on the service, volumes prepared by the new
  one-shot `volume-owner` service, which runs the script from the webserver image as root without a network).
- The `control-panel` and `player` build one-shots (development and from-source installs) run as `node`.
- With a local hostname (`SITE_ADDRESS=localhost`) Caddy now logs that it could not install its local CA's root
  certificate into the container's trust store. It never mattered there, and HTTPS works as before.

### Changed

- `docker-compose.yml`: the `volume-owner` one-shot also prepares `static_assets` for the build one-shots.

## [0.8.4] - 2026-12-10

More from the SonarCloud scan: three images stop running as root, and the remaining small findings are fixed. Also a
security policy and status badges. Covered by unit tests, production image builds and a start of each changed image
as its new user; not tried on a production install.

**Upgrading:** pull and recreate. No migration, no new secret, no new setting, no change to the compose files.
`docker compose exec api …` in a deployed install now runs as `node`, not root.

### Security

- **The `api`, `nats` and `garage-init` images run as an unprivileged user** (`node`, `nats`, `nobody`). None of them
  owns a volume, so an upgrade needs nothing. `api-migrate` uses the api image and runs as `node` too. The `encoder`,
  `webserver` and `garage` images stay root for now: each writes a named volume that existing installs created
  root-owned, so they need a volume migration first.
- The encoder calls `/usr/bin/mkfifo` by its absolute path instead of looking it up in `PATH`.
- `SECURITY.md`: how to report a vulnerability (GitHub private vulnerability reporting) and which versions get fixes.

### Changed

- README: SonarCloud quality gate, security and reliability badges.
- `.sonarcloud.properties` leaves the Prisma migrations out of SonarCloud's analysis: they are Postgres SQL read as
  PL/SQL, and an applied migration cannot be edited.
- Smaller SonarCloud findings: an initial value for the listeners chart's peak `reduce`, real assertions in two
  encoder tests, an `https:` base for three URLs that are only parsed for their path.

## [0.8.3] - 2026-12-10

Fixes from a SonarCloud scan: upload requests bounded beyond the file size, a panel realtime feed that froze for good
on one failing handler, a quadratic regex on user input, lockfile-exact image installs, secrets kept out of the Docker
build context, and an HTTPS-only installer download. Also the first release whose tag retags `main`'s images instead
of rebuilding them. Covered by unit tests and production image builds; not tried on a production install.

**Upgrading:** pull and recreate. No migration, no new secret, no new setting. A station logo over 5 MB is refused on
the next upload (one already saved stays).

### Changed

- **A release tag no longer rebuilds the images.** Pushing `vX.Y.Z` used to build every image a second time, so
  `:0.8.2` was a different image (another digest) from the `:sha-…`/`:edge` that `main` built from the same commit.
  The tag run now waits for `main`'s images of the tagged commit and gives them `X.Y.Z`, `X.Y` and `latest`, then
  creates a GitHub Release with the CHANGELOG section and a table of every image (package link, pull command,
  digest). The tag must be on `main`. A manual run with `tag` redoes this for an existing tag.
- **A station logo is at most 5 MB** (was 10 MB). A larger logo already saved stays; uploading a new one over the
  limit is refused with a 400.

### Security

- **Upload requests are bounded beyond the file size.** Every multipart route now accepts at most 100 text fields
  (each still up to busboy's 1 MB) and only the expected number of files. Before, busboy's defaults left the number of fields
  unbounded, and the api held every field in memory. The panel sends about 15 fields, so its forms are unaffected; an
  API client that repeats a field name more than 100 times now gets a 400 `Too many fields`.
- **The api and encoder images install with `--frozen-lockfile`.** A `package.json` out of step with
  `pnpm-lock.yaml` now fails the image build instead of silently resolving newer versions.
- **`.dockerignore` keeps secrets out of the build context**: every `.env`/`.env.*` at any depth (except
  `.env.example`), private keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`, SSH keys) and `.npmrc`. The control-panel, player and
  webserver images copy the whole context into their build stage, so such a file used to land in a layer and in the
  build cache. `docs/`, `deploy/` and `.github/` are left out as well; no image build reads them.
- **`install.sh` downloads over HTTPS only**, redirects included (`curl --proto '=https' --proto-redir '=https'`;
  GNU wget gets `--https-only`; BusyBox wget, which has no such option, is unchanged).
- **Metadata search no longer runs a quadratic regex on the artist** (a long run of `>`/`]`/`)` could block the api's
  event loop for seconds). Trailing-slash trimming of operator URLs uses a loop as well (`trimTrailingSlashes` in
  shared-types).

### Fixed

- **The panel's realtime feed no longer freezes when one handler throws.** An exception in any component's NATS
  handler ended the subscription loop, and since the subscription is a wildcard, now playing, levels, presence,
  listeners and the queue all stopped updating until a reload. Handler errors are now logged and skipped.
- The waveform editor stops downloading the song's audio when it is closed or the song changes.
- Smaller SonarCloud findings: numeric sort of weekdays in the schedule label, `role="presentation"` on the queue's
  drag preview table, explicit `void` on the relay's fire-and-forget `stop()` calls, `Number.parseInt`/`Number.NaN`.

## [0.8.2] - 2026-12-09

Fixes from a further security review: two denial-of-service paths, bcrypt's password limit, logout revocation after
a JWT lifetime change, SSRF through a relay's redirects, and a revoked presenter left on air. Covered by unit tests,
and the relay guard was checked by hand in the encoder image on a Docker network; not tried on a production install.

**Upgrading:** pull and recreate. One migration, applied on start: a stored queue planning horizon above 24 hours is
lowered to 24 hours. No new secret. A relay from your own LAN now also needs `RELAY_ALLOW_PRIVATE_NETWORKS=true` on
the **encoder** (both compose files pass it through from `.env`); without it such a relay fails to connect. Logins
stay valid; a login made before the upgrade has no signed deadline, so its logout is kept on the revocation list
without expiry.

### Security

- **The queue planning horizon is capped (CWE-400).** `queuePlanningHorizonMinutes` accepted any positive number, so
  one settings change by a user with `rules.manage` made the scheduler create queue items every tick toward a horizon
  of years, and re-read the growing pending queue each time. It is now at most 1440 minutes (24 hours) in request
  validation, the panel field and the scheduler itself, and the scheduler also stops at 1000 pending clock-wheel items
  whatever the horizon.
- **Song and jingle uploads refuse bracketed field names (CWE-400).** A multipart field such as `tags[999999999]`
  made multer build a huge sparse array, which the api then walked when it read the field. The song and jingle
  create and edit routes now answer 400 to any field name with `[...]` (multer's `fieldNestingDepth: 0`); the panel
  sends only flat names. Ads and voice tracks read no array fields and are unchanged. (PR #1)
- **New passwords are at most 72 bytes, and a "new" password must really be new.** bcrypt uses only the first 72
  bytes, so a longer password gave a false sense of strength and two different long passwords could be the same
  password. Creating a user, resetting a password and changing your own now refuse more than 72 UTF-8 bytes (72 plain
  letters or digits, fewer with accents); the panel says so before sending. Changing your password to one that
  matches the current hash is refused with 400. Existing longer passwords still log in. (PR #2)
- **A logout stays revoked until every token of that login has expired, whatever the JWT lifetimes are set to.**
  The revocation used to last `JWT_REFRESH_TTL` counted from the logout; after a change of `JWT_ACCESS_TTL` or
  `JWT_REFRESH_TTL` a token of a logged-out login could outlive it. A login's session id now carries a signed
  deadline (login + refresh lifetime + access lifetime), every token of the login expires by it, and the revocation
  is kept until it. A session id from 0.8.1 has no deadline, so its revocation is kept without expiry. No new login
  is needed. (PR #3)
- **A relay can no longer reach the internal network through a redirect or a new DNS answer (SSRF).** The api
  checked a relay URL when saved and when due, but ffmpeg resolved the host again and followed redirects itself.
  A relay now runs a separate binary, `ffmpeg-relay` (the image's ffmpeg with `relay-network-guard.so` added as a
  required library), which refuses every TCP connection to a private, loopback or link-local address, the same
  ranges as `safeFetch`, including redirects, reconnects and HLS segments. Proxy variables are cleared for it.
  (PR #4)
- **A revoked presenter cannot stay on air after a lost stop (CWE-613).** Revoking a user's sessions stopped their
  live-mic session only through what the api held in memory, and a later check looked only at "active" and
  `live.broadcast`, so a stop lost to NATS or an api restart left a session of a logged-out user broadcasting. A
  session now carries the `sessionVersion` that authorized it (`live.start` command and the encoder's `live.state`,
  an optional field, so mixed versions keep working), and the api checks every reported session against the
  database every 15 s, sending the stop again until the encoder drops the session. The api and the encoder images
  both change; the version check starts once both run the new code.

## [0.8.1] - 2026-12-09

The low-severity findings of the 0.8.0 review. Covered by unit tests and checked against the local development
stack; not tried on a production install. README [Security](README.md#security) lists each one.

**Upgrading:** pull and recreate; no migration, no new variable. The `webserver` and `icecast` images change, so
recreating them cuts every Icecast listener once. **Everybody has to log in once more** (within 15 minutes of the
upgrade): logins made before it cannot be revoked by a logout, so their refresh tokens are refused.
`ICECAST_MAX_LISTENERS` now means listeners per mount, not all Icecast connections.

**Check `.env` before upgrading an install built from the repository:** the api no longer starts while
`POSTGRES_PASSWORD` (inside `DATABASE_URL`), `REDIS_PASSWORD` (inside `REDIS_URL`), `S3_SECRET_ACCESS_KEY` or
`ICECAST_ADMIN_PASSWORD` is still a `change-me` value, in production and on any `PUBLIC_BASE_URL` that is not a
development address (then even with `NODE_ENV=development`). 0.8.0 did not check these. Changing the password of
an initialised Postgres or Redis takes more than editing `.env`: see README Troubleshooting, "Rotated a
password...". Installs made with `install.sh` have random values and are not affected.

### Security

- **Log out revokes the login on the server.** It used to clear only the browser's cookies; a copy of the refresh
  token kept working for 7 days. Every login now has a session id; logging out puts it on a revocation list in Redis
  that every request, refresh and realtime connection checks. Other logins of the same user are not affected. If
  Redis is unreachable at that moment, only the cookies are cleared (logged as a warning).
- **The realtime (NATS) websocket needs a live session.** Caddy asks the api (`GET /realtime/authorize`) before it
  passes a websocket to NATS, so the shared read-only NATS password alone no longer works for a deactivated or
  logged-out user. An already open websocket stays open until it drops. The panel now opens the websocket on the
  address it was opened on, not on `PUBLIC_BASE_URL`.
- **Revoking a user's sessions ends their live-mic session.** "Log out everywhere", a password change, and an admin's
  password reset or role change left the mic's own token valid for up to 6 hours.
- **User managers:** a non-admin with `users.manage` can no longer remove permissions from, deactivate or log out a
  user who holds permissions it could not grant itself (a peer user manager included). The Users page and dialog
  disable those controls.
- **Icecast:** listeners are limited per mount and can no longer use up the connections the encoder's sources and
  the api's stats polls need.
- **Placeholder secrets:** the api also refuses `change-me` as the Postgres, Redis, S3 or Icecast admin password
  (the encoder as the Icecast source password), and refuses placeholders on any `PUBLIC_BASE_URL` that is not a
  development address, whatever `NODE_ENV` says.

### Fixed

- An upload the audio parser cannot read (for example a playlist sent as `audio/mpegurl`) is answered with 400
  instead of 500.

### Not changed

- Every logged-in user can read, play and download the audio library (the owner's decision); nobody who is not logged
  in can reach a source audio file. The live listener count stays visible to every logged-in user.
- NATS's monitoring port and the compose networks are as before (reachable only inside the Compose network).

## [0.8.0] - 2026-12-09

Security release: seven findings of a review of the code, fixed. Covered by unit tests and checked against the local
development stack; not tried on a production install. README [Security](README.md#security) describes each measure.

**Serious: stored XSS that led to taking over an admin account (the first two entries under Security).** A user who
could only upload music, or the publisher of a subscribed podcast, could make the station serve a page with script
from its own address; an administrator who opened one link gave that script their session, and with it users,
settings, the broadcast, the live mic, reports and the library. No published install is known to be affected (0.7.x
was not in production anywhere), so there is nothing to investigate after upgrading; upgrade before going public.

**Upgrading from 0.7.x:**

- Pull and recreate (`docker compose pull && docker compose up -d`). No migration, no new image, no required variable.
- **Installs built from the repository** (`docker-compose.yml` + `docker-compose.prod.yml`): the api, the encoder and
  the seed now refuse to run in production while `.env` still has a `change-me` value or a `JWT_SECRET` under 32
  characters, and compose stops with a message when a secret is missing. Replace them first (`openssl rand -hex 32`).
  Installs made with `install.sh` already have random values.
- **Relays**: a relay whose URL is not `http(s)://` (so no `rtmp://`, `icy://`, `srt://`), or whose host is on a
  private network, no longer starts: a one-time relay is marked FAILED when due, a recurring one skips the
  occurrence. For a source on your own LAN set the new `RELAY_ALLOW_PRIVATE_NETWORKS=true`.
- **Library files that are not a plain audio container** (an HLS or concat playlist uploaded as audio) no longer
  play; the queue skips them. MP3, AAC, M4A/MP4, Ogg/Opus, WAV, FLAC, WebM/Matroska, AIFF, WMA, AC-3 were tried.
- **Cross-origin use of the api**: only `/api/public/*` answers other origins now, and a write sent by a browser
  from another origin is refused (`403`). A tool on another origin that needs the manager's login must be listed in
  the new optional `CORS_ALLOWED_ORIGINS`.
- **Images**: cover art, the station logo and podcast images must be JPEG, PNG, WebP or GIF. An SVG logo uploaded
  before stays stored but is now served as a download, not shown; upload it again as PNG.

### Security

- **Stored XSS through the type of an image** (serious, see above). The type field of a picture embedded in an audio
  file's tags, the declared type of an uploaded cover or logo and the `Content-Type` of a podcast's cover image were
  stored and sent back as the response's `Content-Type`, on public routes of the station's own address. Images are
  now accepted only when their bytes are a JPEG, PNG, WebP or GIF and are stored under the detected type; every
  route that serves stored media sends an allowlisted type (else `application/octet-stream`), `nosniff` and a
  `sandbox` Content-Security-Policy, which also covers objects stored earlier.
- **Stored XSS through the podcast preview** (serious, see above). The preview proxy passed on whatever
  `Content-Type` the publisher sent. It now sends a media type only, with the same headers.
- **DNS rebinding around the private-network guard.** Podcast feeds, images and episode audio were checked against
  private addresses by one lookup and fetched with another, so a host could answer differently the second time and
  reach the stack's internal services. The check now also runs on the addresses the connection is opened to, and
  covers the IPv6 ranges that carry an IPv4 address (NAT64, 6to4, Teredo).
- **Relay URLs** accepted any scheme and any host, and the encoder's ffmpeg opened them as they were (`file:`,
  internal services). They must be http(s) and must not resolve to a private address (checked when saved and before
  the start); the relay's ffmpeg is limited to the http(s) protocols. Not covered: a public URL that redirects to an
  internal address is still followed by ffmpeg.
- **Library files could be playlists.** A file that starts as an HLS playlist and continues with real audio frames
  was accepted as a song, and on air the encoder's ffmpeg fetched the URLs it named: requests to internal services,
  or an outside live stream on air without the relay permission. Library files are now read as one http(s) object
  in a plain audio container.
- **CORS reflected any origin with credentials.** Another site on the same domain, or another port of the same
  host, could read every response as the logged-in manager and, for example, start a live-mic session as them. No
  CORS headers are sent any more except on `/api/public/*` (any origin, no credentials) and for origins listed in
  `CORS_ALLOWED_ORIGINS`, and a write the browser labels as coming from another origin is refused.
- **Live mic: anyone knowing a session id could lock presenters out** by opening sockets that never authenticate
  until all 32 connection slots were taken (session ids are shown to every logged-in user). A new connection now
  evicts the oldest socket still waiting for its hello, from the same address first. Not covered: a flood from
  several addresses can still break a presenter's reconnect (not a connected session).
- **Placeholder secrets were accepted.** An install built from the repository with the `.env.example` values ran
  with a published `JWT_SECRET` (enough to sign an admin session), admin password and tokens. Refused in production
  now, see Upgrading. In development the Vite dev servers no longer pass `/api/internal*` to the api.

### Changed

- `CONTROL_PANEL_NATS_PASSWORD` has no built-in default in the api any more; it is required like the other secrets
  (every compose file already passes it).
- Outbound podcast requests use Node's `http`/`https` directly instead of `fetch()` (needed for the connect-time
  address check). Behaviour is meant to be the same: redirects, timeouts, compressed feeds, byte ranges.

### Known issues

- Not fixed in this release, listed in README [Security](README.md#security): every logged-in user can download the
  whole library; the panel's NATS read credential is shared and static; logging out does not revoke the refresh
  token; a `users.manage` manager can deactivate a non-admin user who holds keys the manager lacks.

## [0.7.1] - 2026-12-09

Fixes for the four known issues of 0.7.0.

### Fixed

- **The web player stayed on an output that was switched off** for up to about 40 s ("reconnecting…") while the other
  output was running. On a stream failure the player now re-reads the stream info at once, past the browser cache, and
  keeps doing so while the failure lasts; it moved to the other output 7 to 9 s after Apply and Restart in the test.
  The panel Monitor does the same. A healthy player polls as before.
- **The encoder container was reported unhealthy when Icecast was refused** (enabled without
  `ICECAST_SOURCE_PASSWORD`) although HLS was on air. A refused output is a configuration state: it is still shown in
  System Status and in Stream Settings, and no longer fails the container healthcheck.
- **An enabled output that failed to start when the encoder booted left no trace**: System Status said "No output
  enabled". The error is now recorded on that output, the encoder retries it (5 s, doubling up to 60 s), and the
  container is unhealthy while it is off. Covered by unit tests only.
- **A 0.6 api read every 0.7 heartbeat as HLS** during a rolling upgrade. The heartbeat carries the 0.6 fields again
  (compatibility only).

### Changed

- README Stream Settings, System Status and Dashboard screenshots show the 0.7 panel.

## [0.7.0] - 2026-12-08

HLS and Icecast at the same time (spec: `docs/briefs/v0.7.0-hls-and-icecast-together.md`; ADR-0026, ADR-0027). Released
on the owner's instruction; Firefox, Safari and iOS Safari, VLC and an upgrade of a published install were not reported
as tried by hand. Stream Settings shows the listener URLs on top and the two output cards side by side.

**Upgrading from 0.6.x:**

- Nothing is required and nothing changes on air: the migrations turn the 0.6 output switch into two Enabled flags
  (`outputMode = HLS` becomes HLS on / Icecast off, `ICECAST` the opposite), copy the shared codec and bitrates to the
  Icecast settings and drop `outputMode`; each old listener minute's HLS / Icecast split is filled from its `source`, which
  is then dropped. No new image and no new variable.
- Take the new `deploy/docker-compose.yml` (or re-run `install.sh`): the **encoder healthcheck changed** to read
  `/run/encoder/healthy`. With the old compose file the container is only reported unhealthy (Docker restarts nothing)
  while HLS is off.
- Pull and recreate everything in one go (`docker compose pull && docker compose up -d`): a 0.6 encoder can run only one
  output. The api, encoder and panel read each other's 0.6 and 0.7 messages during the rolling recreate (checked by unit
  tests only).
- To run both outputs, switch the other one on in Settings → Stream Settings, *Save*, *Apply and Restart*.

### Added

- **Two independent outputs** (ADR-0026). Settings → Stream Settings has an **HLS** card and an **Icecast** card, each with
  an Enabled switch and its **own** codec and low/high bitrates (HLS also segment length and count and Low-Latency).
  Any combination is allowed: both, one or none. A disabled output keeps its settings. One *Save*, one *Apply and
  Restart*, whose confirmation names the outputs that will start, stop or restart; saving or applying with both off asks
  for confirmation ("The station will stop broadcasting").
- **Independent operation.** The mixer's PCM goes to one FIFO per output and each output has its own ffmpeg, so changing,
  restarting or stalling one never interrupts the listeners of the other. *Apply and Restart* compares the saved and the
  running settings per output and starts, stops or restarts only the outputs that differ; the apply result (and the NATS
  ack) reports each output (`unchanged`, `started`, `stopped`, `restarted`).
- **No output is a valid, signalled state.** The programme (queue, schedule, mix, play history) keeps running; a banner on
  every panel page, a warning on System Status ("No output enabled: the station is not broadcasting") and the web
  player's message ("The station is not broadcasting right now.", quiet retry every 10 s) say so. The encoder container
  stays healthy.
- **`GET /public/stream`** returns every running output (`hls?`, `icecast?`) and `preferred` (`HLS` when it runs, else
  `ICECAST`, else `null`). The web player and the Monitor use HLS when it runs, otherwise Icecast, otherwise say that
  nothing is broadcast, and follow a change without a reload.
- **Listener count = HLS + Icecast** (ADR-0027): the live count and every finished minute are the sum of the outputs
  that were running, with the split stored (`ListenerSample.hlsListeners`, `icecastListeners`) and shown in the chip's
  tooltip, System Status, the airplay report's plays view and its CSV (new columns *Avg HLS listeners* and *Avg Icecast
  listeners*) and the `GET /status/listeners*` and `GET /reports/*` JSON.
- The encoder heartbeat carries `outputs.hls` and `outputs.icecast` (`running`, `healthy`, `runningSettings`, `error`);
  the stream-settings and apply-status responses are per output.

### Changed

- **Wire contract (breaking for direct API users).** `GET`/`PATCH /settings/stream` use
  `{ hls: { enabled, … }, icecast: { enabled, … }, updatedAt }` (the route stays `PATCH`; a `PATCH` may carry part of
  either group). The heartbeat's `outputMode`, `runningSettings` and `outputError` are replaced by `outputs`
  (`hlsWriterHealthy` now means "every running output is healthy"). `radio.control.listeners` and `GET /status/listeners`
  carry `{ listeners, hls, icecast, at }`. 0.6 shapes are still read (and the api still sends a 0.6 encoder the flat
  settings it understands), so a mixed upgrade keeps working.
- Turning HLS **off** removes its playlists and segments (`/master.m3u8` is a 404); starting or stopping Icecast no longer
  touches the HLS files, so `/master.m3u8` keeps working next to the Icecast mounts.
- An encoder without `ICECAST_SOURCE_PASSWORD` now keeps Icecast off and reports why (in 0.6 it fell back to HLS); HLS is
  unaffected.
- Track titles are pushed to Icecast whenever its output runs (no longer only in Icecast mode).
- **Encoder container health**: the encoder rewrites `/run/encoder/healthy` while every enabled output is on air or none is
  enabled, and the compose healthchecks (`deploy/docker-compose.yml`, `docker-compose.prod.yml`) read that file. The PCM
  FIFO setting `PCM_FIFO_PATH` is replaced by `PCM_HLS_FIFO_PATH` and `PCM_ICECAST_FIFO_PATH` (not wired through compose).
- A new Icecast output defaults to MP3 64/128 kbps (off); an upgraded station keeps its shared settings on the output it
  ran.
- The listener peak of a minute is the highest summed 10-second reading (not the sum of each output's own peak).

### Removed

- The exclusive HLS | Icecast **Output** switch (`StreamSettings.outputMode`, the `StreamOutputMode` enum) and the single
  shared codec and bitrates.
- `ListenerSample.source` (replaced by the split; old rows were filled from it by the migration).
- `/run/encoder/icecast.progress` and the `PCM_FIFO_PATH` / `master.fifo` FIFO.

### Known limitations

- Two outputs mean two encodes: roughly twice the encoder CPU (documented, not limited, not measured).
- The listener sum is an approximation: HLS counts distinct players in a 60 s window, Icecast counts open connections, and
  someone who plays both outputs is counted twice.
- No external Icecast server, no more than two qualities per output, no different programme per output, and the playout
  does not stop when no output is enabled.
- Not tried by hand: the panel and player in a browser (Chrome, Firefox, Safari, iOS Safari), VLC, an upgrade of a published
  0.6.1 install from the images and a mixed 0.6/0.7 rolling upgrade with real containers.

## [0.6.1] - 2026-12-08

### Fixed

- **Standard (non-LL) HLS: the low variant was a copy of the high one** (stereo 48 kHz at the high bitrate), so
  listeners on a slow connection had nothing lower to switch to. The encoder gave `-b:a`/`-ar`/`-ac` twice on one hls
  output without a stream index, and ffmpeg applied the last value to both streams. The low variant is now mono
  44.1 kHz at the low bitrate. The bug dates from the first HLS pipeline; LL-HLS and Icecast were not affected.
  Players will now really switch to the low variant on a bad connection. The change takes effect when the encoder
  restarts with the new image.

### Changed

- README control panel screenshots retaken for 0.6.0.

## [0.6.0] - 2026-12-08

Icecast output mode (spec: `docs/briefs/v0.6.0-icecast.md`; ADR-0022, ADR-0030).

**Upgrading from 0.5.x:**

- Nothing is required: the station stays on **HLS** (the migration adds the output switch with default `HLS`). Take
  the new `deploy/docker-compose.yml` (or re-run `install.sh` in the install directory) and `docker compose pull &&
  docker compose up -d`. This adds a **seventh image, `icecast`**, and an always-running `icecast` service with no
  published port.
- To use the Icecast output set the two **new optional variables** `ICECAST_SOURCE_PASSWORD` and
  `ICECAST_ADMIN_PASSWORD` (`install.sh` generates them and keeps everything else in `.env`; by hand:
  `openssl rand -hex 24` each). Left empty, Icecast starts with random passwords and the Icecast output is simply
  unavailable (its option in Stream Settings is disabled); HLS is not affected. `ICECAST_MAX_LISTENERS` (default
  1000) is optional too.
- If you copied the compose file by hand (e.g. in Portainer), add the `icecast` service and the `ICECAST_*` entries of
  `api` and `encoder` from the new file; the webserver image carries the `/stream/low` and `/stream/high` routes.
- **Links stop at a switch:** while Icecast is on air `/master.m3u8` answers 404 (old HLS links are dead), and while
  HLS is on air `/stream/low` and `/stream/high` answer 404.
- A restart of the webserver cuts every Icecast listener (HLS players just re-fetch).

### Added

- **Icecast output** (ADR-0022). Settings → Stream Settings → **Output**: HLS (as before, standard or LL-HLS) or
  **Icecast**, never both. Icecast serves two qualities at fixed public addresses, `/stream/low` (mono 44.1 kHz) and
  `/stream/high` (stereo 48 kHz), as MP3 or AAC from one encoder ffmpeg, through a Caddy allowlist (only `GET`/`HEAD` on
  exactly those two paths reach Icecast; every other `/stream/*` is a 404, so its admin, stats and source endpoints are
  never public). Codec and the two bitrates are shared by both outputs; the HLS-only values are kept unchanged in
  Icecast mode. New bundled service `icecast` (own image `infra/docker/icecast`, Icecast 2.5, `edge` network only).
- **Apply and Restart.** *Save* only saves; a banner "The saved settings are not applied" with an **Apply and Restart** button (with a
  confirmation) puts the saved settings on air without restarting the encoder: `POST /settings/stream/apply`
  (`settings.stream`, audited) sends the new NATS command `radio.encoder.cmd.output.reload` and returns the encoder's
  outcome (200 applied, 202 pending while the encoder is offline, 502 failed with the reason, 503, 504). The mixer, queue,
  live mic and relays keep running; listeners drop for a few seconds. The encoder's heartbeat now carries
  `outputMode`, `runningSettings`, `appliedSettingsUpdatedAt` and `outputError`; the api treats the heartbeat's
  mode as the **active** mode and shows the encoder's refusal or push error on Stream Settings and in System Status.
- **`GET /public/stream`** (public): the active output and its URLs. The **web player** follows it by itself (a plain
  `<audio>` on the mount in Icecast mode, a Low/High toggle that starts on High, reconnect with backoff, pause closes
  the connection) and so does the control panel's **Monitor** (Stream mode plays `/stream/high` in Icecast mode; no
  latency figure). Stream Settings has a read-only **Listener URLs** card with copy buttons.
- **Listener counting from Icecast** (ADR-0030). In Icecast mode the api polls Icecast's `/admin/stats` every 10 s and
  counts open connections on both mounts; the header chip, the System Status chart, Reports and the CSV read the same
  series as before. `ListenerSample.source` (`HLS` | `ICECAST`, null before 0.6) records which definition counted each
  minute, and `radio.control.listeners` carries `source`. Listener wording in the panel is mode-neutral.
- **Track titles on the mounts.** The api sets the ICY title (`Artist - Title`, the station name for jingles, filler
  and silence, UTF-8) on both mounts on every now-playing change and whenever a connected mount lacks it (e.g. after a
  source reconnect).
- **System Status:** an `icecast` component (operational, degraded when one mount has no source, down, idle in HLS
  mode, not configured) and a `/stream/*` row in the web server routing diagram.
- **Migration `20261210120000_stream_output_mode`:** enum `StreamOutputMode`, `StreamSettings.outputMode` (default
  `HLS`) and the nullable `ListenerSample.source`.
- **New optional variables:** `ICECAST_SOURCE_PASSWORD`, `ICECAST_ADMIN_PASSWORD`, `ICECAST_MAX_LISTENERS`; read by
  `icecast`, `api` (admin password, `ICECAST_URL`) and `encoder` (source password, `ICECAST_HOST`/`ICECAST_PORT`).
  `deploy/install.sh` generates the two passwords. The README gained an Icecast section, upgrade steps and
  troubleshooting entries; ADR-0022 and ADR-0030 were added and ADR-0008 got a note.

### Changed

- The encoder container's healthcheck accepts either a fresh HLS playlist or a fresh Icecast progress file, and the
  encoder's output health no longer depends on HLS files in Icecast mode.
- Stream settings changes (any of them, not only the output) now go on air with **Apply and Restart** instead of waiting for an
  encoder restart.
- The Compose `icecast` service is built into the `docker-publish` workflow's image matrix (seven images).

### Known issues

- Standard (non-LL) HLS encodes the low and high variants identically (stereo 48 kHz at the high bitrate): a bug in
  `masterEncoder.ts` that predates 0.6.0 and is not fixed here (fixed in 0.6.1). LL-HLS and Icecast are unaffected.
- AAC over Icecast plays in Safari (checked by hand by the owner). Not reported as tried by hand: playback in Firefox,
  iOS Safari and VLC. Otherwise verified with curl, ffprobe, unit tests and one scripted headless Chrome; see the README's Implementation status.

## [0.5.3] - 2026-12-08

### Changed

- **Reports: year and month selects.** The month is picked with two select boxes (year, month) instead of the
  browser's month input.
- **Reports: Summary is the default view.** The page opens on the per-song summary; Plays is one click away.

## [0.5.2] - 2026-12-08

### Added

- **System Status: listeners over the last 24 hours.** A chart under Components (5-minute average as an area, the
  5-minute peak faint, hour ticks in the station time zone, shaded "no data" stretches) with the current, 24-hour
  peak and 24-hour average counts, refreshed every minute. New endpoint `GET /status/listeners/history?hours=24`
  (`system.view`; `hours` 1–48, clamped to 48): 5-minute buckets (10-minute above 24 h) of the `ListenerSample`
  minutes with `avg`/`max`, plus `current`, `average`, `peak`/`peakAt` and the station time zone. The Reports
  page's listeners chart now shares the same SVG component and keeps its labels readable on narrow screens.
- **System Status: web server routing diagram.** How Caddy routes each public path (clients → Caddy → API, NATS,
  encoder live mic, HLS files, control panel and player SPAs), with notes such as prefix stripping, websocket,
  caching and the `.m4s` Range hop, each target coloured by its live health and the API's internal dependencies
  (Postgres, Redis, Garage) shown behind it. The route table (`apps/control-panel/src/lib/webRouting.ts`) is
  checked against `apps/webserver/Caddyfile` by a test, so the two can't drift.

## [0.5.1] - 2026-12-08

### Fixed

- **Public player: a long title (podcast episodes) widened the page into a horizontal scroll.** The track info now has
  a bounded width; the title wraps to at most two lines with an ellipsis (full text in the tooltip).

### Removed

- **Live mic pre-0.4.0 compatibility.** `live.state`, the heartbeat's `live` and `GET /live-mic/state` no longer send
  or accept the single `session` field (only `sessions[]`); the heartbeat's `activeSlots.micSessions` is required;
  the `takeOver` flag is gone from `POST /live-mic/session` (now ignored) and from the encoder command; the 409 body
  no longer has `active`. A 0.3.x encoder no longer works with this api: update all images together.

## [0.5.0] - 2026-12-07

Airplay reporting and listener counting (spec: `docs/briefs/v0.5.0-reporting.md`; ADR-0020, ADR-0021).

**Upgrading from 0.4.x:**

- Only existing MANAGER users that held `audit.view` get the new `reports.view` permission. Grant it to anyone
  else who needs the Reports page in **Settings → Users**.
- Users created from the old Station manager template now show as **"Custom"** in the user dialog, because the
  template gained `reports.view`. Their permissions did not change; re-apply the template to match it again.
- Take the new `deploy/docker-compose.yml` (or add its `listener_log` volume and the two `/var/log/listeners`
  mounts on `api` and `webserver` to your copy, e.g. in Portainer). Without them the stream works as before, but
  the listener count stays unavailable.

### Added

- **Migration `20261209120000_reporting_metadata_listeners`** with the whole 0.5.0 schema: rights columns on
  `Song` (`composer`, `lyricist`, `publisher`, `isrc`, `year`, `metadataScannedAt`), rights and listener snapshots on
  `PlaybackHistoryEntry` (`albumSnapshot`, `composerSnapshot`, `lyricistSnapshot`, `publisherSnapshot`,
  `isrcSnapshot`, `listenersAtStart`), the per-minute `ListenerSample` table and `StationSettings.timeZone`
  (default `UTC`). Existing MANAGER users that hold `audit.view` receive the new `reports.view` permission.
- **`reports.view` permission** (System group; Admin and Station manager templates).
- **Song rights & credits:** composer, lyricist, publisher, ISRC and year are read from the file's tags on upload,
  editable in the song dialog's new "Rights & credits" section, and copied into the playback history when a song
  airs. Applying a MusicBrainz result also fills an empty year.
- **Metadata backfill for existing songs:** a one-shot job at api start reads each not-yet-scanned song's tags
  (header only) and fills only empty fields; `POST /library/songs/rescan-metadata` (`library.music.edit`) queues
  a re-run for songs that still have empty fields and answers 202 `{started: true}` at once (counts go to the api
  log). The song dialog sends only the rights fields you changed.
- **Station time zone** (Settings → Station Settings → Display, IANA name, "Use browser time zone" button). The
  airplay report will use it for month boundaries.
- **Listener counting** (ADR-0020): Caddy appends its `.m3u8` access-log lines to a small rolling file on a new
  shared **`listener_log` volume** (tmpfs: memory only, 16 MiB cap; read-write on the webserver, read-only on the
  api), and a collector in the api tails it. It counts distinct clients (client IP + User-Agent, hashed with a daily
  in-memory salt; the api never stores or logs IPs or User-Agents) that fetched a playlist in the last 60 s. New: a
  headphone listener chip in the control panel's top bar, `GET /status/listeners`, the NATS subject
  `radio.control.listeners` (every 10 s), one `ListenerSample` row per minute (distinct listeners and peak, kept 25
  months) and `listenersAtStart` on each played item's history row. No new env vars and no new ports. Playlists
  never wait on the api (a local file append), and an api recreated onto a new IP keeps counting without restarting
  the webserver. At most 8 User-Agents are counted per client IP and 200 000 clients in total (a full set drops new
  clients instead of scanning), so faked requests can inflate the count only within those bounds.
- **Monthly airplay report** (ADR-0021): a new Reports page (`reports.view`) with a month picker (default: the
  previous month, boundaries at local midnight in the station time zone, DST-correct), kind filter (default songs
  only), plays/summary views with the rights columns (history snapshot first, the song's current value as a
  fallback), totals (plays, distinct songs, average listeners at start, listener-hours), per-play average and peak
  listeners from the minute samples, a "Download CSV" button and an hourly listeners-over-time chart. New api
  routes `GET /reports/airplay`, `GET /reports/airplay.csv` (UTF-8 with BOM, `;`, CRLF, decimal comma, formula-
  injection guard; `airplay-YYYY-MM-plays.csv` / `-summary.csv`) and `GET /reports/listeners`.

### Changed

- The webserver's stdout access log no longer shows playlist (`.m3u8`) requests; they go to the listener collector.

## [0.4.1] - 2026-12-07

### Fixed

- **Song metadata search (MusicBrainz)** often failed with "internal server error": MusicBrainz answers many
  requests with a "busy" 503. The api now spaces requests ~1 s apart, retries the 503 (honouring `Retry-After`) and,
  if MusicBrainz stays busy, answers 503 with a readable message. Placeholder artists such as "Unknown Artist" are
  left out of the query, and a title-only search is tried when title + artist finds nothing.

## [0.4.0] - 2026-12-07

Several users with per-user permissions, presence and several presenters on the live mic. Spec:
`docs/briefs/v0.4.0-multi-user.md`; decisions: ADR-0014 (permission model), ADR-0015 (audit), ADR-0016 (password
reset by non-ADMINs), ADR-0017 (presence), ADR-0018 (several live-mic sessions).

**Upgrading from 0.3.x:**

- **Everybody must log in again.** Tokens issued before 0.4.0 are refused (see "Changed").
- **Update all images together** (api, encoder, webserver with the panel) and let the `api-migrate`/seed step run
  the new migration `20261208120000_user_permissions` (adds the permission columns and the audit log, backfills
  existing MANAGER users). No new env vars or secrets.

### Added

- **Permissions** (0.4.0 phase 1, ADR-0014). Every api write is guarded by a permission key
  (`packages/shared-types/src/auth/permissions.ts`); ADMIN is a superuser with every key, MANAGER holds a per-user
  set. Reads stay open to every logged-in user except stream settings and system status. Every route declares its
  guard, checked against `apps/api/src/routePermissions.ts` by a route-matrix test. `GET /auth/me` now returns
  `displayName` and the effective `permissions`.
- **User management** (0.4.0 phase 2). Settings → Users: create users from a template (Station manager, Program
  director, Presenter, Music editor, Read-only, Admin) with grouped permission checkboxes, edit, reset passwords,
  deactivate (logs the user out at once and stops their live mic) and "log out everywhere". Only an ADMIN can manage
  ADMINs, change roles or grant `users.manage`; others grant only what they hold, and may reset the password of (or
  reactivate) only users whose every permission they could grant themselves. At least one active ADMIN always
  remains, and nobody can lock themselves out. No hard delete.
- **Change password** and **Log out everywhere** in the new top-bar user menu.
- **Audit log** (Settings → Audit Log, `audit.view`): logins, user changes and every successful change made in the
  control panel (names of the fields submitted, not a diff; never values or secrets), plus refused user-management
  attempts (`user.*Denied`), filterable by user, action and date; kept 90 days.
- **The control panel follows your permissions** (0.4.0 phase 3). Pages you can't read (Stream Settings, System
  Status, Users, Audit Log) are hidden from the menu; sections you can't use (Quick Add, podcast subscribe, the
  voice-track recorder, category creation, the mic buttons) are hidden; other actions are greyed out with a tooltip
  naming the permission they need; settings pages you can't change are marked "Read only". A refused action shows
  "You don't have permission to do that.", and the panel re-reads your permissions when you return to the tab.
- **Presence** (0.4.0 phase 4). The top bar shows who is logged in to the control panel: a chip per user with their
  mic state (online, Mic ready, ON AIR), a dot on those who can control the broadcast, and a list with everyone's
  abilities. Each panel tab heartbeats `POST /presence/heartbeat`; the api keeps it in Redis (45 s TTL) and publishes
  the snapshot on the new NATS subject `radio.control.presence` (`GET /presence` for the initial load). Deactivated
  or logged-out-everywhere users disappear at once. The heartbeat clock runs in a Web Worker so a panel left in a
  background tab does not flicker out and back in; at most 20 tabs per user (429 beyond). Design: ADR-0017.
- **Several presenters on the live mic at once** (0.4.0 phase 5, ADR-0018). Up to 4 presenters can be on air together,
  one session per user (going on air in a second tab replaces your own). The 5th gets "The live mic is full"
  (409 `capReached`); a user with `live.manageOthers` can **Replace** one presenter. The Dashboard and the sidebar
  list every presenter with a stop button each, and a dot / presence chip pulses while that presenter is talking
  (new NATS subject `radio.encoder.status.live.levels`). While two or more presenters talk at once the encoder gives
  the mics 3 dB of headroom. It is turn-taking radio (~0.9 s mic latency, presenters hear each other only through the
  stream): headphones are mandatory, and one room should use one session.
- **Login throttling per IP** (50 failed attempts / 15 min, in addition to 10 per IP+username), so one client
  rotating usernames cannot flood the audit log with failed-login rows.

### Changed

- All package versions are 0.4.0.
- **Everyone logs in once after upgrading.** Tokens now carry only the user id and a session version (`sv`), and
  the api reads the user from the database on every request, so deactivation and permission changes apply at once.
  Tokens issued before 0.4.0 are refused.
- **Existing MANAGER users** get every permission except `users.manage`, `audit.view` and `settings.stream` (the
  migration backfills them); `GET/PATCH /settings/stream` and `GET /status` now need those keys (ADMINs have them).
- **Live mic:** stopping or replacing **someone else's** session needs `live.manageOthers`; your own needs only
  `live.broadcast`. `POST /live-mic/stop` now stops **every** presenter (needs `live.manageOthers` unless they are all
  yours); stop one with `POST /live-mic/session/:id/stop` (404, not 409, for an unknown session).
- **Live-mic contract:** `live.state`, the heartbeat's `live` and `GET /live-mic/state` carry `sessions[]` (the old
  single `session` is still sent, and still accepted from an older encoder, for this one release — remove in 0.5.0);
  `POST /live-mic/session` takes `replaceSessionId` instead of `takeOver` (accepted, ignored); the 409 body lists
  every session (`reason`, `max`, `sessions`). **Update every image together** (api, encoder, webserver/panel).
- **Headphone rule:** the header Stream monitor now asks for the "I'm on headphones" confirmation whenever anyone is
  on air, not only while you are.
- **`SEED_ADMIN_RESET_PASSWORD=true`** now also re-activates the seeded admin, restores role ADMIN and logs it out
  everywhere (lockout recovery). Set it back to `false` afterwards.

## [0.3.0] - 2026-12-07

### Added

- **Podcasts as a playable source** (ADR-0010). Add an RSS feed on the new Podcasts page; the api refreshes it on a
  schedule. Episodes can be queued:
  - by clock-wheel steps and schedule-rule items: the latest, the second-latest (newest − 1) or a random episode;
  - by hand: "Queue latest" / "Play latest next", or any episode from the list (including ones no longer in the
    feed), and a fixed episode in a schedule rule.
  - Each rule/step/item has a "skip if already played" toggle: an episode that has already aired is skipped, never
    replaced by an older one.
- Episode audio is not stored: it is streamed on air through the api's stream proxy, which applies the
  private-network guard to every redirect hop. New optional variables `PODCAST_ALLOW_PRIVATE_NETWORKS` (default
  `false`) and `INTERNAL_API_URL` (default `http://api:3000`).
- **Live mic "Mic ready"** (ADR-0013): warms the mic up without going on air and keeps it ready until released or
  the page is left, so ON AIR is instant even in Safari. ON AIR on a cold mic shows a cancellable countdown and then
  goes on air by itself; after OFF AIR the mic stays ready.
- **Collapsible "Mic settings"** on the Dashboard, closed by default, with a one-line summary (device, mic and music
  volume, voice processing). ON AIR, Mic ready and the level meter stay visible.

### Fixed

- **Public player showed no song cover art**: now-playing pointed at the login-only library route (401 for
  listeners); it now uses a public `/public/songs/:id/cover-art` route.
- **Public player started at volume 0** for first-time visitors.
- **Live mic in Safari started ~25–30 dB too quiet for the first seconds** (WebKit warms the capture up for ~5 s
  with echo cancellation off). Going ON AIR in Safari/WebKit now waits until the capture is 5.5 s old (a cancellable
  countdown); a warm capture (Mic ready, Test microphone, Hear my mic) goes live at once (ADR-0011).
- **The next song started ~2.5 s before the presenter finished.** Skip/Start now waits for the mic audio still
  buffered or in flight (at most 3 s); natural ends, mix-out and scheduled advances never wait.

### Changed

- **Live mic latency ~2.6 s → ~0.9 s:** 250 ms MediaRecorder chunks instead of 2 s (600 ms playout hold kept),
  a fixed 6 s decoder stall watchdog, a 1 s trim threshold and a 2 s cap on waiting for a previous session's tail.

## [0.2.0] - 2026-12-06

### Added

- **Monitor in the control panel header.** It is available on every page, for MANAGER and ADMIN users (ADR-0008).
  It has three modes:
  - **Off.**
  - **Stream:** the real HLS stream through hls.js. It shows how far it is behind; measured about 12–16 s.
  - **Realtime:** the browser approximates what the encoder is mixing right now. It plays the current track at the
    encoder's position, crossfades, the jingle overlay with ducking, the relay and the live-mic duck. Measured
    against on-air audio: within about ±0.15 s for mp3/m4a. Large FLAC files can run up to about 0.4 s early.
- **"Hear my mic" (headphones only).** A low-latency monitor of your own microphone in a separate AudioContext. It
  uses the same capture as the broadcast, with no second `getUserMedia`. Going on air without confirming headphones
  switches the Monitor off.
- **Mix state for the monitor.**
  - The encoder publishes its resolved mix state on `radio.encoder.status.monitor`.
  - The api caches it and serves it with its server time on `GET /status/monitor`.
- **`CHANGELOG.md` and version tags.**

### Changed

- **Live mic v3: the voice transport proven in LiveSport is ported here** (ADR-0007, ADR-0009). It replaces the v2
  raw-PCM transport and is a breaking protocol change: hello `v:3`, and there is no v2 compatibility.
  - The browser records Opus with MediaRecorder: 96 kbit/s, 2 s chunks, WebM or Ogg. Before, it sent 768 kbit/s of
    raw PCM.
  - The capture engine is a TypeScript port of LiveSport's `BroadcastAudioEngine`.
  - The encoder decodes each websocket connection with its own ffmpeg (pinned to Opus, `pipe:` only) into a fixed
    600 ms playout buffer. This replaces the adaptive jitter buffer, the resampler and the time-stretching.
  - Measured on the dev stack:
    - voice reaches the mix about 2.6 s after it is spoken, by design (v2 took about 0.2 s);
    - a 10-minute run had 0 underruns;
    - the level is exact for both mono and dual-mono capture.
  - Takeover from another page leaves the new presenter's line pending until its first valid chunk.
  - New close codes: 4400 (bad stream) and 4500 (decoder error, then a reconnect with backoff).
  - The reconnect grace is cleared only by decoded audio.
- The dev compose sets `VITE_DEV_HLS_PROXY_TARGET` for `control-panel-dev`.

### Fixed

- The api no longer logs a warning when a browser aborts a Range request for library audio.

### Removed

- The live mic v2 PCM path: the frame codec, the jitter buffer, arrival-jitter estimation, the Hermite resampler and
  the sample ring.

### Known issues

- Safari logs one underrun at the start of each session. The suspected cause is a short first MediaRecorder chunk;
  this is not confirmed.
- The relay in Realtime mode has not been verified end to end, and Firefox has not been tested.

## [0.1.0] - 2026-12-06

The first tagged release. It covers everything up to the public deployment.

### Added

- **Library.** Upload, edit and delete songs, jingles, ads and voice tracks, all stored in Garage (S3). ID3 tags and
  cover art are extracted on upload. Categories are many-to-many, and ads have active windows.
- **Playback queue.** A manual queue with drag-and-drop reordering, plus scheduled blocks (recurring and one-off
  rules). Clock wheels fill the queue from category/tag pick rules, with artist, album and song separation.
- **Encoder.** One continuous PCM mixing bus with a look-ahead limiter, encoded by ffmpeg to multi-bitrate HLS
  (optionally Low-Latency HLS via GPAC).
  - Mixing: song-to-song crossfades with per-song mix points, a jingle overlay with ducking, and external stream
    relays.
- **Live mic (v2).** A raw-PCM websocket transport from the manager's browser to the encoder. The encoder owns the
  session, and music ducks while the mic is live (ADR-0001, ADR-0002, ADR-0005).
- **Control panel.**
  - Pages: Dashboard, Queue, libraries, Schedule, Clock wheels, External streams, Scratch pad, System status.
  - Settings: station, stream and queue rules.
- **Public player.** HLS playback with now-playing data.
- **Deployment.** Caddy is the only public entry point, with optional TLS. A self-contained
  `deploy/docker-compose.yml` runs the GHCR images, and `install.sh` generates the secrets (ADR-0006).

### Changed

- MinIO is replaced by Garage as the object store (ADR-0003).
- Toolchain: Node 24, pnpm 10.34.9, TypeScript 7, Prisma 7, Vite 8, React 19, `@nats-io` v3 clients (ADR-0004).
- nginx is replaced by Caddy.

### Security

- `cross-spawn` is overridden to `^7.1.1` (Windows-only command injection).

[Unreleased]: https://github.com/SPECTADO/pure-online-radio/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/SPECTADO/pure-online-radio/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.6...v0.9.0
[0.8.6]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.5...v0.8.6
[0.8.5]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.4...v0.8.5
[0.8.4]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/SPECTADO/pure-online-radio/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/SPECTADO/pure-online-radio/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/SPECTADO/pure-online-radio/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/SPECTADO/pure-online-radio/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/SPECTADO/pure-online-radio/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/SPECTADO/pure-online-radio/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/SPECTADO/pure-online-radio/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/SPECTADO/pure-online-radio/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/SPECTADO/pure-online-radio/releases/tag/v0.1.0
