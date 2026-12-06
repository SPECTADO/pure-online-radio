# SPECTADO — Pure Online Radio

A self-hosted online radio platform: a manager control panel for running the station, a public player, and an
automated ffmpeg-based encoder that produces a continuous multi-bitrate HLS stream from a scheduled/rotated song
queue, jingles, live mic input, and external stream relays. Everything runs as a single Docker Compose stack.

## Quick install

You only need Docker (with the Compose plugin) — no checkout of this repository. One command downloads the install
script, which asks a few questions, generates every secret and writes a ready-to-run `docker-compose.yml` + `.env`
into a directory of your choice:

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/SPECTADO/pure-online-radio/main/deploy/install.sh | sh
```

With options instead of questions (`sh -s -- --help` lists them all):

```bash
curl -fsSL https://raw.githubusercontent.com/SPECTADO/pure-online-radio/main/deploy/install.sh \
  | sh -s -- --dir /opt/radio --domain radio.example.com --start
```

**Windows**

The script is a POSIX shell script, so run the same command inside **WSL 2** (which Docker Desktop uses anyway) or
**Git Bash** — it does not run in PowerShell or `cmd`. Alternatively skip the script on any system: download
[`deploy/docker-compose.yml`](deploy/docker-compose.yml) and set the variables listed at its top.

Then `cd <dir> && docker compose up -d` and open `<your address>/manage/`. Details, Portainer and upgrades:
[Deployment](#deployment).

## Control panel

The manager control panel (`apps/control-panel`) is where a station operator runs everything day to day: live
on-air status and mic control, the resolved playback queue, the song/jingle/ad library, Schedule rules, Clock
Wheels, and encoder/stream configuration.

<table>
<tr>
<td width="50%">
<img src="screenshots/dashboard.png" alt="Dashboard">
<br><sub><b>Dashboard</b> — now playing, on-air/mic controls with auto-ducking volume, the upcoming queue, scratch pad jingle buttons, and quick-add search.</sub>
</td>
<td width="50%">
<img src="screenshots/queue.png" alt="Queue">
<br><sub><b>Queue</b> — the full resolved queue (scheduled, rotation, and manual items) with per-item removal and a live "planned till" horizon.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="screenshots/library-songEdit.png" alt="Song editor">
<br><sub><b>Library</b> — song metadata, tags/categories, and a waveform editor for per-track crossfade mix-in/mix-out points.</sub>
</td>
<td width="50%">
<img src="screenshots/schedule-edit.png" alt="Schedule rule editor">
<br><sub><b>Schedule</b> — recurring or one-off rules (day/time window, repeat interval, insertion timing) that fire an ordered list of songs/jingles/ads.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="screenshots/clockWheels.png" alt="Clock Wheels">
<br><sub><b>Clock Wheels</b> — a weekly grid showing which rotation wheel is active for each day/time slot.</sub>
</td>
<td width="50%">
<img src="screenshots/clockWheels-edit.png" alt="Clock Wheel editor">
<br><sub><b>Clock Wheel editor</b> — day/time windows plus ordered pick-rule steps (category/tag filter + selection strategy) that fill the rotation.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="screenshots/settings-queueRules.png" alt="Queue Rules settings">
<br><sub><b>Queue Rules</b> — planning horizon, default crossfade timing, and artist/album/song separation rules for rotation fill.</sub>
</td>
<td width="50%">
<img src="screenshots/settings-streamSettings.png" alt="Stream Settings">
<br><sub><b>Stream Settings</b> — encoder codec/bitrate, HLS segment length/count, and Low-Latency HLS toggle.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="screenshots/systemStatus.png" alt="System Status">
<br><sub><b>System Status</b> — per-component health and uptime, current queue depth, and library/storage breakdown.</sub>
</td>
<td width="50%"></td>
</tr>
</table>

## Contents

- [Quick install](#quick-install)
- [Control panel](#control-panel)
- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Data model](#data-model)
- [Repository layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Getting started (local development)](#getting-started-local-development)
- [Deployment](#deployment)
- [Configuration reference](#configuration-reference)
- [NATS subject contract](#nats-subject-contract)
- [Implementation status](#implementation-status)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## How it works

1. **Library**: songs and jingles are uploaded (via the API) into Garage (S3-compatible object storage), with metadata
   (title, artist, album, cover art, category/tags, duration) extracted from file tags and stored in Postgres via
   Prisma.
2. **Queue resolution**: the encoder asks the API "what's next" (`GET /internal/playback/next`) whenever it needs to
   advance — at boot, when the current item finishes, on an explicit skip/start, or after a short retry delay while
   the queue is empty. That resolves, in priority order: any due **Schedule** items (real — a recurring/one-off
   song-jingle-ad block fired by its rule, see below) ahead of the **manual queue** (a manager adds any song/jingle/ad
   to a simple FIFO — search on the Queue page, or an "Add to queue" button in each library page), ahead of
   **Clock Wheel** rotation fill (real — a background scheduler tick keeps the queue planned
   `queuePlanningHorizonMinutes` ahead by picking whichever day/time-matched wheel is active, cycling through its
   ordered pick-rule steps, and selecting concrete media per step's category/tag filter, selection strategy, and the
   global artist/album/song separation rules — falling back to the one required Default wheel for any time no other
   active wheel's slot matches). All three tiers drain from the same underlying queue table, one item after another.
   The result is a signed, time-limited Garage URL the encoder decodes directly via ffmpeg — it never holds storage
   credentials itself. When the queue is empty, the encoder falls back to real silence (not a filler tone).
3. **Encoding**: the encoder mixes whatever should currently be audible (queue track, jingle overlay, live mic
   overlay, or an external relay) into a single continuous PCM bus behind one look-ahead peak limiter, which a
   persistent ffmpeg process encodes into two HLS variants (low/high bitrate AAC) written to a shared volume. Live mic
   audio arrives as raw PCM frames over a websocket straight from the manager's browser (no ffmpeg decode).
4. **Delivery**: Caddy is the _only_ public entry point. It serves the built control panel and player SPAs, reverse
   proxies the API, serves the HLS output directly from the shared volume, and proxies both the NATS websocket
   (realtime status) and the encoder's live-mic ingestion websocket. TLS is optional and built in — see Deployment.
5. **Realtime control**: the control panel sends commands (skip, play jingle, switch live/manual mode, start/stop
   live mic, schedule an external relay) over authenticated HTTP to the API, which publishes them to NATS. The
   encoder consumes those commands and publishes status (now-playing, queue-advanced, live-mic state, errors, heartbeat) back over
   NATS, which both the API and the control panel's browser (over NATS websocket, subscribe-only) consume directly.
6. **Public player**: has no visibility into any of the above — it just polls a public, cached "now playing" endpoint
   and plays the HLS stream.

## Architecture

```mermaid
flowchart TB
    subgraph Public["Public internet"]
        Listener["Listener browser"]
        Manager["Manager browser"]
    end

    subgraph Edge["docker network: edge"]
        Web["webserver (Caddy)\nserves both SPAs\nonly published port"]
    end

    subgraph Data["docker network: data"]
        PG[("Postgres")]
        Redis[("Redis")]
        Garage[("Garage")]
        Nats{{"NATS (+ websocket)"}}
    end

    API["api (Express)"]
    Encoder["encoder (Node + ffmpeg)"]

    Listener -->|HTTP| Web
    Manager -->|HTTP + NATS-ws| Web

    Web -->|"/api/*"| API
    Web -->|"/master.m3u8, *.ts (HLS)"| Encoder
    Web -->|"/realtime (NATS-ws, subscribe-only)"| Nats
    Web -->|"/live-mic (websocket, PCM frames)"| Encoder

    API --> PG
    API --> Redis
    API -->|"presigned URLs"| Garage
    API <-->|"cmd/control publish, status subscribe"| Nats

    Encoder -->|"GET /internal/playback/next"| API
    Encoder <-->|"cmd subscribe, status publish"| Nats
    Encoder -->|"writes HLS segments"| Web
