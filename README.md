# SPECTADO — Pure Online Radio

[![SonarQube Cloud](https://sonarcloud.io/images/project_badges/sonarcloud-light.svg)](https://sonarcloud.io/summary/new_code?id=SPECTADO_pure-online-radio)
[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=SPECTADO_pure-online-radio&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=SPECTADO_pure-online-radio)
[![Reliability Rating](https://sonarcloud.io/api/project_badges/measure?project=SPECTADO_pure-online-radio&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=SPECTADO_pure-online-radio)
[![Maintainability Rating](https://sonarcloud.io/api/project_badges/measure?project=SPECTADO_pure-online-radio&metric=sqale_rating)](https://sonarcloud.io/summary/new_code?id=SPECTADO_pure-online-radio)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=SPECTADO_pure-online-radio&metric=coverage)](https://sonarcloud.io/summary/new_code?id=SPECTADO_pure-online-radio)

A self-hosted online radio platform: a manager control panel for running the station, a public player, and an
automated ffmpeg-based encoder that produces a continuous stream from a scheduled/rotated song queue, jingles, live
mic input, and external stream relays. The stream goes out as **HLS** (including Low-Latency HLS), through a
bundled **Icecast** server (since 0.6.0), or both at the same time (since 0.7.0): each output is switched on or off
on its own. Everything runs as a single Docker Compose stack.

![The web player: the station's page](docs/screenshots/player-window.png)

The **web player** comes in three forms, all the same small script and all in the station's colours (set in the
panel under Settings → Web Player, which also generates the two snippets):

- **The station's page** at `https://<your address>/`: the player as a card centred in the page (above).
- **Embedded in another website**: two lines of HTML (a script and the `<spectado-player>` tag), as a bar or as the
  card. It adapts to the width of the place it is put in.
- **A popup window**: a plain link that opens the player in a small window of its own (wide or tall), so listening
  goes on while the visitor browses the website.

See [Web player](#web-player) for the snippets and the details.

## Streaming outputs: HLS and Icecast

Since 0.7.0 the station has two **independent outputs**. Each has its own **Enabled** switch and its own codec and
bitrates, set in the control panel under **Settings → Stream Settings**; both, one or none may be on. A change is put
on air with **Apply and Restart**, which starts, stops or restarts only the outputs that changed: the programme keeps
running and the listeners of an output that was not changed are not interrupted.

| Output      | Listener address                                | Qualities                                              | Good for                                                                                  |
| ----------- | ----------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| **HLS**     | `https://<your address>/master.m3u8`            | low and high in one address; the player picks by itself | Web and mobile players, time-shift (the listener can go back), optional Low-Latency HLS   |
| **Icecast** | `https://<your address>/stream/low` and `/stream/high` | low and high, each with its own address          | Internet radios, car radios, VLC and other apps that expect a classic MP3/AAC radio stream |

- Both outputs carry the same programme, in two qualities (low and high bitrate), as MP3 or AAC. **Each output has its
  own codec and bitrates**, for example HLS in AAC 64/256 kbps and Icecast in MP3 64/128 kbps.
- With both outputs on, the public web player and the panel's Monitor use HLS; Icecast is there for the apps that
  expect a classic radio stream. With only one on, they use that one. They follow a change by themselves, without a
  page reload.
- **With no output on** the programme keeps running (the queue advances, the schedule fires, plays are recorded) but
  nothing is sent out. The panel shows a warning banner on every page, System Status shows a warning, and the web
  player says "The station is not broadcasting right now." and retries quietly. All containers stay healthy, and
  switching an output on brings sound back without restarting anything.
- Two outputs on means two encodes: expect roughly twice the encoder CPU of one. It is documented, not limited.
- The listener count in the panel and in reports is the **sum** of both outputs, with the HLS / Icecast split kept
  per minute: from the playlist requests in HLS, from Icecast's own statistics in Icecast. Someone who listens on both
  is counted twice.
- The addresses of an output that is off answer 404, so links saved in third-party apps stop working while it is off.
- Icecast (since 0.6.0) is part of the stack: nothing to install, and it is reachable only through the built-in web
  server.

Details: [Icecast output](#icecast-output), [Listener counting](#listener-counting). Upgrading from 0.6.x:
[Upgrading](#upgrading).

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

**User guide:** step-by-step help for station operators (first sign-in, library, queue, clock wheels, schedule,
relays, stream settings, users, reports, troubleshooting) is in [`docs/help/`](docs/help/README.md). The same pages
are built into the control panel under **Help** (`/manage/help`, readable without signing in), and the **Help** link in
the panel's top bar opens the page for the screen you are on.

**Dialogs:** every panel popup is `apps/control-panel/src/components/Modal.tsx` (a fixed title bar with the ✕, a
scrolling body, Escape, focus trap). A form dialog passes `dirty` from `useFormDirty({ ...every editable field })`
(`lib/formDirty.ts`) and uses `<ModalCancelButton />`, so ✕, Cancel and Escape ask before unsaved changes are
dropped; a successful save calls `onClose` directly and is not asked.

<table>
<tr>
<td width="50%">
<img src="docs/help/images/dashboard.png" alt="Dashboard">
<br><sub><b>Dashboard</b> — now playing, on-air/mic controls with auto-ducking volume, the upcoming queue, scratch pad jingle buttons, and quick-add search.</sub>
</td>
<td width="50%">
<img src="docs/help/images/queue.png" alt="Queue">
<br><sub><b>Queue</b> — the full resolved queue (scheduled, rotation, and manual items) with per-item removal and a live "planned till" horizon.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/help/images/song-edit.png" alt="Song editor">
<br><sub><b>Library</b> — song metadata, tags/categories, and a waveform editor for per-track crossfade mix-in/mix-out points.</sub>
</td>
<td width="50%">
<img src="docs/help/images/schedule-rule.png" alt="Schedule rule editor">
<br><sub><b>Schedule</b> — recurring or one-off rules (day/time window, repeat interval, insertion timing) that fire an ordered list of songs/jingles/ads.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/help/images/clock-wheels.png" alt="Clock Wheels">
<br><sub><b>Clock Wheels</b> — a weekly grid showing which rotation wheel is active for each day/time slot.</sub>
</td>
<td width="50%">
<img src="docs/help/images/clock-wheel-edit.png" alt="Clock Wheel editor">
<br><sub><b>Clock Wheel editor</b> — day/time windows plus ordered pick-rule steps (category/tag filter + selection strategy) that fill the rotation.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/help/images/queue-rules.png" alt="Queue Rules settings">
<br><sub><b>Queue Rules</b> — planning horizon, default crossfade timing, and artist/album/song separation rules for rotation fill.</sub>
</td>
<td width="50%">
<img src="docs/help/images/stream-settings.png" alt="Stream Settings">
<br><sub><b>Stream Settings</b> — an HLS and an Icecast card (each with an Enabled switch, codec and bitrates; HLS also segment length/count and the Low-Latency HLS toggle). The listener URLs of the enabled outputs are on top.</sub>
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/help/images/system-status.png" alt="System Status">
<br><sub><b>System Status</b> — per-component health and uptime, the last 24 hours of listeners, current queue depth, library/storage breakdown, and a diagram of how the web server routes requests to each module.</sub>
</td>
<td width="50%">
<img src="docs/help/images/user-edit.png" alt="User permissions">
<br><sub><b>Users</b> — editing a user: a permission template or a custom set of individual permissions (library, on air, live mic, settings, reports), next to the role and a password reset.</sub>
</td>
</tr>
</table>

**Podcasts** (Library → Podcasts, no screenshot yet): you add a podcast by pasting its RSS feed URL. Each row shows the
cover, the latest episode, when the feed was last fetched (with the last fetch error, if there was one), the refresh
interval, an active toggle and a manual refresh. Deleting a podcast is refused while a clock-wheel step, a
schedule rule or a pending queue item still uses it. Expanding a podcast lists its episodes newest first. You can search them, preview one,
see its play count, and queue it with "add to queue" or "play next". "Show episodes no longer in the feed" also lists
episodes the feed has dropped, marked "not in feed". An inactive podcast's queue buttons are disabled. On the
Dashboard, Quick Add has a Podcast row that queues an active podcast's latest episode, resolved again when it is
played. The episode picker can queue any specific episode. The clock-wheel step picker and the schedule-rule item
picker gain a **Podcast** kind: the latest episode, the second latest (newest − 1), a random episode, or (in
schedule rules only) a fixed episode, each with its own "skip if already played" toggle. See [Podcasts](#podcasts).

**Stream Settings** (Settings → Stream Settings, permission `settings.stream` to change anything): an **HLS** card
and an **Icecast** card, each with an *Enabled* switch (a disabled output keeps its settings, shown dimmed), its codec
and its two bitrates; the HLS card also has the segment length and count and Low-Latency HLS. The Icecast switch is
disabled, with the reason, until the Icecast passwords are set. A read-only **Listener URLs** card lists the addresses
of every saved-enabled output with copy buttons, and a banner "The saved settings are not applied" with an **Apply and
Restart** button appears whenever what is saved differs from what the encoder runs (it says which outputs would start,
stop or restart). *Save* only saves; *Apply and Restart* puts it on air, and its confirmation names the outputs it
will start, stop or restart and says that only those change. Saving or applying with both outputs off asks for
confirmation ("The station will stop broadcasting"). While no output runs, a warning banner on every panel page says
so and links here. See [Icecast output](#icecast-output).

### Monitor

A pill in the control panel's header (left of the encoder badge) lets a manager listen to the station without opening
the public player. Its popover has a mode switch, a volume slider, an output device picker, an "I'm on headphones"
confirmation and a "Hear my mic" switch. Code: `apps/control-panel/src/components/MonitorControl.tsx` and
`src/lib/monitor/` (decisions: [ADR-0008](docs/adr/0008-control-panel-monitor.md)). Playback must start inside a
click, so the mode **always starts Off after a reload**; the volume and the output device are remembered in
`localStorage`.

- **Off** -- nothing plays.
- **Stream** -- the real public output, exactly what listeners hear. Which one comes from `GET /public/stream` (the
  outputs the encoder *runs*; not `GET /settings/stream`, which most Monitor users may not read): HLS when it runs,
  otherwise Icecast, otherwise "No output is running: the station is not broadcasting." (the Monitor keeps looking, so
  sound starts by itself when an output is switched on). The answer is fetched when the popover opens, checked again
  when Stream starts and re-read every 30 s while it plays, so an output switch is followed without a reload. HLS:
  `/master.m3u8` played with `hls.js` (loaded lazily, Safari native fallback, the player's 1 s → 30 s retry
  backoff), a few segments behind the live mix; the pill shows how many seconds. Icecast: a plain `<audio>` on
  `/stream/high` with the same backoff, volume and output-device handling; the pill says "Stream · delayed" with no
  number (a progressive stream has no measurable live edge). Code: `hlsLivePlayer.ts`, `icecastLivePlayer.ts`,
  `monitorStream.ts`.
- **Realtime** -- an *approximation* with no HLS delay. The panel subscribes to `radio.encoder.status.monitor` (and reads
  `GET /status/monitor` once at start), loads the same library files the encoder is playing (`/library/{songs|jingles|
  ads|voice-tracks}/{id}/audio`), positions them with the encoder clock (offset measured against the `serverTime` of
  `GET /status/monitor`, re-measured every 5 minutes and when the tab becomes visible), replays the crossfade curves,
  the jingle overlay with its duck, and the music duck under a live mic (it follows the encoder mixer's own duck
  flag, `mic.ducked` in the monitor state, so it engages and releases when the real one does), and corrects drift
  by small seeks; a deck mounted within the encoder's start lag waits for it instead of playing early and being slowed
  down afterwards. What it approximates: positions to roughly +/-0.3 s (measured 2026-12-06: -0.43 to +0.15 s depending on the file format; see
  Implementation status), the encoder's mixing curves (shared constants in
  `packages/shared-types/src/lib/mixConstants.ts`), and the final limiter, which it does not model. What it
  deliberately does **not** do: it never contains a live presenter's voice (not yours either; use "Hear my mic"),
  and it is not a measurement of the broadcast, so use Stream to check what actually goes out. A relay is played
  from its upstream URL directly; if the browser cannot play it (for example an `http://` relay on an `https://`
  panel is blocked as mixed content, or the upstream sends no suitable audio) the monitor says "Relay not available in
  Realtime -- use Stream to hear it". No message for 15 s turns the status to "Encoder silent".
- **Hear my mic (headphones only)** -- plays your own microphone to your headphones through the live-mic audio
  engine's own low-latency `AudioContext` (never the broadcast one), in any mode including Off, and without going on
  air. The capture is shared with the mic test and the broadcast: going on air later reuses the same capture (no second
  `getUserMedia`; measured in headless Chrome 2026-12-06). It never falls back to another output device: if the
  selected one cannot be applied, the monitor stops and says so. In Stream mode a warning notes that your voice also
  returns a few seconds later from the broadcast.

Headphone rule: the capture runs without echo cancellation, so a monitor on speakers would feed back into the
broadcast. "Hear my mic" needs the "I'm on headphones" confirmation (once per page session), and going on air while
the monitor is audible without that confirmation switches the monitor Off with a toast. A library preview mutes the
monitor while it plays. The output device picker uses `setSinkId` (Chromium, Firefox 116+, Safari 18.4+ for media
elements); browsers without it can only monitor on the system default output.

## Contents

- [Quick install](#quick-install)
- [Control panel](#control-panel)
- [User guide (help for station operators)](docs/help/README.md)
- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Data model](#data-model)
- [Repository layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Getting started (local development)](#getting-started-local-development)
- [Deployment](#deployment)
- [Podcasts](#podcasts)
- [Users and permissions](#users-and-permissions)
- [Security](#security)
- [Listener counting](#listener-counting)
- [Reporting](#reporting)
- [Web player](#web-player)
- [Icecast output](#icecast-output)
- [Configuration reference](#configuration-reference)
- [NATS subject contract](#nats-subject-contract)
- [Implementation status](#implementation-status)
- [Troubleshooting](#troubleshooting)
- [License](#license)
- [Third-party components and licenses](#third-party-components-and-licenses)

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
   credentials itself. **Podcast** episodes (RSS feeds the api refreshes on a schedule) are queued the same three ways
   — a clock-wheel step or schedule-rule item picking the latest / second-latest / a random episode, or a manual add
   of any episode — and are never stored: the encoder gets a signed URL of the api's guarded stream proxy, which
   streams the publisher's enclosure (see [Podcasts](#podcasts)). When the queue is empty, the encoder falls back to
   real silence (not a filler tone).
3. **Encoding**: the encoder mixes whatever should currently be audible (queue track, jingle overlay, live mic
   overlay, or an external relay) into a single continuous PCM bus behind one look-ahead peak limiter. The bus is
   fanned out to one FIFO per output, and each enabled output has its own persistent ffmpeg process that encodes it
   into two qualities (low/high bitrate, AAC or MP3): **HLS** writes two variants to a shared volume (the default),
   **Icecast** pushes two mounts to the bundled `icecast` service. Either, both or neither runs, as chosen in Stream
   Settings and put on air with *Apply and Restart*; stopping or restarting one never touches the other. Live mic
   audio arrives as Opus chunks (browser `MediaRecorder`, 250 ms per websocket message) from the manager's browser;
   the encoder decodes each websocket connection with its own short-lived ffmpeg process into a fixed playout buffer,
   so the mic is about 0.85-0.95 s behind real time by design (see Live Mic).
4. **Delivery**: Caddy is the _only_ public entry point. It serves the built control panel and player SPAs, reverse
   proxies the API, serves the HLS output directly from the shared volume, proxies exactly `/stream/low` and
   `/stream/high` to the bundled Icecast (nothing else of Icecast is reachable), and proxies both the NATS websocket
   (realtime status) and the encoder's live-mic ingestion websocket. TLS is optional and built in — see Deployment.
5. **Realtime control**: the control panel sends commands (skip, play jingle, switch live/manual mode, start/stop
   live mic, schedule an external relay) over authenticated HTTP to the API, which publishes them to NATS. The
   encoder consumes those commands and publishes status (now-playing, queue-advanced, live-mic state, the mix state
   for the panel's Monitor, errors, heartbeat) back over
   NATS, which both the API and the control panel's browser (over NATS websocket, subscribe-only) consume directly.
6. **Public player**: has no visibility into any of the above — it polls a public, cached "now playing" endpoint and a
   public "what is on air" endpoint (`GET /public/stream`), and plays the HLS stream (when it runs) or the Icecast
   mount (Low/High toggle), or says that the station is not broadcasting when no output runs.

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
    Icecast["icecast (Icecast 2.5)"]

    Listener -->|HTTP| Web
    Manager -->|HTTP + NATS-ws| Web

    Web -->|"/api/*"| API
    Web -->|"/master.m3u8, *.ts (HLS)"| Encoder
    Web -->|"/realtime (NATS-ws, subscribe-only)"| Nats
    Web -->|"/live-mic (websocket, Opus chunks)"| Encoder
    Web -->|"/stream/low, /stream/high only"| Icecast

    API --> PG
    API --> Redis
    API -->|"presigned URLs"| Garage
    API -->|"GET /admin/stats every 10 s (listener count, System Status)"| Icecast
    API <-->|"cmd/control publish, status subscribe"| Nats
    API -->|"podcast feeds + episode audio (private-network guard on every hop)"| Publishers["Podcast publishers (internet)"]

    Encoder -->|"GET /internal/playback/next, podcast stream proxy"| API
    Encoder <-->|"cmd subscribe, status publish"| Nats
    Encoder -->|"writes HLS segments (HLS output on)"| Web
    Encoder -->|"pushes /low and /high as a source (Icecast output on)"| Icecast
```

Two Docker networks enforce the trust boundary: **`data`** (Postgres, Redis, Garage, NATS) is never reachable from the
public internet, and only `api`/`encoder` bridge into it. **`edge`** carries only what Caddy needs to reach
(`webserver`, plus `api`/`encoder`/`nats`/`icecast`, which all also join `edge` for exactly the proxied paths above). Garage in
particular is never reached by a browser or by the encoder directly — uploads/reads go through the API, and the
encoder only ever receives a short-lived presigned URL (or, for a podcast episode, a signed URL of the api's own
stream proxy). The **api** makes outbound internet requests to podcast publishers (feeds, cover images, episode
audio); every one goes through `apps/api/src/lib/safeFetch.ts`, which refuses private/loopback/link-local addresses
on every redirect hop unless `PODCAST_ALLOW_PRIVATE_NETWORKS=true`, and checks the address again when the connection
is opened (0.8.0), so a host cannot pass the check and then resolve to an internal address. The encoder never opens a
feed-supplied URL itself, so a third-party feed can't point it at `http://nats:8222/...` or a LAN host. A relay URL
is the one URL the encoder does open; see [Security](#security).

### Components

| Component               | Tech                                          | Role                                                                                                                      |
| ----------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`              | Express 5 + TypeScript 7 + Prisma 7           | Internal API: auth, library, scheduling, clock wheels, queue resolution, NATS command publishing, encoder-facing callback |
| `apps/encoder`          | Node + TypeScript 7, orchestrates `ffmpeg`    | Produces the live stream (HLS, an Icecast push, both or neither); mixes queue/jingle/mic/relay audio; NATS command/status                |
| `apps/control-panel`    | React 19 + React Router 7 + Vite 8 + Tailwind | Manager UI: library, queue, schedule, clock wheels, live mic, settings                                                    |
| `apps/player`           | Vite 8, plain TypeScript (a custom element)   | Public player: the page at `/`, the popup and embeds on other sites; HLS (preferred) or Icecast, now-playing metadata ([Web player](#web-player)) |
| `apps/webserver`        | Caddy                                         | Single public entry point: static SPAs, API/HLS/Icecast/NATS-ws/live-mic-ws reverse proxy, optional automatic HTTPS               |
| `packages/shared-types` | Zod 4 schemas                                 | Wire contract shared by api/control-panel/encoder: DTOs + NATS subjects/payloads                                          |
| `packages/database`     | Prisma 7                                      | Schema, migrations, seed script, driver-adapter-based `PrismaClient` singleton                                            |
| Postgres                | —                                             | Metadata, schedule, history, users                                                                                        |
| Redis                   | —                                             | Now-playing cache for the public player, the latest monitor snapshot, and control-panel presence (`presence:*`, one entry per open panel tab with a 45 s TTL) |
| Garage (`garage`)       | S3-compatible, single node                    | Song/jingle/cover-art storage (internal only; swappable for any S3-compatible provider). Replaced MinIO — see [Object storage](#object-storage-garage) |
| NATS                    | —                                             | Realtime command/status bus, with websocket for the browser                                                               |
| Icecast (`icecast`)     | Icecast 2.5 (Alpine package), own image       | Streaming server for the Icecast output (0.6.0; independent of HLS since 0.7.0). Always running, internal only (`edge` network, no published port); two fixed mounts `/low` and `/high`. Caddy proxies exactly `/stream/low` and `/stream/high` to it, the encoder pushes both mounts to it while the Icecast output is on, and the api reads its `/admin/stats` and sets track titles over its admin interface — see [Icecast output](#icecast-output) |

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
    User |o--o{ AuditEvent : "did"
    User ||--o{ Passkey : "logs in with"
    User ||--o{ RecoveryCode : has
    User ||--o{ TrustedDevice : trusts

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

    Podcast ||--o{ PodcastEpisode : "lists (feed)"
    Podcast |o--o{ ClockWheelStep : "rotates (PODCAST step)"
    Podcast |o--o{ ScheduleRuleItem : "queues (PODCAST item)"
    PodcastEpisode |o--o{ ScheduledItem : queues
    PodcastEpisode |o--o{ ScheduleRuleItem : "queues (fixed episode)"
    PodcastEpisode |o--o{ PlaybackHistoryEntry : plays

    User {
        string id PK
        string username UK
        string displayName
        Role role
        string_array permissions
        int sessionVersion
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
        string composer
        string lyricist
        string publisher
        string isrc
        int year
        datetime metadataScannedAt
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
        string podcastEpisodeId FK
        PodcastEpisodeSelection podcastSelection "null = fixed episode"
        boolean skipIfAlreadyPlayed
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
        string podcastId FK
        string podcastEpisodeId FK "fixed episode, or"
        PodcastEpisodeSelection podcastSelection "dynamic"
        boolean skipIfAlreadyPlayed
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
        string podcastId FK
        PodcastEpisodeSelection podcastSelection
        boolean skipIfAlreadyPlayed
    }

    Podcast {
        string id PK
        string feedUrl UK
        string title
        string imageKey "Garage copy of the cover"
        boolean isActive
        datetime deletedAt "soft delete"
        int refreshIntervalMinutes
        datetime lastFetchedAt
        string lastFetchError
    }

    PodcastEpisode {
        string id PK
        string podcastId FK
        string guid "UK with podcastId"
        string title
        datetime publishedAt
        string enclosureUrl "never stored in Garage"
        int durationMs
        boolean durationEstimated
        boolean isAvailable "still in the feed"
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
        string timeZone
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
        boolean hlsEnabled
        StreamCodec codec
        int lowBitrateKbps
        int highBitrateKbps
        int segmentSeconds
        int segmentCount
        boolean lowLatencyEnabled
        boolean icecastEnabled
        StreamCodec icecastCodec
        int icecastLowBitrateKbps
        int icecastHighBitrateKbps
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
        string podcastEpisodeId FK
        string externalStreamId FK
        PlaybackSource source
        string clockWheelStepId FK
        string scheduledItemId FK
        datetime startedAt
        datetime endedAt
        int durationMs
        string titleSnapshot
        string artistSnapshot
        string albumSnapshot
        string composerSnapshot
        string lyricistSnapshot
        string publisherSnapshot
        string isrcSnapshot
        int listenersAtStart
    }

    ListenerSample {
        string id PK
        datetime at UK
        int listeners
        int peak
        int hlsListeners
        int icecastListeners
    }

    CommandAuditLog {
        string id PK
        string userId FK
        string commandSubject
        json payload
        string result
        datetime createdAt
    }

    AuditEvent {
        string id PK
        string userId FK
        string action
        string targetType
        string targetId
        json meta
        datetime createdAt
    }
```

## Repository layout

```
apps/
  api/              Express API (see apps/api/src/modules for each route group)
  encoder/          ffmpeg orchestrator (see apps/encoder/src/{core,sources,process,controllers})
  control-panel/    Manager UI (Vite + React + Tailwind)
  player/           Public player: one custom element in one script (Vite, no framework)
  webserver/        Caddyfile (bind-mounted in dev: edit + `docker compose restart webserver`; baked into the release image) + Dockerfile
packages/
  shared-types/     DTOs + NATS subject/payload contracts (zod), used by api/control-panel/encoder
  database/         Prisma schema, migrations, seed script
  config/typescript/ Shared tsconfig bases
infra/docker/nats/  NATS server config (auth + websocket)
infra/docker/icecast/ Icecast image: config template + entrypoint that fills in the passwords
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
- Nothing else — Postgres/Redis/Garage/NATS/Icecast/ffmpeg all run inside containers

### Toolchain and dependency policy

- **Pinned toolchain.** Every image uses an exact Node 24 tag (`node:24.22.3-alpine`; the encoder uses
  `node:24.22.3-bookworm-slim` for Debian's ffmpeg) and activates pnpm 10.34.9 via corepack, matching `packageManager`.
  Third-party images are pinned too (`postgres:16.16-alpine3.24`, `redis:7.2.17-alpine3.22`, `nats:2.15.3-alpine`,
  `caddy:2.11.9-alpine`, `dxflrs/garage:v2.6.0`), the Icecast image is `alpine:3.24.4` with Alpine's own `icecast~2.5`
  package (any 2.5.x revision; an exact revision pin breaks the build once Alpine replaces it), and the encoder builds
  GPAC from the `v26.07.0` release tag (`ARG GPAC_REF`). Redis stays on 7.2 (the last BSD-licensed line) and Postgres on 16 (the data volume's major).
- **Release-age delay.** `pnpm-workspace.yaml` sets `minimumReleaseAge: 10080` — pnpm refuses to resolve any version
  published less than 7 days ago (`ERR_PNPM_NO_MATURE_MATCHING_VERSION`). Wait, or pick an older version; don't add
  exclusions to dodge it.
- **Build scripts.** pnpm 10 runs no dependency lifecycle scripts unless the package is listed in
  `onlyBuiltDependencies` (currently `prisma` and `@prisma/engines`, which the Prisma CLI's `generate`/`migrate` need).
  A new dependency that genuinely needs its postinstall shows up as `Ignored build scripts: …` — add it there
  deliberately, after checking what the script does.
- **CI.** `.github/workflows/sonar.yml` runs on every push to `main` and every pull request: install from the
  lockfile, typecheck, all unit tests with coverage (`pnpm run test:coverage`; one `coverage/lcov.info` per package),
  then a SonarQube Cloud scan that imports the coverage (`sonar-project.properties`). The scan needs the `SONAR_TOKEN`
  repository secret and, in SonarQube Cloud, Automatic Analysis switched off (it cannot import coverage and refuses
  to run next to a CI scan); without the secret the scan step is skipped.
- **Images install from the lockfile.** Every image runs `pnpm install --frozen-lockfile` (the api/encoder images copy
  only a slice of the workspace; pnpm tolerates the lockfile importers left out), so a `package.json` out of step with
  `pnpm-lock.yaml` fails the image build. Commit `pnpm-lock.yaml` with every dependency change.
- **Transitive security fixes** live in `pnpm-workspace.yaml` `overrides` (same-major floors only).
- **NATS client.** api/encoder use `@nats-io/transport-node` v3, the control panel `@nats-io/nats-core` v3
  (`wsconnect`); the old `nats`/`nats.ws` v2 packages and their `JSONCodec`/`StringCodec` are gone — publish JSON
  strings and read with `msg.json()`.

## Getting started (local development)

```bash
cp .env.example .env
# edit .env: at minimum change every "change-me" password/secret, and fill in the four empty Garage values
# (S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, GARAGE_RPC_SECRET, GARAGE_ADMIN_TOKEN) with keys you generate using
# the commands in the comments next to them -- Compose refuses to start until they are set.
# Optional: ICECAST_SOURCE_PASSWORD and ICECAST_ADMIN_PASSWORD (openssl rand -hex 24 each) -- only needed to try the
# Icecast output; left empty the Icecast switch in Stream Settings is disabled and HLS works as always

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

Uses `SEED_ADMIN_USERNAME`/`SEED_ADMIN_PASSWORD` from `.env` (defaults to `admin` / `change-me`; with
`NODE_ENV=production` the seed refuses `change-me`). Without
`SEED_ADMIN_RESET_PASSWORD=false` it resets that admin (password, active, role ADMIN, no second factors) and
logs it out everywhere,
so log in again afterwards. The dev `api-migrate` service only migrates; it never seeds.

Then open:

- Player: `http://localhost/`
- Control panel: `http://localhost/manage/` (log in with the seeded admin user)
- Live HLS stream directly: `http://localhost/master.m3u8` (while the HLS output is on, the default)
- Icecast mounts, while the Icecast output is on: `http://localhost/stream/low` and `http://localhost/stream/high`
  (see [Icecast output](#icecast-output); Icecast's own status pages are on `http://127.0.0.1:8100` in the dev stack only)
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
build, no bind-mounted config files (the Caddyfile, both SPAs, the NATS config, the Icecast config template and
`garage.toml` are baked into the images). That makes it usable as-is from `docker compose`, Portainer, Dockge, Komodo and similar tools.

Requirements: Docker with the Compose plugin (Compose ≥ 2.20), `linux/amd64` or `linux/arm64`, and for automatic HTTPS
a domain whose DNS points at the host with ports 80/443 reachable from the internet.

### Quick install (script)

```bash
curl -fsSL https://raw.githubusercontent.com/SPECTADO/pure-online-radio/main/deploy/install.sh | sh
```

[`deploy/install.sh`](deploy/install.sh) asks a few questions (install directory, where to keep the settings, how the
site is served, ports, where the data lives, admin login, image tag), **generates every secret**, and writes into the
install directory either

- `docker-compose.yml` — the stack (a copy of `deploy/docker-compose.yml`) — and
  `.env` — your answers + the generated secrets (`chmod 600`). `docker compose` reads it on its own. It is a **hidden
  file** (macOS Finder and `ls` do not show it): copy and back it up together with the compose file; or
- only `docker-compose.yml`, with every setting and secret written into it (`--settings compose`, the old
  `--single-file`; `chmod 600`). One file is the whole install — nothing hidden to lose. Its header has a
  `# setting: KEY=value` block that the script reads back on the next run: change a value there and re-run the script.

**Back up whichever holds the secrets**: they are applied to the data on first start and cannot simply be
regenerated. Switching an existing install between the two is a re-run with `--settings env|compose`; the values are
kept (going to `compose`, an old `.env` is renamed to `old-env-<date>.txt`, not deleted).

Then `cd <dir> && docker compose up -d` (or answer "y" to "Start the stack now?"). The first start runs the DB
migrations, creates the admin user and bootstraps the object storage on its own — there is no manual seed step. Open
`<your address>/manage/` and log in with the admin credentials the script printed.

Non-interactive use (all options: `sh install.sh --help`):

```bash
sh install.sh --yes --dir /opt/radio --domain radio.example.com --email you@example.com --start
sh install.sh --yes --dir /opt/radio --domain "" --public-url http://192.168.1.10:8080 --http-port 8080
sh install.sh --yes --dir /opt/radio --behind-proxy --public-url https://radio.example.com --data-dir /srv/radio-data
```

| Situation                              | What to answer                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Public server, own domain              | `--domain radio.example.com` → Caddy gets and renews a Let's Encrypt certificate, HTTP redirects to HTTPS    |
| LAN / test machine                     | no domain; public URL = how users reach it, e.g. `http://192.168.1.10` (plain HTTP)                         |
| Behind your own TLS proxy (Traefik, …) | "plain HTTP behind your own TLS proxy" (`--behind-proxy`); public URL = the external `https://…` origin; point the proxy at the HTTP port (WebSockets on) |
| Behind Cloudflare                      | as above; the script detects Cloudflare from the address (or `--cloudflare`) and lists what to check — see below |

Without a domain nothing serves HTTPS, so the HTTPS port is **not opened** on the host
(`WEBSERVER_HTTPS_PUBLISH=127.0.0.1::443`, a random loopback port): 443 stays free for a proxy on the same machine.

**Behind a proxy**, see [Behind a proxy: the real client address](#behind-a-proxy-the-real-client-address).
**Behind Cloudflare** also check: Icecast (`/stream/low|high`) is an endless audio download through
Cloudflare — its self-serve terms restrict serving audio/video through the proxy and long connections can be cut, so
prefer the HLS output and test Icecast if you use it; SSL/TLS mode "Flexible" (the origin is plain HTTP) or a
Cloudflare Tunnel; Cloudflare reaches an HTTP origin only on ports 80, 8080, 8880, 2052, 2082, 2086, 2095 (a Tunnel
on any); WebSockets on; request bodies up to 100 MB on Free/Pro (library uploads go up to 200 MB); no "Cache
Everything" on `/hls/*`.

### Behind a proxy: the real client address

Behind your own proxy every request reaches Caddy from the proxy. Unless told otherwise the station then sees the
proxy's address for everyone: HLS listeners are told apart by address + User-Agent, so the count comes out low; the
login and api rate limits are shared by everyone; the audit log records the proxy for failed logins.

`TRUSTED_PROXIES` (webserver) fixes that: the addresses your proxy connects from, comma-separated IPs/CIDRs, or
`private_ranges` (every private IPv4/IPv6 range). `install.sh` asks for it with the proxy question (`--trusted-proxies`;
default `private_ranges`, for Cloudflare its published ranges plus `private_ranges`, since a Cloudflare Tunnel connects
from `cloudflared`). The webserver's entrypoint turns it into Caddy's `trusted_proxies` with `trusted_proxies_strict`:
for a request from a trusted address the client is read from `X-Forwarded-For` **right to left**, skipping trusted
hops, so a value the visitor put at the left is never taken. Caddy hands that client to the api as the only
`X-Forwarded-For` entry (the api trusts exactly one hop) and writes it to the playlist log the listener count reads.
From any other address nothing changes. Unset = today's behaviour.

- **Only list addresses that only your proxy uses.** Whatever connects from a trusted address can claim any client
  address. `private_ranges` is convenient for a proxy on the same host (Docker hands a same-host connection over from
  a private gateway address) or on the LAN, but it trusts every LAN machine that can reach the station directly; name
  the proxy's own address when that matters.
- The proxy must set or append `X-Forwarded-For` (Traefik, nginx with `proxy_add_x_forwarded_for`, Caddy, HAProxy with
  `option forwardfor` and Cloudflare do).
- Check it: `docker compose logs webserver` prints `Trusting X-Forwarded-For from: …` on start; a failed login in
  **Settings → Audit Log** shows the client address it recorded.
- Cloudflare's ranges change rarely (<https://www.cloudflare.com/ips/>); re-run `install.sh --trusted-proxies …` or
  edit the value when they do.
- An invalid entry stops the webserver with a message naming it.

### Data in a host directory

By default the database and the media library live in the Docker volumes `pg_data`, `garage_meta` and `garage_data`.
To keep them where your backups already look, answer the script's "Data directory" question (or `--data-dir DIR`):
it creates `DIR/postgres`, `DIR/garage-meta` and `DIR/garage-data` and records them as `PG_DATA_DIR`,
`GARAGE_META_DIR` and `GARAGE_DATA_DIR` (absolute paths; without `install.sh`, set those three yourself). When Docker
runs on another machine than the script, answer "n" to "Create it on this machine?" (or `--no-create-data-dir`): the
path must then be absolute, the script neither creates nor checks it, and Docker creates the folders on the Docker
host at the first start (it must be empty or missing there). Only for a
**new** install: the script refuses a non-empty directory and refuses to change it on a re-run, because nothing is
moved — the stack would start with an empty database and library. To move an existing install: stop it
(`docker compose stop`), copy the volumes' contents into the three directories keeping ownership (e.g.
`docker run --rm -v <project>_pg_data:/from -v DIR/postgres:/to alpine cp -a /from/. /to/`, the same for both Garage
volumes), set the three variables, `docker compose up -d`. Back the directory up with the stack stopped, or use
`pg_dump` for the database (a copy of a running Postgres directory may not open). The directory must allow `chown`
(the containers hand it to their own users: Postgres to uid 70, Garage to 1000), so no NFS with root squashing.

### Portainer (and other "paste a compose file" tools)

Two equivalent ways — pick one:

1. **Compose + variables.** Stacks → Add stack → Web editor: paste `docker-compose.yml`. Under _Environment variables_
   use **Load variables from .env file** and pick the `.env` the script generated (or type the variables in by hand —
   the header of the compose file lists every required one with the command that generates it).
2. **One self-contained file.** Choose "inside docker-compose.yml" (`--settings compose`, or `--single-file`): every
   value is written _into_ `docker-compose.yml`, so that one file is everything you paste — no variables to load. It
   contains secrets, so treat it like a password file. No `.env` is written; the script's next run reads the values
   back from the `# setting:` block at the top of that file.

You can also skip the script entirely: download `deploy/docker-compose.yml`, set the required variables listed at its
top (note the fixed formats of the Garage S3 key) and deploy.

### Upgrading

```bash
cd <dir> && docker compose pull && docker compose up -d
```

`IMAGE_TAG` in `.env` selects what you run: `latest` (newest release, the default), a pinned release such as `0.1.0` or
`0.1`, or `edge` (newest `main` build). Database migrations are applied automatically on start. To also pick up a
changed compose file, re-run `install.sh` in the same directory first — it refreshes `docker-compose.yml` and **keeps**
every value already in `.env` or in the compose file's settings block (including any variables you added yourself). In Portainer: update the stack with
"Re-pull image and redeploy".

**Upgrading from 0.6.x to 0.7.0 (independent outputs).** Nothing is required and nothing changes on air; no `.env`
change and no new image. The database migrations turn the 0.6 output switch into two Enabled flags
(`20261211120000_independent_outputs`: `outputMode = HLS` becomes HLS on / Icecast off, `ICECAST` the opposite), copy the
shared codec and bitrates to the Icecast settings and drop `outputMode`; `20261212120000_listener_split` fills the new
per-output split of every old listener minute from its `source` (an Icecast minute is all Icecast, every other minute
all HLS) and then drops `source`. Take the new compose file (re-run `install.sh`, or update the stack in Portainer):
the encoder's container healthcheck changed to read `/run/encoder/healthy`, which also holds with no output enabled. With
the old compose file and the new encoder image the container is merely reported *unhealthy* (Docker restarts nothing)
whenever HLS is off. The api, encoder and panel are written to read each other's old and new messages during the
rolling recreate (0.6 heartbeats, settings and listener counts are converted on read, and the api still sends a 0.6
encoder the flat settings it understands; checked by unit tests only), but a 0.6 encoder can run only one output, so
finish the upgrade in one `docker compose pull && docker compose up -d`. To run both outputs afterwards: Settings → Stream Settings, switch the
other one on (Icecast needs its two passwords, see below), *Save*, *Apply and Restart*. The panel's single Output
switch is gone: to stop one output switch it off the same way.

**Upgrading from 0.5.x to 0.6.0 (Icecast output).** Nothing is required: the station stays on HLS and nothing in
`.env` has to change. To be able to use the Icecast output:

1. Take the new compose file. It adds a seventh image, **`icecast`** (pulled automatically), and the service of the
   same name, always running, with no published port. Re-run `install.sh` in the install directory: it refreshes
   `docker-compose.yml`, **generates** the two new secrets `ICECAST_SOURCE_PASSWORD` and `ICECAST_ADMIN_PASSWORD`
   (`openssl rand -hex 24`) and keeps everything else already in `.env`. By hand or in Portainer, add the two
   variables yourself (any value; each once) and, if you copied the compose file, the `icecast` service and the new
   `environment:` entries of `api` and `encoder`.
2. `docker compose pull && docker compose up -d`. The `webserver` image carries the new `/stream/low` and
   `/stream/high` routes; the encoder and api pick the secrets up on that recreate.
3. In **Settings → Stream Settings** switch *Icecast* on (since 0.7.0 HLS can stay on; in 0.6 the switch was
   exclusive), *Save*, then *Apply and Restart*. The Icecast output stays unavailable (its switch is disabled) while
   either password is empty — HLS is never affected.

Optional: `ICECAST_MAX_LISTENERS` (default `1000`). Going back is the same three clicks with Icecast switched off. The
`/stream/*` links stop while Icecast is off, and `/master.m3u8` stops while HLS is off.

### Things to know

- **Volumes hold everything**: `pg_data` (database), `garage_meta`/`garage_data` (media library), `caddy_data`
  (certificates). Back those up; never `docker compose down -v`. The first three can be host directories instead
  (see [Data in a host directory](#data-in-a-host-directory)).
- **Secrets are fixed at first start.** Changing `POSTGRES_PASSWORD`, the S3 key or the Garage secrets afterwards does
  not update an initialized volume — see the "Rotated a password…" entry under [Troubleshooting](#troubleshooting).
  Postgres/Redis passwords are embedded in connection URLs, so keep them URL-safe (the generated hex ones are).
- **Admin password.** `SEED_ADMIN_PASSWORD` only applies when the admin user is first created. Lost it, or locked
  every admin out? Set `SEED_ADMIN_RESET_PASSWORD=true` (and the password you want) for one start, then set it back
  to `false` (or remove it): the seed runs on every start, and while it is `true` each start resets the password,
  re-activates the account, restores role ADMIN and logs that admin out everywhere. See
  [Users and permissions](#users-and-permissions).
- **Ports.** Only the `webserver` (Caddy) publishes ports: `WEBSERVER_HOST_PORT` (80) and `WEBSERVER_HTTPS_PORT` (443;
  without a domain `install.sh` sets `WEBSERVER_HTTPS_PUBLISH=127.0.0.1::443` so nothing is opened on the host). Everything else stays on internal networks. The bundled
  `icecast` service publishes nothing in a deployment; listeners reach it only through Caddy's `/stream/low` and
  `/stream/high`. (The dev stack maps its status pages to `127.0.0.1:8100`, loopback only.)
- **Icecast secrets.** `ICECAST_SOURCE_PASSWORD` and `ICECAST_ADMIN_PASSWORD` are optional (generated by
  `install.sh`). Rotating them is cheap — Icecast keeps no state: change both in `.env`, then
  `docker compose up -d icecast api encoder`.
- **`PUBLIC_BASE_URL`** must be the origin users actually open: it drives the `ws(s)://` NATS URL handed to the control
  panel and the absolute listener URLs (`GET /public/stream`, Stream Settings → Listener URLs), and its scheme decides the auth cookies' `Secure` flag (`https://…` = Secure; override with
  `COOKIE_SECURE=true|false`).
- **External S3.** Garage can be swapped for any S3-compatible provider by setting `S3_ENDPOINT`, `S3_REGION` and the
  credentials — the API uses the AWS SDK v3 with `forcePathStyle`, not a Garage-specific client (then drop
  `garage`/`garage-init` from your copy of the compose file; `api` depends on `garage-init`).
- **Customising Caddy.** The Caddyfile is baked into the `webserver` image. For a one-off change, mount your own over
  `/etc/caddy/Caddyfile`; for a lasting one, change `apps/webserver/Caddyfile` and build your own images (fork +
  `IMAGE_REGISTRY`). The System Status page's "Web server routing" diagram is a typed mirror of the Caddyfile's
  `handle`/`handle_path`/`redir` directives (`apps/control-panel/src/lib/webRouting.ts`); adding, removing or
  renaming one there without updating that table fails `webRouting.test.ts`.

### Image publishing (GitHub Packages)

[`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml) builds seven images for `linux/amd64` and
`linux/arm64` (each on its native runner, no emulation) and pushes them to
`ghcr.io/spectado/pure-online-radio/<name>`:

| Image         | Built from                              | Contents                                                              |
| ------------- | --------------------------------------- | --------------------------------------------------------------------- |
| `api`         | `apps/api/Dockerfile`                   | Express API; also runs the migrations + seed (`api-migrate` service)  |
| `encoder`     | `apps/encoder/Dockerfile`               | ffmpeg/GPAC HLS encoder                                               |
| `webserver`   | `apps/webserver/Dockerfile`             | Caddy + Caddyfile + the built player and control panel                |
| `nats`        | `infra/docker/nats/Dockerfile`          | NATS with the auth/websocket config template                          |
| `icecast`     | `infra/docker/icecast/Dockerfile`       | Icecast 2.5 with the config template (Icecast output)                 |
| `garage`      | `infra/docker/garage/Dockerfile.server` | upstream `dxflrs/garage` + this stack's `garage.toml`                 |
| `garage-init` | `infra/docker/garage/Dockerfile`        | one-shot storage bootstrap                                            |

| Trigger            | Tags                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------- |
| push to `main`     | `edge`, `sha-<short sha>` (built)                                                        |
| tag `vX.Y.Z`       | `X.Y.Z`, `X.Y`, `latest` on the images `main` built for that commit (retagged, not built) |
| pull request       | build only, nothing pushed                                                               |

Cutting a release: tag a commit **on `main`** and push the tag (`git tag -a v0.1.0 -m v0.1.0 && git push origin
v0.1.0`). The tag run builds nothing: it waits (up to 60 minutes) for `main`'s run of that commit, gives its
`sha-<short sha>` images the version tags, so `:0.1.0` has the same digest as that commit's `:sha-…` (and `:edge`
until the next push), and creates a **GitHub Release** with the CHANGELOG section of that version and a table of
every image (package link, pull command, digest). `latest` moves only for the newest stable version; a tag with a
suffix (`v1.0.0-rc.1`) gets only its own tag and a pre-release. A tag on a commit that is not on `main` fails. To
redo a release (a failed tag run, or a tag pushed before releases were automated), run the workflow by hand
(Actions → Docker images → Run workflow) with `tag` set to e.g. `v0.8.2`. **`latest` does not exist until the first
`v*` tag is pushed** — until then deploy with `IMAGE_TAG=edge`. After the very first workflow run, check each package's visibility
on GitHub (organization → Packages → package → Package settings → Change visibility → Public); a package that stays
private cannot be pulled anonymously. Forks publish under their own `ghcr.io/<owner>/<repo>/…` — point a deployment at
them with `IMAGE_REGISTRY`.

### Building from source instead

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

For running a checkout without the published images. `docker-compose.prod.yml` is never auto-merged — it adds
`restart: unless-stopped` policies and `NODE_ENV=production` on top of the development base file. This path keeps the
development layout: it needs the full `.env` from `.env.example` (replace every `change-me` — since 0.8.0 the api,
the encoder and the seed refuse to run in production with them, see [Security](#security) — and generate the Garage keys),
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
  api routes (authenticated in the panel; the now-playing cover for listeners uses the public
  `/public/songs/:id/cover-art`, like the station logo and podcast images), and the encoder only receives presigned GET URLs that name the internal `S3_ENDPOINT`
  (`http://garage:3900`, region `garage`, path-style), fetched inside the Docker network. (Podcast episodes are the
  one thing on air that is *not* in Garage — only their cover images are copied there; see [Podcasts](#podcasts).)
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

## Podcasts

A podcast is an RSS feed added on the control panel's **Podcasts** page. Decisions and trade-offs:
[ADR-0010](docs/adr/0010-podcast-episodes-are-streamed-directly-from-the-publisher-s-enclosure-url-not.md).

- **Ingest** (`apps/api/src/modules/podcasts/`): the api fetches the feed on create, every
  `refreshIntervalMinutes` (`scheduler/podcastRefreshScheduler.ts`, conditional GET) and on demand. Episodes are
  diffed by `<guid>` (an item without one is identified by its enclosure URL, or — when that URL carries a query
  string, often a per-request tracking token — by the URL path + title + pubDate). An episode that leaves the feed is
  marked unavailable, not deleted: rotations skip it, but it can still be queued by hand ("Show episodes no longer
  in the feed"); the newest 1000 such episodes are kept, older unreferenced ones are pruned. Episodes sharing a
  pubDate are ordered as the feed lists them (their stored dates are nudged 1 ms apart). Only the cover image is
  copied to Garage; episode audio never is.
- **Queueing**: a clock-wheel step or schedule-rule item with `mediaKind = PODCAST` picks `LATEST`,
  `SECOND_LATEST` (newest − 1) or `RANDOM`; a schedule-rule item or a manual add can also name a fixed episode. Each
  has a **skip if already played** toggle: when the resolved episode has already *aired* (a `PlaybackHistoryEntry`
  exists), the item is skipped — never replaced by an older episode. A pending row planned for later does not count
  as aired (the fill engine only uses that for its own plan-time de-dup). Dynamic picks are re-resolved when the
  encoder claims the row, so "latest" means latest at air time.
- **On air**: the claim hands the encoder a signed URL of `GET /internal/podcast-episodes/:id/stream` — the api
  streams the publisher's enclosure through `safeFetch` (private-network guard on every redirect hop), forwards byte
  ranges, and refuses live streams (`icy-*` headers) and playlists. ffmpeg runs with `-max_redirects 0` and a demuxer
  whitelist. A podcast plays to its natural EOF (never crossfaded); its duration is only the feed's claim
  (`itunes:duration`) or an estimate, so now-playing always flags it `durationEstimated` — the dashboard switches to
  elapsed time past it, and ASAP external streams wait for the episode to end instead of cutting it. Backstops: a
  stall watchdog (25 s without audio), and `duration + max(10 min, 25 %)` (estimated durations: 3× within
  90 min–4 h).
- **Failures**: a stream that never produces audio (publisher 503, DNS failure, refused URL) is skipped at once (a
  second failure in a row backs off), surfaced as an encoder warning, and reported back
  (`POST /internal/playback/failed`): its history row is dropped and the queue row marked `SKIPPED`, so skip-if-played
  rules don't treat it as aired.

## Users and permissions

Since 0.4.0 every write in the api is guarded by a **permission key**; decisions:
[ADR-0014](docs/adr/0014-v0-4-0-multi-user-per-user-permission-keys-with-admin-superuser-per-request-db.md), full
spec `docs/briefs/v0.4.0-multi-user.md`.

- **Roles.** `ADMIN` is a superuser: it implicitly holds every key, including keys added in later versions.
  `MANAGER` holds exactly the keys stored on the user (`User.permissions`, a text array validated by the shared Zod
  enum; unknown keys are ignored). Code-only templates (Admin, Station manager, Program director, Presenter, Music
  editor, Read-only) pre-fill the user dialog; they are not stored, so editing a template never changes a user.
- **Keys** (`packages/shared-types/src/auth/permissions.ts`, grouped as `PERMISSION_GROUPS`):
  `library.{music,jingles,ads,voicetracks}.{upload,edit,delete}`, `library.podcasts.{subscribe,edit,delete}`,
  `library.categories.manage`, `queue.manage`, `playout.control`, `scratchpad.play`, `scratchpad.edit`,
  `rules.manage`, `relays.manage`, `live.broadcast`, `live.manageOthers`, `settings.station`, `settings.stream`,
  `system.view`, `users.manage`, `audit.view`, `reports.view` (0.5.0: the airplay report; in the Admin and
  Station manager templates; the 0.5.0 migration gives it to every MANAGER that holds `audit.view`).
- **Reads are open** to every logged-in user (library, previews, queue, schedule, wheels, live-mic state,
  monitor), except `GET /settings/stream` (`settings.stream`) and `GET /status` (`system.view`).
- **The route table.** Every route is registered with its guard as the first handler (`allow(...)`,
  `allowAny(...)`, `authOnly()`, `publicRoute()`, `internalBearer()`/`internalSigned()` in
  `apps/api/src/middleware/routeAccess.ts`). The reviewed matrix lives in `apps/api/src/routePermissions.ts`;
  `routeAccess.test.ts` fails if a route has no guard or differs from it, and calls every guarded route as a user
  lacking the key (expects 403). Plain `app.use(...)`/`router.use(...)` middleware bypasses the per-route guards,
  so it must be wrapped in `reviewedMiddleware(...)` (helmet, cors, parsers, logging, rate limit, error handler);
  any other `use` layer is reported as an unguarded endpoint and fails the test. Rules that depend on the request are checked in the handler:
  - `PATCH /library/{songs,jingles,ads,voice-tracks}/:id` with an audio `file` needs that kind's `upload` as well as
    `edit` (an edit-only user cannot swap the audio; cover art is an edit).
  - `POST /queue/jingle/play`: `queue.manage` fires any jingle, `scratchpad.play` only jingles on the scratch pad.
  - `PATCH /settings/station`: changed planning/default-mix fields need `rules.manage`, changed
    name/description/links/logo/time format/time zone need `settings.station` (unchanged echoed values don't count).
  - Live mic: every write needs `live.broadcast`; replacing or stopping **someone else's** session also needs
    `live.manageOthers` (your own session, in any tab, needs only `live.broadcast`). Ownership comes from the api's
    own `sessionId → userId` map, filled when `POST /live-mic/session` issues the session, with the encoder-reported
    `userId` as the fallback (after an api restart); a session nobody knows the owner of counts as someone else's.
    `POST /live-mic/stop` stops **every** session on air and needs `live.manageOthers` unless they are all yours.
    See [Several presenters on the live mic](#several-presenters-on-the-live-mic).
- **Enforcement.** Tokens carry only `{id, typ, sv}`. `requireAuth` reads the user by primary key on **every**
  request (role, permissions, `isActive`, `sessionVersion`) — no cache — so a permission change or deactivation
  applies on the next request. `sv` must equal `User.sessionVersion` in both the access and the refresh token;
  bumping it (password reset, deactivation, role change, seed reset) logs the user out everywhere.
  `GET /auth/me` returns `{id, username, displayName, role, permissions}`, with ADMIN expanded to every key.
  A refused request answers `403 {"error":"forbidden","required":[...keys],"mode":"all"|"any"}`.
- **Upgrade from 0.3.x.** Every existing MANAGER was given every key except `users.manage`, `audit.view` and
  `settings.stream`; ADMINs need nothing. Tokens from before 0.4.0 carry no `sv` and are refused, so **everyone logs
  in once after the upgrade**.
- **Upgrade to 0.5.0.** The migration gives the new `reports.view` only to existing MANAGER users that hold
  `audit.view`; everyone else does not see Reports until an admin grants it in **Settings → Users**. Because the
  Station manager template gained `reports.view`, a user created from the old template (without it) now shows as
  **"Custom"** in the user dialog. Both are intended; applying the template again (or ticking `reports.view`) makes
  them match.
- **Lockout recovery.** Set `SEED_ADMIN_RESET_PASSWORD=true` for one start (deploy) or run the seed (dev, see
  Getting started): it resets the seeded admin's password, re-activates it, restores ADMIN, removes its second factors
  and bumps its session version. Set it back to `false` afterwards.
- **Known limitation.** Permissions gate HTTP only. The browser's NATS credential is shared and subscribe-only, so
  every logged-in user can read the whole status/control stream. Nothing can be published with it. Since 0.8.1 a
  new websocket is let through to NATS only for a browser with a live session (Caddy `forward_auth` to
  `GET /realtime/authorize`), so the password alone is no longer enough for a deactivated or logged-out user.
- **User management** (Settings → Users, `users.manage`): `GET/POST /users`, `PATCH /users/:id` (display name,
  role, permissions, active, password reset) and `POST /users/:id/logout-everywhere`. The dialog pre-fills from a
  template and shows the keys grouped; keys you may not grant are locked. There is **no delete**: authorship columns
  point at users, so a user is **deactivated** instead — that logs them out at once and stops their live-mic session
  (so does taking `live.broadcast` away). The stop is best effort until the multi-mic phase (P5) adds the api-side
  `sessionId → userId` map: it uses the api's mirror of the encoder state, and every session the mirror newly learns
  of (a start still being confirmed, or what is on air right after an api restart) is re-checked against the
  database and stopped if its user is inactive or lacks `live.broadcast`, and every reported session is checked
  again every 15 s, including its issuing session version
  (`apps/api/src/modules/users/liveMicRevocation.ts`). Rules (`apps/api/src/modules/users/userPolicy.ts`, amendment 1):
  - only an ADMIN may create or edit an ADMIN, change anyone's role, or grant `users.manage`;
  - anyone else may grant only keys it holds itself, and may reset the password of, reactivate, remove keys from,
    deactivate or log out only a user whose every key it could grant itself — never a peer holding `users.manage`
    or a user with keys it lacks, since it could then log in as them or switch them off (the dialog hides the
    password field and disables those controls there; removing and deactivating since 0.8.1);
  - nobody may deactivate themselves, drop their own ADMIN role, remove their own `users.manage` or reset their own
    password here (use change password);
  - at least one **active ADMIN** must remain (`409`). Every change runs in a `SERIALIZABLE` transaction that
    re-reads the target and re-counts the active ADMINs; a write conflict (Prisma `P2034`) is retried up to 3 times.
  Escalation attempts answer `403 {"error", "keys"?}`, lockout attempts `409`; both are audited
  (`user.createDenied`, `user.updateDenied`, `user.logoutEverywhereDenied` with the error, refused keys and the
  names of the fields sent). An empty `PATCH` body is a `400`; a `PATCH` that changes nothing writes no audit row.
- **Your own account** (the user menu in the top bar): **Change password** (`POST /auth/change-password`, needs
  the current password, throttled like login: 10 failures / 15 min per user) logs out every *other* session and
  re-issues this browser's cookies within the same login (its deadline stays); **Account security**
  (`/account/security`) holds the second factors, see [Two-step login and passkeys](#two-step-login-and-passkeys); **Log out everywhere** (`POST /auth/logout-everywhere`) ends every session
  including this one; both also end your live-mic session. Plain **Log out** (`POST /auth/logout`) revokes this
  login on the server (0.8.1), not just the browser's cookies.
- **Rate limits on `/auth/*`** (`apps/api/src/middleware/rateLimit.ts`; every route has one, `authRateLimits.test.ts`
  fails otherwise). Password and code steps count failures (above and in
  [Two-step login and passkeys](#two-step-login-and-passkeys)); on top of that every logged-in `/auth/*` route allows
  120 requests per user per 5 minutes, and `/auth/refresh`, `/auth/logout` and `/auth/config` 300 per address per
  5 minutes. A refused refresh (`429`) does not log anyone out. The limits are kept in the api's memory, so a restart
  resets them.
- **Rate limit on every other logged-in route** (`createApiRateLimit` in `rateLimit.ts`, mounted in `app.ts`):
  3000 requests per user per 5 minutes, counted by the user of a valid access token (so colleagues behind one office
  address do not share it), else by the address. `/auth/*` and `/public/*` have their own limits; `/internal/*` (the
  encoder) and `/healthz` are never limited. A refused request is a `429`, never a logout.
- **Audit log** (Settings → Audit Log, `GET /audit?userId&action&from&to&page&pageSize`, `audit.view`). The api
  writes an `AuditEvent` for logins (failed ones with the username cut to 64 characters and no user id; login is
  throttled per IP+username — 10 failures / 15 min — and per IP — 50 failures / 15 min — and a throttled attempt
  writes no row), password
  changes, user and permission changes (what changed, never the password), and — automatically, from the
  `allow()`/`allowAny()` guards (`apps/api/src/lib/audit.ts`) — every **successful** permission-guarded write:
  uploads, edits, deletes, queue, playout, schedule, clock wheels, settings, relays, live mic. Generic events are
  named `<target>.<verb>` (`song.delete`, `queue.skip`, `stationSettings.update`...) and record the **names** of
  the fields sent (`meta.fields` = fields *submitted*, not a diff: the panel often sends whole forms, so unchanged
  fields appear too), never their values, plus uploaded file names and batch ids. The live music-level fader is not
  logged. An `action` filter ending in `.` is a prefix (`song.`). Events older than **90 days** are pruned hourly
  by the api scheduler. Encoder commands keep their own `CommandAuditLog`.
- **The control panel follows the permissions** (a UI hint only — the api decides). `GET /auth/me`'s
  `permissions` drive `apps/control-panel/src/lib/permissions.tsx`: `useCan(key | key[])`, `<Can perm>`,
  `gateProps(allowed, key)` and the `RequirePermission` route element. The rules:
  - **Pages** the api refuses to read are hidden from the nav and replaced by a "No permission" panel if opened by
    URL: Stream Settings (`settings.stream`), System Status and Listeners (`system.view`), Users (`users.manage`), Audit Log
    (`audit.view`), Reports (`reports.view`). A nav group with no visible entry disappears. Every other page stays readable.
  - **Whole sections** the user can do nothing with are **hidden**: Quick Add (`queue.manage`), the podcast
    subscribe form (`library.podcasts.subscribe`), the voice-track recorder (`library.voicetracks.upload`), the
    category create forms incl. the inline one in the library dialogs (`library.categories.manage`), and the
    Dashboard's Mic ready / ON AIR buttons and mic settings (`live.broadcast`) — these stay visible while this tab
    still holds the microphone (Mic ready, a mic test, its own broadcast), so it can always be closed; and when a
    refreshed `/auth/me` drops `live.broadcast`, the panel releases Mic ready and stops a running mic test itself
    (a broadcast already on air is left to the api).
  - **Inline actions** are **disabled with a tooltip** naming the missing key: upload/edit/delete per library kind
    (and "Replace audio file" in the edit dialogs needs the kind's `upload`), Add to queue / Play next / remove /
    clear rotation and drag-reordering (`queue.manage`; the lists become static), Next and the AUTO/MANUAL toggle
    (`playout.control`), the Dashboard scratch-pad buttons (`scratchpad.play` or `queue.manage`), schedule rules,
    clock wheels and voice-track scheduling (`rules.manage`), external streams (`relays.manage`), and live mic
    Stop/Replace per presenter — your own session (another tab) needs `live.broadcast`, someone else's
    `live.manageOthers`.
    Settings pages without their key (Station: `settings.station`, Queue Rules: `rules.manage`, Scratch Pad:
    `scratchpad.edit`) show a "Read only" note and a disabled form.
  - **A 403** gets the message "You don't have permission to do that." (plus the api's explanation for the
    in-handler rules) in the page's own error toast, or as a toast of its own for actions without error handling;
    it also re-reads `/auth/me` at once (not subject to the focus throttle below). The panel re-reads `/auth/me`
    when the tab regains focus (throttled to one call per 5 s) and on the 10-minute token refresh, so permission changes
    show up without a re-login.

### Several presenters on the live mic

Up to **4** presenters (`LIVE_MIC_MAX_SESSIONS`, a code constant in `packages/shared-types/src/live-mic/protocol.ts`
— deliberately not an env var or setting) can be on air at once, each from their own browser, and the encoder sums
their voices. This supersedes the single-session rule of ADR-0002 dec. 5 and the single-session assumption of
ADR-0007/0011; the decision is recorded in [ADR-0018](docs/adr/0018-several-live-mic-sessions-at-once.md) (the
brief's "ADR-0016"; that number was already taken).

- **One session per user.** Going on air in a second tab or on another device **replaces your own** session (the old
  tab gets `ending "replaced by your new session"` and close code 4008 `sessionEnded`); nobody else is affected. There
  is no "take over" flag any more for your own session.
- **The cap.** When 4 *other* presenters are on air, `POST /live-mic/session` answers **409**
  `{reason:"capReached", max, sessions:[…]}` and the ON AIR button reads **Mic full**. A user with
  `live.manageOthers` can **Replace** one of them (`{replaceSessionId}`; the replaced presenter gets
  `ending "taken over"`). Sessions that are only `ending` (draining their tail) never count.
- **Stopping.** Your own session: `POST /live-mic/session/:id/stop` with `live.broadcast` (also the panel's pagehide
  keepalive stop). Someone else's: the same route with `live.manageOthers`. `POST /live-mic/stop` = stop everyone.
- **Tails.** A new session of the same user waits for that user's previous tail to play out (no cut, no overlap of
  one person's two tabs); another presenter's tail never holds anyone back. `micPlayoutLagMs` (the song-change wait)
  takes the maximum over every session.
- **Mixing.** Every presenter is one MicSource with its own ffmpeg Opus decoder and jitter buffer, summed at unity —
  except that while **two or more deliver audio at once** the mic sum gets **−3 dB** of headroom (ramped over one
  20 ms frame; `MULTI_MIC_HEADROOM_DB` in `apps/encoder/src/core/mixer.ts`). The master limiter (ceiling 0.98) still
  catches the rest; the music duck holds while any presenter delivers.
- **Who is talking.** The encoder publishes `radio.encoder.status.live.levels` — `{ts, sessions:[{sessionId, userId,
  talking}]}` — evaluated every 500 ms from each presenter's *on-air* peak (talking = at least −40 dBFS within the last
  1 s), sent only when a flag or the session list changes, and once with an empty list after the last session ends.
  It is separate from `live.state` so the level cadence never churns session state. Display only.
- **Panel.** The Dashboard lists every presenter (Stop / Replace per row, a red dot that pulses while they talk, "you"
  and "(another tab)" for your own sessions); the sidebar ON AIR box lists everyone with a stop button each; presence
  chips are red for every presenter on air and pulse while that one is talking.
- **Echo and latency — the real limits.** Each voice reaches the mix ~0.9 s late (ADR-0011), and presenters hear
  each other only through the public stream (several seconds of HLS delay on top). This is **turn-taking** radio, not
  a conversation; for real back-and-forth use an external talkback (phone, Jitsi) on headphones. **Headphones are
  mandatory:** a presenter listening to the stream on speakers re-airs everyone ~1 s later. The panel shows a warning
  to anyone on air (or with Mic ready) while someone else is on air, and the header monitor now asks for the "I'm on
  headphones" confirmation before the **Stream** monitor is turned on while **any** session is on air (before: only
  while this tab was on air). **One room = one session:** two open mics in the same room produce slapback/comb
  filtering — put several mics through a hardware or USB mixer into one browser.
- **Contract.** `live.state`, the heartbeat's `live` and `GET /live-mic/state` carry only `sessions[]`; the heartbeat
  always carries `activeSlots.micSessions`. The pre-0.4.0 single `session`, the `takeOver` flag and the 409 `active`
  field were removed after 0.5.0, so a 0.3.x encoder no longer works with a current api (or vice versa): update all
  images together.

### Presence (who is online)

The top bar shows how many users are logged in to the control panel, a chip per user and a popover listing everyone
with what they can do. Display only — nothing here is used for authorization (amendment 12), and every logged-in
user sees everyone's abilities.

Design and trade-offs: [ADR-0017](docs/adr/0017-presence-transport-http-heartbeat-into-redis-with-ttl-full-snapshots-on-radio-control-presence.md).

- **Heartbeat.** Each panel tab sends `POST /presence/heartbeat {tabId, micReady: "off"|"warming"|"ready"}` every
  15 s and at once when its Mic ready state changes (`apps/control-panel/src/lib/presenceStore.ts`; `liveMicStore`
  reports the change). The 15 s clock runs in a tiny inline Web Worker, because Chrome's intensive throttling runs
  main-thread timers of a long-hidden tab only once a minute (longer than the TTL); without Worker support it falls
  back to `setInterval`. On `pagehide` it sends `DELETE /presence/:tabId` with `keepalive` and stops heartbeating
  until a back/forward-cache restore (so a late beat can't re-create the closed tab), and on logout it leaves before
  the session cookie is cleared. `tabId` is random per page load (`[A-Za-z0-9_-]`, max 64), so a reload is a new tab.
  All three presence routes are auth-only and not audited. At most 20 open tabs per user
  (`PRESENCE_MAX_TABS_PER_USER`): a heartbeat from a further new tab gets 429.
- **Storage** (`apps/api/src/modules/presence/presenceStore.ts`): Redis `presence:tab:<userId>:<tabId>` (`{micReady}`,
  `EX 45`) plus the `presence:index` sorted set (score = expiry). A tab that misses three heartbeats is gone.
- **Snapshot.** `GET /presence` and the `radio.control.presence` broadcast carry the same full, idempotent object:
  `{ts, users:[{userId, username, displayName, role, canControl:{playout, queue, live}, tabs, micReady}]}`. Tabs of
  one user are merged (`tabs` counts them; `micReady` is the most ready one). Name, role and abilities
  (`playout.control`, `queue.manage`, `live.broadcast`) are read from the database, not the token, and inactive users
  are left out. The api publishes at once when a tab joins, leaves or changes Mic ready, and a sweeper on the api
  scheduler (every 5 s) expires stale tabs and republishes whenever the snapshot changed — so a permission or name
  change shows within 5 s. Only changed snapshots are published (the `ts` is not compared).
- **Revocation.** Deactivating a user, or "log out everywhere" (theirs or by an admin), and a password reset or role
  change by an admin remove all of that user's tabs at once; their next heartbeat is refused (401). A heartbeat
  already past the auth check re-reads the user's session version after its write and removes its tab again (401),
  so a revoked user can't reappear for a TTL.
- **Chips** (brief §4.4): grey = online, amber pulsing = Mic ready warming up, amber = Mic ready, red = ON AIR
  (brighter and pulsing while that presenter is talking, from `live.levels`; red with `!` while reconnecting). A
  green dot marks users who can control the broadcast (playout, queue or live mic). ON AIR is **not** heartbeated:
  the panel joins the snapshot with the encoder's `live.state` sessions on `userId`, and the encoder always wins
  over presence. A session whose user has no open panel tab is not shown as a
  chip (the sidebar's ON AIR box still shows it).
- The panel loads `GET /presence` on start and after every NATS reconnect, and keeps the newest snapshot by `ts`.

## Security

What the stack does to keep a logged-in user, a remote content source or another website from getting further than
they should. Added in 0.8.0 after a security review of the code; each item is covered by unit tests and was checked
against the local development stack, not against a production install. To report a vulnerability, see
[`SECURITY.md`](SECURITY.md).

**No service runs as root, and no image starts as root** (since 0.9.0; briefs
`docs/briefs/v0.8.5-non-root-containers.md` and `v0.9.0-non-root-step2.md`). Every image has a `USER`: `api`, `nats`,
`icecast` and `garage-init` their own unprivileged one, `encoder`, `webserver` (Caddy) and `garage` uid/gid
**1000:1000**. Those three write named volumes (HLS segments, Caddy's certificates and config, the library), and
Docker creates a volume root-owned, as did every image older than 0.8.5, so the compose files prepare them:

- The one-shot **`volume-owner`** service is the only thing that runs as root (`user: "0:0"`, no network). On every
  `up` it hands `garage_meta`, `garage_data`, `hls_output`, `caddy_data` and `caddy_config` to 1000:1000
  (`/usr/local/bin/volume-owner` in the webserver image, from `infra/docker/common/volume-owner.sh`: ownership only,
  nothing is rewritten, a second run finds nothing to do) and exits; `garage`, `encoder` and `webserver` wait for it.
  If a volume cannot be handed over (a read-only mount, a network filesystem that squashes root), it fails with the
  reason and those services do not start.
- The listener log is a tmpfs, so it gets its owner from its mount options (`uid=1000,gid=1000`); the volume is
  called `listener_log_v2` because Compose never changes the options of an existing volume.
- **This needs the compose file of 0.9.0 or later.** The images no longer repair anything themselves. With an older
  file: `garage` fails with "Permission denied" if its volumes are still root-owned (any install that never took
  the 0.8.5 compose file), and the api then cannot start; `encoder` and `webserver` stop with a message that says
  what to do if their volumes are root-owned; and the web server runs **without HLS listener counting** when only
  the listener log is root-owned (the compose files of 0.8.5 and 0.8.6), saying so in its log. Taking the new file
  and `docker compose up -d` fixes each of these; see Troubleshooting.
- 1000:1000 is stored in the volumes and will not change. If you replaced a named volume with a host bind mount,
  that host directory is given to uid 1000 too. `docker compose exec encoder|webserver|garage` is unprivileged; use
  `exec -u 0` for a root shell.

- **Uploaded and fetched media is never trusted for its type** (`apps/api/src/lib/safeMedia.ts`). Cover art, the
  station logo and podcast images are served from the station's own origin, so a file served as `text/html` or
  `image/svg+xml` there would run script as whoever opens it. An image is stored only when its bytes are a JPEG, PNG,
  WebP or GIF, under the detected type: the `coverArt` and `logo` uploads are refused otherwise (`400`), and a
  picture embedded in an audio file's tags or a podcast's cover image that is anything else is left out. SVG is not
  accepted. Every route that serves stored or proxied media sends an allowlisted `Content-Type` (else
  `application/octet-stream`), `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none';
  sandbox`; that also covers objects stored by an older version. The podcast preview proxy no longer passes on the
  publisher's `Content-Type`.
- **Outbound requests** (podcast feeds, images, episode audio) go through `apps/api/src/lib/safeFetch.ts`. Private,
  loopback and link-local addresses are refused before each hop and again at connect time, on the addresses the
  socket is about to use, which closes DNS rebinding.
- **Relay URLs** must be `http://` or `https://`. The API checks the destination when a relay is saved and when it
  starts. The encoder's dedicated FFmpeg decoder checks the resolved address of every TCP connection, including
  redirects, reconnects, and HLS resources. It rejects private, loopback, and link-local destinations by default.
  The decoder allows only the HTTP(S) protocol stack and does not use forwarding proxies.
  Set `RELAY_ALLOW_PRIVATE_NETWORKS=true` for both the API and encoder if you intentionally relay from your LAN.
  The podcast setting is separate.
- **Library files on air**: the encoder's ffmpeg reads a song, jingle, ad or voice track as one http(s) object in
  a plain audio container (`-protocol_whitelist`, `-max_redirects 0`, `-format_whitelist` in
  `apps/encoder/src/sources/queueSource.ts`). An upload that is really an HLS or concat playlist with audio frames
  behind it passes the upload check, but it is no longer followed to the URLs or files it names; such an item fails
  to play and the queue moves on.
- **CORS** (`apps/api/src/middleware/cors.ts`): `/api/public/*` is readable from any origin without credentials;
  every other route sends no CORS headers unless the request's origin is listed in `CORS_ALLOWED_ORIGINS` (empty by
  default). The panel and the station's own player page are same-origin and need nothing; the player embedded on
  another website reads only `/api/public/*` (which also carries `Cross-Origin-Resource-Policy: cross-origin` since
  0.9.0, so its images show there). Before 0.8.0 the api reflected any origin
  with credentials, which let any other site on the same registrable domain or another port of the same host act as
  the logged-in manager. A write (anything but GET/HEAD/OPTIONS) that the browser labels `Sec-Fetch-Site: same-site`
  or `cross-site` is refused with `403` unless its origin is listed, because closing CORS alone does not stop a
  form post or an upload sent from a sibling subdomain. Browsers do not send that header on a plain-http address
  other than localhost, so there this second check does nothing.
- **Live mic slots**: session ids are visible to every logged-in user, so a socket that names a real session but
  never authenticates may not hold a connection slot against the presenter. Only open sockets count against the 32
  slots, and a new connection evicts the oldest socket still waiting for its hello: first one from the same client
  address (more than 2), then one of the same session (more than 3), then any when all slots are taken.
  Authenticated sockets are never evicted. **Not covered:** a flood from several addresses that all name the
  presenter's session can still push the presenter's socket out between its connect and its hello. That can break
  a reconnect, not a session that is connected; closing it needs the token in the websocket handshake.
- **Queue planning is bounded**: `queuePlanningHorizonMinutes` is at most 1440 (24 hours,
  `MAX_QUEUE_PLANNING_HORIZON_MINUTES` in `packages/shared-types/src/dto/station.ts`), checked by the request
  schema and again by the clock-wheel fill engine on the stored value, and the engine never keeps more than
  `MAX_PENDING_CLOCK_WHEEL_ITEMS` (1000) clock-wheel items pending, however many ticks run.
- **Placeholder secrets are refused in production.** With `NODE_ENV=production` the api does not start while
  `JWT_SECRET`, `ENCODER_CALLBACK_TOKEN`, `API_NATS_PASSWORD` or `CONTROL_PANEL_NATS_PASSWORD` still is a `change-me`
  value from `.env.example`, or `JWT_SECRET` is shorter than 32 characters; the encoder refuses its two the same way,
  and the seed refuses to give the admin the password `change-me`. In development the api only prints a warning.
  `deploy/install.sh` always generated random values; this protects an install built from the repository.
  `docker-compose.yml` now also fails with a clear message when one of these variables is missing.
  Since 0.8.1 the api checks the passwords it can see of the services behind it too (Postgres and Redis from
  their URLs, `S3_SECRET_ACCESS_KEY`, `ICECAST_ADMIN_PASSWORD`; the encoder `ICECAST_SOURCE_PASSWORD`), and
  `NODE_ENV=development` only gets the warning while `PUBLIC_BASE_URL` is a development address (unset, localhost,
  a loopback, private or 100.64/10 address, a name without a dot, or a `.local`/`.localhost`/`.test`/`.internal`/
  `.lan`/`.home.arpa` name): on any other address the api refuses to start with a placeholder, whatever `NODE_ENV`
  says. In production the service passwords are refused too: a `POSTGRES_PASSWORD` or `REDIS_PASSWORD` that is
  still `change-me` must be rotated first, and for an initialised database that is more than editing `.env` (see
  "Rotated a password..." under Troubleshooting). Not checked: `GARAGE_RPC_SECRET` and
  `GARAGE_ADMIN_TOKEN` (the api never sees them), and the encoder still goes by `NODE_ENV` alone.
- **Dev only:** the Vite dev servers (published on the LAN on 5173/5174) answer `404` for `/api/internal*`, as Caddy
  does (the path is checked after normalisation).

Fixed in 0.8.1, the low-severity findings of the same review:

- **Log out revokes the login.** Every login has a session id in its tokens; **Log out** puts it on a revocation
  list in Redis through the latest possible expiry of any token for that login. The deadline is set at login and
  also bounds access tokens issued on refresh, so a change to either JWT lifetime cannot shorten revocation.
  Every authenticated request, refresh and new realtime connection checks the list; other logins are unaffected.
  New revocations of older session ids without a signed deadline are kept without expiration, because the expiry
  of their outstanding tokens is unknown. If Redis cannot be reached, the check lets the request through and a
  logout only clears the cookies; both log a warning. Refresh tokens from before 0.8.1 have no session id and are
  refused. (The signed deadline is from 0.8.2; 0.8.1 kept the revocation for `JWT_REFRESH_TTL` from the logout.)
- **The realtime websocket needs a live session.** The NATS credential is still one static, subscribe-only password
  shared by all panel users, but Caddy now asks the api (`forward_auth` to `GET /realtime/authorize`) before it
  lets a websocket through to NATS: no active user on a current, not logged-out session, no connection. A
  deactivated or logged-out user who kept the password can no longer connect. The panel opens the websocket on
  the address it was itself opened on, since the cookies belong to that host. A websocket that is already open
  stays open until it drops, and inside the stream every logged-in user still sees everything (status, presence,
  mic state, listener count): permissions gate HTTP, not the stream.
- **Revoking sessions takes the user off air.** "Log out everywhere" (own or by a user manager), a password change
  and an admin's password reset or role change now also stop that user's live-mic session; the mic websocket has
  its own token, which stayed valid for up to 6 hours. A start that was under way at that moment is stopped as
  soon as the encoder confirms it. Since 0.8.2 those stops are also backed by a durable check: a live session
  carries the `sessionVersion` that authorized it (in `live.start` and in the encoder's `live.state`), and every
  15 s the api compares each reported session with its owner in the database and stops it again, until the
  encoder drops it, when the owner is gone, inactive, without `live.broadcast` or on another session version
  (`sweepLiveSessions` in `apps/api/src/modules/users/liveMicRevocation.ts`). A lost stop or an api restart no
  longer leaves a revoked presenter on air.
- **A user manager cannot weaken someone holding more.** A non-admin with `users.manage` may remove keys from,
  deactivate or log out only a user whose every key it could grant itself, the same rule as for a password reset.
- **Icecast listeners cannot starve the encoder.** `ICECAST_MAX_LISTENERS` is now a listener limit per mount, and
  Icecast's global client limit sits above both mounts together with 16 spare connections for the sources and
  the stats polls.
- An upload the audio parser cannot read at all (a playlist sent as `audio/mpegurl`) is answered with 400, not 500.

Known and not changed: every logged-in user can read, play and download the whole audio library, by the owner's
decision (permissions gate writes, not reads); nobody who is not logged in can reach a source audio file, only the
encoded stream. The live listener count and presence are visible to every logged-in user. NATS's monitoring port
(8222) has no authentication and the compose networks are not `internal`: both are reachable only from inside the
Compose network (the dev override publishes 8222 on `127.0.0.1`).

### Two-step login and passkeys

Since v0.10.0 (brief `docs/briefs/v0.10.0-account-security.md`, ADR-0046). Code: `apps/api/src/modules/auth/`,
contract: `packages/shared-types/src/dto/account-security.ts`, operator help: `docs/help/account-security.md`.

- **Factors.** An OTP app (TOTP: SHA-1, 6 digits, 30 s) and passkeys (WebAuthn, user verification always required). Any
  factor turns the second step after the password on; a passkey also logs in alone. Recovery codes and trusted browsers
  exist only next to a factor.
- **Half-finished login.** After a right password the browser gets only a random id (`pending_login` cookie, 5 minutes,
  single use; the state is in Redis, `loginState.ts`). No token exists before the second step. **Without Redis a login
  that needs a second step, or a passkey, answers `503`**; it never falls back to the password alone.
- **Guessing.** 10 codes per user per 15 minutes over all pending logins, 10 per OTP setup, both counted before the
  check. A code works once (`User.totpLastStep`).
- **At rest.** OTP secrets: AES-256-GCM under a key derived from `JWT_SECRET`, bound to the user. Recovery codes and
  trusted-browser tokens: SHA-256 only.
- **Requirement** (`StationSettings.requireTwoFactor`, `GET/PATCH /settings/security`, change: ADMIN). Applies at the
  next login. A login lasts at most `JWT_REFRESH_TTL`, and a password change does not prolong it. While it is on, the
  last factor, and the last one that still works, cannot be removed.
- **Recovery.** `POST /users/:id/reset-two-factor` (same rules as a password reset) or the seed's admin reset. A
  password reset by an admin does not touch the factors.
- **Passkeys belong to the host name of `PUBLIC_BASE_URL`** and work only on exactly that origin, over HTTPS (or
  `localhost`), never on an IP address. Changing it makes every passkey unusable; changing `JWT_SECRET` makes every OTP
  setup unreadable. Such a factor still counts as one, so the password alone never becomes enough.

## Listener counting

The top bar shows a headphone chip with the number of people listening; the airplay report (0.5.0) uses the same
data per minute and per played item. Design and rejected alternatives:
[ADR-0020](docs/adr/0020-listener-counting-via-caddy-playlist-log-file-tailed-by-the-api.md) (HLS) and
[ADR-0030](docs/adr/0030-listener-counting-in-icecast-mode-polling-admin-stats-open-connections-one-series-tagged-by-source.md)
(Icecast, 0.6.0); the sum of the two since 0.7.0 is
[ADR-0027](docs/adr/0027-v0-7-0-listener-count-is-the-sum-of-the-running-outputs-with-the-per-output-split.md).

- **Two sources, summed (0.7.0).** The count is the **sum** of the outputs the encoder is running, with the split
  kept: `listeners = hls + icecast`. Which outputs run comes from a fresh encoder heartbeat (`outputs.hls.running`,
  `outputs.icecast.running`), else from the saved settings (`settings/activeOutputs.ts`), so it follows what listeners
  actually get, not a saved-but-not-applied change. An output that is off reads 0 and its live set is cleared, so
  nothing stale (HLS clients of the last 60 s, the last Icecast reading) is counted after it was switched off or when
  it comes back. The two definitions differ:
  - **HLS:** a *listener* is a distinct client (client IP + User-Agent) that fetched an HLS playlist (`*.m3u8`,
    status 200/304) within the last 60 s. Every HLS player re-fetches its media playlist every segment duration (a
    few seconds at most), so a playing client is never older than that; `master.m3u8` is fetched once per session.
  - **Icecast:** a *listener* is an **open connection** to `/low` or `/high`, both mounts summed, as Icecast's
    `GET /admin/stats` reports it (`<listeners>` per `<source mount>`). No 60 s window: a player is counted while
    its connection is open and drops out at the next poll after it closes (a paused web player closes it). Two tabs
    or a reconnect overlap count twice; there is no distinct-client keying (Icecast sees only Caddy's address).

  Both count **all** players — the public web player, VLC, apps, the panel's own Stream monitor — not just the web
  player. Both sources keep running all the time (the log tailer below, and the Icecast poll that System Status
  needs anyway); the heartbeat's running flags only decide what is counted. Each minute row stores the total and the
  split (`ListenerSample.listeners`, `peak`, `hlsListeners`, `icecastListeners`; rows from 0.5/0.6 were filled from
  the old `source` column by the migration, so they still add up). The header chip, the charts and the reports show
  the total; the chip's tooltip, System Status ("Now" and the 24 h average), the airplay report's plays view and its CSV
  also show the HLS / Icecast split. The sum is an **approximation**: the two definitions differ (above), and someone
  who plays both outputs is counted twice.
- **Icecast poll** (`apps/api/src/modules/icecast/icecastPoller.ts`). Every 10 s, 5 s after each :00/:10/…
  boundary, the api calls `GET /admin/stats` on `ICECAST_URL` as `admin` (3 s timeout, the password only in the
  `Authorization` header). One poll feeds both the Icecast listener source
  (`listeners/icecastListenerSource.ts`) and the System Status `icecast` component, which reuses a result up to 25 s
  old and otherwise polls on the spot (single-flight, so a status request never doubles a poll in flight and never
  waits longer than the 3 s timeout). The source is **unavailable** after a failed poll (unreachable, timeout, wrong
  password, unreadable XML), with no admin password configured (no request is made at all), or when its last good
  reading is over 25 s old; meanwhile its live count reads 0 and `listenersAtStart` is null (while Icecast runs). The poll
  runs also while Icecast is off (6 small requests a minute), so switching Icecast on has a reading at once.
- **Transport: a shared log file.** Caddy logs `.m3u8` requests (`log_name hls_listeners` in the `@m3u8` block) to a
  named logger that appends one JSON line per request to `/var/log/listeners/playlists.log`, a rolling file
  (≤ 1 MiB, one rolled backup, rolled at least every 10 min, response headers dropped) on the **`listener_log_v2`
  volume** (`listener_log` before 0.9.0): tmpfs, owned by uid 1000 (memory only, 16 MiB cap, never written to disk), mounted read-write on the webserver and read-only
  on the api. The write is a local append, so a stopped, restarting, slow or recreated api never delays or fails a
  playlist response (measured with the api stopped: playlists 200 in ~2 ms), and there is no address for Caddy to
  resolve, so an api recreated onto a new IP keeps counting with no webserver restart. A network log writer was
  rejected for exactly those two reasons: UDP resolved `api` once and silently lost every line after the api moved
  to a new IP, and TCP blocks the request on a slow or vanished api (measured: every playlist request hung) — see
  ADR-0020. Playlist requests therefore don't appear in the webserver's stdout access log; segments and everything
  else still do.
- **HLS collector** (`apps/api/src/modules/listeners/`). The api polls the file every second (`logTailer.ts`, like
  `tail -F`): it starts at the file's **end** (older lines predate the process), follows a roll (drains the renamed
  file, then reads the new one from its start), restarts at 0 after truncation, reads at most 4 MiB per poll and
  drops lines over 64 KiB. It parses each line and keys the client as a truncated
  `sha256(salt + client_ip + User-Agent)`. **IP addresses and User-Agents are never stored or logged by the api**
  (the raw lines only live in Caddy's rolling tmpfs file, minutes at most while requests arrive); the salt is random,
  lives only in memory and rotates every UTC day (a client spanning midnight is carried over to its new key, not
  counted twice), so a key can't be linked across days or api restarts. At most 200 000 clients and 8 User-Agents per
  client IP are tracked at once (see Known limits).
- **Live count.** Every 10 s (aligned to :00/:10/…) the api reads the running outputs' counts and publishes
  `{listeners, hls, icecast, at}` on `radio.control.listeners` (a 0.5/0.6 message, with one count and an optional
  `source`, is read as all HLS or all Icecast); `GET /status/listeners` (any logged-in user) returns the same shape
  computed on the spot. The chip's tooltip shows the split. The panel loads it once (and after a NATS reconnect), then follows the subject
  (`apps/control-panel/src/lib/listenerStore.ts`, `ListenerCountChip`).
- **Last 24 hours and 30 days.** `GET /status/listeners/history?hours=24` (`system.view`, like `GET /status`; `hours`
  1–720, default 24, larger values are clamped to 720 = 30 days) returns the minute samples of the window in 5-minute
  buckets (10-minute up to 48 h, hourly above) with `avg` (mean of the minutes' total) and `max` (highest minute peak), each bucket also with `avgHls` and
  `avgIcecast` (they add up to `avg`), `null` for buckets without samples, plus the window's `average` (and
  `averageHls`/`averageIcecast`), `peak`/`peakAt`, the live `current` count (with its split) and `StationSettings.timeZone`
  (`ListenerHistorySchema` in `packages/shared-types/src/dto/listeners.ts`). The System Status page charts the last
  24 h under Components (refreshed every minute, hour ticks in the station time zone; stretches without data are
  shaded); the **Listeners** page (`/listeners`, `system.view`, opened by clicking the top-bar listener count) charts
  24 h and 30 days (day ticks; refreshed every 5 minutes).
- **What played.** `GET /status/played?hours=6` (`system.view`; `hours` 1–24, default 6) lists every
  `PlaybackHistoryEntry` that started in the window, newest first, with the title/artist snapshots, kind, source,
  start/end, duration and `listenersAtStart` (`PlayedHistorySchema` in `packages/shared-types/src/dto/played.ts`). The
  Listeners page shows it below the charts, refreshed every 30 s.
- **Minute samples.** On each minute boundary the api upserts a `ListenerSample {at (minute start, UTC), listeners,
  peak, hlsListeners, icecastListeners}`. Each source has its own sampler (`listenerSampler.ts`, typed against the
  `ListenerSource` interface in `listenerSource.ts`) and `listenerCounting.ts` combines them: `hlsListeners` is HLS's
  minute value (distinct clients seen during that minute), `icecastListeners` Icecast's (the highest of that minute's
  polls), `listeners` their sum. An output counts if it was running at **any** reading of the minute; one that was off
  for the whole minute contributes 0 even if its source still holds a value. `peak` is the highest **summed** 10-second
  reading of the minute (the real simultaneous peak, not the sum of the two outputs' own peaks, which may have
  happened at different moments) and is never below the minute's Icecast value: the readings are taken 5 s after the
  polls, so the :55 poll is read only at the next minute's :00. HLS keeps its quirk that its distinct-in-the-minute
  `listeners` can exceed the peak. Minutes with nobody listening are written as zeros, so a missing row means the api
  was down across that minute boundary (a restart within a minute leaves an undercounted row instead, see Known
  limits). Samples older than 25 months are deleted hourly by the api scheduler
  (`scheduler/listenerSampleRetention.ts`).
- **History.** When the encoder claims the next item, the current summed count is stored in
  `PlaybackHistoryEntry.listenersAtStart` — null while a running output's source is unavailable (a partial sum would
  undercount): for HLS when the collector isn't following the log file (the `listener_log_v2` volume isn't mounted, the
  webserver hasn't written it yet, or a compose file older than 0.9.0 mounted it root-owned), for Icecast when the last `/admin/stats` poll failed or is stale. With no output
  running it is 0.
- **Known limits.**
  - **HLS and Icecast numbers are not the same measure, and the sum is an approximation.** HLS counts a player for
    60 s after its last playlist fetch; Icecast counts open connections at the poll. Right after an output is switched
    on its share starts low (listeners reconnect over several seconds). Someone who listens to both outputs at once is
    counted twice; there is no de-duplication.
  - **Icecast unavailable while Icecast runs** (down, wrong admin password): its share is 0, minutes are still
    written, and `listenersAtStart` is null — the same as HLS with no log file.
  - **Reverse proxy / CDN in front of Caddy:** every request then comes from the proxy's address, so all listeners
    with the same User-Agent collapse into one, unless `TRUSTED_PROXIES` lists the proxy so `client_ip` is taken from
    `X-Forwarded-For` (see [Behind a proxy: the real client address](#behind-a-proxy-the-real-client-address)).
  - **NAT:** clients behind one public address with the same User-Agent (same browser on a shared office or home
    network) count as one listener.
  - **Api restart:** the state is in memory. After a restart the live count starts from zero and climbs back within
    one playlist refresh (a few seconds). The minute the restart falls in is not a gap: the new process upserts that
    minute's `ListenerSample` from only what it saw after starting, so the row exists but is **undercounted**
    (`listeners` and `peak` too low). Only an api that is down across a whole minute boundary leaves missing rows.
  - **Inflation by faked requests:** anyone can fetch a playlist with an invented User-Agent, so the count can be
    inflated by clients faking requests. This is bounded: at most 8 distinct User-Agents are counted per client
    IP (more from one address are ignored until some expire), and the total tracked set is capped at 200 000 — when
    it is full, hits from new clients are dropped (never a scan per request, so a flood can't stall the api, whose
    event loop also serves the encoder's queue claims). A flood from many addresses (e.g. a wide IPv6 range) can
    still raise the count. Operators who need more can rate-limit `*.m3u8` per client at the edge (a CDN/proxy in
    front, or a Caddy build with a rate-limit plugin; the stock image has none).
  - **More than 8 players behind one address with different User-Agents** (a large office NAT) count as 8.
  - **The panel's own Stream monitor counts as a listener** on the output it plays, as does any test client (one `curl`
    of `master.m3u8` counts for 60 s; a `curl` of `/stream/high` counts while it runs).

## Reporting

**Reports** in the control panel (sidebar, above System Status) is the monthly airplay report for collecting
societies, plus a listeners-over-time chart. It needs the **`reports.view`** permission (System group; in the
Admin and Station manager templates) on the page and on all three api routes. Design and rejected alternatives:
[ADR-0021](docs/adr/0021-airplay-report-history-snapshots-with-song-fallback-csv-station-time-zone.md).

- **Month and time zone.** A month runs from local midnight on the 1st to local midnight on the 1st of the next
  month in the **station time zone** (Settings → Station Settings → Display, `StationSettings.timeZone`), DST
  included. A play belongs to the month it *started* in. Dates and times in the report are station-local. The page
  picks the month with two selects (year — the current one and the nine before it — and month) and defaults to the
  previous month.
- **Kinds.** Checkboxes filter by kind (songs, jingles, ads, voice tracks, podcasts, external streams, live mic);
  the default is songs only.
- **Rights columns.** Title, artist, album, composer, lyricist, publisher and ISRC come from the snapshot taken
  when the item aired; when a snapshot is empty and the song still exists, the song's current value is used (so
  credits added later also show up for older plays). Year comes from the song. A deleted song keeps its snapshots.
- **Plays view** — one row per play: Date, Time, Title, Artist, Album, Composer, Lyricist, Publisher, ISRC, Year,
  Kind, Duration (played), Listeners at start, Avg listeners, Peak listeners and (since 0.7.0) Avg HLS listeners and
  Avg Icecast listeners. *Avg/peak listeners* come from the per-minute listener samples overlapping the play: avg is
  the overlap-weighted mean of each minute's total (HLS + Icecast), peak the highest minute peak, and the two
  per-output columns are the same mean of each output's share (they add up to the average); all are empty when no
  sample covers the play (the api wasn't running).
- **Summary view** — one row per song (media item), or per title + artist once the song was deleted: the rights
  columns, Kind, Plays, Total duration, Listeners (sum), Avg listeners per play (over plays with a known
  count) and Peak listeners. Most-played first. A play's listener count here is the **highest count seen while it
  was on air** (since 0.9.0): its Peak listeners, or its Listeners at start when that is higher or no sample covers
  the play. Until 0.9.0 it was the count at the start alone, which said little about a podcast episode or a relay.
  The peak has minute resolution, so a play also sees the minute it started and the minute it ended in.
- **Totals** above the table: plays, distinct songs (items), total duration, average listeners per play (the same
  per-play count) and listener-hours (Σ avg listeners × played hours). The table shows the first 500 rows; the CSV has all of them.
- **CSV** ("Download CSV", `GET /api/reports/airplay.csv?month=YYYY-MM&kinds=SONG,JINGLE&view=plays|summary`,
  file `airplay-YYYY-MM-plays.csv` / `airplay-YYYY-MM-summary.csv`) is shaped for Excel with a Czech locale: UTF-8
  with a BOM, `;` separator, CRLF, RFC 4180 quoting, the same English headers as the table, **decimal comma**
  (`12,5`, no thousands separator), durations `h:mm:ss` (`0:03:25`), dates `YYYY-MM-DD`, times `HH:MM:SS`. Text cells
  starting with `=`, `+`, `-` or `@` get a leading `'` so a crafted tag can't run as a formula. In other locales use
  Excel's "Data → From Text/CSV" with `;` and `,` set explicitly.
- **Listeners chart** — every station-local hour of the month: the mean of the minute samples' total listeners
  and the hourly peak; hours without samples are gaps, not zeros (see [Listener counting](#listener-counting)). The
  JSON of `GET /reports/listeners` also carries each hour's `avgHls` and `avgIcecast`; the chart draws the total.
- **API** (all `reports.view`): `GET /reports/airplay?month=&kinds=&view=` (JSON: `rows` + `totals`, shapes in
  `packages/shared-types/src/dto/reports.ts`), `GET /reports/airplay.csv` (same parameters) and
  `GET /reports/listeners?month=` (`hours[]` with `avg`/`max`/`avgHls`/`avgIcecast`). Two queries per report, aggregation in memory
  (`apps/api/src/modules/reports/`).

## Web player

The public player (0.9.0) is one custom element, `<spectado-player>`, in one script, `/embed/player.js` (about 12 kB
gzipped, no framework). The station's own page at `/`, a popup window and an embed on any other website all load
that same file. It plays HLS when HLS is on air, otherwise Icecast (see [Icecast output](#icecast-output), "Web
player", for the playback rules; they did not change).

| Form             | How a listener gets it                                                              |
| ---------------- | ----------------------------------------------------------------------------------- |
| The station page | Opens `https://<your address>/`. The card, centred in the page.                     |
| Embed            | The station (or anyone) pastes the embed code into a page of another website.       |
| Popup            | Clicks the popup link on a website; the station page opens in a small window.       |

![The player embedded in another website as a bar](docs/screenshots/player-embed.png)

![The popup window, wide and tall](docs/screenshots/player-popup.png)

The screenshots show a made-up station with the default colours.

**Two layouts**, both responsive to the width of their container (container queries, not the browser window):

| Layout   | Where                                               | What it shows                                                                                          |
| -------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `window` | the page at `/`, the popup, `layout="window"` embed | A card: logo, name, description, cover, artist and title, Play, volume, links, Low/High. Cover on the left from 640 px. |
| `bar`    | the default embed                                   | One row: cover, station and title, mute and volume, HIGH/LOW, a "⋯" menu with the links, Play. It drops parts as it narrows (volume slider under 640 px, the station line under 480 px, the quality pill under 300 px). |

**Colours.** Settings → Web Player (permission `settings.station`) has two schemes, *Window* and *Embed bar*, of four
colours each: Surface, Text, Accent and On accent (`#rrggbb`). Every other shade in the player is mixed from those
four in CSS. They are stored as `StationSettings.playerTheme` (JSON, `null` = the defaults), saved through
`PATCH /settings/station` (multipart field `playerTheme`, a JSON string) and read by the player from
`GET /public/station`; a colour that is not `#rrggbb` is refused by the api and ignored by the player. The page shows
the real player as a preview, drawn with the colours in the form before they are saved.

**Embed code** (the same page generates it):

```html
<script type="module" src="https://radio.example.com/embed/player.js"></script>
<spectado-player></spectado-player>
```

The tag may be placed anywhere and more than once; the script is needed once. Attributes: `layout="window"` for the
card (default `bar`), `lang="en"` to force a language, `station="https://radio.example.com"` when the script is
served from somewhere else than the station (by default the station is where the script came from). The player
draws in a shadow root, so the host page's CSS does not reach it and its CSS does not leak out. Volume and the
Low/High choice are remembered in the embedding site's `localStorage` when that is available.

**Popup link**: one self-contained `<a>` that opens the player page in a small window (Tall 400 × 760 or Wide
880 × 440; only the starting size, the page is responsive). Without JavaScript or with popups blocked it is an
ordinary link that opens the player in a new tab. A second click reuses the open window.

```html
<a href="https://radio.example.com/" target="spectado-player" onclick="window.open(this.href,'spectado-player','popup,width=400,height=760');return false">Listen live</a>
```

**Language.** English only for now. The mechanism for more is in place (`apps/player/src/lib/i18n.ts`): the player
takes the first of the browser's languages it has a dictionary for, else the station's default language, else
English; `lang` on the tag overrides it. The station default has no setting yet: it comes with the second
dictionary.

**How it is served.** `handle /embed/*` in the Caddyfile: `Access-Control-Allow-Origin: *` (a module script from
another origin needs it), `player.js` cached for one hour (its name is fixed, embed codes carry it), the `hls.js`
chunk under a hashed name cached for good. `hls.js` (its *light* build, about 115 kB gzipped) is fetched only on the
first Play of an HLS stream in a browser without native HLS; Safari and Icecast listeners never download it. The
api answers `/public/*` with `Cross-Origin-Resource-Policy: cross-origin` so that cover art and the logo show on
other websites; every other route keeps helmet's `same-origin`.

**Polling.** `/public/now-playing` every 5 s while playing and every 15 s otherwise (not at all in a hidden tab that
is not playing), `/public/station` every 5 minutes, `/public/stream` as before. The embedding site's visitors
therefore reach your station's api even before they press Play.

Code: `apps/player/src/ui/player.ts` (the element), `ui/styles.ts`, `audio/engine.ts` (HLS and Icecast engines),
`lib/` (stream choice, theme, language, addresses); the panel page is
`apps/control-panel/src/routes/WebPlayerSettingsPage.tsx` with the generator in `lib/playerSnippets.ts`.

**Not tried:** Firefox, Safari and iOS playback of the new player, and an embed on a site with a strict
Content-Security-Policy (such a site has to allow the station's origin in `script-src`, `connect-src`, `img-src`
and `media-src`).

## Icecast output

Since 0.6.0 the station can send its stream through a bundled Icecast server. Since 0.7.0 that is an output of its own,
independent of HLS: either, both or neither may be on. Agreed scope:
[`docs/briefs/v0.6.0-icecast.md`](docs/briefs/v0.6.0-icecast.md) and
[`docs/briefs/v0.7.0-hls-and-icecast-together.md`](docs/briefs/v0.7.0-hls-and-icecast-together.md); decisions and
rejected alternatives:
[ADR-0022](docs/adr/0022-icecast-output-mode-exclusive-hls-icecast-switch-bundled-icecast-service-fixed.md) (the
Icecast service, mounts and apply; its exclusive switch is superseded),
[ADR-0026](docs/adr/0026-v0-7-0-hls-and-icecast-become-independent-outputs-each-on-off-own-codec-and.md) (independent
outputs) and
[ADR-0030](docs/adr/0030-listener-counting-in-icecast-mode-polling-admin-stats-open-connections-one-series-tagged-by-source.md),
[ADR-0024](docs/adr/0024-listener-counting-with-two-sources-both-always-run-one-sampler-each-a-finished.md) and
[ADR-0027](docs/adr/0027-v0-7-0-listener-count-is-the-sum-of-the-running-outputs-with-the-per-output-split.md)
(listener counting). What is verified, and what still needs a manual pass, is under
[Implementation status](#implementation-status).

**Quick use.** Settings → Stream Settings → Icecast card → *Enabled* → *Save* → *Apply and Restart* (confirm). Only
Icecast starts: an HLS output that is on keeps running and its listeners are not interrupted. Listeners then play
`https://<your address>/stream/low` or `/stream/high`; the web player and the panel Monitor keep using HLS while it
runs and switch to Icecast when it does not. Switching *Enabled* off and applying again stops it. Needs
`ICECAST_SOURCE_PASSWORD` and `ICECAST_ADMIN_PASSWORD` (generated by `install.sh`; see Troubleshooting when the switch
is greyed out).

| What                | Icecast output                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| Listener addresses  | `/stream/low` (mono 44.1 kHz, the low bitrate) and `/stream/high` (stereo 48 kHz, the high bitrate), on `PUBLIC_BASE_URL` |
| Codecs              | MP3 (`audio/mpeg`) or AAC (ADTS, `audio/aac`), the **Icecast card's own** codec (independent of HLS's); both mounts use the same one |
| Players             | the web player (Low/High toggle, starts on High; used when HLS is off), VLC and other apps, internet and car radios; anything that opens an HTTP audio stream |
| Track titles        | ICY `StreamTitle` on both mounts (apps that ask for metadata); the web player uses `/public/now-playing` |
| Latency             | roughly 5 to 15 s behind the mix, no time-shift (HLS has both); the Monitor's Stream pill shows no number |
| Listener count      | open connections on both mounts, added to HLS's, see [Listener counting](#listener-counting) |
| Not supported       | an external Icecast server, editable mount names, more than two qualities, Ogg/Opus, listing in public directories, a different programme per output |

- **Two independent outputs.** Stored in `StreamSettings` as `hlsEnabled` and `icecastEnabled` plus each output's own
  settings: HLS keeps the columns it always had (`codec`, `lowBitrateKbps`, `highBitrateKbps`, `segmentSeconds`,
  `segmentCount`, `lowLatencyEnabled`), Icecast has `icecastCodec`, `icecastLowBitrateKbps` and
  `icecastHighBitrateKbps` (a fresh install defaults to MP3 64/128, off). On the wire the settings are
  `{ hls: { enabled, codec, lowBitrateKbps, highBitrateKbps, segmentSeconds, segmentCount, lowLatencyEnabled },
  icecast: { enabled, codec, lowBitrateKbps, highBitrateKbps }, updatedAt }`
  (`packages/shared-types/src/dto/stream-settings.ts`). `GET`/`PATCH /settings/stream` (the route name is unchanged
  from 0.6) accept part of either group in a `PATCH`; the api merges it into the saved row and validates the result.
  A disabled output keeps its settings, and both outputs off is allowed. "LL-HLS requires AAC" is checked only while
  HLS is enabled, so a kept Low-Latency flag next to MP3 on a disabled HLS output can still be saved. Enabling Icecast
  is disabled in the panel unless the api has `ICECAST_ADMIN_PASSWORD` (`icecastAvailable` in `GET /settings/stream`);
  saving it enabled without that answers 409. **The encoder also needs `ICECAST_SOURCE_PASSWORD`**: without it the
  encoder refuses the Icecast output, publishes a `status.error` (component `output`, severity critical) and keeps
  Icecast off; HLS is not affected (in 0.6, where the outputs were exclusive, it ran HLS instead). Like every stream
  setting, a saved change goes on air with **Apply and Restart** (below) or on the next encoder restart; *Save* alone
  changes nothing that runs.
- **Apply and Restart** (Stream Settings, permission `settings.stream`). *Save* only saves. While the saved settings
  differ from what the encoder runs, the page shows "The saved settings are not applied" (which output and fields, and
  what runs) with an **Apply and Restart** button; a confirmation names the outputs that will start, stop or restart,
  says that only those change, that listeners of a restarted output drop for a few seconds, and that switching an
  output on or off changes which listener URLs work. `POST /settings/stream/apply` sends
  `radio.encoder.cmd.output.reload` and waits up to 25 s for the encoder's ack: **200** `{result:"applied", message,
  outputs}`, **502** `{result:"failed", message}` (the encoder's reason, per output), **504** (no answer in time),
  **503** (NATS down, nothing sent), **202** `{result:"pending"}` when the encoder has sent no heartbeat for 15 s ("will
  apply when the encoder starts"; nothing is sent). `outputs` is the encoder's per-output outcome, `{ hls, icecast }`
  each `{ action, ok, error }` with `action` `unchanged` | `started` | `stopped` | `restarted`. Every attempt is
  audited (`streamSettings.apply`, with the result) besides the usual `CommandAuditLog` row. On the encoder
  (`apps/encoder/src/process/outputReloader.ts`) the command re-reads `GET /internal/stream-settings` and brings **each
  output on its own, at the same time** to its saved settings through the `OutputHost`: an output whose saved settings
  equal what it runs is left alone (`unchanged`: no restart, no listener drops, nothing to do), one saved off is
  stopped, one saved on and not running is started, one whose codec, bitrates or (HLS) segment and low-latency values
  differ is restarted (the old ffmpeg, and gpac for LL-HLS, is stopped and has released that output's FIFO before the
  new one starts). The mixer, queue, live mic and relay keep running, and the other output keeps its ffmpeg and its
  listeners (its FIFO keeps getting every frame); a restarted output's `FifoWriter` drops PCM during the gap, so a
  playing track goes on, it is not restarted or skipped. Then it waits up to 10 s for every enabled output to become
  healthy **and to stay healthy for 1.5 s** -- an HLS pipeline counts as healthy from the moment its ffmpeg is spawned,
  so an ffmpeg that dies right away is not answered as "applied". The ack's `ok` is true only when every output
  reached its saved state; otherwise `error` names the outputs that failed ("Icecast: ..."). Reloads are serialized,
  and the encoder's boot goes through the same queue, so an apply that arrives during boot waits. The outcomes, i.e.
  the defined state after each failure, per output:
  - settings unchanged in effect: nothing is restarted, no listener drops; only the bookkeeping (`updatedAt`) moves;
  - the settings cannot be read from the api: **nothing changes** for either output, the old outputs keep running,
    the apply fails;
  - Icecast without `ICECAST_SOURCE_PASSWORD`: **Icecast does not run** and its refusal stays in
    `outputs.icecast.error`, a critical `status.error` is published, the apply fails with the reason; HLS is handled
    on its own and is not affected;
  - a new pipeline's `start()` throws: **that output's previous pipeline and settings are started again** (or the
    output stays off if it had none), the apply fails. Since 0.7.1 an output left off this way (also at boot) keeps the
    start error in its heartbeat `error` and is started again by itself after 5 s, doubling up to 60 s, until it
    starts or the next Apply and Restart;
  - an enabled output is not healthy within 10 s, or does not stay healthy (e.g. Icecast down or rejecting the source,
    an ffmpeg that exits again and again): **it stays in place** and keeps retrying with the usual backoff (it is what
    was saved, so it is not rolled back), the apply fails with the last push error, which the heartbeat keeps
    reporting while the output is unhealthy.

  The encoder publishes a heartbeat right before every reload ack, so the api already knows what runs when the panel
  re-reads. A plain encoder restart also applies the saved settings.
- **"Applied" is what runs.** The heartbeat carries each output under `outputs`: `outputs.hls` and `outputs.icecast`,
  each `{ running, healthy, runningSettings, error }` (`running`: the encoder runs it; `healthy`: it is also producing,
  the HLS muxer writing or the Icecast push progressing; `runningSettings`: the pipeline settings it runs, null when
  it does not run; `error`: the refusal, or the last failure while it is unhealthy), next to
  `appliedSettingsUpdatedAt`. `hlsWriterHealthy` is kept and now means "every running output is healthy" (true with
  none running); `currentSegment` is set only while HLS runs. `GET`/`PATCH /settings/stream` answer
  `apply: { state, hls, icecast }`, each output `{ state, running, differences, error }` with `state` `applied` |
  `notApplied` | `encoderOffline`, computed field by field (`streamPipelineDifferences()` in
  `packages/shared-types/src/dto/stream-settings.ts`, `apps/api/src/modules/settings/applyStatus.ts`): a difference
  named `enabled` means start or stop that output, and for an output saved off and not running nothing differs
  (its kept settings change nothing that runs). Not by `updatedAt` -- after an Icecast refusal the timestamps match
  while the output does not run. An output's `error` is shown on Stream Settings ("The encoder reports: ...") and in
  the *Encoder* component's message in System Status, which is *Degraded* while an output reports one.
- **Encoder fan-out and slots.** The mixer writes every PCM frame through `core/pcmFanOut.ts` to **one FIFO per
  output** (`/run/encoder/pcm/hls.fifo` and `icecast.fifo`, `PCM_HLS_FIFO_PATH` / `PCM_ICECAST_FIFO_PATH`; the
  entrypoint creates both and the `FifoWriter` creates a missing one itself, which covers the dev hot reload), each
  read only by its own output's ffmpeg and written non-blocking, so a stalled or restarting output only fills its own
  pipe and never delays the other. An output that is off gets no frames at all (no "FIFO full" warnings); with none on
  the mixer keeps running and the frames go nowhere. When an output starts, its FIFO is drained first so the new ffmpeg
  starts on a frame boundary with current audio, and dropped frames are not logged for 5 s after that (a fresh Icecast
  push drops a few while it connects). `OutputHost` holds two independent slots, HLS (the standard or the LL-HLS
  pipeline) and Icecast, each with its own pipeline, settings, refusal, last error and supervisor, and changes are
  serialized per slot. Turning HLS off removes `master.m3u8`, `low/` and `high/` from the `hls_output` volume
  (`process/hlsOutputFiles.ts`, also at boot when HLS is off), so `/master.m3u8` answers 404 instead of a frozen
  playlist; the HLS pipeline recreates them when it starts. Starting or stopping Icecast never touches the HLS files.
- **Encoder push.** `apps/encoder/src/process/icecastEncoder.ts`: one ffmpeg reads the Icecast FIFO, `asplit`s
  it and pushes both mounts — `/low` mono 44.1 kHz at the low bitrate, `/high` stereo 48 kHz at the high bitrate
  (the HLS variants have the same shape, since 0.6.1). MP3 goes out as `audio/mpeg` (libmp3lame), AAC as ADTS
  `audio/aac`. Each mount is announced with `ice_public 0` (never listed in directories). The source password is
  passed with `-password` (never in the URL) and shown as `***` in the encoder's spawn log, and in the argv Node
  attaches to the error of a spawn that fails. Reconnect is the encoder's usual process-supervisor backoff (0.5 s
  doubling to 8 s): ffmpeg exits when Icecast drops the source, and a fresh push starts — after `docker compose restart
  icecast` both mounts are back within a few seconds (about 5 s measured), and the failure reason (ffmpeg's last
  line, password scrubbed) is published as a `status.error` -- not for an exit the encoder asked for (ffmpeg answers
  the SIGTERM of an output swap with exit code 255).
- **Health.** The push is healthy only while ffmpeg's `-progress` output time keeps advancing (within 10 s), not
  merely while the process runs; an HLS output must also have rewritten its low playlist within the last minute. The
  encoder's health monitor has three states: *healthy* (every enabled output runs and is healthy), *unhealthy* (a
  running output is unhealthy, or an enabled output is off because its start failed) and *no output* (none runs: none
  is enabled, or the enabled ones were refused; not a fault, so the encoder process is healthy). Since 0.7.1 a
  **refused** output (Icecast without `ICECAST_SOURCE_PASSWORD`) no longer makes the container unhealthy: it is a
  configuration state, reported in the heartbeat `error` and in System Status, and HLS keeps the container healthy. The encoder rewrites `/run/encoder/healthy` on every heartbeat tick
  while it is healthy or has no output (`health/healthFile.ts`; the entrypoint removes it at container start, so a
  file left by a killed process never vouches for a new one), and the container healthcheck (prod overlay and
  `deploy/docker-compose.yml`) only asks that this file is less than a minute old -- the same check for HLS only,
  Icecast only, both and none. The api treats the outputs of a fresh heartbeat as what is **on air**, falling back to
  the saved settings only while the encoder is silent, since a saved change applies only with *Apply and Restart* or a
  restart.

- **Service.** `icecast` (`infra/docker/icecast/`, Icecast 2.5) runs always, on the `edge` network only, with no
  published port (dev: its status pages on `127.0.0.1:8100`). Two fixed mounts, `/low` and `/high`. Source user
  `source`, admin user `admin`; without `ICECAST_SOURCE_PASSWORD` / `ICECAST_ADMIN_PASSWORD` the container picks
  random passwords on every start, so it runs but cannot be used.
- **Public addresses.** `/stream/low` and `/stream/high`, through Caddy only. The Caddyfile's `handle /stream/*` is
  an allowlist: `GET`/`HEAD` on exactly those two paths are proxied (unbuffered, no gzip, `Cache-Control: no-store`),
  and the path sent to Icecast is rebuilt as the literal `/low` or `/high`, never taken from the client's raw path.
  Every other `/stream/*` path or method answers 404 from Caddy, so Icecast's admin and stats pages and a source
  `PUT` are never public. A mount with no source connected answers Icecast's own 404; with the `icecast` container
  down the two paths answer 502 and the rest of the site is unaffected (webserver does not depend on it). Icecast
  answers `HEAD` on a mount with 405.
- **`GET /public/stream`** (public, `Cache-Control: public, max-age=10`): what listeners can open *now*, built from
  the outputs the encoder runs (a fresh heartbeat; the saved settings while the encoder is silent). `{ hls?: { url:
  "/master.m3u8", absoluteUrl }, icecast?: { low, high }, preferred }`: each running output is present, its Icecast
  mounts with `url` (`/stream/low` / `/stream/high`), `absoluteUrl` (on `PUBLIC_BASE_URL`), `codec`, `contentType`
  and `bitrateKbps`, and `preferred` is `"HLS"` when HLS runs, else `"ICECAST"`, else `null` (no output: the station is
  not broadcasting). Codec and bitrates are the *running* ones (the heartbeat's `runningSettings`), so a saved
  change is not announced before it is applied; only while the encoder is silent (or for an encoder that does not
  report them) do the saved values stand in. Since 0.7.1 a player (and the panel Monitor) whose stream fails re-reads this endpoint at once, past the browser's
  10 s cache, and then every 2 to 10 s while the failure lasts, so it moves to the other output a few seconds after
  its own was switched off (measured 7 to 9 s after Apply and Restart; up to about 40 s in 0.7.0). A healthy player
  keeps the 30 s poll. The settings row is cached for 5 s, as every open player polls this
  route. Built by `buildPublicStream()` (`packages/shared-types/src/dto/public-stream.ts`); a 0.6 answer
  (`{ mode, hls }` or `{ mode, icecast }`) is read as the same shape with `preferred` = its mode.
- **Web player.** Reads `GET /public/stream` on load, every 30 s (also in a background tab) and when the tab comes
  back, and plays the `preferred` output with the matching engine (`apps/player/src/audio/engine.ts`; until 0.9.0 `components/AudioElement.tsx`): HLS
  exactly as before, or Icecast as a plain `<audio>` on the chosen mount. With no output running (`preferred` null) it
  attaches nothing, shows "The station is not broadcasting right now." and re-reads every 10 s instead of 30, so sound
  comes back soon after an output is switched on. Icecast Play sets the mount URL with a cache-busting `?t=`
  so every Play joins the live edge; Pause removes the source and calls `load()`, which closes the connection, so a
  paused listener is no longer counted by Icecast. `error`, `ended` and a `waiting`/`stalled` playback that has not
  moved on after 10 s reconnect with the same 1 s → 30 s backoff. The browser pauses the element by itself when the
  stream breaks (Chrome: `error` then `pause` when the source drops or the mount answers 404; a clean end: `pause`
  then `ended`); those pauses, and any the engine causes by replacing or removing the source, do not flip the UI to
  paused, while a pause of a healthy stream (headset, lock screen) does and closes the connection. A *Low / High*
  toggle (with the bitrate as its tooltip) shows only while the player plays Icecast (that is, HLS is off); it starts
  on High and is remembered in `localStorage` (`spectado-player-quality`). A change of the preferred output or a
  quality change swaps the source while playing. A codec or bitrate change in the answer alone does not reconnect
  anyone (by the time the answer carries it the encoder has already applied it: the mount dropped, and the reconnect
  picked the new codec up). Play pressed before the first answer starts as soon as it arrives. The answer is validated
  (`parsePublicStream` in `apps/player/src/lib/stream.ts`, the player's own small check of the `PublicStreamSchema`
  shape, so that the script carries no schema library); if it fails or does not parse on the first load (an api older than 0.6), the player plays
  HLS, and later a failed poll keeps the last answer.
- **Listener URLs** (Stream Settings): a read-only card with copy buttons showing the absolute URLs of every *saved*
  enabled output — `/master.m3u8` and/or `/stream/low` and `/stream/high` with codec and bitrate — on
  `PUBLIC_BASE_URL` (`publicBaseUrl` in `GET /settings/stream`), built by the same helper as `GET /public/stream`;
  "No output is enabled." when both are off.
- **A webserver restart cuts every Icecast listener** (an HLS player just re-fetches; a plain HTTP stream has to
  reconnect).
- **System Status.** The api polls `GET /admin/stats` on `ICECAST_URL` as `admin` every 10 s (3 s timeout; the
  password goes only into the `Authorization` header and is never logged or returned; one poll shared with the
  listener count, see [Listener counting](#listener-counting)) and shows
  an `icecast` component: *Idle* with "Not configured" when `ICECAST_ADMIN_PASSWORD` is empty (the api then never
  calls Icecast), *Down* with the reason when Icecast does not answer with usable stats (unreachable, wrong
  password), and otherwise by whether the encoder runs the Icecast output: while it does not, *Idle* ("Idle: the
  Icecast output is off"); while it does, *Operational* when both mounts have a source, *Degraded* naming the mount
  without one, *Down* when neither has. The *Encoder* component reports each output: its message joins the outputs'
  errors, and an unhealthy one is named ("HLS writer unhealthy" / "Icecast push unhealthy"). With **no output running**
  it is *Degraded* with "No output enabled: the station is not broadcasting" (or "No output is running: the station
  is not broadcasting; <reason>" when an enabled output could not run) — a warning, not an outage, because it is the
  saved choice; the System Status page also shows it as a banner. Code: `apps/api/src/modules/icecast/`,
  `apps/api/src/modules/status/icecastComponent.ts`, `status.routes.ts` (`encoderOutputHealth`) and
  `apps/api/src/modules/settings/activeOutputs.ts`.
- **No-output warning.** While the encoder's heartbeat says no output runs, a persistent banner on every panel page
  ("The station is not broadcasting", with a link to Stream Settings for users who may change it), the System Status
  banner above and the player's message all say so; the queue, schedule, mix and play history keep running.
- **Track titles.** ffmpeg cannot change an ICY title mid-stream, so the api sets it over Icecast's
  admin interface: `GET /admin/metadata?mount=/low|/high&mode=updinfo&charset=UTF-8&song=<text>` as `admin` (3 s
  timeout; mount and text percent-encoded as UTF-8; the password only in the `Authorization` header, never in the URL,
  a log line or an error). Listeners of `/stream/low` and `/stream/high` see it as `StreamTitle` when their player
  asks for ICY metadata (VLC, car radios, most apps; a browser `<audio>` cannot read it, so the web player keeps
  using `GET /public/now-playing`). Two triggers, one rule ("each mount carries the text for the item on air"):
  - **A now-playing change.** The NATS subscriber caches the encoder's `nowPlaying` status and hands it to
    `icecastTitleSync.ts`, which pushes the text to both mounts at once (an unchanged text, e.g. the republish after
    a playback-mode change, is skipped). The newest status always wins: one that was overtaken while it was being
    worked out sends nothing, and a text that arrives while a call to a mount is still running goes out right after
    it (one call per mount at a time).
  - **Every `/admin/stats` poll** (the shared 10 s poll from [Listener counting](#listener-counting)): a connected
    mount whose title is missing or different gets the wanted text again, because a source reconnect (encoder
    restart, `docker compose restart icecast`, *Apply and Restart*) clears it. The wanted text is the cached now-playing, or
    the station name when nothing is cached; the poll compares a mount with the text wanted now, not with what was
    last sent, so a mount left on an older title is corrected too. While the mounts carry the text of the last
    status the poll reads nothing; after 60 s it works the text out again (one Redis and one database read), which
    also picks up a renamed station while a jingle or silence is on air. At most one push per mount per 8 s, so
    on-demand polls (System Status) cannot hammer Icecast.
  The text is only what `/public/now-playing` already shows listeners, never more: a song is `Artist - Title` (or
  the title or artist alone); a podcast episode is a track too, so `Podcast - Episode`; an external relay is its
  name; a jingle, filler or silence is the **station name** (a jingle's title is an internal label; so is "nothing
  playing" for a listener), as is any item without a usable title. A live presenter does not change now-playing, so
  the title stays that of the last item. Control characters are flattened to spaces and the text is cut at 200
  characters. Calls are made only while the encoder **runs** the Icecast output and `ICECAST_ADMIN_PASSWORD` is set;
  while it does not the api makes none (HLS being on or off makes no difference). A failure never throws, blocks playback or the now-playing flow, or retries on a
  timer: the next now-playing change or the next poll is the retry, and the warning (reason only) is logged at most
  every 5 minutes per mount. A 404 ("the mount has no source", seen for a moment while the encoder is switching) is
  a debug line. The mounts carry `<charset>UTF-8</charset>` in the Icecast config: Icecast's default (ISO-8859-1)
  sends Czech letters outside Latin-1 (ř, š, č, ž, ů, ň, ť) as `*` in the ICY stream. A title containing `';`
  can still confuse a naive ICY parser (Icecast does not escape quotes). Code: `apps/api/src/modules/icecast/`
  (`icecastMetadata.ts` text and URL, `icecastTitleSync.ts` when to push; the stats parser reads each mount's
  `<x_icy_title>`).
- **Limits.**
  - `ICECAST_MAX_LISTENERS` (default 1000) is the listener limit of each mount (`<max-listeners>` on `/low` and on
    `/high`); further listeners of that quality are refused. Icecast's global `<clients>` limit, which also counts
    the two sources and the api's stats polls, is set to twice that plus 16, so listeners cannot use up the
    connections the encoder needs (0.8.1; before, the variable was the global limit). There is no per-address limit.
  - A listener uses the stream's bitrate for as long as the connection is open (the Icecast defaults are 128 kbps high
    and 64 kbps low; the Listener URLs card shows the saved values), through Caddy and the host's network
    link, so the uplink, not Icecast, is the usual ceiling. A client that cannot keep up is dropped by Icecast once
    it falls more than 512 KiB behind (`queue-size`) and has to reconnect.
  - A mount exists only while the encoder pushes it; the burst Icecast sends a new listener is 64 KiB.
  - Latency is roughly 5 to 15 s behind the mix, and there is no way to go back in time. A webserver restart cuts
    every Icecast listener.
  - Codec: both mounts always use the one codec of the Icecast card (HLS has its own). AAC plays in Safari (checked by
    hand by the owner with 0.6.0); if some other player does not play AAC, choose MP3.
  - CPU: with both outputs on, the encoder runs two encodes, so expect roughly twice the encoder CPU of one output. It
    is documented, not limited.
- **Security.**
  - Icecast is never published and has no route from outside: Caddy's allowlist answers `GET`/`HEAD` on exactly
    `/stream/low` and `/stream/high` and 404 for everything else under `/stream/`, so `/stream/admin/...`, the status
    pages and a source `PUT`/`SOURCE` are unreachable (checked through Caddy: all 404).
  - The two passwords are secrets of the stack (in `.env` only). The api and encoder send them in an `Authorization`
    header and a `-password` argument; they are never put in a URL, a log line (the spawn log and the argv Node
    attaches to a failed spawn are masked), a DTO (`GET /settings/stream` carries only `icecastAvailable`), an audit
    row or a NATS message. Icecast runs as a non-root user, its access log goes to `/dev/null` (it would hold
    listener addresses and User-Agents), and a run with empty passwords uses random ones, never Icecast's stock ones.
  - `POST /settings/stream/apply` and saving the stream settings need `settings.stream` and are audited.
  - Listeners are not authenticated (a public radio stream); the only client address Icecast sees is Caddy's.
- **Trying a mount by hand** (dev stack, with the Icecast output off so the mount is free). Push a test tone from
  the encoder container, then listen at `http://localhost:8000/stream/high`:

  ```sh
  docker compose exec -T -e PW="$(grep '^ICECAST_SOURCE_PASSWORD=' .env | cut -d= -f2-)" encoder sh -c \
    'timeout 60 ffmpeg -hide_banner -loglevel error -re -f lavfi -i sine=frequency=440 -c:a libmp3lame -b:a 128k \
     -f mp3 -content_type audio/mpeg -password "$PW" icecast://source@icecast:8000/high'
  ```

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
| `ENCODER_CALLBACK_TOKEN`                                                      | api, encoder                   | Shared secret guarding `GET /internal/playback/next` (and HMAC key of the encoder's signed podcast stream URLs)                                                                            |
| `PODCAST_ALLOW_PRIVATE_NETWORKS`                                              | api                            | `false` (default): every podcast fetch (feed, cover image, episode audio — on air and in previews) is refused when any hop resolves to a private/loopback/link-local address. `true` only if you subscribe to feeds hosted on your LAN — it also lets a feed reach the stack's internal services |
| `RELAY_ALLOW_PRIVATE_NETWORKS`                                                | api, encoder                   | `false` (default): the API checks relay URLs when saved and when due, and the encoder blocks private addresses on each connection. Set `true` to relay from your LAN. Relay URLs must use HTTP(S). See [Security](#security). |
| `INTERNAL_API_URL`                                                            | api                            | Optional (default `http://api:3000`): the api's base URL as the encoder reaches it, used in podcast stream URLs. Only change it if you rename the `api` service; not wired through compose |
| `ICECAST_SOURCE_PASSWORD`                                                     | icecast, encoder               | Optional, 0.6.0 (`openssl rand -hex 24`; `install.sh` generates it, also on a re-run). **icecast:** the password a source must present (user `source`). **encoder:** pushes `/low` and `/high` with it while the Icecast output is on (never in the URL, masked in its logs). Empty = Icecast picks a random one on every start (so nothing can connect) and the encoder refuses the Icecast output and publishes a critical error; HLS is unaffected |
| `ICECAST_ADMIN_PASSWORD`                                                      | icecast, api                   | Optional, 0.6.0 (`openssl rand -hex 24`; generated by `install.sh`). **icecast:** the admin login (user `admin`). **api:** polls `GET /admin/stats` with it every 10 s (listener count while Icecast runs, System Status) and sets track titles over `/admin/metadata`. Empty = Icecast picks a random one; the api never calls Icecast, System Status says "Not configured" and Stream Settings will not save the Icecast output enabled (409; the switch is disabled) |
| `ICECAST_MAX_LISTENERS`                                                       | icecast                        | Optional (default `1000`): the most listeners on each of the two mounts. Icecast's global client limit is set to twice that plus 16 |
| `ICECAST_URL`                                                                 | api                            | Optional (default `http://icecast:8000`; compose sets it, there is no external-Icecast support): where the api reaches the bundled Icecast |
| `ICECAST_HOST`, `ICECAST_PORT`                                                | encoder                        | Optional (defaults `icecast` and `8000`): where the encoder pushes the mounts. Read by the encoder but not wired through compose, so they have no effect from `.env` |
| `PCM_HLS_FIFO_PATH`, `PCM_ICECAST_FIFO_PATH`, `HEALTH_FILE`                   | encoder                        | Optional (defaults `/run/encoder/pcm/hls.fifo`, `/run/encoder/pcm/icecast.fifo` and `/run/encoder/healthy`): the per-output PCM FIFOs (0.7.0; they replace the single `PCM_FIFO_PATH`) and the file the container healthcheck reads. Not wired through compose; the compose healthchecks assume the default `HEALTH_FILE` |
| `JWT_SECRET`                                                                  | api                            | Signs the httpOnly access/refresh cookies issued on login and derives the key that encrypts OTP secrets: changing it logs everyone out and makes every OTP setup unusable. In production the api refuses the `.env.example` placeholder and anything under 32 characters (0.8.0)                                                                                                                                 |
| `SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_RESET_PASSWORD`     | api-migrate (deploy), seed     | The seeded first admin. `SEED_ADMIN_RESET_PASSWORD=true` (deploy default `false`; unset = reset when you run the seed by hand) resets its password, re-activates it, restores ADMIN, removes its second factors and logs it out everywhere — lockout recovery; set it back to `false` afterwards |
| `PUBLIC_BASE_URL`                                                             | api                            | Public origin; drives the NATS-ws URL handed to the control panel, the absolute listener URLs (`GET /public/stream`, Stream Settings → Listener URLs) and (by its scheme) the auth cookies' `Secure` flag, and the domain passkeys belong to (changing it makes them unusable). The SPAs' `env-config.js` is same-origin (`/api`) and no longer uses it |
| `COOKIE_SECURE`                                                               | api                            | Optional `true`/`false` override for the auth cookies' `Secure` flag (default: follows `PUBLIC_BASE_URL`'s scheme)                                                                          |
| `CORS_ALLOWED_ORIGINS`                                                        | api                            | Optional, 0.8.0 (empty by default): other origins allowed to call the manager api with the login cookies, comma-separated exact origins (`https://tools.example.com`). `/api/public/*` is readable from any origin regardless. See [Security](#security) |
| `WEBSERVER_HOST_PORT`                                                         | webserver                      | Host port Caddy binds to for HTTP (default `80`) — change if that port is already taken locally                                                                                             |
| `WEBSERVER_HTTPS_PORT`                                                        | webserver                      | Host port Caddy binds to for HTTPS (default `443`) — only serves anything when `SITE_ADDRESS` is set, but is bound unless `WEBSERVER_HTTPS_PUBLISH` replaces it, so it must be free (or changed, e.g. `8443`) locally too |
| `TRUSTED_PROXIES`                                                             | webserver                      | Optional: the addresses your own proxy in front connects from (comma-separated IPs/CIDRs, or `private_ranges`). Caddy then takes the real client from `X-Forwarded-For` (strict, right to left) for the api, the rate limits, the audit log and the HLS listener count. Unset = the connecting address. See [Behind a proxy: the real client address](#behind-a-proxy-the-real-client-address) |
| `WEBSERVER_HTTPS_PUBLISH`                                                     | webserver                      | Optional: the whole HTTPS port mapping, replacing `WEBSERVER_HTTPS_PORT`. `127.0.0.1::443` = no HTTPS port on the host (a random loopback port); `install.sh` sets it whenever there is no `SITE_ADDRESS` |
| `PG_DATA_DIR`, `GARAGE_META_DIR`, `GARAGE_DATA_DIR`                           | postgres, garage, volume-owner (deploy only) | Optional absolute host directories instead of the `pg_data`, `garage_meta` and `garage_data` volumes. Set before the first start; data already in the volumes is not moved. See [Data in a host directory](#data-in-a-host-directory) |
| `SITE_ADDRESS`                                                                | webserver                      | Unset = plain HTTP on any hostname (local/LAN). A real public domain = automatic Let's Encrypt HTTPS for that domain. See Deployment                                                        |
| `ACME_EMAIL`                                                                  | webserver                      | Optional Let's Encrypt contact email (expiry/renewal-problem notices); only relevant alongside `SITE_ADDRESS`                                                                               |

## NATS subject contract

Defined once in `packages/shared-types/src/nats/subjects.ts` and enforced at the NATS auth layer
(`infra/docker/nats/nats-server.conf.template`) so each role can only do what it's supposed to:

| Namespace                | Publisher | Subscribers                    | Purpose                                                                                                   |
| ------------------------ | --------- | ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `radio.encoder.cmd.*`    | api       | encoder                        | Commands: advance/skip, set mode, play/stop jingle, start/stop live mic + set music-duck volume, start/stop/cancel external relay, `output.reload` (Stream Settings → Apply and Restart: re-read the stream settings and start, stop or restart each output that differs, leaving the other alone) |
| `radio.encoder.status.*` | encoder   | api, control-panel (read-only) | Telemetry: now-playing (`durationEstimated: true` = no reliable end — every podcast episode, which plays to its natural EOF), queue-advanced, jingle/relay start-stop, `live.state` (every live-mic session as `sessions[]` and the music volume; also embedded in the heartbeat, whose `activeSlots.micSessions` counts the presenters on air), `live.levels` (who is talking: per-session `talking` flags, evaluated every 500 ms, sent on change only), `monitor` (the mix state for the panel's Realtime monitor: primary track/relay/silence, crossfade, jingle overlay, mic flag + music volume; sent on every change and again on every heartbeat tick; the api also caches the latest one for `GET /status/monitor`), errors, heartbeat (besides uptime, slots and output health: `outputs.hls` and `outputs.icecast`, each `{running, healthy, runningSettings, error}` = what that output runs, whether it is producing and why it is not as asked, which the api treats as what is **on air**; `appliedSettingsUpdatedAt`; `hlsWriterHealthy` = every running output is healthy; `currentSegment` only while HLS runs; a 0.6 heartbeat with `outputMode`, `runningSettings` and `outputError` is converted on read), command acks (`commandAck` `{commandId, ok, error, outputs?}`; the answer to `output.reload` carries `outputs`, `{hls, icecast}` each `{action: unchanged\|started\|stopped\|restarted, ok, error}`, and is `ok: true` only once every output reached its saved state and stayed healthy, else `ok: false` with the failed outputs' reasons) |
| `radio.control.*`        | api       | control-panel (read-only)      | API-originated broadcasts not sourced from the encoder: mode confirmation, queue-updated signal, alerts, `presence` (full snapshot of who is logged in to the panel — see [Presence](#presence-who-is-online)), `listeners` (`{listeners, hls, icecast, at}`, the live listener count, the running outputs summed with the split, every 10 s; a 0.5/0.6 message with an optional `source` is read as all HLS or all Icecast — see [Listener counting](#listener-counting)) |

The control panel's browser NATS credential is **subscribe-only** across the board — every command flows
browser → authenticated HTTP → API → NATS, never browser → NATS directly, so every command is authorized and
audit-logged (`CommandAuditLog` in Postgres) server-side.

## Implementation status

The project started as an infrastructure-first scaffold; every feature below has since been implemented. Current breakdown:

**v0.10.0 (two-step login and passkeys) — released 2026-12-18.** Covered by unit and route tests, and by a scripted run
in headless Chrome with a virtual authenticator against a local stack (real Postgres and Redis, plain HTTP on
`localhost`, the migration applied to a copy of existing data). The owner tried OTP and a passkey on the local dev stack
(2026-12-18): Safari on macOS with Apple Passwords, over plain HTTP on `localhost`. Not tried: Firefox, a phone or
security key from another device, HTTPS on a real domain. See [Two-step login and passkeys](#two-step-login-and-passkeys).

**v0.9.1: user guide / in-panel Help.** Operator documentation in [`docs/help/`](docs/help/README.md) (19 pages,
Markdown readable on GitHub), rendered by the control panel at `/manage/help` (no sign-in needed) by a small
dependency-free Markdown renderer (`apps/control-panel/src/help/`, lazily loaded chunk); the top bar's **Help** link
opens the page for the current screen (`helpPathForRoute` in `help/manifest.ts`). `helpContent.test.ts` lints the pages
(manifest, links, anchors, images, supported Markdown subset); screenshots come from a fictional demo install
(`scripts/help-screenshots/`). Pages were fact-checked against the code; not yet clicked
through in a browser.

**v0.8.0 (security fixes) — released on the owner's instruction (2026-12-09).** Seven findings of a security review
of the code are fixed ([Security](#security), [CHANGELOG](CHANGELOG.md)): stored XSS through the type of an
embedded cover picture, an uploaded image or a podcast image, and through the podcast preview proxy (both led to
taking over an admin session); DNS rebinding around the private-network guard; relay URLs of any scheme and host;
CORS that reflected any origin with credentials; live-mic connection slots that anyone knowing a session id could
fill; and placeholder secrets accepted in production. An independent check of the fixes found more (a remote
server could crash the api through the new fetch code, library files could be playlists that ffmpeg followed, the
mic slots could still be filled), fixed in the same release. Covered by unit tests and checked against the local
development stack (plain HTTP); not tried on a production install, and the panel was not clicked through by hand
after the change. The second round of fixes was not checked independently again.

**v0.4.0 (multi-user)** — users with per-user permissions, user management and audit, a permission-aware panel,
presence and several presenters on the live mic — is released (2026-12-07): covered by automated tests (all five
phases below) and checked by hand in the browser.

**v0.7.0 (HLS and Icecast at the same time) — released on the owner's instruction (2026-12-08).** Firefox,
Safari/iOS, VLC and an upgrade of a published install were not reported as tried by hand. It replaces the
exclusive HLS | Icecast switch of 0.6.0 by two independent outputs ([Streaming outputs](#streaming-outputs-hls-and-icecast),
[Icecast output](#icecast-output); brief `docs/briefs/v0.7.0-hls-and-icecast-together.md`,
[ADR-0026](docs/adr/0026-v0-7-0-hls-and-icecast-become-independent-outputs-each-on-off-own-codec-and.md),
[ADR-0027](docs/adr/0027-v0-7-0-listener-count-is-the-sum-of-the-running-outputs-with-the-per-output-split.md)). What is
implemented, by phase:

1. **Contract, migration, settings API.** The `hls` / `icecast` groups of the stream settings, the per-output heartbeat
   (`outputs.hls` / `outputs.icecast`), apply status and reload ack, `GET /public/stream` with `preferred`, 0.6 messages
   converted on read, `PATCH /settings/stream` merging part of either group (migration
   `20261211120000_independent_outputs`).
2. **Encoder.** One PCM FIFO per output with a fan-out in the mixer, two independent `OutputHost` slots, per-output
   reload, HLS files removed when HLS is turned off, the health file the container healthcheck reads.
3. **API.** Per-output apply status and apply messages, the active outputs from the heartbeat, `GET /public/stream`,
   the System Status encoder component with the no-output warning, track titles whenever Icecast runs.
4. **Listeners.** The summed count with the HLS / Icecast split in the live count, `ListenerSample`
   (`hlsListeners`, `icecastListeners`; migration `20261212120000_listener_split`), the history, the airplay report
   and its CSV.
5. **Panel and player.** The HLS and Icecast cards, one Save and one Apply and Restart with per-output confirmations
   and the stop-broadcasting confirmation, the no-output banner on every page, the Listener URLs card, the Monitor and
   the web player following `preferred`, System Status and the chip showing the split.
6. **Docs and release 0.7.0:** this README, ADR-0026/0027 (with notes in ADR-0022/0023/0024), the CHANGELOG, the
   brief's "As built" section, the version bump.

Tests: unit tests cover the new logic in every phase (the stream-settings and public-stream contract helpers, 0.6
upgrade parsing, merging and validating an update, per-output differences and apply status, the apply messages, the
settings routes, active outputs, the encoder's fan-out, FIFO drain, slots, per-output reload outcomes, health
monitor and health file, HLS file removal, the summed listener counting, split reports and CSV, the panel's form and apply
helpers, the no-output banner, the player's and Monitor's stream choice); `pnpm typecheck` and `pnpm test` are green at the
repo root (1306 tests at the time of writing: shared-types 109, api 656, encoder 259, control-panel 267, player 15).

How it was checked, on the dev stack (`pnpm run dev`) with curl, ffprobe and `psql` unless noted. In the docs phase
(re-run by hand, with HLS AAC 64/256 and Icecast MP3 64/128 as the two sets of settings):

- **Both on, each with its own settings.** Enabling Icecast with HLS on: apply answered 200 "HLS unchanged, Icecast
  started"; ffprobe `/stream/low` = mp3 44.1 kHz mono 64 kb/s, `/stream/high` = mp3 48 kHz stereo 128 kb/s, HLS
  `high/playlist.m3u8` = aac 48 kHz stereo, `/master.m3u8` 200, `GET /public/stream` with both outputs and
  `preferred: "HLS"`.
- **Independent restarts.** With both on, two applies changing only the Icecast high bitrate (128 → 96 → 128) answered
  "HLS unchanged, Icecast restarted" while a loop fetching `high/playlist.m3u8` twice a second got 60 of 60 answers 200
  (no gap); two applies changing only the HLS high bitrate (256 → 192 → 256) answered "HLS restarted, Icecast
  unchanged" while one `curl` of `/stream/high` stayed connected for its whole 25 s and received about 459 kB.
- **Icecast only.** `master.m3u8` 404, `/stream/high` plays (mp3 48 kHz stereo 128 kb/s), `GET /public/stream` has only
  `icecast` with `preferred: "ICECAST"`, System Status encoder *Operational*.
- **None.** Both off and applied (200 "HLS stopped, Icecast stopped … the station is not broadcasting"): `/master.m3u8`
  and `/stream/low` 404, `GET /public/stream` = `{"preferred":null}`, the System Status encoder component *Degraded*
  with "No output enabled: the station is not broadcasting" and the `icecast` component *Idle* ("the Icecast output is
  off"), `/run/encoder/healthy` still fresh in the encoder container, and a skip advanced the queue and wrote a new
  play-history row. Switching an output back on brought sound back with no container restarted (apply answered 200
  "HLS started, Icecast stopped"; `/master.m3u8` served again).
- **Listener split.** `GET /status/listeners` answered `{listeners, hls, icecast, at}` with `listeners = hls + icecast`;
  `ListenerSample` rows of the last half hour all satisfy `listeners = hlsListeners + icecastListeners` (29 rows, none
  violating, 4 with both outputs contributing) and `GET /status/listeners/history` carries `averageHls`,
  `averageIcecast` and the per-bucket split.

The earlier phases reported checks that the docs phase did **not** repeat: the contract phase dry-ran the migration on the
dev database inside a rolled-back transaction with both `outputMode` values (HLS gave HLS on / Icecast off, ICECAST the
opposite, with the shared codec and bitrates copied) and then applied it the repo's way; the encoder phase reported all four
combinations, each output with its own codec and bitrates, with curl and ffprobe.

A separate final verification pass (after the docs phase, same dev stack) repeated the four combinations and added
the checks the phases had left open:

- **Different codecs and bitrates at once.** HLS AAC 64/256 next to Icecast MP3 96/192: ffprobe `/stream/low` = mp3
  44.1 kHz mono 96 kb/s, `/stream/high` = mp3 48 kHz stereo 192 kb/s, HLS high = aac 48 kHz stereo (a 4 s segment of
  about 282 kb/s with the TS overhead). Icecast only with AAC 48/160: aac 44.1 kHz mono and 48 kHz stereo,
  `/master.m3u8` 404, `/data/hls` empty. Low-Latency HLS next to Icecast MP3 also ran (parts in the playlist, the
  Icecast listener kept its connection across both HLS restarts).
- **Independence, by process.** An Icecast-only change left the HLS ffmpeg's PID and the playlist's media sequence
  untouched (50 of 50 playlist fetches 200, no discontinuity); an HLS-only change left the Icecast ffmpeg's PID
  untouched and one `curl` of `/stream/high` stayed connected for its whole 40 s. Stopping the `icecast` container with
  both on left HLS playing (70 of 70 fetches 200); the encoder component turned *Degraded* with the push error (no
  password in it), an apply answered 502 "Icecast: … not healthy after 10 s", the health file stopped being rewritten,
  and the push recovered by itself when `icecast` started again.
- **None.** The queue advanced **by itself** at the end of a track (a new play-history row, no skip) while no output
  ran; listener minutes of that time were stored as 0; enabling both outputs brought sound back (volumedetect about
  -15 dB mean on both) with the encoder container's start time unchanged.
- **Refusal on the stack.** The encoder recreated without `ICECAST_SOURCE_PASSWORD` and both outputs saved on: HLS
  played, `/stream/high` 404, `GET /public/stream` only `hls`, Icecast *not applied* with the refusal as its error, the
  encoder component *Degraded*, apply 502, `/run/encoder/healthy` not written (the container would be reported
  unhealthy). With HLS also off: "No output is running: the station is not broadcasting; …". With the encoder stopped:
  apply 504 after 25 s and apply status `encoderOffline`.
- **Listeners.** Two HLS clients and three Icecast connections gave `{"listeners":5,"hls":2,"icecast":3}` live and a
  stored minute of 5 = 2 + 3; all 1406 `ListenerSample` rows satisfy `listeners = hlsListeners + icecastListeners`; the
  airplay report's plays view and its CSV carried the split (4.9 = 2.14 + 2.76 for the play on air).
- **Upgrade.** A scratch database built from the migrations up to 0.6.1 was migrated with a row of each `outputMode`
  (`ICECAST` MP3 96/192 → HLS off / Icecast on MP3 96/192 with the segment fields kept; `HLS` AAC 48/192 LL →
  HLS on / Icecast off with the copy) and listener rows with `source` null, `HLS` and `ICECAST` (split filled as
  described). The api's real `/internal/stream-settings` answer parses with the 0.6.1 contract, and a 0.7 heartbeat
  parses with it too. Since 0.7.1 the heartbeat also carries the 0.6 fields (`outputMode`, `runningSettings`,
  `outputError`, compatibility only, derived from `outputs`), so a 0.6 api that still runs during a rolling upgrade
  reads an Icecast-only station as Icecast (checked by parsing real heartbeats with the 0.6.1 contract; in 0.7.0 it
  read every heartbeat as HLS).
- **Builds.** `docker build -f apps/encoder/Dockerfile --target runtime .` and `docker build -f apps/api/Dockerfile
  --target runner .` are green, and the healthcheck command behaves in the production encoder image (no file: fails;
  fresh file: passes; a file two minutes old: fails). ICY titles reached `/stream/high` with both outputs on.

**Not verified, so not to be claimed:** anything in a browser — the panel's Stream Settings cards, confirmations, the
no-output banner and the System Status banner, the Monitor's choice, the web player (HLS and Icecast playback, the
"The station is not broadcasting right now." message and its quiet retry, following a change without a reload) — by
the owner: the manual pass in Chrome, **Firefox**, **Safari and iOS Safari** (AAC over Icecast next to HLS), **VLC**
(ICY titles were read only with curl); an upgrade of a published 0.6.1 install from the images (and of a 0.6 install
that was on Icecast) rather than a scratch database; a rolling upgrade with real 0.6 and 0.7 containers mixed (old and
new messages were checked against each other's schemas, not with running containers); the compose healthcheck as Docker
runs it in a production stack; the 409 for enabling Icecast without `ICECAST_ADMIN_PASSWORD` on the stack (unit tests
only); a live mic session or a relay across an apply, and how the two outputs sound; the encoder CPU with both outputs
on (expected to be about double, not measured); the listener chip, chart and report in a browser.

**v0.6.0 (Icecast output mode) — released** (AAC over Icecast in Safari checked by hand by the owner; [Icecast output](#icecast-output); its exclusive HLS | Icecast switch, `StreamSettings.outputMode` and `ListenerSample.source` were replaced in 0.7.0, so read the rest of this block as history;
brief `docs/briefs/v0.6.0-icecast.md`, [ADR-0022](docs/adr/0022-icecast-output-mode-exclusive-hls-icecast-switch-bundled-icecast-service-fixed.md),
[ADR-0030](docs/adr/0030-listener-counting-in-icecast-mode-polling-admin-stats-open-connections-one-series-tagged-by-source.md)).
Not "verified by hand" yet: see the end of this paragraph for exactly what was and was not tried.

What is implemented, by phase:

1. **Service, Caddy, System Status.** The `icecast` service and image (`infra/docker/icecast/`, Icecast 2.5, in both
   compose files and published as the seventh image); the Caddy allowlist for `GET`/`HEAD` on exactly `/stream/low` and
   `/stream/high` (every other `/stream/*` path or method is a 404), mirrored in the System Status routing diagram
   (`webRouting.ts`) and both Vite dev proxies; the `icecast` System Status component.
2. **Contract, migration, encoder push.** `StreamSettings.outputMode` and the nullable `ListenerSample.source` (both dropped in 0.7.0)
   (migration `20261210120000_stream_output_mode`), the heartbeat's `outputMode`, `appliedSettingsUpdatedAt`,
   `runningSettings` and `outputError`, the Output switch in Stream Settings (409 without the Icecast secrets), and
   `icecastEncoder.ts` (one ffmpeg, two mounts, progress-based health, password masking, HLS files removed on start)
   behind an `OutputHost`.
3. **Player, Monitor, `GET /public/stream`.** The active mode and URLs, the web player's Icecast engine with the
   Low/High toggle and engine swap on an output switch, the Monitor's Icecast player, the Listener URLs card.
4. **Listener counting from Icecast** ([Listener counting](#listener-counting)): one shared 10 s `/admin/stats` poll, an
   Icecast listener source, the active mode picks the source, `source` on each minute row and on
   `radio.control.listeners`.
5. **Apply and Restart:** `POST /settings/stream/apply`, `radio.encoder.cmd.output.reload`, the encoder's `OutputReloader`, the
   field-by-field "applied" comparison, the "not applied" banner and the refusal/error reporting.
6. **Track titles to Icecast** (ICY `StreamTitle` through `/admin/metadata`, UTF-8).
7. **Docs and release 0.6.0:** this README, ADR-0022/0023, the ADR-0008 note, the CHANGELOG, the version bump.

Tests: unit tests cover the new logic in every phase (stream-settings and public-stream contract helpers, the api's
Icecast poller, listener source, facade and sampler, title sync and metadata URL building, the active-mode helper, the
applied-state comparison and the apply route with its audit, the route matrix, the encoder's Icecast argument building and supervision, the
`OutputHost` and `OutputReloader` failure outcomes, the command router entry, the player's stream helpers, the panel's
apply helpers, the Caddyfile/routing-table parity); `pnpm typecheck` and `pnpm test` are green at the repo root.

How it was verified, all on the dev stack (`pnpm run dev`) with curl, ffprobe and `docker compose` unless noted:

- **Output and mounts.** With Icecast saved and the encoder restarted, and later by Apply and Restart: `/stream/low` and
  `/stream/high` play through Caddy at `:8000` in MP3 and in AAC (ffprobe: low mono 44.1 kHz, high stereo 48 kHz),
  `/master.m3u8` is 404, both mounts are back about 5 s after `docker compose restart icecast`, the source password
  appears in none of the encoder, api or webserver logs, an encoder without `ICECAST_SOURCE_PASSWORD` runs
  HLS and reports why, and switching back to HLS and LL-HLS works with the kept segment settings.
- **Apply and Restart**, no container restarted for the applies: saving changed nothing that runs; Apply answered `applied` after
  1.5 to 3 s; HLS → Icecast → HLS, LL-HLS on and off, a high-bitrate-only change (HLS master `BANDWIDTH` 281600 →
  211200; Icecast `/high` MP3 256 → 192 kb/s) and a codec change; the playing queue item kept its `startedAt` across
  every reload; 202 with the encoder stopped (applied when it started); 502 with the refusal (encoder without the
  source password), and after 10 s with `icecast` stopped (the pipeline retried and recovered by itself); one audit
  row per attempt. The review found and fixed an HLS apply being acked 40 ms after the spawn whatever became of the
  ffmpeg, and a bogus `status.error` after every apply away from Icecast.
- **Listener counting.** Two `curl`s on the mounts raised `GET /status/listeners` and the NATS count to 2 within about
  10 s and the count fell at the first poll after they ended; minute rows carry `source = ICECAST`, then `HLS` after
  the switch back (HLS: two playlist-fetching `curl`s counted for 60 s after their last fetch); the minute of a switch
  is one row of one source; one 1-hour history reads across both. With the `icecast` container paused, `GET /status`
  still answered in about 20 ms and showed the component as `error` from the next poll.
- **Edge.** `/stream/admin/stats`, a `PUT` and a `SOURCE` on `/stream/high` answer 404 through Caddy.
- **Track titles.** After a real track change the title was on both mounts (`/admin/stats` and `StreamTitle='…';` in
  `curl -H "Icy-MetaData: 1"` on `/stream/high`, also through Caddy); a Czech title with quotes arrived as UTF-8; after
  `docker compose restart icecast` both mounts had their title again within 10 s; in HLS mode the api made no call.
- **One browser, scripted.** A headless Chrome 158 against the rebuilt bundles (real clicks, audio muted): in the
  player Play, Pause (Icecast listeners back to 0), the Low/High toggle and its memory, a pause from outside the page,
  the reconnect after an encoder restart, the engine swap Icecast → HLS → Icecast while playing, a saved-but-not-applied
  codec change (no reconnect), MP3 and AAC; in the panel the Listener URLs card, the Monitor's Stream mode on Icecast
  ("Stream · delayed", 1 listener, 0 after Off), and Save → banner → Apply and Restart → confirmation → toast.

**Checked by hand by the owner:** AAC over Icecast plays in **Safari**. **Not reported as tried:** playback in
**Firefox** and **iOS Safari** in the web player, and in
**VLC** (ICY titles were read only with curl, never in a player); how it sounds; the copy buttons, the *Idle* badge and
the routing diagram row in a real browser; the Icecast listener chip/chart/report in a browser; a switch on a fresh
install from the published images and on an upgraded 0.5.3 install (the dev stack was used, not the published
images). Not tried in code either: a live mic session or a relay across a reload (the code path does not touch
them), and a real podcast episode, relay or jingle on air for the title text (only test statuses and unit tests).

**Fixed in 0.6.1 (found during 0.6.0):** in **standard** (non-LL) HLS mode `masterEncoder.ts` gave both variants the
same audio: unindexed `-b:a`/`-ar`/`-ac` options, given twice on the one hls output, applied the last value (stereo
48 kHz at the *high* bitrate) to both, so `low/` was a copy of `high/` and adaptive switching had nothing to switch to.
The bitrates are now set by stream index (`-b:a:0`, `-b:a:1`) and sample rate/channels per variant in the filter graph
(`aformat`). Measured on the dev stack at 64/256 kbps AAC: `BANDWIDTH=70400` and `281600`, ffprobe low = mono 44.1 kHz
at about 76 kb/s, high = stereo 48 kHz at about 283 kb/s. Not tried by hand: how the low variant sounds and variant
switching in hls.js and Safari on a slow connection. LL-HLS and the Icecast push were always correct.

**Real and verified:**

- Full Docker Compose stack (all 8 long-running services (postgres, redis, garage, nats, icecast, api, encoder, webserver) + 4 one-shot containers (garage-init, api-migrate, control-panel-build, player-build)) builds and boots cleanly from scratch, including the database migration.
- Login (JWT httpOnly cookies), `/auth/me`, NATS-ws credential broker.
- **Permissions (0.4.0, phase 1)** — per-user permission keys with ADMIN as superuser, every api route guarded and
  checked against `apps/api/src/routePermissions.ts` by a route-matrix test, per-request user lookup with
  `sessionVersion` revocation. Verified by unit/route tests and on the dev stack (login, `/auth/me` permissions,
  401 without a session).
- **User management and audit (0.4.0, phase 2)** — `/users` CRUD with the anti-escalation and last-active-ADMIN
  rules in a serializable transaction, deactivation (immediate 401, live-mic stop), change password, log out
  everywhere, the `AuditEvent` log (logins, user changes, every permission-guarded write) with `GET /audit` and
  90-day pruning; panel Settings → Users / Audit Log and the top-bar user menu. Verified by route tests and on the
  dev stack (create user, self-demote 409, 403 without `users.manage`, change password keeps the session,
  deactivation 401s access and refresh at once, audit rows for login/user/category writes).
- **Permission-aware control panel (0.4.0, phase 3)** — nav entries and pages the user can't read are hidden, whole
  sections hidden and inline actions disabled with a "no permission" tooltip, a 403 toast, and `/auth/me` re-read on
  tab focus. Verified by server-rendered component tests (`apps/control-panel/src/lib/permissions.test.tsx`,
  `src/routes/permissionGating.test.tsx`).
- **Presence (0.4.0, phase 4)** — per-tab HTTP heartbeat into Redis (45 s TTL), `GET /presence`, the
  `radio.control.presence` snapshot (published on join/leave/Mic ready change and by a 5 s sweeper), removal on
  deactivation / log out everywhere, and the top-bar `PresenceIndicator` (online count, mic-state chips joined with
  the live session, can-control badge, popover). Verified by tests (`apps/api/src/modules/presence/presence.test.ts`:
  TTL expiry, publish on join/leave/Mic ready, two-tab merge, tab cap, revocation race; panel `presenceStore.test.ts`
  (worker heartbeat clock with fallback, no beat after `pagehide`),
  `PresenceIndicator.test.tsx`) and on the dev stack (heartbeat → `GET /presence` with two tabs merged, `DELETE`,
  expiry after 45 s).
- **Several presenters on the live mic (0.4.0, phase 5)** — up to 4 sessions at once, one per user, `sessions[]` in
  `live.state`/heartbeat/`GET /live-mic/state`  the
  `live.levels` talking subject, −3 dB mic headroom while two or more deliver, the api's own issuance map for
  ownership, per-presenter Stop/Replace in the panel and sidebar, talking presence chips, and the extended headphone
  rule — see [Several presenters on the live mic](#several-presenters-on-the-live-mic). Verified by unit tests
  (encoder controller: two users at once, same-user replace, cap refusal + `replaceSessionId`, one presenter's tail
  not blocking another, stopping one keeps the other, talking flags; mixer: two hot mics hit the limiter, not
  clipping; api routes; panel store/components) and headless on the dev stack (two api users, two real Opus/Ogg
  websocket streams decoded at once: both `live`, `live.levels` talking for the loud one only, heartbeat
  `micSessions: 2`, 403 on stopping someone else's session, own second tab replacing the first with 4008, stop-all;
  then 4 users at the cap → 409 `capReached`, 403 for Replace without `live.manageOthers`, 201 with it). **Not
  done:** the brief's manual two-browser on-air test (Chrome + Safari, listening to the mix).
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
  and what's deliberately not built (audio-fingerprint auto-identification via AcoustID/Chromaprint). The search
  spaces MusicBrainz requests ~1 s apart per api process, retries its frequent "busy" 503s (honouring
  `Retry-After`), drops placeholder artists ("Unknown Artist", "Various Artists", "Neznámý interpret", …) from the
  query and falls back to a title-only search when title + artist finds nothing. Applying a result also fills the
  song's `year` when it is still empty.
- **Song rights & credits (0.5.0, for the airplay report)** — `Song.composer`, `lyricist`, `publisher`, `isrc`,
  `year`, read from the file's tags on upload (`apps/api/src/lib/audioMetadata.ts`, `mapRightsMetadata`):
  composer ← `composers`, lyricist ← `lyricists` else `writers` (several names joined with "; "), publisher ←
  `publishers` else `labels` (ID3 `TPUB` lands in `labels`), isrc ← first of `isrcs`, year ← `year`. Editable in
  the song dialog's collapsible "Rights & credits" section. Replacing a song's audio file fills only fields that
  are still empty. **Backfill of existing songs:** at every api start a one-shot job
  (`modules/library/songMetadataBackfill.ts`) reads the tags of every song whose `metadataScannedAt` is null —
  header only (`parseStream`, no cover art, no duration scan; the Garage stream is closed right after) — fills only
  fields that are still null (one `COALESCE` update, so a manual edit is never overwritten) and stamps
  `metadataScannedAt`; it logs `metadata backfill: filled rights metadata on N song(s)`. Later starts skip stamped
  songs. A song whose object can't be read from storage stays unstamped and is retried next start; a file whose
  tags can't be parsed is stamped. `POST /library/songs/rescan-metadata` (`library.music.edit`) re-reads every
  song that still has an empty rights field, with the same only-fill-empty rule. It answers **202 `{started: true}`**
  at once and runs in the background (a whole-library scan can take minutes); the counts are logged as
  `metadata backfill (missing): filled rights metadata on N song(s)` with `{scanned, filled, failed}`. Scans run one
  at a time: a rescan requested while another scan runs is queued after it (a second request while one is still
  waiting joins it). In the song dialog only the rights fields you changed are sent, so a value the backfill filled
  meanwhile is kept, and when you replace the audio file its tags fill the rights fields that are still empty and
  that you did not edit. When a song is aired, `claimNextQueueItem` copies album and the rights fields into
  `PlaybackHistoryEntry.*Snapshot` so history stays correct after later edits.
- **Dashboard scratch pad** — a 2×5 grid of manager-assignable jingle shortcut buttons on the Dashboard (right
  panel), each triggering the same real jingle-overlay play as the quick search. Assignments are configured on the
  new Settings → Scratch Pad page and persist to a `ScratchPad` singleton row (`GET/PUT /settings/scratch-pad`,
  same findFirst-or-create pattern as `StationSettings`). The big OFF/AUTO/MANUAL pill is a real button (click to
  toggle `POST /queue/mode`, disabled while OFF/silence); the ON AIR/off air pill is now a real, fully-wired live
  mic broadcast -- see the **Live Mic** entry below.
- **12h/24h clock format** — a station-wide display preference (`StationSettings.timeFormat`, Settings → Station
  Settings → Display), read via `useTimeFormat()` and applied everywhere a clock time is rendered (Dashboard,
  Queue, Schedule, Ads, External Streams, Separation Rules).
- **Station time zone (0.5.0)** — `StationSettings.timeZone`, an IANA name (default `UTC`), edited in Settings →
  Station Settings → Display (`settings.station`) with a one-click "Use browser time zone" fill. The api and the
  panel validate it the same way (`isValidTimeZone` in `packages/shared-types/src/lib/timeZone.ts`: the runtime's
  `Intl.DateTimeFormat` must accept it); an unknown name answers 400. The airplay report computes month
  boundaries in this zone.
- **Listener counting (0.5.0)** — Caddy's `.m3u8` access log written to a rolling file on the shared tmpfs
  `listener_log_v2` volume and tailed by the api's collector, salted-hash client
  keys (no IPs/User-Agents stored), the live count on `GET /status/listeners` and `radio.control.listeners` every
  10 s, the TopBar headphone chip, per-minute `ListenerSample` rows (distinct + peak, pruned after 25 months) and
  `PlaybackHistoryEntry.listenersAtStart` — see [Listener counting](#listener-counting). Verified by tests
  (`apps/api/src/modules/listeners/*.test.ts`: log parsing incl. malformed lines and non-playlist paths, dedupe,
  60 s expiry, the per-IP User-Agent cap, the full-set drop without a per-hit scan, midnight salt rotation, minute
  rollover + peak, the upsert, lines appended to a real log file, listenersAtStart; `logTailer.test.ts`: start at
  the end, partial lines, a late file, roll, truncation, the per-poll budget, over-long lines,
  the prune; panel `listenerStore.test.ts`) and on the dev stack (three curl clients with distinct User-Agents → 3,
  back to 0 about 60 s after they stopped, one `ListenerSample` per minute, `listenersAtStart` on claimed items,
  playlists still 200 in ~2 ms with the api stopped, and the count kept at 2 after the api was recreated onto a
  new IP without restarting the webserver). The airplay
  report reads this data (see the next entry).
- **Airplay report (0.5.0)** — the Reports page (`reports.view`): month (station time zone, DST-correct), kind
  filter, plays/summary views with the rights columns (snapshot first, the song's current value as fallback),
  totals, listener avg/peak per play from the minute samples, the Czech-Excel CSV download and the hourly listeners
  chart — see [Reporting](#reporting) and ADR-0021. Verified by tests (`apps/api/src/modules/reports/*.test.ts`:
  snapshot fallback, deleted songs, summary grouping, Europe/Prague March/October and UTC month boundaries, avg/peak
  window maths, CSV quoting and the injection guard; the route matrix; panel `ReportsPage.test.tsx`: gating and the
  default month) and on the dev stack (December 2026: 1415 song plays / 8 distinct songs / total duration equal to
  the `PlaybackHistoryEntry` table, CSV rows = plays + header, BOM/`;`/CRLF, 401 without a session).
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
  leaving dead air indefinitely. Since 0.8.0 a relay URL must be http(s) and must not point at a private address
  (checked when saved and again before the start), and the relay's ffmpeg is limited to the http(s) protocols
  ([Security](#security)).
- **Clock Wheels** (`ClockWheel`/`ClockWheelSlot`/`ClockWheelStep`) — the lowest-priority queue-fill tier: one
  required **Default** wheel (seeded, never deletable, no day/time window of its own) plus any number of
  manager-defined wheels, each with one or more weekday+time-range slots (midnight-wraparound slots handled, e.g. a
  22:00–06:00 night show) and an ordered rotation of pick-rule steps (song/jingle/ad, an optional category-or-all
  and tag filter, and a selection strategy — `RANDOM`, `LEAST_RECENTLY_PLAYED`, or `WEIGHTED_RECENCY`, written as a
  dispatch table so more strategies can be added later). Full CRUD (`apps/api/src/modules/clockWheels/`) rejects
  overlapping slots between active, non-default wheels so at most one ever matches a given moment. Every 15s
  scheduler tick (`apps/api/src/scheduler/clockWheelEngine.ts`) keeps the queue filled
  `queuePlanningHorizonMinutes` ahead (Settings → Station Settings, default 4h, at most 24h; the tick also stops at
  1000 pending clock-wheel items, `MAX_PENDING_CLOCK_WHEEL_ITEMS`): it picks the wheel active at each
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
- **Live Mic (v3, Opus chunks, one decoder per connection -- see [ADR-0007](docs/adr/0007-live-mic-v3-opus-chunks-per-connection-decoder.md); supersedes the v2 raw-PCM transport of [ADR-0002](docs/adr/0002-live-mic-v2-pcm-transport.md) in part)** -- a browser
  mic broadcast into the encoder's mixer. The transport is the LiveSport one (MediaRecorder Opus chunks over a
  websocket, a disposable ffmpeg decoder per connection) with LiveSport's parameters; v3 returns to the v1
  architecture. Wire contract (constants, Zod schemas, container magic check) lives in
  `packages/shared-types/src/live-mic/protocol.ts` and is imported by both ends. Measured end to end in headless
  Chrome against the dev stack on 2026-12-06 with 2 s chunks (numbers and method at the end of this entry); the
  250 ms timeslice, the Safari warm-up and the song-start wait of [ADR-0011](docs/adr/0011-live-mic-250-ms-timeslice-with-600-ms-hold-0-9-s-latency-safari-5-5-s-capture.md)
  (2026-12-07) were measured off-stack (WebKit and headless Chrome recordings replayed through the encoder's own
  decoder, playout buffer and duck; see "Latency pass" below). A full-stack run with Safari is still pending.
  - *Browser* (`apps/control-panel/src/lib/liveMicBroadcast.ts`, `lib/audio/broadcastAudioEngine.ts`,
    `lib/audio/micLimiterWorklet.js`): a single `BroadcastAudioEngine` owns the microphone and the Web Audio graph
    (one `getUserMedia` for the mic test, the broadcast and the header Monitor's "Hear my mic"; the capture is shared
    through named holds and closed when the last hold is released). `getUserMedia` runs with echo cancellation / noise
    suppression / auto gain control **off** (see Troubleshooting), asks for 48 kHz and one channel (ideal values) →
    optional voice processing (80 Hz highpass + gentle compressor, toggle persisted, crossfaded so toggling on air
    never clicks) → mic-volume `GainNode` (0-400 %) → AudioWorklet `mic-limiter` (peak limiter, -1 dBFS ceiling, instant
    attack, ~200 ms release, bit-exact below the ceiling; it also posts the input peak for the level meter) →
    a `MediaRecorder` on a fresh tap of that signal. The tap keeps the default stereo channel count, so the recording
    is dual mono. The recorder uses the first format the browser supports, in this order: `opus-webm`
    (`audio/webm;codecs=opus`), then `opus-ogg` (`audio/ogg;codecs=opus`) at 96 kbit/s with a 250 ms timeslice
    (`LIVE_MIC_OPUS_BITRATE`, `LIVE_MIC_TIMESLICE_MS`; Safari emits exactly 250 ms chunks, Chrome 300 ms ones because
    it rounds up to whole 60 ms Opus packets). **Safari only:** a microphone opened less than 5.5 s ago
    (`WEBKIT_CAPTURE_WARMUP_MS`, `lib/audio/captureConstraints.ts`) is not put on air yet: ON AIR counts down
    ("Mic in 5… 4… 3…", cancellable) until the capture is that old and then goes on air by itself, because WebKit
    delivers it ~25-30 dB too quiet for its first ~4.9 s (see Troubleshooting). A capture that is already open (Mic
    ready, an earlier broadcast, the mic test or the header Monitor) counts from its own open, so it is usually warm
    and ON AIR is instant. **Mic ready** (ADR-0011 amendment): by default the microphone is off; the Mic ready button
    next to ON AIR opens it under its own `mic-ready` hold without going on air ("Warming up… ready in N s", then
    "Mic ready ✓"), and it stays open until the presenter clicks it again (Release), leaves/reloads the page or logs
    out -- no inactivity timeout (the OS microphone indicator stays on meanwhile). Going OFF AIR (or cancelling a
    countdown, or a failed start, once the mic was open) also leaves it ready, so the next ON AIR is instant. A device
    switch while ready re-warms it with a new countdown. It exists in every browser; outside WebKit it is ready at once. There is no PCM, mp3 or mp4 fallback: a browser that can record
    neither gets an "unsupported browser" reason before any session is created. Each chunk is **one binary websocket
    message with no header of our own**. The recorder starts only after `ready`, and every connection (including
    every reconnect) gets a fresh recorder, because a WebM chunk after the first carries no container header and
    cannot be decoded by a new decoder. Audio spoken while disconnected is therefore not queued or replayed. If
    `socket.bufferedAmount` exceeds 64 KiB the client does not drop a chunk (that would corrupt the container
    stream): it closes the socket and reconnects with a fresh recorder, and the UI shows "weak connection" for 3 s.
  - *Handshake*: `ws(s)://<page host>/live-mic/<sessionId>` (no credentials in the URL; Caddy and the Vite dev proxy
    strip `/live-mic` and forward to `encoder:8080`). The first message must be `{type:"hello", v:3, token,
    format}` (`format` is `"opus-webm"` or `"opus-ogg"`; there is no `sampleRate`) within 5 s; the encoder answers
    `ready` (only then does the panel start its recorder), sends `stats` every 500 ms (`state`, `bufferMs`,
    `targetMs`, `levelDb`, `underruns`) and `ending {reason}` before it closes a session. The first binary message
    must start with the container magic of the announced format (`1a 45 df a3` for WebM, `OggS` for Ogg). The client
    ends gracefully by waiting up to 1.5 s for the recorder's final chunk, then sending `bye`. Messages over 512 KiB
    close with 1009 (a 250 ms chunk at 96 kbit/s is about 3-4 KiB). Close codes: **4001** unauthorized / no hello /
    protocol version other than 3, **4008** session ended or expired, **4009** replaced by a newer socket for the
    same session (the newer one wins), **4400** bad stream (first message not binary, or it fails the magic check
    for the announced format) -- all four terminal (a path naming a session the encoder does not know gets 4001 at
    once, before taking one of the 32 connection slots, so anonymous connections cannot fill them); **4500** the
    decoder for this connection died or produced no audio (retryable: the client reconnects with a fresh
    recorder); anything else (network drop, 1013 when the 32-socket cap is hit, 1006) also makes the browser keep
    capturing and reconnect with the same session id + token (first retry immediate, then 250 ms → 2 s backoff)
    for up to 20 s. The backoff and the 20 s start over only when `stats` show audio from the link in the
    encoder (`bufferMs` > 0 or a level above the floor), not at `ready`: a connection that is accepted every time
    but whose decoder keeps dying backs off like an unreachable one and gives up after 20 s with "the encoder
    couldn't decode the audio this browser recorded". After `bye`, only a close with 1000 or 4008 counts as a
    clean stop; any other close makes the panel end the session through the api.
  - *Encoder* (`apps/encoder/src/ws/liveMicServer.ts`, `controllers/liveMicController.ts`, `sources/micSource.ts`,
    `sources/mic/micDecoder.ts`, `sources/mic/playoutBuffer.ts`): every websocket connection spawns its own
    `ffmpeg` (explicit `-f webm` / `-f ogg` demuxer, timestamps from the wall clock, container timestamps replaced
    by the sample count so chunk gaps never become PTS jumps) that decodes the chunks written to its stdin to mono
    f32le 48 kHz on stdout. The decoder is pinned to Opus (`-c:a libopus` before the input, `-map 0:a:0`,
    `-protocol_whitelist pipe`): a track in any other codec inside a valid container produces no audio at all
    instead of being decoded and aired. The downmix filter (`aresample=rematrix_maxval=1,aformat=channel_layouts=mono`) is meant
    to keep the level for both a true mono recording and Chrome's dual-mono one; the real-ffmpeg tests generate a mono
    and a stereo fixture at test time and check that the level is preserved. A decoder is never reused: it is
    ended on a graceful stop or a dropped socket (what it already decoded still plays) and aborted on takeover or
    session end. If ffmpeg exits unexpectedly, produces no PCM for 6 s (`LIVE_MIC_DECODER_STALL_MS`, a fixed value,
    not a multiple of the timeslice; a healthy decoder answers a chunk within 2-8 ms) after a chunk was written
    to it (stuck, or reading without decoding), or lets more than 1 MiB pile up in its stdin pipe (a memory bound),
    the connection is closed with 4500. All decoders of a session feed one **fixed playout buffer**: playback starts
    600 ms (`LIVE_MIC_PLAYOUT_HOLD_MS`) after the first decoded samples arrive, and again after an underrun, which
    fades the frame out and re-holds once (no gradual target growth). The hold is the margin by which a chunk may be
    late, whatever the chunk length (the depth floor just before each chunk is the hold), so it stayed 600 ms when the
    timeslice went from 2 s to 250 ms. If the buffer's minimum depth stays more than
    1 s above the hold for a whole 10 s window (1.5 s before ADR-0011), the excess is cut with a 5 ms crossfade (a stall followed by a
    burst costs latency for at most one window). The mic duplicates to stereo at unity gain (the level is set in the
    browser). A new connection's decoder is spliced in after the previous one's tail (old tail faded out, new audio
    faded in). **Expected latency**: about 0.85 s (Safari) to 0.95 s (Chrome) from the speaker to the mixer by design
    (one chunk interval -- 250 ms, Chrome 300 ms plus its ~60 ms encoder delay -- plus the 600 ms hold), plus the
    limiter's ~5 ms; it was ~2.6 s with 2 s chunks. Liveness: ws ping every 5 s and a 5 s
    no-audio watchdog (many timeslices); a dropped socket puts the session into `reconnecting`, and it
    ends ("reconnect timeout") unless audio flows again within 20 s of that drop -- neither a reconnect's hello
    nor a received chunk resets the deadline, only the first samples decoded from the new connection (ADR-0005,
    tightened in ADR-0007), so a stream ffmpeg cannot decode ends the session after 20 s instead of looping on
    4500 until the session expires. Each session logs a summary line (chunks and bytes in, samples out, underruns,
    trims, `maxDepthMs`, `peakDb`, ...).
  - *Mixing* (`core/mixer.ts`, `core/duck.ts`, `core/limiter.ts`): music ducks to the **music volume** only while
    the mic is actually *delivering* audio (not at authorization/connect) — dB-linear ramps, 300 ms attack, 1 s
    release, holding through gaps up to 2 s; combined with a jingle duck as `min()`, not the product. A music-volume
    change while ducked ramps over the whole distance in the same attack/release time (0 % → 60 % used to crawl up
    at 4.4 dB/s and took ~13 s). The bus is a
    linear sum into one always-on, stereo-linked look-ahead peak limiter (ceiling 0.98, 5 ms look-ahead → ~5 ms
    added latency, 150 ms release, bit-transparent below the ceiling) — the old `Math.tanh` soft clip is gone, here
    and in the song crossfade. A throwing mic source is unmounted; any other tick error writes silence but never
    stops the audio clock.
  - *Song start after the presenter* (`controllers/queueController.ts`, `LiveMicController.micPlayoutLagMs`,
    `MicSource.playoutLagMs`): because the mic reaches the mix ~0.9 s after it is spoken, a song started the moment
    the presenter clicks would play over their last words. A presenter's own song change -- Skip / Start
    (`AdvanceCommand` reason `skip` or `manual-start`) -- therefore waits until the mic audio captured up to the
    click has played: the playout hold still to run + the buffered audio + (while a socket is attached) the audio
    recorded since the newest chunk arrived (capped at 1 s), over the live session and any session still draining,
    plus 100 ms (`MIC_TAIL_MARGIN_MS`), and never more than 3 s (`MAX_MIC_TAIL_WAIT_MS`). That covers both "clicked
    next while still ON AIR" (it waits ~0.95 s) and "went OFF AIR, then clicked next" (it waits only for the draining
    tail). Natural song ends, mix-out triggers and `scheduled` advances never wait. The duck needs nothing special:
    it follows the mic's delivery, so it holds while the presenter keeps talking and releases (1 s) when the drained
    mic is unmounted, while the new song fades in. The wait is logged ("song change waits for the live mic's words
    ...") and delays the command's ack, not the command router.
  - *Session control* (encoder is the source of truth): states `connecting` (authorized, no socket yet, not ducked,
    ends after 30 s) → `live` ⇄ `reconnecting` → `ending` (draining). Every change is published on
    `radio.encoder.status.live.state` and embedded in each heartbeat (`live`). The session expires after 6 h (encoder
    timer). The token is kept by the encoder only as a SHA-256 digest, never logged, and redacted from the api's
    `CommandAuditLog`. Several sessions can be on air at once (v0.4.0, up to 4, one per user): a user's new
    `live.start` replaces their own session, and at the cap a start is refused (command ack `ok:false`, "the live
    mic session limit is reached") unless it names a `replaceSessionId`, which ends that presenter with
    `ending "taken over"` — see [Several presenters on the live mic](#several-presenters-on-the-live-mic).
    `live.start` carries the issuing user's `sessionVersion` and the encoder reports it back on each session in
    `live.state` (optional on both, for mixed versions); the api stops a session whose owner has moved on.
  - *API* (`apps/api/src/modules/liveMic/`): mirrors the encoder's snapshot (adopted from the next heartbeat after an
    api restart; reads as "no sessions" once the encoder has been silent for 15 s). `GET /live-mic/state` →
    `{sessions[], session (deprecated), musicVolume}`; `POST /live-mic/session {replaceSessionId?}` → **201**
    `{sessionId, wsPath, token, expiresAt, musicVolume}` once the encoder reports the session (≤ 3 s, else **503** + a
    stop command), **409** `{error, reason:"capReached", max, sessions[], active}` when 4 others are on air — also when
    only the encoder knew (it re-publishes `live.state` right before refusing, so the api answers 409 with the list
    even with an empty mirror) — or `reason:"replaceGone"` when the session to replace is no longer on air, and an
    immediate 503 when the encoder refuses for another reason; `POST /live-mic/stop` stops every session on air (404
    if none); `POST /live-mic/session/:id/stop` stops one (404 if nobody knows it); `POST /live-mic/music-volume {volume}` persists
    `StationSettings.liveMusicVolume` (default 0.3) and publishes it — and the api re-sends the saved value whenever
    the encoder reports a different one (e.g. its 0.3 default after a restart).
  - *Control panel* (`lib/liveMicStore.ts`, `components/LiveMicControls.tsx`, `NavSidebar.tsx`): the broadcast lives
    in a module-level zustand store, so route changes never end or orphan it. Go-live opens the mic first, then
    creates the session, then does the hello/ready handshake. Every tab lists "ON AIR by <user> since <time>" for each
    presenter (from `/live-mic/state` + `live.state` + heartbeat, talking dot from `live.levels`) with **Stop** (and
    **Replace** when the mic is full) per presenter, a global on-air box in the sidebar listing everyone, a `beforeunload` confirm while live and `bye` on `pagehide`. Input level
    meter with clip indicator, **Mic ready** (keeps the mic open and warm between broadcasts, see *Browser* above;
    the meter runs while ready), **Test microphone** (meter only, no session), device picker that never prompts on page
    load (`enumerateDevices` + `devicechange`, falls back to the default input when the saved one vanished, locked
    on air), and the encoder-reported buffer/underrun stats. On the Dashboard, ON AIR, Mic ready, the level meter,
    the on-air banner and the warnings are always visible; the mic settings (device, mic volume, voice processing,
    music-under-mic volume, Test microphone) sit in a **Mic settings** block that is collapsed by default and, while
    closed, shows a one-line summary ("<device or System default> · Mic 120% · Music 30% · Voice processing on").
    Open/closed is remembered per browser (`spectado.liveMic.settingsOpen`, `lib/audio/micPreferences.ts`). "Hear
    my mic" is in the header Monitor, not here. Mic capture needs a secure context (HTTPS or `localhost`); the panel
    checks this before creating a session.
  - *Tests*: vitest suites cover the protocol (constants, schemas, magic check), the decoder (with the real `ffmpeg`
    binary for the filter, on mono and stereo fixtures generated at test time, and with a fake process for the
    lifecycle), the playout buffer (hold, underrun, trim, splice, end; 2 s and 250 ms chunks, clock drift), the mic
    source (including its playout lag), the controller, the queue's wait for the mic tail, the websocket
    server (real `ws` client on an ephemeral port), the command router, the api mirror/routes, and in the panel the
    link, the audio engine (fake `AudioContext`, Safari capture warm-up, holds), the live-mic store's Mic ready /
    countdown state machine (`liveMicStore.test.ts`), the mic-settings summary and its remembered open/closed
    state (`micPreferences.test.ts`) and the limiter worklet.
  - *Measured end-to-end (2026-12-06, dev stack on Docker Desktop for macOS, headless Chrome 158 with a fake-mic
    WAV, real CDP clicks on the panel at `:8000/manage/`, music volume 0 while the mic plays).* Method: the WAV is a
    60 s loop of a 1 kHz tone at -12 dBFS (10 s steady, then 0.4 s on / 0.6 s off); a hook in the page timestamps the
    tone onsets on the captured stream; every HLS segment of both variants is downloaded and decoded, the tone is
    tracked in 10 ms windows, and HLS `PROGRAM-DATE-TIME` is mapped to mixer time (offset 1.07 s, checked against
    the encoder's duck-engage timestamp to within 25 ms). Results:
    - **Recording:** Chrome recorded `audio/webm;codecs=opus`, stereo with identical channels (dual mono), at
      about 91 kbit/s. Chunks arrived every 2040 ms (p05-p95 2033-2048 ms). There was one `getUserMedia` per page
      and one decoder per connection.
    - **Level:** -15.06 dBFS RMS at the encoder input (the uplink), against the WAV's -15.05. On air, both HLS
      variants measured -14.86 to -15.19 dBFS RMS per minute over 10 minutes, and the 1 kHz amplitude had a median
      of -12.01 dBFS. Mono and dual mono stay at unity gain, with no 3 dB or 6 dB error.
    - **Latency:** click to first mic audio in the mixer took 2.75-2.81 s in three runs (the button showed ON AIR
      after 0.52 s). Steady-state capture to mixer was 2.64 s median (p05 2.63 s, p95 2.67 s, n = 501), which is
      the 2040 ms chunk interval plus the 600 ms hold.
    - **10-minute run** (600 s, 295 chunks): 0 underruns, 0 trims, 0 dropped chunks, 0 decoder restarts and 0
      encoder warnings. The playout buffer's minimum depth stayed at 540-560 ms in every minute, so it did not drift.
      All 501 on-air beeps matched the pattern: no gap, and no on or off period off by more than 30 ms.
    - **Duck:** music was ducked by 10.5 dB at a music volume of 0.3 (20·log10 0.3 = -10.46). The duck engaged on
      the first delivered mic frame and released 2.6-2.7 s after Stop, once the tail had played.
    - **Stop:** the mic audio up to the click went on air. The last beep was cut at the click time.
    - **Robustness:**
      - `docker compose restart webserver`: the socket closed with 1001 and the client reconnected 74 ms later
        (one failed attempt in between). There was one on-air gap of 1.6 s, of which about 1.0 s of speech was
        lost.
      - Killing the decoder ffmpeg with SIGKILL gave a 4500 and an immediate reconnect, with a gap of 1.0 s
        (about 0.4 s of speech lost).
      - A 3 s stall (`docker compose pause webserver`, or CDP offline) caused no socket close. It produced one
        underrun (a 2.3-2.5 s gap with nothing lost), the "weak connection" note, and about 1.7-1.9 s of extra
        latency. That extra latency was trimmed about 12 s later (one trim, an audible jump), so the latency
        returned to normal.
      - Take over from a second page: the first page got `ending "taken over"`, its 1.46 s tail played out, and
        the new presenter followed after 0.7 s of silence.
    - **Hostile clients:**
      - Garbage as the first binary message closed the socket with 4400 within 2 ms, and the session ended after
        20 s (reconnect timeout).
      - A client that kept sending the WebM magic followed by garbage, reconnecting every 250 ms, got 4500 on
        every connection, spawned 29 decoders in 20 s, and its session ended at 20.0 s.
      - No mic ffmpeg was left running after either test.
    - **Safari:** three sessions from Safari 27.2 (macOS, real mic, run by hand during the check) each logged 1
      underrun. Each also had about 1.1-1.2 s less decoded audio than wall time, against about 0.1 s for Chrome.
      Explained on 2026-12-07 (below): WebKit's microphone warm-up stalls the AudioContext, so the first chunks hold
      less audio than wall time.
  - *Latency pass (2026-12-07, ADR-0011; off-stack because the dev stack was busy).* Method: a small WKWebView app
    (the system WebKit of Safari 27.2) and headless Chrome 158 ran the panel's graph (getUserMedia with the panel's
    constraints, or a 1 kHz tone with a 30 ms gap every 500 ms; the real `micLimiterWorklet.js`; a
    `MediaStreamAudioDestinationNode` tap; `MediaRecorder` WebM Opus 96 kbit/s), saved every chunk with its arrival
    time, and the recordings were replayed in real time through the encoder's own `MicSource` (one real ffmpeg
    `MicDecoder` per line + `MicPlayoutBuffer`) and `MicDuck` on a 20 ms tick; ffmpeg's per-chunk output delay was
    also checked on the encoder image's ffmpeg 5.1.9. Results:
    - **Safari microphone warm-up (root cause of "the first ~2.5 s are quiet, then the volume jumps").** With
      `echoCancellation: false`, WebKit delivers the built-in microphone ~25-30 dB too quiet (the room floor at -93
      instead of -70 dBFS RMS; a 1 kHz test tone at -110..-120 instead of -80..-96 dB) from getUserMedia until
      +4.89..4.99 s (five runs), then switches to the real signal. The AudioContext stalls for ~0.35 s at +0.4..0.9 s
      and ~0.5 s at +4.0..4.6 s, so a recorder started at +0.3 s gets ~1.0 s less audio than wall time (8.0 s for a
      9.0 s recording), which is the one underrun per Safari session in the logs. Every open (also a re-open) does
      it; no track/context event marks it; with echo cancellation on, the capture is digital silence for ~1.2 s
      instead. A recorder started at +5.5 s had full-length chunks, no level jump and no underrun.
    - **Chunking:** WebKit 100/250/500 ms timeslices gave chunks every 100/250/500 ms (p95 +2 ms, also in a hidden
      view), each fully decodable on arrival; Chrome gave 300 ms (250) and 540 ms (500) chunks, p95 jitter 5 ms. The
      decoder's first output followed each write by 2 ms (p50; max 8 ms) on ffmpeg 5.1.9 and 0-1 ms on ffmpeg 9.
    - **Latency** (recorder emit -> mixer, replay): 2 s chunks + 600 ms hold: 2.2-2.4 s with Safari's mic (1
      underrun), 2.64 s in Chrome (2026-12-06 e2e). 250 ms + 600 ms: 0.86 s (WebKit, p05-p95 0.857-0.861 s), 0.85 s
      in Chrome (+ ~60 ms Chrome encoder delay, so ~0.91 s capture -> mixer), 0 underruns, 0 trims. Click -> first mic
      audio in the mixer: ~0.9 s with a warm capture; in Safari with a fresh capture 6.6 s (5.5 s warm-up + 0.25 s +
      0.6 s) instead of 3.1 s, but without the quiet start.
    - **Duck and level:** the music duck (-10.5 dB at volume 0.3) engages on the first delivered mic frame in both
      cases; before the fix it engaged on Safari's quiet warm-up audio, so the music dropped ~1 s before the voice
      became audible. The mic level is unity once warm.
    - **Still to run on the full stack:** a real Safari session (warm-up gate, ~0.9 s latency, 0 underruns over
      10 min, Skip while ON AIR and after OFF AIR), Chrome with a hardware mic, and a background tab in Chrome.
    - **Not measured:** a Chrome hardware mic, Firefox, HTTPS/remote networks, and real packet loss (only the
      stalls above).

    *v2 history* (raw PCM transport, headless Chrome with a fake-mic WAV, 2026-12-05, numbers
    from that setup only): mic -> mixer latency median ~220 ms, click -> first mic audio ~0.34 s. Those numbers do
    not apply to v3.
- **Header Monitor** (`apps/control-panel/src/lib/monitor/`, `components/MonitorControl.tsx`, `apps/encoder/src/nats/monitorState.ts`,
  `apps/api/src/modules/status/monitorCache.ts`) -- see the **Monitor** section near the top. The encoder resolves
  its mixer into a `MonitorState` and publishes it on `radio.encoder.status.monitor` on every change (including
  the mixer's mic duck engaging or releasing, `mic.ducked`) and on every heartbeat tick; the api caches the latest in Redis (`monitor:current`) and serves it with the api clock and the
  receive time at `GET /status/monitor` (any logged-in user; `Cache-Control: no-store`; `state` is `null` before
  the first message). Verified by unit tests (mix model, clock sync, engine adapter fakes, the NATS schema, the api
  cache) and end to end on 2026-12-06 in headless Chrome against the dev stack, through Caddy (`:8000`, baked build)
  and the Vite dev server (`:5173`), with real clicks and keyboard (CDP), a fake mic, on-air audio decoded from the
  HLS segments and the monitor's own output recorded inside the page:
    - **UI:** the pill is in the TopBar on all 15 routes at 1440 and 1024 px (no horizontal overflow); Enter opens the
      popover with focus on the selected mode, arrows select (with wrap-around), Escape closes it and returns focus to
      the pill; `hls.js` is fetched only when the popover first opens.
    - **Stream:** `currentTime` advances 0.55 s after the click; the pill reads "~12 s behind" (hls.js latency); the
      real delay from the mix, estimated from the playlist's newest PROGRAM-DATE-TIME, is 12-16 s (mean about 14 s,
      sawtooth with the 4 s segments). It keeps playing across client-side route changes, Off stops all segment
      requests (0 in the next 15 s) and Stream again rejoins at the live edge. Same through Caddy and the dev proxy.
    - **Realtime:** `GET /status/monitor` clock offset -0.5 to -6.5 ms (round trip 3 ms); monitor messages arrive
      over NATS-ws 2-17 ms after the encoder's `ts`; library audio loads as `206` Range responses through Caddy.
      Deck `currentTime` minus the expected position: median -5 ms (p05 -15, p95 +67, n 493). Against what really
      went on air (the panel's output, recorded at the output with its latency, cross-correlated with the decoded
      HLS mapped to mixer time, correlation 0.97-1.00): +145 to +151 ms for mp3/m4a files seen from their mount,
      +78 ms for an m4a joined mid-track, -250 to -312 ms for a 50 MB FLAC seen from its mount and -432 ms for that
      FLAC joined mid-track. The spread is the encoder's ffmpeg start lag, which the panel assumes to be 200 ms
      (`ENCODER_START_LAG_MS`) but which measured 114-116 ms for mp3/m4a and 519-525 ms for the FLAC on air. Exact
      alignment would need the encoder to publish when a mount's first frame reached the mix.
    - **Transitions:** a skip crossfades both decks with complementary equal-power gains over 5 s and releases the
      old deck; a jingle ducks the music deck to -14 dB with its fades and restores it; a track that plays to its end
      stops at 60.0 s without restarting; going on air without the headphone confirmation switches the monitor Off
      with a toast, with it the monitor stays on and the music ducks to the music volume (0.3) when the encoder's duck
      flag flips. Relay: not tested (no stream URL that both the encoder container and the browser can reach).
    - **Hear my mic:** one `getUserMedia` on enable, its own running `AudioContext` (separate from the ingest one),
      released (track stopped, contexts closed) on disable; going on air while it is on does not call `getUserMedia`
      again and stopping the broadcast keeps the capture until the monitor is switched off. The uplink sent to the
      encoder while Realtime played music and "Hear my mic" was on had a median of -108 dBFS in the fake mic's gaps:
      no monitor or programme audio in the recorded signal (software path; acoustic feedback is out of scope).
    - **Exclusivity:** 20 fast mode switches (30-150 ms apart), three times: always exactly one playing element and at
      most one running Realtime context, and after Off no playing element, every monitor context closed and the
      interval count back to the baseline. A reload starts Off with the volume (0.35) remembered.
    - **Encoder and api logs:** no warnings from the monitor publish. On air, measured with the monitor closed: an
      equal-power 5 s crossfade and the jingle duck at -14.1 dB.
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
- **Stream Settings** (`StreamSettings`, Settings → Stream Settings) — two independent outputs, each with an Enabled
  switch (HLS and Icecast, 0.7.0: see [Icecast output](#icecast-output); the rest of this entry is the HLS side), the
  HLS codec (AAC/MP3), low/high variant
  bitrate, HLS segment length + segment count (the live-edge/time-shift/DVR window is `segmentSeconds × segmentCount`), and a
  **real** Low Latency HLS toggle. The encoder fetches this singleton row at boot (`GET
  /internal/stream-settings`, retried a few times, falling back to the pipeline's original hardcoded values if the
  API never answers) and picks its pipeline from it; a saved change goes on air with **Apply and Restart** on the settings
  page (`radio.encoder.cmd.output.reload`, which re-reads the row and starts, stops or restarts only the outputs that differ -- see
  [Icecast output](#icecast-output)) or on the next encoder restart. Orphaned segments that could
  previously accumulate forever across encoder crash-restarts (a muxer's own segment-deletion logic only prunes
  segments *its own* process created — a fresh process after a crash never knew about the previous one's files) are
  fixed by wiping and recreating the output directories on every (re)spawn of either pipeline below, not just the
  initial boot.

  **Two genuinely different HLS pipelines, selected by `lowLatencyEnabled`** (`apps/encoder/src/process/outputHost.ts`
  constructs one or the other, never both at once; the Icecast push, `icecastEncoder.ts`, is the other, independent
  slot):
  - **Standard** (`lowLatencyEnabled: false`) — `apps/encoder/src/process/masterEncoder.ts`, unchanged from before
    this feature: a single ffmpeg process does encode *and* HLS muxing (`-f hls`, mpegts segments) in one step.
    Until 0.6.1 this pipeline encoded `low/` and `high/` identically (both at the high bitrate); see the note at the
    top of this section.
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

- **Podcasts** ([ADR-0010](docs/adr/0010-podcast-episodes-are-streamed-directly-from-the-publisher-s-enclosure-url-not.md)) — RSS feeds with scheduled refresh, latest / second-latest / random / fixed
  episodes in clock-wheel steps, schedule rules and the manual queue, per-item skip-if-already-played, on-air
  streaming through the api's guarded proxy (nothing cached), preview + Realtime monitor through the same proxy, and
  a failed stream reported back so it doesn't count as aired. Verified end to end on the running stack over the API
  (feed add/refresh/delete, manual and play-next adds, clock-wheel LATEST/SECOND_LATEST/RANDOM steps, schedule
  rules with skip-if-played, a 404 enclosure falling through in under 0.5 s). Not yet click-tested in a browser:
  the Podcasts page, the pickers and the "not in feed" toggle are covered by unit tests and API checks only. See
  [Podcasts](#podcasts).

**Stubbed:** nothing, as of this pass — see the **Live Mic** and **Voice Track** entries above.

## Troubleshooting

**After an upgrade to 0.9.0 or later the stack does not come up: `garage` is unhealthy and its log says "Cannot
open LMDB database: Permission denied".** The compose file is older than 0.8.5. Since 0.9.0 Garage runs as uid 1000
and its volumes are still root-owned; the `volume-owner` service that hands them over is in the newer compose file.
Take it (re-run `install.sh`, or copy `deploy/docker-compose.yml` over yours; `.env` stays) and run
`docker compose up -d`. Nothing was changed in the volumes; no manual `chown` is needed.

**The web server logs `WARNING: HLS listeners are NOT counted` (and the api `the playlist log directory does not
belong to this stack's user`).** The compose file is from 0.8.5 or 0.8.6: it mounts the listener log tmpfs
root-owned, and since 0.9.0 nothing runs as root to hand it over. Everything else works; HLS listeners read 0 live,
`listenersAtStart` is empty and no per-minute samples are stored while HLS is on air (Icecast listeners are not
recorded for those minutes either, a partial figure would undercount). Take the current compose file and run
`docker compose up -d`; the old `listener_log` volume is then an empty leftover (`docker volume rm`).

**`volume-owner` exits with `could not hand ... over to 1000:1000`, or the encoder or web server stops with `ERROR:
... cannot write to ...`.** A volume could not be given to uid 1000: a read-only mount, a network filesystem that
squashes root, or (for the `ERROR`) a compose file without the `volume-owner` service. The message names the
directory and its owner. Fix the mount, or hand the directory over once on the host or with
`docker run --rm -u 0 -v <project>_<volume>:/v alpine chown -R 1000:1000 /v`, then `docker compose up -d`. Unlike
0.8.5 to 0.8.6, a service no longer falls back to running as root.

**Everyone was logged out after upgrading to 0.4.0.** Expected, once: tokens now carry a session version (`sv`)
and older ones are refused. Log in again.

**"forbidden" (403) on an action that used to work.** Since 0.4.0 each write needs a permission key; the response
lists the missing ones in `required`. An ADMIN has every key; a MANAGER only the stored ones (existing MANAGERs got
everything except `users.manage`, `audit.view` and `settings.stream`). See [Users and permissions](#users-and-permissions).

**A button is greyed out / a page or menu entry is missing in the control panel.** The panel hides or disables what
your permissions don't allow — hover a disabled button to see which key it needs. After an admin grants you a key,
switch away from the tab and back (or wait for the 10-minute refresh): the panel re-reads `/auth/me` on focus. If a
button still answers "You don't have permission to do that.", the api refused it — that is the authority, the panel
only mirrors it.

**"at least one active admin must remain" (409) / "you cannot ... yourself" (409) on the Users page.** Lockout
protection: the last active ADMIN can't be demoted or deactivated, and nobody can deactivate or demote themselves or
remove their own `users.manage`. Promote or create another ADMIN first. A non-ADMIN with `users.manage` gets 403 when
editing an ADMIN, changing a role or granting a key it doesn't hold itself (the response lists them in `keys`).

**Logged out right after someone edited my account.** Expected for a password reset, a role change, deactivation or
"Log out everywhere" — they bump the session version, and since 0.8.1 they also end your live-mic session.
Permission changes don't log you out; they apply on the next request.

**Someone shows as online after closing the panel / a user flickers in and out of the online list.** A tab is
removed on `pagehide` (best effort) or after 45 s without a heartbeat, so a crashed browser lingers for up to 45 s.
The opposite — a user dropping out while their tab is open — means the tab's heartbeat stopped: the heartbeat clock
runs in a Web Worker to escape Chrome's intensive throttling of hidden tabs, but a browser that freezes background
tabs entirely (memory/energy saver, mobile), or one without Worker support (falls back to a throttled main-thread
timer), still drops the user until the tab is visible again (it beats immediately on `visibilitychange`). The ON
AIR chip is not affected: it comes from the encoder. A heartbeat answered **429** means the user has 20 panel tabs
open already (`PRESENCE_MAX_TABS_PER_USER`); close some, or wait 45 s for crashed ones to expire.

**No one can log in as an admin (locked out).** Set `SEED_ADMIN_RESET_PASSWORD=true` and `SEED_ADMIN_PASSWORD` in
`.env`, start the stack once (`docker compose up -d`; in dev run the seed by hand, see Getting started), log in, then
set `SEED_ADMIN_RESET_PASSWORD=false` again — while it is `true` every start resets the password and logs the admin
out. The reset also removes the admin's OTP, passkeys, recovery codes and trusted browsers, so a locked-out
admin who lost the second factor gets back in with the password alone.

**OTP codes are refused for every user after `JWT_SECRET` changed.** The OTP secrets are encrypted under a key derived
from `JWT_SECRET`; with another value they cannot be read, so every OTP setup is unusable (the factor still counts, so
the password alone does not let anyone in). Put the old `JWT_SECRET` back, or let each user use a recovery code or a
passkey, or reset their two-step login (**Settings → Users**) and set it up again.

**OTP codes are refused for one user.** Almost always the clock of the phone or the server is off by more than about a
minute (TOTP is time based, 30 s steps). Set both to automatic time. A code also works only once.

**The "Sign in with a passkey" button or "Add a passkey" is missing.** Passkeys need HTTPS (or `localhost`), a host
name (not an IP address) and exactly the origin of `PUBLIC_BASE_URL`. Open the panel on that address; plain HTTP, an
IP address or another host name hides them (the Account security page says which).

**Passkeys stopped working after the station's domain changed.** A passkey belongs to the host name of
`PUBLIC_BASE_URL`; with another one every passkey is unusable and cannot be moved. Use OTP or a recovery code, then
add the passkeys again, or reset the user's two-step login.

**A user lost their phone or passkey.** Recovery codes first; otherwise a user manager uses **Reset two-step login**
(**Settings → Users**), which also logs the user out everywhere. If every admin is locked out, use the seed's admin
reset below.

**Port 80 already in use.** Set `WEBSERVER_HOST_PORT=8000` (or any free port) in `.env` and update
`PUBLIC_BASE_URL` to match (e.g. `http://localhost:8000`) — don't edit `docker-compose.yml`'s port mapping directly,
compose merges list fields across `-f` files by concatenation rather than replacement, so a second `ports:` entry
doesn't remove the first. Same for **port 443** (`Bind for 0.0.0.0:443 failed: port is already allocated`): the HTTPS port is
published even in plain-HTTP mode unless `WEBSERVER_HTTPS_PUBLISH=127.0.0.1::443` (what `install.sh` writes without a
domain) moves it to a random loopback port, so set that or `WEBSERVER_HTTPS_PORT=8443` (or any free port).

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

**Song metadata search (MusicBrainz) says "MusicBrainz is busy right now".** MusicBrainz rate-limits all clients
globally and answers a large share of requests with `503 "The MusicBrainz web server is currently busy"` and
`Retry-After: 1` (response header `x-ratelimit-zone: global`). The api retries up to 5 times and only then answers
503 with that message; it is not caused by the song's album or artist. Wait a few seconds and search again. Before
the fix (after 0.4.0) the first 503 surfaced as "internal server error", and an "Unknown Artist" tag made the search
return no matches.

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

**`master.m3u8` 404s.** First check that the HLS output is on (Stream Settings → HLS → Enabled, and applied; with it off
the playlist is removed on purpose). Then check `docker compose logs encoder` — the two most likely causes are the PCM FIFOs not
existing yet (`hls.fifo` and `icecast.fifo`, created by `apps/encoder/docker/entrypoint.sh`, which only runs in the production image stage — the
dev override recreates this step inline in its `command:`, and the encoder also creates a missing one itself) or `ffmpeg` missing from whatever stage the encoder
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

**Live mic: "The live mic is full" / ON AIR reads "Mic full" (409 `capReached`), or the ON AIR banner won't go
away.** Up to 4 presenters can be on air at once; the 5th is refused. Someone has to stop first, or a user with
`live.manageOthers` uses **Replace** on one of them. Your own session in another tab never blocks you (it is
replaced). The api's session list mirrors the encoder's `radio.encoder.status.live.state` / heartbeat `live` snapshot
(`apps/api/src/modules/liveMic/liveMicSessionState.ts`); a real broadcast in another tab or by another manager is
listed with **Stop** — use that. If the banner sticks with nobody actually on air, check
that the encoder is publishing heartbeats (System Status page): once it has been silent for 15 s the api reports no
session, and the panel re-asks the api when its own feed goes quiet.

**Live mic: "The encoder didn't start the live session in time" (503).** `POST /live-mic/session` waits up to 3 s for
the encoder to report the new session on `live.state`; it then sends a stop for it and gives up. Check `docker compose
logs encoder` (is it running and connected to NATS?) and `docker compose logs api` for `[live-mic]` lines. A 503
whose text starts with "the encoder refused the live session" carries the encoder's own reason instead.

**Live mic: with several presenters on air there is a long echo, or voices sound doubled / phasey.** A long
(~1 s, repeating) echo means someone on air is listening to the stream (header Stream monitor or the public player)
on **speakers**: their mic re-airs everyone. Headphones are mandatory for every presenter; the panel asks for the
"I'm on headphones" confirmation before the Stream monitor can be turned on while anyone is on air. Doubled or
phasey voices (slapback, comb filtering) mean two presenters are in the **same room** with two open mics — each voice
reaches the mix twice with a shifting offset. Use one session per room, with several mics through a mixer into one
browser. Presenters only hear each other through the delayed stream: take turns, or use an external talkback.

**Live mic: my broadcast in one tab stopped when I went on air in another ("replaced by your new session").**
Expected: one live-mic session per user. Going on air anywhere replaces your own previous session (other presenters
are not affected).

**Live mic: the broadcast ends right after an encoder restart ("The encoder no longer accepts this broadcast").**
Expected: the encoder keeps sessions in memory only, so after a restart it answers the browser's reconnect with 4001
and the panel stops. Go on air again.

**Live mic: on air, but the mic is near-silent / fades out after a second, or "pumps".** The browser's default
`getUserMedia` audio processing is built for video calls: noise suppression treats any steady sound as noise
(reproduced with a steady 1 kHz test tone: present for ~1.1s, then gone — in the raw `getUserMedia` track itself,
before any of our code touches it), auto gain control rides the level against the ducked music bed, and echo
cancellation can eat speech. `captureConstraints.ts` requests `echoCancellation`/`noiseSuppression`/
`autoGainControl: false`; if a manager's room really needs it, use a hardware/OS-level noise gate instead. (The
Voice Track recorder still uses the browser defaults.)

**Live mic: "The browser only allows microphone access on HTTPS…"** (or, before that check existed, `Cannot read
properties of undefined (reading 'getUserMedia')`). Browsers only expose `navigator.mediaDevices` in a secure
context — `https://…` or `http://localhost`. Opening the panel as `http://192.168.x.x:8000/manage/` from another
machine can never capture a mic. Set `SITE_ADDRESS` to a real domain for automatic HTTPS (see Deployment), or use
`localhost` (e.g. via an SSH tunnel).

**Live mic: the mic is about 1 s behind the music (or "my voice comes late").** Expected: the browser's
`MediaRecorder` hands over a chunk every 250 ms (Chrome: 300 ms) and the encoder holds playback for 600 ms after the
first decoded samples, so the mic reaches the mixer about 0.85-0.95 s after it was spoken (2.6 s with the 2 s chunks
used before ADR-0011), and the music ducks only once it arrives. The presenter should talk to the music, not wait
for it. This is a design trade-off of the codec transport (ADR-0007), not a fault; to hear yourself without the
delay, use the Monitor's "Hear my mic" with headphones. When you click Skip/Start (ON AIR, or right after going off
air), the next song deliberately starts about that much later, once your last words are on air (see "Song start after
the presenter").

**Live mic in Safari: ON AIR counts down "Mic in 5… 4…" before going on air (earlier builds: "Starting mic…"), or
(before ADR-0011) the first seconds on air are quiet and then the volume jumps.** Safari (WebKit, macOS 27) delivers a
freshly opened microphone ~25-30 dB too quiet for its first ~4.9 s when echo cancellation is off, and briefly stalls
audio processing when it switches to the real signal (measured 2026-12-07; see the Live Mic "Latency pass"). Going
live therefore waits until the capture is 5.5 s old. To skip the wait -- e.g. to start talking right over the end of
a song -- click **Mic ready** at least ~6 s before (it shows "Warming up… ready in N s", then "Mic ready ✓"): ON AIR is
then instant, and the mic stays ready (also after OFF AIR) until you click it again to release it or leave the page.
"Test microphone" or the header Monitor's "Hear my mic" warm the capture the same way while they are on. If the start of a Safari broadcast is still quiet,
the warm-up on that machine/microphone is longer than 5.5 s: compare the panel's level meter during the first seconds
and raise `WEBKIT_CAPTURE_WARMUP_MS`.

**Live mic: choppy audio, gaps, or "weak connection".** Look at the panel's buffer/underrun line and the encoder's
per-session summary log line (`mic source` ... `underruns`/`trims`/`maxDepthMs`/`droppedChunks`). An underrun means the
next chunk was more than the 600 ms hold late: the buffer fades out, goes silent and re-holds once, so a stall shows as
a gap, not as lasting extra delay. "Weak connection" appears when the browser's send buffer passed 64 KiB (the panel
then reconnects with a fresh recorder, so a second or two of speech around the reconnect is lost) or the encoder
reported a new underrun. After a stall followed by a burst, latency above hold + 1 s is trimmed within a 10 s
window (logged as a trim). Audio spoken while the socket was down is not replayed.

**Live mic: the socket closes with 4400, or "bad stream".** The first binary message did not start with the container
magic of the announced format (`1a 45 df a3` for `opus-webm`, `OggS` for `opus-ogg`), so the encoder refused the
connection and the client does not retry. Usual causes: a proxy or browser extension altering the stream, or a
browser whose `MediaRecorder` produced a different container than its `mimeType` claimed. Try another browser (Chrome
records WebM Opus) and check `docker compose logs encoder`.

**Live mic: the socket closes with 4500, or the mic drops out and comes back after a moment.** The encoder's ffmpeg
decoder for that connection died or stopped consuming input (`mic decoder` lines in `docker compose logs encoder`;
typical: ffmpeg missing in the image or unable to demux the stream; "produced no audio for the chunks it was given"
means it ran for 6 s without decoding anything, e.g. the track is not Opus). 4500 is retryable, so the client
reconnects with a fresh recorder (at once if the connection had carried audio) and the session continues, with a
short gap. If it repeats on every connection, ffmpeg in the encoder image cannot decode the browser's stream: the
encoder then ends the session 20 s after the first failure ("reconnect timeout") and the panel reports that the
encoder couldn't decode the audio this browser recorded. Try another browser.

**Header Monitor: "Starting..." forever, autoplay blocked, or nothing plays after a reload.** Browsers only allow
audio to start from a click, so the mode always starts Off after a reload: pick Stream or Realtime again. If the
status stays "Starting...", the output device may have been unplugged (the monitor never plays on another device; pick
one in the popover) or, in Stream mode, the HLS fetch fails (below).

**Header Monitor, Stream mode: `manifestParsingError` / the stream never starts on the panel dev server (`:5173`).**
Only the webserver serves `/master.m3u8`, `/high/` and `/low/`; without a proxy Vite answers with `index.html`. The
panel's dev server proxies those paths to `VITE_DEV_HLS_PROXY_TARGET`. Under `pnpm run dev` the panel's Vite runs in
the `control-panel-dev` container, where `docker-compose.override.yml` sets it to `http://webserver:80` (inside the
container `localhost:8000` is the container itself; if you added the Monitor to an older checkout, re-create that
container so it picks the variable up). For a host-side Vite the default is `http://localhost:8000` (the webserver's
default host port); set the variable when `WEBSERVER_HOST_PORT` is not 8000. Through the webserver (port 8000 or
your domain) it works without any setting.

**Header Monitor, Realtime mode: one song sounds a few hundred ms early or late against Stream.** Realtime
positions every file as if the encoder started it 200 ms after the mount. The real start lag depends on the file:
114-116 ms for mp3/m4a and about 520 ms for a 50 MB FLAC (measured 2026-12-06), so a FLAC can sound up to about 0.4 s
early. That is the documented approximation (Stream is the real output), not a sync fault.

**Header Monitor, Realtime mode: "Relay not available in Realtime -- use Stream to hear it".** The relay is played
from its upstream URL directly in the browser. That fails when the panel is served over `https://` and the relay is
`http://` (mixed content), when the upstream is unreachable from the browser, or when it is not an audio stream the
browser can play. Switch to Stream, which carries the encoder's own mix including the relay.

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

**Saving a relay returns `400 this URL cannot be relayed: ...`** (0.8.0). A relay URL must start with `http://` or
`https://` (not `rtmp://`, `icy://`, `srt://`, ...) and its host must not resolve to a private, loopback or
link-local address. For a source on your own LAN, or a test stream on the Docker host (`host.docker.internal`), set
`RELAY_ALLOW_PRIVATE_NETWORKS=true` for the API and encoder and recreate both
(`docker compose up -d --no-deps api encoder`). A relay saved before 0.8.0 with such a URL does not start when it is due: a one-time relay is marked FAILED (edit it to
arm it again), a recurring one skips the occurrence.

**Uploading cover art or a station logo returns `400 the image must be a JPEG, PNG, WebP or GIF file`** (0.8.0).
The file's bytes are checked, not its name or declared type, and SVG is refused on purpose (an SVG served from the
station's address can run script). Convert the image. A song whose embedded picture is something else is imported
without a cover.

**The api or the encoder exits at start with `Refusing to start with insecure secrets`** (0.8.0). `NODE_ENV` is
`production` and `.env` still has a `change-me` value from `.env.example` (or a `JWT_SECRET` under 32 characters).
Replace each named variable with a random value (`openssl rand -hex 32`) and recreate the service; changing
`JWT_SECRET` logs everyone out, and the NATS passwords must be changed for `nats` at the same time (see "Rotated a
password..." below). The seed says `Refusing to give the admin account the placeholder password` for the same reason.

**Another website of yours can no longer call the api from the browser** (0.8.0). Only `/api/public/*` answers
cross-origin requests now. For a tool on another origin that must act with the manager's login, list its origin in
`CORS_ALLOWED_ORIGINS`.

**Adding a podcast feed returns `422 feed URL points to a private/internal address`.** This is the SSRF guard
(`apps/api/src/lib/safeFetch.ts`). It refuses any feed, cover image or episode URL that resolves to a private,
loopback or link-local address on any redirect hop, including the stack's own services (`postgres`, `nats`, …) and
`169.254.169.254`. If the feed really is hosted on your LAN, set `PODCAST_ALLOW_PRIVATE_NETWORKS=true` for the api and
recreate it (`docker compose up -d --no-deps api`). A plain restart doesn't re-read `.env`. Keep in mind that this
also lets any feed reach the internal services.

**A podcast "latest" step or rule never airs, or "Play latest" returns `422 no episode matches (… already aired)`.**
That is "skip if already played" working as intended. Once the newest episode has aired, a LATEST (or SECOND_LATEST)
pick with the toggle on is skipped. It never falls back to an older episode. A schedule rule logs "item skipped" and
the encoder gets no advance. Turn the toggle off to replay, or use RANDOM, which with the toggle on only picks
unplayed episodes. A row that is only *planned* in the queue doesn't count as aired, and neither does an episode
whose stream failed before any audio. The encoder reports that failure (`POST /internal/playback/failed`), the api
drops the history row and marks the queue row `SKIPPED`.

**A podcast episode was skipped right away and the encoder logged an error.** The publisher's URL failed (404/503,
DNS, a live stream or a playlist, or an address the guard refused). The api's stream proxy returns 502, ffmpeg ends
within a fraction of a second and the next item starts. Check `docker compose logs api` for the `UnsafeUrlError` or
the upstream status. Nothing is cached, so on-air playback depends on the publisher's CDN (ADR-0010).

**The dashboard shows a podcast running past its end / "durationEstimated" is true although the feed has
`itunes:duration`.** This is by design. A podcast always plays to its natural end of file, and its duration is only
the feed's claim, so every podcast is flagged `durationEstimated`. The dashboard and the Realtime monitor treat it as
open-ended, and an ASAP external stream waits for it (the relay starts at the end of the item *after* the podcast).
The backstop ends an episode that overruns by `max(10 min, 25 %)`, or after 3× the estimate (90 min to 4 h) when the
feed gave no duration.

**Queue "planned" times or wheel-slot boundaries are off by up to one podcast episode.** The rotation fill starts its
plan at *now* plus the pending queue. It does not count the remaining time of the item on air. This is older
behaviour, not new with podcasts, but a 30-60-minute episode makes it visible. The rows still air in order, only
their planned start times are early.

**Adding or queueing a podcast returns `400 podcast is not active`, or a planned podcast row turns `SKIPPED`.** The
podcast was deactivated. Manual adds and schedule rules are refused, and pending rotation rows are skipped when the
encoder claims them. Deleting a podcast returns `409` while a clock-wheel step, a schedule rule or a pending queue item
still uses it. Delete is a soft delete, so history keeps its rows, and adding the same feed URL again restores it with
the same id.

**The listener count looks too low (stuck at 1–2) behind a reverse proxy, CDN or tunnel.** Caddy keys listeners on
the address it sees; behind another proxy that is the proxy's address, so everyone with the same browser collapses
into one listener. Set `TRUSTED_PROXIES` to the addresses the proxy connects from (or `private_ranges`) and
`docker compose up -d webserver`; see [Behind a proxy: the real client address](#behind-a-proxy-the-real-client-address).
Only trust addresses you control — a trusted address can claim any `client_ip`. The opposite symptom (a count that looks too high) is usually test clients or the
panel's own Stream monitor, which count too; any client counts for 60 s after its last playlist fetch.

**The listener count stays at 0 although the stream plays.** Check that the api logged `[listeners] following
Caddy's playlist log` (it logs `playlist log not found yet` while the file is missing, and `listenersAtStart` stays
null meanwhile), that both the webserver and the api mount the `listener_log_v2` volume at `/var/log/listeners`
(`docker compose exec api ls -l /var/log/listeners` shows `playlists.log` growing while someone listens), and that
the `log hls_listeners` block in the Caddyfile still comes **before** the plain stdout `log` — Caddy makes the last
`log` block the default logger. Playlist requests not showing in `docker compose logs webserver` is expected: they go
to the listener log file. (Before 0.5.0 shipped, the transport was UDP to `api:5140`, which silently stopped counting
when the api was recreated onto a new IP; the file transport has no address to go stale — ADR-0020.)

**The Icecast switch in Stream Settings is greyed out / saving Icecast enabled answers 409.** The api has no
`ICECAST_ADMIN_PASSWORD` (`icecastAvailable` is false). Set `ICECAST_ADMIN_PASSWORD` **and** `ICECAST_SOURCE_PASSWORD`
in `.env` (`install.sh` generates both; on an install that predates 0.6.0 re-run it in the install directory, or add
them by hand with `openssl rand -hex 24`), then `docker compose up -d` so the icecast, api and encoder containers are
recreated with them. Check with `docker compose exec api printenv ICECAST_ADMIN_PASSWORD | wc -c` (more than 1) and the
same for `ICECAST_SOURCE_PASSWORD` in `encoder`. If only the source password is missing the switch is enabled but the
encoder refuses the Icecast output: it stays off, and System Status shows the *Encoder* as *Degraded* with the reason
(see below). HLS is never affected either way.

**"I saved a stream setting but nothing changed" / the banner "The saved settings are not applied".** Expected: *Save*
only saves, since 0.6.0. Press **Apply and Restart** (the banner lists which output differs and what runs); it
restarts only the outputs that changed. Listeners of a restarted output drop for a few seconds, the other output's do
not. If Apply answers **202** "will apply when the encoder starts" the encoder has sent no heartbeat for 15 s; start it
(`docker compose up -d encoder`) and it applies the saved settings on boot. **502** carries the encoder's reason, per
output: *Icecast needs ICECAST_SOURCE_PASSWORD* (Icecast stays off and HLS is unaffected; set the variable, recreate the
encoder, apply again), or an output did not become healthy (is the `icecast` container up and healthy, is the source
password the same in `icecast` and `encoder`? the encoder keeps retrying by itself, so the banner clears once it
works). **504** means no answer within 25 s; look at `docker compose logs encoder`. A plain encoder restart also
applies whatever is saved.

**The panel says "The station is not broadcasting" (banner, System Status warning, the player's message).** Neither
output is running: both are saved off (the saved choice; switch one on in Stream Settings, *Save*, *Apply and Restart*),
or an enabled one could not start (the message then says "No output is running" and why, for example the Icecast
source password). The queue, schedule and play history keep running meanwhile, and the encoder container stays healthy.

**`/stream/low` or `/stream/high` answers 404 (or the player says the stream is unavailable).** A mount exists only
while the encoder pushes it: with the **Icecast output off** both are 404 by design (use `/master.m3u8` if HLS is on); with it on, a 404 for a
few seconds after Apply and Restart, an encoder restart or `docker compose restart icecast` is the source reconnecting (the
mounts are back in about 5 s; players retry by themselves). A lasting 404 with Icecast on: *System Status → Icecast*
names the mount without a source; check `docker compose logs encoder` for the push error. A **502** instead means the
`icecast` container is down. A 404 for any other `/stream/…` path (for example `/stream/admin/stats`) is the Caddy
allowlist working.

**`/master.m3u8` answers 404.** By design while the **HLS output is off**: turning HLS off removes its playlists and
segments, so a listener's old HLS link gets a 404 and not a frozen playlist (since 0.7.0 starting Icecast no longer
does that: with HLS on, `/master.m3u8` keeps working next to the Icecast mounts). Third-party links to an output stop
while it is off. Switch it back on with Stream Settings → HLS → Enabled → Save → Apply and Restart (the playlist
appears about one segment later; with Low-Latency HLS at once).

**Every Icecast listener was cut when the webserver was restarted or recreated.** Expected: Caddy proxies the open
streams, so a restart of `webserver` (a `docker compose pull && up -d` that recreates it) closes every connection.
Players reconnect on their own if they retry (the web player does, 1 s → 30 s backoff); an app or a car radio may
need pressing play. HLS players only re-fetch playlists and barely notice. Restart the webserver at a quiet time.

**The listener count jumps when an output is switched on or off, or the two outputs seem not to add up.** The
definitions differ, and both are by design: HLS counts a client for 60 s after its last playlist fetch, Icecast counts
open connections at the poll, and the total is their sum (see [Listener counting](#listener-counting)). Right after an
output is switched on its share starts low while listeners reconnect, and old HLS players still count for up to 60 s
after HLS is switched off and on again. Someone who plays both outputs counts twice. The split of every minute is
stored (`ListenerSample.hlsListeners` / `icecastListeners`), and the chip tooltip, System Status and the airplay
report show it. A share stuck at 0 while people listen to Icecast: System Status → *Icecast* is *Down* or *Not
configured* (wrong or missing `ICECAST_ADMIN_PASSWORD` in the api), in which case Icecast minutes are written as 0.

**`curl -I` (HEAD) on `/stream/high` answers 405.** Icecast itself answers HEAD on a mount with 405 (Caddy passes it
through); `GET` works. Use `curl -s -o /dev/null -w '%{http_code} %{content_type}\n' --max-time 3 URL` (a GET that you
stop after a moment) or `ffprobe URL` to check a mount.

## Releases

Changes are listed per version in [CHANGELOG.md](CHANGELOG.md). Each release bumps `version` in every
`package.json`, adds a CHANGELOG entry, and is tagged `vX.Y.Z` on `main`. Pushing the tag gives the GHCR images
`main` built for that commit the version tag (for example `:0.2.0`, the same image as that commit's `:sha-…`) and
creates a GitHub Release with the CHANGELOG section and links to the images — see
[Image publishing](#image-publishing-github-packages).

## License

Licensed under the [Apache License, Version 2.0](LICENSE) — free to use, modify and redistribute, including
commercially; keep the license and the [NOTICE](NOTICE) file with any copy.

The published Docker images additionally bundle third-party software under its own licenses — notably ffmpeg and
GPAC (GPL/LGPL) in the `encoder` image, Icecast (GPL v2) in the `icecast` image, Garage (**AGPL v3**) in the `garage`
image, plus Caddy, NATS, PostgreSQL and Redis. Those licenses apply to the respective components, not to this
project's source code; see [Third-party components and licenses](#third-party-components-and-licenses) for the full
list.

Garage is the one copyleft component with a network clause: the `garage` image runs the unmodified upstream
`dxflrs/garage` binary (only this stack's `garage.toml` is added), and its source is available from the
[Garage project](https://git.deuxfleurs.fr/Deuxfleurs/garage). Running the stack commercially, including hosting it
for others, is fine; the AGPL's obligation to offer source to network users applies only if you modify Garage itself.

## Third-party components and licenses

None of these is modified by this project; each keeps its own license. Versions are the ones pinned at the time of
writing — the Dockerfiles, compose files and `pnpm-lock.yaml` are authoritative.

**Services and binaries in the Docker images**

| Component | Where | License |
|---|---|---|
| [Node.js](https://nodejs.org/) 24 | `api`, `encoder` (and the SPA build stages) | MIT |
| [FFmpeg](https://ffmpeg.org/) (Debian bookworm package) | `encoder` | GPL v2+ (Debian builds with GPL parts enabled; FFmpeg itself is LGPL v2.1+) |
| [GPAC](https://gpac.io/) (`MP4Box`, built from source) | `encoder` | LGPL v2.1+ |
| [Icecast](https://icecast.org/) 2.5 (Alpine package) | `icecast` | GPL v2 |
| [Caddy](https://caddyserver.com/) 2 | `webserver` | Apache 2.0 |
| [NATS Server](https://nats.io/) 2 | `nats` | Apache 2.0 |
| [Garage](https://garagehq.deuxfleurs.fr/) 2 | `garage` | AGPL v3 |
| [PostgreSQL](https://www.postgresql.org/) 16 | `postgres` (upstream image) | PostgreSQL License |
| [Redis](https://redis.io/) 7.2 | `redis` (upstream image) | BSD 3-Clause (7.2 is the last BSD-licensed line) |
| [Alpine Linux](https://alpinelinux.org/) / [Debian](https://www.debian.org/) base images | all images | various open-source licenses per package |

**Main libraries (npm)**

| Component | Used by | License |
|---|---|---|
| Express 5, cors, cookie-parser, helmet, express-rate-limit, multer | `api` | MIT |
| Prisma (`@prisma/client`, `@prisma/adapter-pg`) | `api` (via `packages/database`) | Apache 2.0 |
| AWS SDK for JavaScript v3 (`@aws-sdk/client-s3`, `s3-request-presigner`) | `api` | Apache 2.0 |
| NATS.js v3 (`@nats-io/*`) | `api`, `encoder`, control panel | Apache 2.0 |
| ioredis | `api` | MIT |
| jsonwebtoken | `api` | MIT |
| bcryptjs | `api` | BSD 3-Clause |
| SimpleWebAuthn (`@simplewebauthn/server`, `@simplewebauthn/browser`) | `api`, control panel | MIT |
| uqr | control panel | MIT |
| music-metadata, fast-xml-parser | `api` | MIT |
| pino, pino-http | `api`, `encoder` | MIT |
| ws | `encoder` | MIT |
| tsx | `api`, `encoder` | MIT |
| Zod 4 | `packages/shared-types`, `api`, `encoder` | MIT |
| React 19, React DOM, React Router 7 | control panel, player | MIT |
| TanStack Query | control panel, player | MIT |
| hls.js | control panel, player | Apache 2.0 |
| dnd kit (`@dnd-kit/*`) | control panel | MIT |
| Zustand | control panel | MIT |

Development tooling (TypeScript, Vite, Vitest, Turborepo, pnpm and others) is not shipped in the images' runtime
and is not listed; `pnpm licenses list` prints the license of every installed package.