```

Two Docker networks enforce the trust boundary: **`data`** (Postgres, Redis, Garage, NATS) is never reachable from the
public internet, and only `api`/`encoder` bridge into it. **`edge`** carries only what Caddy needs to reach
(`webserver`, plus `api`/`encoder`/`nats`, which all also join `edge` for exactly the proxied paths above). Garage in
particular is never reached by a browser or by the encoder directly — uploads/reads go through the API, and the
encoder only ever receives a short-lived presigned URL.

### Components

| Component               | Tech                                          | Role                                                                                                                      |
| ----------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`              | Express 5 + TypeScript 7 + Prisma 7           | Internal API: auth, library, scheduling, clock wheels, queue resolution, NATS command publishing, encoder-facing callback |
| `apps/encoder`          | Node + TypeScript 7, orchestrates `ffmpeg`    | Produces the live HLS stream; mixes queue/jingle/mic/relay audio; NATS command/status                                     |
| `apps/control-panel`    | React 19 + React Router 7 + Vite 8 + Tailwind | Manager UI: library, queue, schedule, clock wheels, live mic, settings                                                    |
| `apps/player`           | React 19 + Vite 8 + Tailwind                  | Public listener page: HLS playback + now-playing metadata                                                                 |
| `apps/webserver`        | Caddy                                         | Single public entry point: static SPAs, API/HLS/NATS-ws/live-mic-ws reverse proxy, optional automatic HTTPS               |
| `packages/shared-types` | Zod 4 schemas                                 | Wire contract shared by api/control-panel/encoder: DTOs + NATS subjects/payloads                                          |
| `packages/database`     | Prisma 7                                      | Schema, migrations, seed script, driver-adapter-based `PrismaClient` singleton                                            |
| Postgres                | —                                             | Metadata, schedule, history, users                                                                                        |
| Redis                   | —                                             | Now-playing cache for the public player                                                                                   |
| Garage (`garage`)       | S3-compatible, single node                    | Song/jingle/cover-art storage (internal only; swappable for any S3-compatible provider). Replaced MinIO — see [Object storage](#object-storage-garage) |
| NATS                    | —                                             | Realtime command/status bus, with websocket for the browser                                                               |

## Data model

`packages/database/prisma/schema.prisma` is the source of truth — this diagram mirrors it but will drift as the
schema evolves, so treat the schema file as authoritative on conflict. A few cross-cutting patterns worth knowing
before reading it:

- Most models also carry `createdAt` (and, where mutable, `updatedAt`) timestamps; omitted below for brevity.
- `Song`/`Jingle`/`Ad`/`ScheduledItem`/`ClockWheel`/`ScheduleRule`/`ExternalStream`/`PlaybackHistoryEntry` all carry
  a nullable `stationId` — a multi-station scaffold reserved for a future release, unused in v1.
- `ScheduleRule` and `ExternalStream` share the same trigger scalar fields (`triggerType`, `insertionMode`, `runAt`,
  `weekdays`, `timeOfDay`, `intervalMinutes`, `windowStart`/`windowEnd`, `everyNPlays`/`playsSinceLastTrigger`,
  `lastTriggeredAt`) — duplicated on both models rather than factored into a shared table, consistent with this
  schema's existing preference for flat fields over generic/polymorphic join tables; omitted from the per-model
  field lists below to avoid repeating them twice, see `apps/api/src/lib/scheduleTrigger.ts` for the shared
  read/write mapping.
- `StationSettings`, `ScratchPad`, and the `GLOBAL`-scoped `SeparationRule` are enforced as a single row by the
  application layer (`findFirst`-or-create), not by a DB constraint.
- `isActive` on `Song`/`Jingle`/`Ad` is a soft-disable flag, not a delete — it keeps history/FK references intact.
- `PlaybackHistoryEntry` denormalizes `titleSnapshot`/`artistSnapshot` so playback history stays correct even if the
  source `Song`/`Jingle` is later edited or soft-disabled.

```mermaid
erDiagram
    User |o--o{ Song : "created by"
    User |o--o{ Jingle : "created by"
    User |o--o{ Ad : "created by"
    User ||--o{ ScheduledItem : "created by"
    User ||--o{ ScheduleRule : "created by"
    User ||--o{ ExternalStream : "created by"
    User |o--o{ SeparationRule : "last updated by"
    User |o--o{ StationSettings : "last updated by"
    User |o--o{ ScratchPad : "last updated by"
    User |o--o{ StreamSettings : "last updated by"
    User |o--o{ CommandAuditLog : "issued by"

    Category }o--o{ Song : categorizes
    Category }o--o{ Jingle : categorizes
    Category }o--o{ Ad : categorizes
    Category |o--o{ ClockWheelStep : filters

    Song |o--o{ ScheduledItem : queues
    Jingle |o--o{ ScheduledItem : queues
    Ad |o--o{ ScheduledItem : queues

    Song |o--o{ ScheduleRuleItem : queues
    Jingle |o--o{ ScheduleRuleItem : queues
    Ad |o--o{ ScheduleRuleItem : queues
    ScheduleRule ||--o{ ScheduleRuleItem : contains
    ScheduleRule |o--o{ ScheduledItem : "materializes (fires)"

    Song |o--o{ PlaybackHistoryEntry : plays
    Jingle |o--o{ PlaybackHistoryEntry : plays
    Ad |o--o{ PlaybackHistoryEntry : plays
    ExternalStream |o--o{ PlaybackHistoryEntry : plays
    ScheduledItem |o--o{ PlaybackHistoryEntry : plays
    ClockWheelStep |o--o{ PlaybackHistoryEntry : "picked via"
    ClockWheelStep |o--o{ ScheduledItem : "fills (clock-wheel rotation)"

    ClockWheel ||--o{ ClockWheelSlot : schedules
    ClockWheel ||--o{ ClockWheelStep : contains
    ClockWheel |o--o{ SeparationRule : scopes

    User {
        string id PK
        string username UK
        Role role
        boolean isActive
    }

    Category {
        string id PK
        string name UK
    }

    Song {
        string id PK
        string title
        string artist
        string album
        int durationMs
        string fileKey UK
        string coverArtKey
        string tags "array"
        boolean isActive
        string createdById FK
    }

    Jingle {
        string id PK
        string title
        JingleType type
        string tags "array"
        int durationMs
        string fileKey UK
        boolean isActive
        string createdById FK
    }

    Ad {
        string id PK
        string title
        int durationMs
        string fileKey UK
        datetime activeFrom
        datetime activeUntil
        boolean isActive
        string createdById FK
    }

    ScheduledItem {
        string id PK
        datetime scheduledFor
        int position
        MediaKind mediaKind
        string songId FK
        string jingleId FK
        string adId FK
        ScheduledItemStatus status
        string scheduleRuleId FK
        string clockWheelStepId FK
        string createdById FK
        datetime playedAt
    }

    ScheduleRule {
        string id PK
        string name
        boolean isActive
        string createdById FK
    }

    ScheduleRuleItem {
        string id PK
        string scheduleRuleId FK
        int order
        MediaKind mediaKind
        string songId FK
        string jingleId FK
        string adId FK
    }

    ClockWheel {
        string id PK
        string name
        boolean isActive
        boolean isDefault
        int rotationCursor
    }

    ClockWheelSlot {
        string id PK
        string clockWheelId FK
        int weekdays "array, 0=Sun"
        time startTime
        time endTime
    }

    ClockWheelStep {
        string id PK
        string clockWheelId FK
        int order
        MediaKind mediaKind
        SelectionStrategy selectionStrategy
        string categoryId FK
        string tag
    }

    SeparationRule {
        string id PK
        SeparationRuleScope scope
        string clockWheelId FK
        int artistSeparationMinutes
        int albumSeparationMinutes
        int songSeparationMinutes
        string updatedById FK
    }

    StationSettings {
        string id PK
        string name
        string description
        string logoKey
        json links
        string timeFormat
        int queuePlanningHorizonMinutes
        float liveMusicVolume
        string updatedById FK
    }

    ScratchPad {
        string id PK
        json slots
        string updatedById FK
    }

    StreamSettings {
        string id PK
        StreamCodec codec
        int lowBitrateKbps
        int highBitrateKbps
        int segmentSeconds
        int segmentCount
        boolean lowLatencyEnabled
        string updatedById FK
    }

    ExternalStream {
        string id PK
        string name
        string url
        ExternalStreamStatus status
        ExternalStreamEndBehavior endBehavior
        datetime endAt
        int durationMs
        datetime startedAt
        string createdById FK
    }

    PlaybackHistoryEntry {
        string id PK
        PlaybackMediaKind mediaKind
        string songId FK
        string jingleId FK
        string adId FK
        string externalStreamId FK
        PlaybackSource source
        string clockWheelStepId FK
        string scheduledItemId FK
        datetime startedAt
        datetime endedAt
        int durationMs
        string titleSnapshot
        string artistSnapshot
    }

    CommandAuditLog {
        string id PK
        string userId FK
        string commandSubject
        json payload
        string result
        datetime createdAt
    }
```

## Repository layout

```
apps/
  api/              Express API (see apps/api/src/modules for each route group)
  encoder/          ffmpeg orchestrator (see apps/encoder/src/{core,sources,process,controllers})
  control-panel/    Manager UI (Vite + React + Tailwind)
  player/           Public listener page (Vite + React + Tailwind)
  webserver/        Caddyfile (bind-mounted in dev: edit + `docker compose restart webserver`; baked into the release image) + Dockerfile
packages/
  shared-types/     DTOs + NATS subject/payload contracts (zod), used by api/control-panel/encoder
  database/         Prisma schema, migrations, seed script
  config/typescript/ Shared tsconfig bases
infra/docker/nats/  NATS server config (auth + websocket)
infra/docker/garage/ Garage config (garage.toml) + the idempotent garage-init bootstrap (Dockerfile + init.sh)
docker-compose.yml           Base stack definition
docker-compose.override.yml  Auto-merged for local dev (hot reload, host ports for DB/Garage/NATS)
docker-compose.prod.yml      Explicit -f only: restart policies, no dev conveniences
deploy/docker-compose.yml    Self-contained deployment stack: published images only, no bind mounts (see Deployment)
deploy/install.sh            Deployment helper: generates secrets, writes docker-compose.yml + .env
.github/workflows/           docker-publish.yml: builds all images and pushes them to GitHub Packages (GHCR)
.env.example                 Every env var, documented, safe to commit
```

## Prerequisites

- Docker and Docker Compose (v2 CLI, i.e. `docker compose`, not `docker-compose`)
- Node.js 24+ and pnpm **10.34.9** (pinned by the root `packageManager` field — `corepack enable` picks it up, or run
  `npx pnpm@10.34.9 …`) — only needed if you want to run commands (typecheck, tests, migrations) outside Docker
- Nothing else — Postgres/Redis/Garage/NATS/ffmpeg all run inside containers

### Toolchain and dependency policy

- **Pinned toolchain.** Every image uses an exact Node 24 tag (`node:24.22.3-alpine`; the encoder uses
  `node:24.22.3-bookworm-slim` for Debian's ffmpeg) and activates pnpm 10.34.9 via corepack, matching `packageManager`.
  Third-party images are pinned too (`postgres:16.16-alpine3.24`, `redis:7.2.17-alpine3.22`, `nats:2.15.3-alpine`,
  `caddy:2.11.9-alpine`, `dxflrs/garage:v2.6.0`), and the encoder builds GPAC from the `v26.07.0` release tag
  (`ARG GPAC_REF`). Redis stays on 7.2 (the last BSD-licensed line) and Postgres on 16 (the data volume's major).
- **Release-age delay.** `pnpm-workspace.yaml` sets `minimumReleaseAge: 10080` — pnpm refuses to resolve any version
  published less than 7 days ago (`ERR_PNPM_NO_MATURE_MATCHING_VERSION`). Wait, or pick an older version; don't add
  exclusions to dodge it.
- **Build scripts.** pnpm 10 runs no dependency lifecycle scripts unless the package is listed in
  `onlyBuiltDependencies` (currently `prisma` and `@prisma/engines`, which the Prisma CLI's `generate`/`migrate` need).
  A new dependency that genuinely needs its postinstall shows up as `Ignored build scripts: …` — add it there
  deliberately, after checking what the script does.
- **Images install from the lockfile.** The control-panel/player images copy the whole workspace and run
  `pnpm install --frozen-lockfile`; the api/encoder images copy only a slice, so they can't be frozen, but they still
  reuse the lockfile's versions. Commit `pnpm-lock.yaml` with every dependency change.
- **Transitive security fixes** live in `pnpm-workspace.yaml` `overrides` (same-major floors only).
- **NATS client.** api/encoder use `@nats-io/transport-node` v3, the control panel `@nats-io/nats-core` v3
  (`wsconnect`); the old `nats`/`nats.ws` v2 packages and their `JSONCodec`/`StringCodec` are gone — publish JSON
  strings and read with `msg.json()`.

## Getting started (local development)

```bash
cp .env.example .env
# edit .env: at minimum change every "change-me" password/secret, and fill in the four empty Garage values
# (S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, GARAGE_RPC_SECRET, GARAGE_ADMIN_TOKEN) with keys you generate using
# the commands in the comments next to them -- Compose refuses to start until they are set

pnpm install    # optional, only needed for local typecheck/prisma CLI use outside docker
pnpm run dev
```

`pnpm run dev` is the single entry point for day-to-day development: it runs `docker compose --profile dev-hmr up
--build`, which brings up the **entire** stack with hot reload everywhere —

- `api`/`encoder` run from source inside their containers (`tsx watch`, bind-mounted source) via the base
  `docker-compose.override.yml` merge, no profile needed;
- `control-panel-dev`/`player-dev` additionally start (that's what the `dev-hmr` profile activates) — real Vite dev
  servers with HMR, reachable at `http://localhost:5173/manage/` and `http://localhost:5174/`;
- the one-shot `control-panel-build`/`player-build`/`webserver` path _also_ still runs alongside (harmless, just a
  few extra seconds of build time), so the static, production-like build stays available at
  `http://localhost/` / `http://localhost/manage/` (or your `WEBSERVER_HOST_PORT`) too — useful for checking what an actual deploy would
  look like without leaving dev mode.

It runs in the foreground (streaming every container's logs) — `Ctrl+C` stops everything, or run `pnpm run dev:down`
from another terminal. If you'd rather run detached without the frontend HMR containers,
`docker compose up -d --build` (no `--profile`) still works exactly the same way it always did.

> **Don't run `pnpm dev` (or `vite`/`tsx watch`) directly _inside_ `apps/api` or `apps/encoder`.** Their
> `DATABASE_URL`/`REDIS_URL`/`NATS_URL` use Docker-internal hostnames (`postgres`, `redis`, `nats`) that only resolve
> from inside the Compose network, and the Dockerized containers already occupy ports 3000/8080. Both apps do load
> `.env` automatically now (via `tsx`'s `--env-file-if-exists`) for one-off host-side scripts (e.g. `prisma studio`,
> ad hoc queries), but their actual dev servers are meant to run inside `docker compose up`/`pnpm run dev`, not
> standalone. `apps/control-panel`/`apps/player`, by contrast, are perfectly fine to run raw on the host if you
> prefer (`pnpm --filter @spectado/control-panel dev`) — their dev proxy targets `localhost:3000` by default, which
> _is_ reachable from the host since Docker publishes that port. The `dev-hmr` profile's own `control-panel-dev`/
> `player-dev` containers instead override `VITE_DEV_API_PROXY_TARGET` to `http://api:3000` (see the Troubleshooting
> entry on the dev proxy below) since `localhost` inside those containers means the container itself, not `api`.

The database schema is created automatically: the committed migrations under `packages/database/prisma/migrations/`
are applied by the `api-migrate` service (`prisma migrate deploy`) on every `docker compose up`, including on a fresh
clone — no manual step. Only run `prisma migrate dev --name <change>` (against the dev Postgres, whose port the override
publishes on `127.0.0.1:5432`) when you change `schema.prisma` and need to _create_ a new migration:

```bash
DATABASE_URL="postgresql://radio:change-me@localhost:5432/radio?schema=public" \
  pnpm --filter @spectado/database exec prisma migrate dev --name <change>
```

(Match the user/password/db to whatever you set in `.env`.)

Seed an admin user and baseline data:

```bash
docker compose exec api sh -c "pnpm --filter @spectado/database db:seed"
```

Uses `SEED_ADMIN_USERNAME`/`SEED_ADMIN_PASSWORD` from `.env` (defaults to `admin` / `change-me`).

Then open:

- Player: `http://localhost/`
- Control panel: `http://localhost/manage/` (log in with the seeded admin user)
- Live HLS stream directly: `http://localhost/master.m3u8`
- API health: `http://localhost/api/healthz`

If port 80 is already taken on your machine, see [Troubleshooting](#troubleshooting) — don't edit
`docker-compose.yml` for this, set `WEBSERVER_HOST_PORT` in `.env` instead.

For live-reloading frontend dev servers (Vite HMR) instead of the static build, opt into the `dev-hmr` profile:

```bash
docker compose --profile dev-hmr up -d control-panel-dev player-dev
```

## Deployment

Every push to `main` and every `vX.Y.Z` tag builds the whole stack from source and publishes it to GitHub Packages
(see [Image publishing](#image-publishing-github-packages)). A deployment therefore needs **one file** —
[`deploy/docker-compose.yml`](deploy/docker-compose.yml) — plus its environment variables: no source checkout, no
build, no bind-mounted config files (the Caddyfile, both SPAs, the NATS config and `garage.toml` are baked into the
images). That makes it usable as-is from `docker compose`, Portainer, Dockge, Komodo and similar tools.

Requirements: Docker with the Compose plugin (Compose ≥ 2.20), `linux/amd64` or `linux/arm64`, and for automatic HTTPS
a domain whose DNS points at the host with ports 80/443 reachable from the internet.

### Quick install (script)

```bash
curl -fsSL https://raw.githubusercontent.com/SPECTADO/pure-online-radio/main/deploy/install.sh | sh
```

[`deploy/install.sh`](deploy/install.sh) asks a few questions (install directory, domain or plain-HTTP address, ports,
admin login, image tag), **generates every secret**, and writes two files into the install directory:

- `docker-compose.yml` — the stack (a copy of `deploy/docker-compose.yml`)
- `.env` — your answers + the generated secrets (`chmod 600`). **Back it up**: the secrets are applied to the data
  volumes on first start and cannot simply be regenerated.

Then `cd <dir> && docker compose up -d` (or answer "y" to "Start the stack now?"). The first start runs the DB
migrations, creates the admin user and bootstraps the object storage on its own — there is no manual seed step. Open
`<your address>/manage/` and log in with the admin credentials the script printed.

Non-interactive use (all options: `sh install.sh --help`):

```bash
sh install.sh --yes --dir /opt/radio --domain radio.example.com --email you@example.com --start
sh install.sh --yes --dir /opt/radio --domain "" --public-url http://192.168.1.10:8080 --http-port 8080 --https-port 8443
```

| Situation                              | What to answer                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Public server, own domain              | `--domain radio.example.com` → Caddy gets and renews a Let's Encrypt certificate, HTTP redirects to HTTPS    |
| LAN / test machine                     | no domain; public URL = how users reach it, e.g. `http://192.168.1.10` (plain HTTP)                         |
| Behind your own TLS proxy (Traefik, …) | no domain; public URL = the external `https://…` origin; point the proxy at the HTTP port (WebSockets on)   |

### Portainer (and other "paste a compose file" tools)

Two equivalent ways — pick one:

1. **Compose + variables.** Stacks → Add stack → Web editor: paste `docker-compose.yml`. Under _Environment variables_
   use **Load variables from .env file** and pick the `.env` the script generated (or type the variables in by hand —
   the header of the compose file lists every required one with the command that generates it).
2. **One self-contained file.** Run the script with `--single-file`: every value is written _into_
   `docker-compose.yml`, so that one file is everything you paste — no variables to load. It now contains secrets, so
   treat it like a password file. (`.env` is still written next to it; it is only the record the script reuses on the
   next run.)

You can also skip the script entirely: download `deploy/docker-compose.yml`, set the required variables listed at its
top (note the fixed formats of the Garage S3 key) and deploy.

### Upgrading

```bash
cd <dir> && docker compose pull && docker compose up -d
```

`IMAGE_TAG` in `.env` selects what you run: `latest` (newest release, the default), a pinned release such as `0.1.0` or
`0.1`, or `edge` (newest `main` build). Database migrations are applied automatically on start. To also pick up a
changed compose file, re-run `install.sh` in the same directory first — it refreshes `docker-compose.yml` and **keeps**
every value already in `.env` (including any variables you added yourself). In Portainer: update the stack with
"Re-pull image and redeploy".

### Things to know

- **Volumes hold everything**: `pg_data` (database), `garage_meta`/`garage_data` (media library), `caddy_data`
  (certificates). Back those up; never `docker compose down -v`.
- **Secrets are fixed at first start.** Changing `POSTGRES_PASSWORD`, the S3 key or the Garage secrets afterwards does
  not update an initialized volume — see the "Rotated a password…" entry under [Troubleshooting](#troubleshooting).
  Postgres/Redis passwords are embedded in connection URLs, so keep them URL-safe (the generated hex ones are).
- **Admin password.** `SEED_ADMIN_PASSWORD` only applies when the admin user is first created. Lost it? Set
  `SEED_ADMIN_RESET_PASSWORD=true` (and the password you want) for one start, then remove it again.
- **Ports.** Only the `webserver` (Caddy) publishes ports: `WEBSERVER_HOST_PORT` (80) and `WEBSERVER_HTTPS_PORT` (443,
  always bound — change it if taken, even without a domain). Everything else stays on internal networks.
- **`PUBLIC_BASE_URL`** must be the origin users actually open: it drives the `ws(s)://` NATS URL handed to the control
  panel, and its scheme decides the auth cookies' `Secure` flag (`https://…` = Secure; override with
  `COOKIE_SECURE=true|false`).
- **External S3.** Garage can be swapped for any S3-compatible provider by setting `S3_ENDPOINT`, `S3_REGION` and the
  credentials — the API uses the AWS SDK v3 with `forcePathStyle`, not a Garage-specific client (then drop
  `garage`/`garage-init` from your copy of the compose file; `api` depends on `garage-init`).
- **Customising Caddy.** The Caddyfile is baked into the `webserver` image. For a one-off change, mount your own over
  `/etc/caddy/Caddyfile`; for a lasting one, change `apps/webserver/Caddyfile` and build your own images (fork +
  `IMAGE_REGISTRY`).

### Image publishing (GitHub Packages)

[`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml) builds six images for `linux/amd64` and
`linux/arm64` (each on its native runner, no emulation) and pushes them to
`ghcr.io/spectado/pure-online-radio/<name>`:

| Image         | Built from                              | Contents                                                              |
| ------------- | --------------------------------------- | --------------------------------------------------------------------- |
| `api`         | `apps/api/Dockerfile`                   | Express API; also runs the migrations + seed (`api-migrate` service)  |
| `encoder`     | `apps/encoder/Dockerfile`               | ffmpeg/GPAC HLS encoder                                               |
| `webserver`   | `apps/webserver/Dockerfile`             | Caddy + Caddyfile + the built player and control panel                |
| `nats`        | `infra/docker/nats/Dockerfile`          | NATS with the auth/websocket config template                          |
| `garage`      | `infra/docker/garage/Dockerfile.server` | upstream `dxflrs/garage` + this stack's `garage.toml`                 |
| `garage-init` | `infra/docker/garage/Dockerfile`        | one-shot storage bootstrap                                            |

| Trigger            | Tags                                   |
| ------------------ | -------------------------------------- |
| push to `main`     | `edge`, `sha-<short sha>`              |
| tag `vX.Y.Z`       | `X.Y.Z`, `X.Y`, `latest`               |
| pull request       | build only, nothing pushed             |

Cutting a release: `git tag v0.1.0 && git push origin v0.1.0`. **`latest` does not exist until the first `v*` tag is
pushed** — until then deploy with `IMAGE_TAG=edge`. After the very first workflow run, check each package's visibility
on GitHub (organization → Packages → package → Package settings → Change visibility → Public); a package that stays
private cannot be pulled anonymously. Forks publish under their own `ghcr.io/<owner>/<repo>/…` — point a deployment at
them with `IMAGE_REGISTRY`.

### Building from source instead

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

For running a checkout without the published images. `docker-compose.prod.yml` is never auto-merged — it adds
`restart: unless-stopped` policies and `NODE_ENV=production` on top of the development base file. This path keeps the
development layout: it needs the full `.env` from `.env.example` (rotate every `change-me`, generate the Garage keys),
bind-mounts `apps/webserver/Caddyfile` and `infra/docker/garage/garage.toml`, and needs the seed step from
[Getting started](#getting-started-local-development) run once by hand. The notes under "Things to know" apply here too.

### Object storage (Garage)

Media (songs, jingles, ads, voice tracks, cover art, station logo) lives in an S3 bucket served by a single-node
[Garage](https://garagehq.deuxfleurs.fr/) (`dxflrs/garage`, pinned to `v2.6.0`), which replaced MinIO because the
`minio/minio` and `minio/mc` images are no longer pullable from Docker Hub.

- `garage` — the daemon (S3 API `:3900`, admin API `:3903`, RPC `:3901`, all on the internal `data` network only).
  Config is `infra/docker/garage/garage.toml` (bind-mounted; `docker compose restart garage` after edits); secrets come
  from `.env`. Data lives in the named volumes `garage_meta` and `garage_data` — **never `docker compose down -v`** unless
  you mean to delete the library.
- `garage-init` — idempotent one-shot run on every `up` (the `api` waits for it): applies the single-node layout, imports the
  S3 key from `.env`, creates `S3_BUCKET`, grants the key. Re-running it is harmless.
- The browser never talks to Garage, and neither does Caddy: cover art/audio previews are streamed through
  authenticated api routes, and the encoder only receives presigned GET URLs that name the internal `S3_ENDPOINT`
  (`http://garage:3900`, region `garage`, path-style), fetched inside the Docker network.
- Dev override publishes the S3 API on `127.0.0.1:9000` and the admin API on `127.0.0.1:3903` for host-side tools (there is no web console).
  Inspect with the CLI: `docker compose exec garage /garage status` / `bucket list` / `key list`.

**Migrating from MinIO.** Existing MinIO volume data (`minio_data`) is **not** migrated — the new `garage_*` volumes start empty
and the stack no longer references `minio_data`. Either re-upload the library through the control panel, or copy the objects
with any S3 client while both servers run (start the old one from a `minio/minio` image you still have, or from a backup, on
another port), e.g. with rclone:

```bash
rclone sync minio:spectado-media garage:spectado-media    # remotes: minio (provider Minio), garage (provider Other, region garage, force_path_style)
```

The DB stores object keys only (`songs/<id>/original-<token>.mp3`, …), so a key-preserving copy needs no DB changes. Once
satisfied, remove the old volume with `docker volume rm <project>_minio_data`.

## Configuration reference

Most environment variables are documented in `.env.example`. Compose only forwards the variables it lists per service, so optional
service-level knobs read by the code but not wired through compose (e.g. the encoder's `LOG_LEVEL`/`LIVE_MIC_WS_PORT`) have no
effect from `.env` unless you add them to the service's `environment:` in `docker-compose.yml`. Notable ones:

| Variable                                                                      | Used by                        | Notes                                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`, `REDIS_URL`                                                   | api, api-migrate               | Standard connection strings. They embed the Postgres/Redis passwords literally — keep them in sync when rotating `POSTGRES_PASSWORD`/`REDIS_PASSWORD`, and percent-encode URL-special characters (`@ : / ? #`) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`                | api, garage-init (bucket)      | Garage by default (`http://garage:3900`, region `garage`, path-style). Any S3-compatible endpoint works for the api |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`                                    | api, garage-init               | The S3 key. **Garage requires a fixed format**: key id = `GK` + 24 lowercase hex chars (`echo "GK$(openssl rand -hex 12)"`), secret = 64 lowercase hex chars (`openssl rand -hex 32`). `garage-init` imports exactly this pair into Garage (these replace the old `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`) |
| `GARAGE_RPC_SECRET`, `GARAGE_ADMIN_TOKEN`                                     | garage, garage-init            | Garage's cluster RPC secret and admin-API bearer token (each `openssl rand -hex 32`); injected as env vars, never written into `garage.toml` |
| `MUSICBRAINZ_USER_AGENT`                                                      | api                            | Sent on every song metadata search request; MusicBrainz asks for a descriptive value (ideally with a contact URL) instead of an API key                                                    |
| `API_NATS_PASSWORD` / `ENCODER_NATS_PASSWORD` / `CONTROL_PANEL_NATS_PASSWORD` | nats, api, encoder             | Per-role NATS credentials; permissions enforced server-side in `infra/docker/nats/nats-server.conf.template`                                                                               |
| `ENCODER_CALLBACK_TOKEN`                                                      | api, encoder                   | Shared secret guarding `GET /internal/playback/next`                                                                                                                                       |
| `JWT_SECRET`                                                                  | api                            | Signs the httpOnly access/refresh cookies issued on login                                                                                                                                  |
| `PUBLIC_BASE_URL`                                                             | api                            | Public origin; drives the NATS-ws URL handed to the control panel and (by its scheme) the auth cookies' `Secure` flag. The SPAs' `env-config.js` is same-origin (`/api`) and no longer uses it |
| `COOKIE_SECURE`                                                               | api                            | Optional `true`/`false` override for the auth cookies' `Secure` flag (default: follows `PUBLIC_BASE_URL`'s scheme)                                                                          |
| `WEBSERVER_HOST_PORT`                                                         | webserver                      | Host port Caddy binds to for HTTP (default `80`) — change if that port is already taken locally                                                                                             |
| `WEBSERVER_HTTPS_PORT`                                                        | webserver                      | Host port Caddy binds to for HTTPS (default `443`) — only serves anything when `SITE_ADDRESS` is set, but is **always bound**, so it must be free (or changed, e.g. `8443`) locally too |
| `SITE_ADDRESS`                                                                | webserver                      | Unset = plain HTTP on any hostname (local/LAN). A real public domain = automatic Let's Encrypt HTTPS for that domain. See Deployment                                                        |
| `ACME_EMAIL`                                                                  | webserver                      | Optional Let's Encrypt contact email (expiry/renewal-problem notices); only relevant alongside `SITE_ADDRESS`                                                                               |

## NATS subject contract

Defined once in `packages/shared-types/src/nats/subjects.ts` and enforced at the NATS auth layer
(`infra/docker/nats/nats-server.conf.template`) so each role can only do what it's supposed to:

| Namespace                | Publisher | Subscribers                    | Purpose                                                                                                   |
| ------------------------ | --------- | ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `radio.encoder.cmd.*`    | api       | encoder                        | Commands: advance/skip, set mode, play/stop jingle, start/stop live mic + set music-duck volume, start/stop/cancel external relay |
| `radio.encoder.status.*` | encoder   | api, control-panel (read-only) | Telemetry: now-playing, queue-advanced, jingle/relay start-stop, `live.state` (live-mic session + music volume, also embedded in the heartbeat), errors, heartbeat, command acks |
| `radio.control.*`        | api       | control-panel (read-only)      | API-originated broadcasts not sourced from the encoder: mode confirmation, queue-updated signal, alerts   |

The control panel's browser NATS credential is **subscribe-only** across the board — every command flows
browser → authenticated HTTP → API → NATS, never browser → NATS directly, so every command is authorized and
audit-logged (`CommandAuditLog` in Postgres) server-side.

## Implementation status

The project started as an infrastructure-first scaffold; every feature below has since been implemented. Current breakdown:

**Real and verified:**

- Full Docker Compose stack (all 7 long-running services (postgres, redis, garage, nats, api, encoder, webserver) + 4 one-shot containers (garage-init, api-migrate, control-panel-build, player-build)) builds and boots cleanly from scratch, including the database migration.
- Login (JWT httpOnly cookies), `/auth/me`, NATS-ws credential broker.
- NATS command publishing from the queue skip/start/mode-set endpoints, with audit logging.
- The encoder's full audio pipeline: PCM FIFO → real multi-bitrate ffmpeg HLS encode, continuously producing a
  playable stream — the manual queue's songs/jingles/ads and the standalone jingle overlay are genuinely decoded
  (ffmpeg spawned per item, `-re` real-time-paced, ring-buffered) and mixed onto the bus, not simulated; the encoder
  falls back to real silence (not a filler tone) once the queue is empty.
- **Manual playback queue**: `GET/POST /queue`, `POST/DELETE /queue/items/:id` back a real FIFO (backed by
  `ScheduledItem` with `scheduledFor: null`) that the encoder drains one item after another
  (`apps/encoder/src/controllers/queueController.ts`); `POST /queue/jingle/play|stop` mount/unmount a standalone
  jingle overlay that ducks the primary bus in real time (`core/mixer.ts`'s envelope-driven ducking, one
  `GainEnvelope` drives both the jingle's own fade and the primary bus's duck amount) — independent of what's
  currently in the queue. The control panel's Queue page (search + add + remove) and Dashboard (now-playing +
  up-next + jingle search/play/stop, each with a live mm:ss countdown and progress bar, poll + NATS-pushed) are both
  wired to this for real.
- **Song-to-song crossfading** — each song carries optional `mixInPointMs`/`mixInDurationMs`/`mixOutPointMs`/
  `mixOutDurationMs` (nullable; falls back to `StationSettings.defaultMixInDurationMs`/`defaultMixOutDurationMs`,
  both 5s by default — resolved in one place, `packages/shared-types/src/lib/mixPoints.ts`, shared by the API's
  directive-building and the control panel's editor preview so the two never drift). `QueueController.beginCrossfade`
  (`apps/encoder/src/controllers/queueController.ts`) is the single entry point for every advance — a track's natural
  end, an explicit skip, or the proactive timer fired at a song's own resolved mix-out point — and for two
  consecutive SONG items (jingles/ads/relay are untouched, still a hard cut) it fetches the next track *before* the
  current one ends and blends the two via a real `TransitionSource` (equal-power fade curves,
  `apps/encoder/src/core/crossfadeEnvelope.ts`) instead of the silence gap a hard cut used to leave. Manual skip goes
  through the same path (just triggered immediately instead of at the scheduled point), and a skip that interrupts an
  already-fading transition nests it into the next crossfade rather than hard-cutting or leaking the outgoing ffmpeg
  process. Editable per song from the Songs Library page (`SongEditModal` → `WaveformEditor`: a client-side-decoded,
  Web Audio API canvas waveform with draggable mix-in/mix-out region handles and an audio preview scrubber); the two
  station-wide defaults live on Settings → Queue Rules.
- NATS command/status plumbing, heartbeat (now reporting the mixer's real primary-slot kind/jingle-active/underrun
  state instead of hardcoded placeholders), and the encoder's on-demand `GET /internal/playback/next` fetch (driven
  by the queue controller's advance loop, not a fixed-interval poll — that endpoint has a real dequeue side effect).
- Public now-playing endpoint (Redis-cached) and the player's HLS playback + polling.
- **Songs/jingles/ads library** — full upload/edit/delete for all three media kinds, each in its own Garage
  key prefix (`songs/{id}/`, `jingles/{id}/`, `ads/{id}/`). ID3 tag extraction (`music-metadata`) auto-fills
  title/artist/album/duration on upload, editable afterward; embedded ID3 cover art is auto-extracted, or a
  cover image can be uploaded/replaced separately. Categories are user-defined and many-to-many (a song/jingle
  can belong to several); every song and jingle is always additionally attached to the fixed "ALL" category,
  and ads are _only_ ever attached to "ALL" (no user choice — see `ads.routes.ts`). Ads additionally carry a
  mandatory `activeFrom`/`activeUntil` window in the schema, enforced by request validation and by the clock-wheel
  fill engine (below), which excludes an ad from an AD-kind step's candidates outside its active window. Song
  metadata can also be
  looked up externally via MusicBrainz + the Cover Art Archive (free, no API key) and applied with one click —
  see `apps/api/src/modules/library/metadataProviders/musicBrainzProvider.ts` for why that provider was picked
  and what's deliberately not built (audio-fingerprint auto-identification via AcoustID/Chromaprint).
- **Dashboard scratch pad** — a 2×5 grid of manager-assignable jingle shortcut buttons on the Dashboard (right
  panel), each triggering the same real jingle-overlay play as the quick search. Assignments are configured on the
  new Settings → Scratch Pad page and persist to a `ScratchPad` singleton row (`GET/PUT /settings/scratch-pad`,
  same findFirst-or-create pattern as `StationSettings`). The big OFF/AUTO/MANUAL pill is a real button (click to
  toggle `POST /queue/mode`, disabled while OFF/silence); the ON AIR/off air pill is now a real, fully-wired live
  mic broadcast -- see the **Live Mic** entry below.
- **12h/24h clock format** — a station-wide display preference (`StationSettings.timeFormat`, Settings → Station
  Settings → Display), read via `useTimeFormat()` and applied everywhere a clock time is rendered (Dashboard,
  Queue, Schedule, Ads, External Streams, Separation Rules).
- **Schedule** (`ScheduleRule`/`ScheduleRuleItem`) — manager-defined blocks of one or more songs/jingles/ads,
  triggered by a specific date/time, a weekly day+time, a recurring interval (optionally within a daily window), or
  every N songs played, each with an `ASAP` (finish the current item first) or `AT_TIME` (interrupt immediately)
  insertion mode. A scheduler tick (`apps/api/src/scheduler/`, every 15s, plus an event-driven hook for the
  play-count trigger) evaluates due rules, materializes `ScheduledItem` rows (which `GET /internal/playback/next`
  now prefers over the manual queue), and — for `AT_TIME` — publishes a real `advance` command to interrupt
  playback immediately. Full CRUD + an ordered drag-to-reorder item picker on the Schedule page.
- **External Streams** (`ExternalStream`) — the same trigger/insertion model as Schedule, plus an independent end
  behavior: stop naturally (on-demand EOF, reported by the encoder's `relay.ended` status) or force-stop at an
  absolute time or after a duration. The same scheduler tick publishes real, audited `relay.start`/`relay.stop` NATS
  commands at the right moment (verified end-to-end: `relayStart`'s `endAt` is computed correctly for
  `AFTER_DURATION`, and the forced `relayStop` fires exactly on schedule). The encoder now really decodes the relay
  URL: `RelayController` (`apps/encoder/src/controllers/relayController.ts`) mounts `RelaySource`
  (`sources/relaySource.ts`) as the mixer's primary source, suspending `QueueController`'s own advance bookkeeping
  for the duration and resuming it once the relay ends/stops/fails. `RelaySource` wraps its ffmpeg decode in a
  `ProcessSupervisor` (the same crash/backoff wrapper `masterEncoder.ts` uses) so a live upstream that drops
  mid-play reconnects automatically, distinguishes a clean on-demand EOF (exit code 0, stops the supervisor, fires
  `relay.ended`) from a crash/drop (any other exit code, left to the supervisor's own backoff), and — per
  `RelayStartCommand.onFailure` (always `fallbackToQueue` today) — falls back to the queue and reports a real
  `ExternalStreamStatus.FAILED` if the relay never produces any audio within a 10s connect timeout, rather than
  leaving dead air indefinitely.
- **Clock Wheels** (`ClockWheel`/`ClockWheelSlot`/`ClockWheelStep`) — the lowest-priority queue-fill tier: one
  required **Default** wheel (seeded, never deletable, no day/time window of its own) plus any number of
  manager-defined wheels, each with one or more weekday+time-range slots (midnight-wraparound slots handled, e.g. a
  22:00–06:00 night show) and an ordered rotation of pick-rule steps (song/jingle/ad, an optional category-or-all
  and tag filter, and a selection strategy — `RANDOM`, `LEAST_RECENTLY_PLAYED`, or `WEIGHTED_RECENCY`, written as a
  dispatch table so more strategies can be added later). Full CRUD (`apps/api/src/modules/clockWheels/`) rejects
  overlapping slots between active, non-default wheels so at most one ever matches a given moment. Every 15s
  scheduler tick (`apps/api/src/scheduler/clockWheelEngine.ts`) keeps the queue filled
  `queuePlanningHorizonMinutes` ahead (Settings → Station Settings, default 4h): it picks the wheel active at each
  estimated future moment, cycles that wheel's steps via a persisted `rotationCursor`, and selects concrete media
  respecting the **Separation Rules** (Settings → Separation Rules: artist/album/song minimums, checked against
  both real playback history and whatever the engine has already planned later in the same fill pass — not just
  past plays — progressively relaxed if nothing survives, so a slot is never left unfilled just because rotation
  variety can't be perfectly honored). `internal/playback/next`'s claim now has 3 tiers — due Schedule items, then
  the manual queue, then clock-wheel fill — the clock-wheel tier claimed strictly FIFO rather than gated on its
  estimated time, so real playback drift (skips, interruptions) can never open a silence gap. `PlaybackHistoryEntry`
  is now actually written (at claim time, for every source) — the durable log the separation rules and
  `LEAST_RECENTLY_PLAYED`/`WEIGHTED_RECENCY` strategies read from. The Clock Wheels page shows a visual weekly
  grid of which wheel is active when (default wheel as the base fill color, specific wheels as colored blocks);
  the Queue/Dashboard "Up Next" views tag clock-wheel-filled rows "Rotation" to distinguish them from manual/
  scheduled items.
- **Live Mic (v2, raw PCM transport — see [ADR-0002](docs/adr/0002-live-mic-v2-pcm-transport.md))** — a browser
  mic broadcast straight into the encoder's mixer, no codec and no ffmpeg in the mic path. Wire contract (constants,
  Zod schemas, frame helpers) lives in `packages/shared-types/src/live-mic/protocol.ts` and is imported by both ends.
  - *Browser* (`apps/control-panel/src/lib/liveMicBroadcast.ts`, `micCaptureWorklet.js`): `getUserMedia` with echo
    cancellation / noise suppression / auto gain control **off** (see Troubleshooting) → optional voice processing
    (80 Hz highpass + gentle compressor, toggle persisted, crossfaded so toggling on air never clicks) → mic-volume
    `GainNode` (0–400 %, i.e. up to +12 dB) → AudioWorklet `mic-capture`, which runs a peak limiter (−1 dBFS ceiling,
    instant attack, ~200 ms release, bit-exact below the ceiling — so a hot input or 400 % gain is turned down instead
    of hard-clipped) and cuts the AudioContext's own (never forced) sample rate into 20 ms mono Int16 frames. Each
    frame is **one binary websocket message**: a 4-byte little-endian `seq` + s16le samples (~768 kbit/s at 48 kHz).
    Frames captured while (re)connecting are queued (up to 1 s, oldest dropped) and sent right after the next `ready`,
    so a short network blip loses no audio. If the socket's send buffer holds more than ~1 s of audio, frames are
    dropped (`seq` still advances); the UI shows "weak connection" for that and whenever the encoder reports a new
    underrun (Chrome's `bufferedAmount` stays ~0 even while TCP is stalled, so underruns are the reliable signal).
  - *Handshake*: `ws(s)://<page host>/live-mic/<sessionId>` (no credentials in the URL; Caddy and the Vite dev proxy
    strip `/live-mic` and forward to `encoder:8080`). The first message must be `{type:"hello", v:2, token,
    sampleRate}` within 5 s; the encoder answers `ready` (only then is the panel "live"), sends `stats` every 500 ms
    (`state`, `bufferMs`, `targetMs`, `levelDb`, `underruns`) and `ending {reason}` before it closes a session. The
    client ends gracefully with `bye` after its last frame. Close codes: **4001** unauthorized / no hello, **4008**
    session ended or expired, **4009** replaced by a newer socket for the same session (the newer one wins) — all
    three terminal (a path naming a session the encoder does not know gets 4001 at once, before taking one of the
    32 connection slots, so anonymous connections cannot fill them); anything else (network drop, 1013 when the
    encoder's 32-socket cap is hit, 1006) makes the
    browser keep capturing and reconnect with the same session id + token (first retry immediate, then 250 ms → 2 s
    backoff) for up to 20 s.
  - *Encoder* (`apps/encoder/src/ws/liveMicServer.ts`, `controllers/liveMicController.ts`, `sources/micSource.ts`,
    `sources/mic/`): Int16 → float ring → 4-point Hermite resampler to 48 kHz → stereo at unity, behind an
    **adaptive jitter buffer** — playback starts at 250 ms depth; target = clamp(2.5 × measured arrival jitter,
    200 ms, 2 s), +100 ms per underrun, −20 ms per 10 s clean. The jitter estimate is the arrival-offset spread over
    10 s with the two worst 1 s buckets ignored, so a one-off stall costs one +100 ms underrun step instead of
    reading as 400 ms of "jitter" (which used to lift the target to 1 s for minutes); recurring jitter still counts. An underrun fades the last frame out and resumes
    (faded in) at max(100 ms, target/2) — never a full silent re-buffer. Clock drift is absorbed by nudging the
    resampling ratio (±1 %, slew-limited); a backlog over target + 500 ms sheds near-silent frames (< −50 dBFS,
    crossfaded) and speeds up to +3 %; only above target + 4 s is it hard-trimmed (crossfaded, logged). Every edge
    of mic audio is faded; stopping drains the buffer (ratio frozen, no pitch step) before unmounting. A new
    session started while the previous one is still draining waits for that tail to finish (it plays right after it,
    one-frame crossfade) unless the tail is over 1 s, which is faded out within one frame instead — so a quick
    stop → start never cuts the previous session's last words. Liveness: ws ping every 5 s and a 5 s no-audio
    watchdog; a dropped socket puts the session into `reconnecting`, and it ends ("reconnect timeout") unless audio
    flows again within 20 s of that drop — a reconnect's hello alone does not reset the deadline, so a client that
    reconnects but never sends audio (e.g. a suspended AudioContext) cannot hold the slot until the 6 h expiry.
    Messages over 64 KiB close with 1009;
    audio messages longer than two frames are ignored. Each session logs a summary line (`framesIn`,
    `missingFrames`, `underruns`, `shedFrames`, `hardTrims`, `maxDepthMs`, `finalTargetMs`, `peakDb`, …).
  - *Mixing* (`core/mixer.ts`, `core/duck.ts`, `core/limiter.ts`): music ducks to the **music volume** only while
    the mic is actually *delivering* audio (not at authorization/connect) — dB-linear ramps, 300 ms attack, 1 s
    release, holding through gaps up to 2 s; combined with a jingle duck as `min()`, not the product. A music-volume
    change while ducked ramps over the whole distance in the same attack/release time (0 % → 60 % used to crawl up
    at 4.4 dB/s and took ~13 s). The bus is a
    linear sum into one always-on, stereo-linked look-ahead peak limiter (ceiling 0.98, 5 ms look-ahead → ~5 ms
    added latency, 150 ms release, bit-transparent below the ceiling) — the old `Math.tanh` soft clip is gone, here
    and in the song crossfade. A throwing mic source is unmounted; any other tick error writes silence but never
    stops the audio clock.
  - *Session control* (encoder is the source of truth): states `connecting` (authorized, no socket yet, not ducked,
    ends after 30 s) → `live` ⇄ `reconnecting` → `ending` (draining). Every change is published on
    `radio.encoder.status.live.state` and embedded in each heartbeat (`live`). The session expires after 6 h (encoder
    timer). The token is kept by the encoder only as a SHA-256 digest, never logged, and redacted from the api's
    `CommandAuditLog`. A second `live.start` is refused (command ack `ok:false`) unless `takeOver` is set, which ends
    the current presenter with `ending "taken over"`.
  - *API* (`apps/api/src/modules/liveMic/`): mirrors the encoder's snapshot (adopted from the next heartbeat after an
    api restart; reads as "no session" once the encoder has been silent for 15 s). `GET /live-mic/state` →
    `{session|null, musicVolume}`; `POST /live-mic/session {takeOver?}` → **201** `{sessionId, wsPath, token,
    expiresAt, musicVolume}` once the encoder reports the session (≤ 3 s, else **503** + a stop command), **409**
    `{error, active:{sessionId,userName,startedAt}}` when someone else is on air — also when only the encoder knew
    (it re-publishes `live.state` right before refusing with "a live mic session is already active", so the api
    answers 409 with that session even with an empty mirror) — and an immediate 503 when the encoder refuses for
    another reason; `POST /live-mic/stop` stops whatever is on air (404 if nothing); `POST /live-mic/session/:id/stop`
    (409 if `:id` isn't the active session); `POST /live-mic/music-volume {volume}` persists
    `StationSettings.liveMusicVolume` (default 0.3) and publishes it — and the api re-sends the saved value whenever
    the encoder reports a different one (e.g. its 0.3 default after a restart).
  - *Control panel* (`lib/liveMicStore.ts`, `components/LiveMicControls.tsx`, `NavSidebar.tsx`): the broadcast lives
    in a module-level zustand store, so route changes never end or orphan it. Go-live opens the mic first, then
    creates the session, then does the hello/ready handshake. Every tab shows "ON AIR by <user> since <time>" (from
    `/live-mic/state` + `live.state` + heartbeat) with **Stop broadcast** / **Take over** for non-broadcasting tabs, a
    global on-air strip in the sidebar, a `beforeunload` confirm while live and `bye` on `pagehide`. Input level
    meter with clip indicator, **Test microphone** (meter only, no session), device picker that never prompts on page
    load (`enumerateDevices` + `devicechange`, falls back to the default input when the saved one vanished, locked
    on air), and the encoder-reported buffer/underrun stats. Mic capture needs a secure context (HTTPS or
    `localhost`); the panel checks this before creating a session.
  - *Tests*: vitest suites cover the jitter buffer and arrival-jitter estimator (30 min at ±500 ppm drift with
    jitter, bursts, one-off and recurring stalls, fades), resampler, limiter, duck, mixer, controller, the websocket
    server (real `ws` client on an ephemeral port), the command router, the api mirror/routes, and the panel's link,
    store and worklet.
  - *Measured end-to-end* (2026-12-05, headless Chrome with a fake-mic WAV against the running dev stack, output
    recorded from the HLS `high` variant; numbers are for this setup, not a real mic or a remote network). Clean link,
    190 s over real music: click → first mic audio in the mixer ~0.34 s (v1: 1.33 s); music ducks 16–66 ms after the
    first mic sample (v1: 1.3 s *before* any voice) to within 0.03 dB of the slider; mic → mixer latency median ~220
    ms (184–270), drift 10 ms over 190 s; 0 underruns / missing / shed frames; mic level in = out (−0.02 dB). Stop: 0
    ms of the last words lost (v1: up to 300 ms), no click (> 9 kHz transient ≤ −75 dBFS), music back ~1.3 s after the
    click (v1: 1.9 s). Quick stop → start: both sessions' frames played in full. A 21.5-min soak: 64 476 frames, 0
    missing / underruns / shed / trims, buffer 115–260 ms (median 166) with no creep while the resampler absorbed a
    ~540 ppm clock offset between Chrome and the encoder. Page-side socket drop: reconnected in ~15 ms with no audio
    lost and no underrun; a webserver restart (socket back after 0.76 s): one underrun (~0.5–0.7 s of mic silence,
    estimated, not measured sample-exact), no audio lost (0 missing frames), latency +~0.5 s afterwards draining at
    ~10 ms/s; webserver down 26 s: the session ends cleanly after the 20 s grace and the UI reads off air with an
    error (no stale ON AIR). Uplink stalls through a TCP proxy: a 500 ms stall → one underrun, target 250 → 330 ms; a
    3 s stall → ~2.1 s of mic silence (nothing arrived), no hard trim, backlog shed; 250 ms random jitter → target
    ~630 ms, no underruns. Encoder restart: the panel reads off air ~0.6 s after the encoder is back and the first
    retry goes on air in ~70 ms (v1: 5.8 s of 409s). Mic 400 % on a hot input: sent peak −1 dBFS, 0 % clipped samples
    (25 % before the worklet limiter). Not measured: a real hardware mic, Safari/Firefox, HTTPS/remote networks.
- **Voice Track** (`VoiceTrack`, Library → Voice Track) — record a mic clip in the browser, edit it against a
  visible waveform (`components/VoiceTrackEditor.tsx`, the same client-side-decoded Web Audio API canvas approach
  as the Songs library's `WaveformEditor.tsx`, but destructive: drag-select a range to trim to it or ripple-delete
  it, with an in-memory undo stack), title it, and upload the edited result (a small hand-rolled PCM16 WAV encoder,
  `lib/wavEncoder.ts` — no new npm dependency) via `POST /library/voice-tracks`. Modeled as its own `VoiceTrack`
  table and a new `MediaKind.VOICE_TRACK` value (not folded into `Jingle`) — `ScheduledItem`/`ScheduleRuleItem`/
  `PlaybackHistoryEntry` each carry a nullable `voiceTrackId` alongside their existing `songId`/`jingleId`/`adId`
  columns, and every `song ?? jingle ?? ad` media-resolution fallback across the scheduler, `GET
  /internal/playback/next`, and the Schedule routes now also falls back to `voiceTrack`. Scheduling a recording for
  playback **reuses the existing Schedule feature outright**: `ScheduleRuleModal` gained three optional prefill
  props (`initialName`/`initialItems`/`initialTrigger`, backward-compatible — `SchedulePage`'s own calls are
  unaffected) so the Voice Track page's "Schedule" button opens the exact same modal used elsewhere, pre-seeded
  with a `ONE_TIME` trigger and the recording already added as an item; picking a datetime and saving creates a
  real `ScheduleRule` the existing 15s scheduler tick fires like any other. Verified end-to-end against the running
  dev stack: upload → schedule → scheduler fire → encoder claim/decode/playback → advance back to the queue.
  Voice tracks are also queueable like any other media: the Queue page's `QuickAddSection` search and the Voice
  Track page's own row action both call the same `useAddToQueue`/`POST /queue/items` path songs and jingles already
  use (`MediaKind.VOICE_TRACK` was already wired end-to-end server-side -- `findActiveMedia`, `toQueueEntryDTO` --
  just missing from these two manager-facing entry points). A "Upload voice track" modal
  (`VoiceTrackUploadModal.tsx`) posts an existing file straight to the same multipart `POST /library/voice-tracks`
  the recorder already used, for managers who have a pre-recorded file rather than a live mic take. Each row also
  gets a "Download" link (`GET /library/voice-tracks/:id/audio?download=1`) that sets `Content-Disposition:
  attachment` with the track's title as filename -- a new optional param on the shared `streamAudioResponse` helper
  every library media type's `/:id/audio` route already uses for preview, so the same mechanism is available to
  songs/jingles/ads if they want a download link later.
- **Stream Settings** (`StreamSettings`, Settings → Stream Settings) — codec (AAC/MP3), low/high variant bitrate,
  HLS segment length + segment count (the live-edge/time-shift/DVR window is `segmentSeconds × segmentCount`), and a
  **real** Low Latency HLS toggle. The encoder fetches this singleton row once at boot (`GET
  /internal/stream-settings`, retried a few times, falling back to the pipeline's original hardcoded values if the
  API never answers) and picks its pipeline from it — there is no live-reload path, so a saved change only takes
  effect the next time the encoder process restarts (the settings page says so). Orphaned segments that could
  previously accumulate forever across encoder crash-restarts (a muxer's own segment-deletion logic only prunes
  segments *its own* process created — a fresh process after a crash never knew about the previous one's files) are
  fixed by wiping and recreating the output directories on every (re)spawn of either pipeline below, not just the
  initial boot.

  **Two genuinely different pipelines, selected by `lowLatencyEnabled`** (`apps/encoder/src/index.ts` constructs
  one or the other, never both):
  - **Standard** (`lowLatencyEnabled: false`) — `apps/encoder/src/process/masterEncoder.ts`, unchanged from before
    this feature: a single ffmpeg process does encode *and* HLS muxing (`-f hls`, mpegts segments) in one step.
  - **Low Latency HLS** (`lowLatencyEnabled: true`) — `apps/encoder/src/process/llHlsEncoder.ts`, a real,
    spec-compliant LL-HLS pipeline (`EXT-X-PART`/`EXT-X-PRELOAD-HINT`, byte-range parts), *not* the old
    reduced-segment-length approximation this feature originally shipped with. ffmpeg's own HLS muxer has zero
    partial-segment capability (verified directly against `ffmpeg -h muxer=hls`, not assumed) and no ffmpeg version
    or build flag adds it — that finding is what justified reaching for a second tool rather than a
    ./configure/recompile. Of the real alternatives investigated, Shaka Packager only implements low-latency
    **DASH**, not HLS; **GPAC** (the `gpac` CLI) is the one that genuinely implements the modern spec. The pipeline
    is one ffmpeg process (encode-only, no muxing — asplits into the two bitrate variants same as the standard
    pipeline, writes ADTS AAC into two named FIFOs) feeding a single `gpac` process (one dasher invocation, two
    `-i` inputs each tagged with its own `#Bandwidth`/`#HLSPL`, `llhls=br` for byte-range parts) that produces the
    master playlist and both variant playlists/segments together. The two processes are supervised as one atomic
    group (`LowLatencyEncoder`, generalizing `ProcessSupervisor`'s crash/backoff shape to a pair that depends on
    each other) since either one dying alone just stalls the other rather than recovering cleanly. Requires the AAC
    codec (enforced by `UpdateStreamSettingsRequestSchema`'s validation) — MP3-in-fMP4 isn't part of Apple's HLS
    authoring spec. `gpac` has no Debian/Ubuntu package at all, so `apps/encoder/Dockerfile` builds it from source
    (`--static-bin`, ~40s, fully static binary per `ldd` — nothing extra needed at runtime) in its own stage rather
    than installing a build toolchain into the final image.

  All of the above (multi-input single-`gpac`-process dashing, a from-source build against this project's exact
  Debian bookworm-slim base, and a plain static file server correctly serving byte-range `Range` requests against a
  segment file `gpac` is still actively appending to) was verified empirically in a standalone spike before writing
  any of the real integration — including the two non-obvious gotchas it surfaced: GPAC's own doc example chains
  `reframer:rt=on` onto an already real-time-paced source, which double-regulates timing and silently balloons
  latency (measured ~18s) — don't do that when ffmpeg is already pacing the feed; and a FIFO bind-mounted from the
  **host** into a container doesn't reliably cross the Docker Desktop macOS boundary (silent no-op, not an error) —
  only same-container FIFOs (what `LowLatencyEncoder` actually uses) are safe here. Not implemented: blocking
  playlist reload (`_HLS_msn`/`_HLS_part`) — Caddy's `SERVER-CONTROL` never advertises `CAN-BLOCK-RELOAD`, so clients
  correctly fall back to polling, which is spec-legal but not maximally optimal. A real browser/hls.js playback test
  (headless Chrome via the Chrome DevTools Protocol) *was* later run against the live stack and did catch a genuine
  bug: gpac can publish a playlist's `EXT-X-PRELOAD-HINT`/`EXT-X-PART` byte offset a moment before that offset is
  actually flushed to the `.m4s` file, and hls.js's default retry policy treats a resulting `416` as permanent
  (never retries any 4xx), silently stalling playback with no fatal error for the player's own reconnect logic to
  catch. Fixed at the webserver layer — see `apps/webserver/Caddyfile`'s `.m4s` handling and the loopback-server
  comment above it for why that specific fix needs an internal `reverse_proxy` hop rather than a direct
  `handle_errors` block.

  A second, more serious variant of the same underlying issue surfaced later against **Safari's native HLS player**
  specifically (it doesn't use hls.js at all — its own AVFoundation-based engine, with entirely different and far
  less transparent retry behavior): reported as "plays ~1s then stuck, fixed by stop/restart," and confirmed via
  Caddy access logs during a live repro that Safari intersperses normal Range-based part fetches with **plain
  (non-Range) GETs** against `.m4s` segment files — including, sometimes, the segment gpac is still actively
  writing. Reproduced directly: a plain GET against the in-progress segment returned `200 OK` with a genuine
  `Content-Length: 17022`, and the *same URL* moments later, once gpac finished it, was `170172` bytes — a ~10x
  truncation with no error, no signal to retry, nothing distinguishing it from a real, short, complete segment.
  `apps/encoder/src/process/llHlsEncoder.ts` now passes GPAC's dasher `seg_sync=yes` explicitly (its `auto` default
  claims to already wait for HLS, but empirically did not close this window) as a source-side mitigation, but the
  authoritative fix is at the webserver: `apps/webserver/Caddyfile` now rejects any `.m4s` request **without** a
  `Range` header with a retryable `503`, unconditionally — including against already-complete segments, which costs
  nothing since every LL-HLS-aware client (hls.js included, verified directly) already always uses Range requests
  for `.m4s` on its own.

- **Robustness / safety pass (review fixes)** — behavior worth knowing about, by area:
  - *Library deletes.* `DELETE` (and songs' `batch-delete`) on a song/jingle/ad now returns **409** while it's still
    used by a schedule rule or still PENDING in the manual/scheduled queue (same guard voice tracks already had —
    the FKs are `ON DELETE SET NULL`, which used to leave a media-less queue row that 500'd every
    `/internal/playback/next` = permanent dead air). PENDING clock-wheel rotation rows don't block the delete; they're
    dropped in the same transaction and the fill engine refills the gap (`apps/api/src/lib/mediaReferences.ts`).
    Defensively, `claimNextQueueItem` now **cancels** any media-less row it meets instead of throwing, the Queue/
    Schedule lists omit such rows with a warning, and a firing rule skips items whose media is gone. Deleting a
    category still filtered on by a clock-wheel step is also a 409 (null would silently mean "all categories").
  - *Uploads.* Every Garage key now carries a random per-upload token (`songs/{id}/original-<token>.mp3`, likewise
    cover art, jingles, ads, voice tracks, the station logo), so replacing a file can never overwrite — and a failed
    replace can never delete — the live object. A file whose duration can't be determined is rejected with **400**
    before anything is stored (`music-metadata` now also scans the stream when headers lack a duration).
  - *Triggers.* A WEEKLY/INTERVAL occurrence fires at most 5 minutes late (`MAX_TRIGGER_CATCH_UP_MS`) — a rule
    created/re-timed after today's slot waits for the next one instead of interrupting the song on air hours late
    (ONE_TIME still fires once when past due). Editing a fired ONE_TIME rule/stream's timing re-arms it. INTERVAL
    windows must end after they start (overnight windows are rejected — they could never fire). **All
    day/time-of-day fields (weekly/interval triggers, clock-wheel slots) are UTC wall-clock** — now labeled "UTC" in
    the UI; there is no station timezone setting yet. External streams reject the `PLAY_COUNT` trigger (it was never
    fired for them). A failed relay is terminal (`FAILED`) only for ONE_TIME streams; recurring ones go back to
    `STOPPED` so the next occurrence still fires, and a `FAILED` stream is editable again (saving re-arms it). A relay
    preempted by another relay now still reports `relay.ended`. Scheduler evaluators never overlap themselves, and an
    active wheel with no eligible media stops the tick after one rotation instead of spinning to the 200-item cap.
  - *Encoder.* The PCM FIFO is opened non-blocking: a stalled/restarting master ffmpeg now just drops frames
    (rate-limited warning) instead of blocking the whole event loop forever in `write(2)`. Queue advances are
    serialized (a double-clicked Skip or a skip racing a scheduled advance can no longer claim two items at once),
    ignored while a relay owns the primary slot (an item claimed mid-fetch is kept and played after the relay). A
    song followed by a jingle/ad/voice track/silence, or in MANUAL mode, now **plays to its real end** instead of
    being cut at its mix-out point; only song→song acts at the mix-out point. A queue item whose decode fails
    outright (storage down, bad URL, corrupt file) triggers an exponential backoff (5s→60s) instead of instantly
    claiming the next item. Songs' now-playing `durationMs` is their on-air time (mix-out − mix-in). Jingle overlays
    have a hang backstop. `playback/next` gets a 15s client timeout (it commits the claim before responding).
  - *Security.* Caddy answers `/api/internal*` with 404 (the encoder reaches `api:3000/internal` directly);
    `internalOnly` compares in constant time. NATS users are pinned to connection types (`api`/`encoder`: STANDARD
    only, `control-panel`: WEBSOCKET only), so the public `/realtime/` websocket can't be used to log in as a
    privileged user; NATS passwords may now contain `"`/`\`. `apply-metadata` only fetches cover art over https from
    `coverartarchive.org`/`*.archive.org` (redirects re-checked), image types only, ≤10MB. Access and refresh JWTs
    carry a `typ` claim (a refresh token no longer works as an access token — existing sessions need one re-login),
    and `/auth/refresh` re-checks that the user still exists and is active. Auth cookies' `Secure` flag follows
    `PUBLIC_BASE_URL`'s scheme (`COOKIE_SECURE` overrides), not `NODE_ENV`.
  - *API resilience.* The api's NATS client reconnects forever (it used to give up after ~20s); S3 object streams
    use `pipeline()` (a Garage reset mid-stream no longer crashes the api, aborted previews release their socket);
    `S3_FORCE_PATH_STYLE=false` is honored.
  - *Frontends.* Client ids no longer use `crypto.randomUUID()` directly (undefined over plain-HTTP LAN access,
    which broke toasts/uploads/editors there). The control panel refreshes its access cookie every 10 minutes
    (cover art/previews/waveforms can't retry a 401 themselves), uploads retry once after a refresh, an expired
    session drops to `/login` (query cache cleared, realtime socket closed — also on logout), login returns to the
    deep link you came from, the realtime NATS socket reconnects with backoff, and the voice-track recorder picks a
    supported format and releases the mic on failure. The player rebuilds its hls.js instance on manifest-level
    errors (a `master.m3u8` 404 during an encoder restart used to leave it "reconnecting…" forever). The generated
    `env-config.js` uses a same-origin `/api` base, so the SPAs work from any hostname the site is reached by.

**Stubbed:** nothing, as of this pass — see the **Live Mic** and **Voice Track** entries above.

## Troubleshooting

**Port 80 already in use.** Set `WEBSERVER_HOST_PORT=8000` (or any free port) in `.env` and update
`PUBLIC_BASE_URL` to match (e.g. `http://localhost:8000`) — don't edit `docker-compose.yml`'s port mapping directly,
compose merges list fields across `-f` files by concatenation rather than replacement, so a second `ports:` entry
doesn't remove the first. Same for **port 443** (`Bind for 0.0.0.0:443 failed: port is already allocated`): the HTTPS port is
published even in plain-HTTP mode, so set `WEBSERVER_HTTPS_PORT=8443` (or any free port).

**API container unhealthy / `NatsError: Authorization Violation`.** Check that every service reading a given NATS
password uses the _same_ env var name as `infra/docker/nats/nats-server.conf.template` expects
(`API_NATS_PASSWORD`, `ENCODER_NATS_PASSWORD`, `CONTROL_PANEL_NATS_PASSWORD` — not a generic `NATS_PASSWORD` alias).
After editing the template, `docker compose restart nats` — a bind-mounted config file change doesn't get picked up
by `docker compose up` alone unless the container is actually recreated/restarted.

**`nats` container exits with `variable reference for '...' could not be parsed`.** The NATS container's
`docker-entrypoint.sh` pre-resolves `${VAR}` placeholders in the template via `envsubst` into a fully-quoted config
_before_ `nats-server` ever reads it — deliberately, since `nats-server`'s own `$VAR` substitution is unreliable for
arbitrary secrets (a quoted `"$VAR"` reference silently doesn't substitute at all; an unquoted one substitutes raw
text that then breaks the moment a generated password happens to start with a digit, since its parser tries to read
it as a number). If you see this error, something is bypassing that entrypoint (e.g. the image wasn't rebuilt after
a change to `infra/docker/nats/`) — run `docker compose build nats && docker compose up -d nats`.

**`webserver` (Caddy) serves an empty `200 OK` for a request that should hit a real route** — hit this for real when
proxying to it from the Vite dev servers, but it can bite any request whose `Host` header doesn't match what Caddy
expects. A Caddy site address (even a plain hostname like `localhost`) is also a **host-matching pattern**, not just
a listen address the way nginx's default `server_name _` is — a request whose `Host` header doesn't match gets routed
to nothing and Caddy answers with an empty, harmless-looking `200`. This stack has more than one legitimate `Host`
value hitting the same container (`localhost`/a real domain from a browser, `webserver` — the Docker service name —
from the `player-dev`/`control-panel-dev` Vite proxies), so `apps/webserver/Caddyfile`'s site address is deliberately
`{$SITE_ADDRESS:http://:80}` — a bare `:80` with no hostname is Caddy's actual equivalent of `server_name _`, matching
any `Host` on that port. If you ever change `SITE_ADDRESS` to a bare hostname instead of leaving it unset, every
non-matching `Host` (including the Vite dev proxies) silently breaks again the same way.

**Caddy enables HTTPS (redirecting HTTP→HTTPS) even though `SITE_ADDRESS` was never explicitly set to a domain.**
Verified directly: Caddy's automatic-HTTPS logic does **not** simply serve plain HTTP for `localhost`, a bare `:80`,
or a loopback IP the way you might expect — it still provisions a certificate from its own internal (browser-
untrusted) CA and redirects HTTP to HTTPS, the same treatment it gives any hostname it can't get a public ACME cert
for. Only an explicit `http://` scheme prefix on the site address unconditionally disables this. Both the main site
block and the internal loopback server block in the Caddyfile carry this prefix for exactly this reason — don't
drop it when editing either.

**A `.m4s` byte-range fetch returns `200` with the full file instead of `206` Partial Content**, breaking every
LL-HLS part request. Caused by a blanket top-level `encode gzip` — gzip compression and byte-range requests are
fundamentally incompatible (a `Range` is meaningless against compressed output), and Caddy's compression middleware
resolves that conflict by silently ignoring the `Range` header rather than erroring. nginx's original `gzip_types`
allowlist never hit this because it only ever named text-ish mime types, never the HLS ones. The fix already in place
scopes `encode gzip` per-`handle` block (JSON/JS/CSS/HTML only, see the Caddyfile) rather than applying it site-wide
— if you add a new compressible route, scope `encode` to that block specifically rather than promoting it back to
the top level.

**A `.m4s` Range request past the currently-written byte offset returns a bare `416`, not the `503` the Caddyfile
comment says it should.** `file_server`'s own invalid-Range response is written directly through Go's stdlib
`http.Error()`, which bypasses Caddy's `handle_errors` pipeline entirely (unlike a Go handler error) — a site-wide
`handle_errors` block can never see or remap it, confirmed directly against this exact Caddy version. The fix
(already in place) fronts `.m4s` requests with `reverse_proxy` to an internal loopback Caddy server
(`http://127.0.0.1:9991`, also defined in the Caddyfile) purely so `reverse_proxy`'s own `handle_response` — which
*can* match and remap an upstream status code — has something to intercept. If you touch this block, keep the
`header_up Host 127.0.0.1:9991` line: `reverse_proxy` forwards the original inbound `Host` header by default, and
without overriding it the loopback server (whose site address literally is `127.0.0.1:9991`) never matches, silently
falling through to an empty `200` instead of the file — the exact same class of bug as the first entry above, just
container-internal instead of Docker-network-wide.

**Playback works fine in Chrome but Safari plays ~1 second and stalls**, recoverable only by stopping and restarting
(and the restart takes noticeably longer than usual). Not the same bug as the two entries above — this one has
nothing to do with error status codes. Confirmed via Caddy access logs during a live repro: Safari's native HLS
player (it doesn't use hls.js — its own AVFoundation engine) sometimes issues a **plain, non-Range GET** against a
`.m4s` file, including the segment gpac is still actively writing. A static file server has no way to know a file
it's serving will keep growing, so it answers `200 OK` with whatever bytes exist at that instant — reproduced
directly, a `Content-Length: 17022` full-file response for a segment whose true, final size (confirmed by
re-fetching the same URL moments later once gpac finished it) was `170172`. No error, no truncation signal — it
looks exactly like a short, complete segment, and that's exactly what plays for ~1s before running out of data.
`docker compose logs webserver` won't show anything wrong either — the response genuinely was `200`, not an error.
Two-part fix: `apps/encoder/src/process/llHlsEncoder.ts` passes GPAC's dasher `seg_sync=yes` explicitly (its `auto`
default claims to already cover this for HLS output but empirically didn't close the window), and
`apps/webserver/Caddyfile` rejects any `.m4s` request lacking a `Range` header with a retryable `503` — the
authoritative fix, since it's the one that actually prevents the truncated-200 response from ever being served,
regardless of what gpac's internal timing does. If you ever need a client to fetch a whole `.m4s` file at once,
it must send `Range: bytes=0-` (or similar) rather than omit the header — every LL-HLS-aware client already does
this on its own (verified directly for hls.js), so this costs real clients nothing.

**Vite dev container (`control-panel-dev`/`player-dev`) starts but is unreachable on its published port.** Check
`docker compose logs control-panel-dev` for `Network: use --host to expose` — that means Vite is still only bound to
the container's own localhost, so the `5173:5173`/`5174:5174` port mapping has nothing to connect to. `--host` was
originally passed via Compose's exec-form `command: [..., "dev", "--", "--host"]`, but passing extra args through a
`pnpm run <script> -- <args>` array this way didn't reliably strip pnpm's own `--` separator, so `--host` reached
Vite as a literal, unrecognized argument. Fixed by baking `--host` directly into each app's own `"dev": "vite
--host"` script instead of passing it through Compose at all.

**Vite dev container is reachable but every `/api/*` call 404s or the browser can't reach the API at all
(`ECONNREFUSED`/502 through the `:5173`/`:5174` proxy).** Two separate bugs, both hit for real:

1. `apps/control-panel/vite.config.ts` and `apps/player/vite.config.ts`'s dev proxy forwarded `/api/*` verbatim, but
   the api app mounts routes at the bare path (`/auth`, `/queue`, `/public`, ...) — the webserver strips the `/api`
   prefix in production (`uri strip_prefix /api` in `apps/webserver/Caddyfile`), so the dev proxy needs the same
   `rewrite: (path) => path.replace(/^\/api/, "")` or every request 404s against the api.
2. `VITE_DEV_API_PROXY_TARGET` defaults to `http://localhost:3000`, which is correct for host-side `pnpm --filter
   @spectado/control-panel dev` (Docker publishes that port to the host) but wrong _inside_ the `control-panel-dev`/
   `player-dev` containers themselves — there, `localhost` is the container, not `api`. Fixed by setting
   `VITE_DEV_API_PROXY_TARGET=http://api:3000` for both dev services in `docker-compose.override.yml`, using Docker's
   embedded DNS over the `edge` network they share with `api` (rather than `host.docker.internal`, which needs extra
   config on native Linux Docker). The control panel's `/live-mic` websocket proxy follows the same pattern:
   `VITE_DEV_LIVE_MIC_PROXY_TARGET` (default `http://localhost:8080`, the encoder's published port; `http://encoder:8080`
   inside `control-panel-dev`), with the same `/live-mic` prefix strip Caddy does.

**The public player never plays anything through `player-dev` (`:5174`)**, showing a persistent "Stream error
(networkError): manifestParsingError — reconnecting…" banner even though the stack is otherwise healthy.
`apps/player/vite.config.ts` only ever proxied `/api/*` — `/master.m3u8` (and every other HLS path) fell straight
through Vite's SPA history-fallback middleware instead, which returns `index.html` (200, `text/html`) for any
unmatched path. hls.js dutifully tries to parse that HTML as a playlist, fails immediately, and loops the reconnect
banner forever since the manifest itself never becomes valid no matter how many times it's retried. Fixed by adding
an HLS-path proxy rule to `vite.config.ts` (`^/(master\.m3u8$|high/|low/)`) targeting `VITE_DEV_HLS_PROXY_TARGET`,
set to `http://webserver:80` for the containerized `player-dev` service in `docker-compose.override.yml` — same
Docker-DNS reasoning as `VITE_DEV_API_PROXY_TARGET` above, since `localhost` inside that container isn't the
`webserver` container.

**Login "succeeds" (200 + user JSON) but every subsequent request 401s** (`missing access token`, or the control
panel shows "Connection error" / can't skip/start/reach `/auth/me`). The whole stack runs over plain HTTP in dev
(`http://localhost:8000`, or `:5173`/`:5174` for the Vite HMR servers), but the auth cookies were being set with
`secure: true` unconditionally. A `Secure` cookie isn't just "not sent" over HTTP — some browsers (confirmed in
Safari) refuse to **store** it at all, so the login response looks fine but the browser never actually keeps the
session. Fixed by making it `secure: config.isProduction` in `apps/api/src/modules/auth/auth.routes.ts` (only
HTTPS-only in production, where TLS — when enabled — is terminated by Caddy itself per the Deployment section). Check with
`curl -sD - -o /dev/null -X POST .../api/auth/login ... | grep -i set-cookie` — in dev it should show `HttpOnly;
SameSite=Strict` with **no** `Secure`.

**`/manage` (no trailing slash) silently shows the player app instead of the control panel**, or a
**`WebSocket connection to 'ws://.../realtime' failed: bad response from the server`**. Same underlying cause both
times: Caddy's `handle /manage/*` and `handle /realtime/*` are prefix matches that require the trailing slash to
already be part of the request path — a bare `/manage` or `/realtime` doesn't match either and falls through to the
player SPA's catch-all `handle` instead, which returns a normal 200 HTML response (not a 101 WebSocket upgrade). The
two cases needed _different_ fixes: `/manage` got an explicit `redir /manage {http.request.scheme}://{http.request.hostport}/manage/ 301`
(note `{http.request.hostport}`, not `{http.request.host}` — the latter drops the port, and Caddy would otherwise
build the redirect against its own internal listening port rather than the externally-mapped `WEBSERVER_HOST_PORT` —
verified directly, this bit the port-mapped local setup for real). `/realtime` could **not** use a redirect —
WebSocket clients don't follow HTTP redirects during the handshake — so that one had to be fixed at the source
instead: `apps/api/src/modules/realtime/realtime.routes.ts` now hands out `ws://.../realtime/` (trailing slash
included) rather than relying on the webserver to correct it after the fact. If you add another trailing-slash-
sensitive route, decide up front whether anything connecting to it is a WebSocket — if so, skip the redirect trick
entirely and fix the URL at its source instead.

**Edited `apps/api` or `apps/encoder` source but the running dev container doesn't reflect it.** `tsx watch` relies
on filesystem-change events, and Docker Desktop's bind-mount file sharing doesn't always propagate host-side edits
into the container reliably. If `docker compose exec <service> cat <file>` shows your edit but the behavior hasn't
changed, don't assume the fix is wrong — `docker compose restart <service>` first to rule out a stale process before
debugging further.

**After bumping a dependency, `api`/`encoder` crash with `Cannot find package '...'` even though it's in
`package.json` and `pnpm install` succeeded.** Check whether the anonymous volumes for that service's `node_modules`
(`docker-compose.override.yml`'s `- "/workspace/node_modules"` / `- "/workspace/apps/.../node_modules"`) are stale.
Docker Compose does **not** recreate anonymous volumes just because you rebuilt the image or ran `pnpm install` on
the host — they persist across `docker compose up`/`restart`/plain image rebuilds, silently shadowing the freshly
built image's `node_modules` with whatever was there when the volume was first created. Force-renew them:
`docker compose up -d --force-recreate --renew-anon-volumes <service>`. This bit us for real during the
TypeScript 7/Prisma 7/Vite 8/React 19 upgrade — `@prisma/adapter-pg` was correctly installed and correctly present
in the fresh image, but the running dev container still couldn't resolve it until the anon volume was renewed.

**Migrating Prisma major versions (e.g. the 6→7 jump this project already made).** A few non-obvious, verified-the-
hard-way changes if you're bumping further: (1) `datasource { url = env(...) }` in `schema.prisma` is now a hard
validation error (`P1012`) — the connection URL lives _only_ in `prisma.config.ts` (`packages/database/prisma.config.ts`)
now. (2) That config file's `datasource.url` is evaluated for **every** Prisma command, including `generate`, which
never needed a real connection before — reading `process.env.DATABASE_URL` directly with a placeholder fallback
(rather than the stricter `env()` helper, which throws on a missing var) is what keeps `generate` working during
`docker build` (no `DATABASE_URL` at build time) and plain `pnpm turbo run typecheck` on a bare host. (3) The
`prisma-client` generator (replacing `prisma-client-js`) outputs plain, uncompiled `.ts` files to your chosen
`output` path (e.g. `packages/database/generated/prisma/client.ts`) — no `package.json`/`exports` field, so import it
by its actual file path (with this repo's usual `.js`-suffixed relative-import convention), not as if it were an
installed package. (4) The generated client's _internals_ still import `@prisma/client` for shared runtime helpers
even though your own code no longer needs to — don't remove it from `package.json` just because nothing you wrote
imports it directly. (5) A driver adapter (`@prisma/adapter-pg` here) is mandatory — `new PrismaClient()` with no
arguments no longer works at all.

**`master.m3u8` 404s.** Check `docker compose logs encoder` — the two most likely causes are the PCM FIFO not
existing yet (created by `apps/encoder/docker/entrypoint.sh`, which only runs in the production image stage — the
dev override recreates this step inline in its `command:`) or `ffmpeg` missing from whatever stage the encoder
container is actually running (both the `builder` and `runtime` stages install it, from a shared `base` stage, for
exactly this reason).

**Rotated a password in `.env` and now `api-migrate`/`api` can't authenticate to Postgres.** Postgres
only uses its password env var to initialize a _fresh_ data volume — changing `.env` and restarting an
already-initialized container does not rotate the real stored credential, it just changes what the _other_ services
now try to connect with. Rotate it in place instead of wiping data:

```bash
docker run --rm --network <project>_data -e PGPASSWORD=<old password> postgres:16.16-alpine3.24 \
  psql -h postgres -U radio -d radio -c "ALTER ROLE radio WITH PASSWORD '<new password>';"
```

Garage behaves the same way: `garage-init` imports the key only if it doesn't exist yet, and refuses (exit 1, message
"already exists ... DIFFERENT secret") if `.env` now holds another secret for the same `S3_ACCESS_KEY_ID`. To rotate the S3 key
either pick a **new** `S3_ACCESS_KEY_ID` + secret (init imports the new key and grants it on the bucket; delete the old one
with `docker compose exec garage /garage key delete --yes <old-id>`), or reset the old one the same way first.
`GARAGE_RPC_SECRET` is only the cluster's network key — on a single node, changing it and recreating the container
(`docker compose up -d --force-recreate garage`) is enough; `GARAGE_ADMIN_TOKEN` is re-read on every start.

(Redis is the exception — `requirepass` isn't stored in its persisted data at all, so recreating that one container,
e.g. `docker compose up -d --force-recreate redis`, is enough.)

**Live mic: "go on air" says someone is already on air (409), or the ON AIR banner won't go away.** The api has
no session state of its own: it mirrors the encoder's `radio.encoder.status.live.state` / heartbeat `live` snapshot
(`apps/api/src/modules/liveMic/liveMicSessionState.ts`). A real broadcast in another tab or by another manager is
shown with **Stop broadcast** / **Take over** — use those. If the banner sticks with nobody actually on air, check
that the encoder is publishing heartbeats (System Status page): once it has been silent for 15 s the api reports no
session, and the panel re-asks the api when its own feed goes quiet.

**Live mic: "The encoder didn't start the live session in time" (503).** `POST /live-mic/session` waits up to 3 s for
the encoder to report the new session on `live.state`; it then sends a stop for it and gives up. Check `docker compose
logs encoder` (is it running and connected to NATS?) and `docker compose logs api` for `[live-mic]` lines. A 503
whose text starts with "the encoder refused the live session" carries the encoder's own reason instead.

**Live mic: the broadcast ends right after an encoder restart ("The encoder no longer accepts this broadcast").**
Expected: the encoder keeps sessions in memory only, so after a restart it answers the browser's reconnect with 4001
and the panel stops. Go on air again.

**Live mic: on air, but the mic is near-silent / fades out after a second, or "pumps".** The browser's default
`getUserMedia` audio processing is built for video calls: noise suppression treats any steady sound as noise
(reproduced with a steady 1 kHz test tone: present for ~1.1s, then gone — in the raw `getUserMedia` track itself,
before any of our code touches it), auto gain control rides the level against the ducked music bed, and echo
cancellation can eat speech. `liveMicBroadcast.ts` now requests `echoCancellation`/`noiseSuppression`/
`autoGainControl: false`; if a manager's room really needs it, use a hardware/OS-level noise gate instead. (The
Voice Track recorder still uses the browser defaults.)

**Live mic: "The browser only allows microphone access on HTTPS…"** (or, before that check existed, `Cannot read
properties of undefined (reading 'getUserMedia')`). Browsers only expose `navigator.mediaDevices` in a secure
context — `https://…` or `http://localhost`. Opening the panel as `http://192.168.x.x:8000/manage/` from another
machine can never capture a mic. Set `SITE_ADDRESS` to a real domain for automatic HTTPS (see Deployment), or use
`localhost` (e.g. via an SSH tunnel).

**Live mic: choppy audio, gaps, or growing delay.** Look at the panel's buffer/underrun line and the encoder's
per-session summary log line (`mic source` … `underruns`/`missingFrames`/`shedFrames`/`hardTrims`/`maxDepthMs`/
`finalTargetMs`). The panel shows "weak connection" when the encoder reports a new underrun or frames are dropped
client-side. `missingFrames` > 0 means audio never arrived (an outage longer than the 1 s the browser queues while
reconnecting, or a send buffer over 1 s); underruns without missing frames mean delivery jitter or a stall beyond the
buffer's target, which grows by 100 ms after each underrun and decays by 20 ms per clean 10 s. After a stall or a
reconnect the queued audio arrives at once: the extra latency is shed gradually (≤ 1 % speed-up, plus dropping
near-silent frames and up to 3 % once the backlog exceeds target + 500 ms), so latency can stay a few hundred ms
higher for up to a minute after a hiccup — normal, nothing is lost.

**`encoder` dev container crashes at startup with `Cannot find package 'zod' imported from
/workspace/packages/shared-types/...`** right after a fresh image build. The encoder image used to `pnpm install`
*without* the lockfile, resolving the catalog's caret ranges to whatever was newest that day (zod 4.6.x), while the
dev override bind-mounts `./packages` — including the host's lockfile-installed
`packages/shared-types/node_modules/zod -> .pnpm/zod@4.4.3/...` symlink, a path that then didn't exist in the
container. `apps/encoder/Dockerfile` now copies `pnpm-lock.yaml` in first. If it still happens, rebuild and renew
the anon volumes: `docker compose up -d --build --force-recreate --renew-anon-volumes encoder`.

**Production encoder image fails at `pnpm deploy` with `ERR_PNPM_DEPLOY_NONINJECTED_WORKSPACE`.** pnpm 10 only
deploys from workspaces that set `inject-workspace-packages=true`. `apps/encoder/Dockerfile` uses
`pnpm deploy --legacy` (the pnpm 9 behaviour). The dev stack never hits this because the override targets the
`builder` stage, so check prod builds separately: `docker build -f apps/encoder/Dockerfile --target runtime .`.

**`pnpm install` prints `Ignored build scripts: …`, or `prisma migrate` can't find its schema engine.** pnpm 10
skips dependency postinstall scripts unless the package is in `onlyBuiltDependencies` (`pnpm-workspace.yaml`). The
Prisma CLI needs `prisma` and `@prisma/engines` there. The Dockerfiles copy `pnpm-workspace.yaml` before installing,
so the same allow-list applies inside the images. See [Toolchain and dependency policy](#toolchain-and-dependency-policy).

**The stream goes silent once the manually queued songs have played.** The clock-wheel engine only fills the queue
from steps. The seeded **Default** wheel starts with none, so an empty manual queue means silence (by design: no
filler tone). Add at least one step to the Default wheel (Schedule → Clock Wheels, e.g. Song / all categories /
least recently played). Rotation rows then appear in the queue within one 15 s scheduler tick.

**api logs show `DeprecationWarning: Calling client.query() when the client is already executing a query`.** It comes
from `pg` 8.22 under `@prisma/adapter-pg`. It's harmless for now: pg still queues the query. It will matter only
when pg 9 removes that behaviour, so check the Prisma adapter's support before bumping `pg` to 9.

**api request logs contained `Authorization: Bearer …` / JWT cookies.** pino-http logs every header by default, so
every encoder callback logged `ENCODER_CALLBACK_TOKEN` and every browser request logged its auth cookies. The api
logger (`apps/api/src/logger.ts`) now redacts `req.headers.authorization`, `req.headers.cookie` and
`res.headers["set-cookie"]`. If you saw old logs from before this fix, rotate `ENCODER_CALLBACK_TOKEN` and `JWT_SECRET`
when those logs left the machine.

**`prisma.user... The table does not exist`.** The `api-migrate` service didn't run or failed — check `docker compose logs api-migrate`. It applies the committed
migrations via `prisma migrate deploy` on every `up`; it only _applies_ existing migration files, it doesn't generate
new ones from the schema (use `prisma migrate dev --name <change>` for that).

**Deleting a song/jingle/ad returns `409 … still used by schedule rule …` / `… still pending in the queue`.** By
design — remove it from that rule, or remove the queue item, first (see the robustness bullet under Implementation
status; rotation filler doesn't block). If an older database still has a media-less queue row from before this
guard, the encoder's claim cancels it on its own (`queue item has no media attached (deleted?) -- cancelling it`).

**Logged out everywhere right after updating.** Expected once: access/refresh tokens now carry a `typ` claim, and
tokens minted before that are rejected. Log in again.

**A weekly/interval rule or clock-wheel slot fires at the "wrong" hour.** Those times are UTC wall-clock (labeled
"UTC" in the editors); a ONE_TIME date/time, by contrast, is entered in your browser's local time. There's no station
timezone setting yet — enter UTC.

## License

Licensed under the [Apache License, Version 2.0](LICENSE) — free to use, modify and redistribute, including
commercially; keep the license and the [NOTICE](NOTICE) file with any copy.

The published Docker images additionally bundle third-party software under its own licenses — notably ffmpeg and
GPAC (GPL/LGPL) in the `encoder` image, plus Caddy, NATS, Garage, PostgreSQL and Redis. Those licenses apply to the
respective components, not to this project's source code.
