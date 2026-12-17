# Troubleshooting and FAQ

Answers to the problems a station operator runs into most often: silence on air, listeners who hear nothing, refused uploads, relays and podcasts, missing menu items and lost passwords. Each answer says where to look first and what to change.

## Start with System Status

**System Status** (sidebar, needs the "System status" permission, key `system.view`) is the first place to look when something is wrong. It shows:

- **Components**: one card each for the API, the database, Redis, NATS, object storage, the **Encoder**, **Icecast**, the web server, the control panel and the web player, with a state of **Operational**, **Degraded**, **Down**, **Unknown** or **Idle** and a short message. The **Encoder** card turns **Unknown** ("no heartbeat received yet") or **Down** ("no heartbeat for N s") when the encoder is not running or not reporting.
- **Outputs**: what HLS and Icecast are running *right now*: **On air**, **Unhealthy**, **Not running** (with the reason) or **Off**. "Waiting for the encoder…" means no heartbeat has arrived yet.
- Listener history, the queue, library and storage figures, and the web routing diagram.

What is on air is always what **Outputs** says, never what is saved in **Stream Settings**. See [Reports, listeners and system status](reports-and-status.md).

> **Note:** Some answers below name a setting in the server's `.env` file or a `docker compose` command. Those are for whoever installed and runs the server; the control panel cannot change them.

## Nothing plays (dead air)

### The queue ran empty and the station went silent

The station plays, in this order: due schedule items, then the manual queue, then rotation filled in from clock wheels. When all three are empty the station plays **silence** on purpose (there is no filler tone).

The usual cause on a fresh install: the **Default** clock wheel starts with no steps, so nothing is filled in automatically and the station goes quiet once the songs you added by hand have played.

1. Open **Schedule → Clock Wheels** and click the **Default** wheel's card.
2. Click **Edit**.
3. Click **+ Add step**, choose **Song**, **All categories** and **Least recently played**.
4. Click **Save**. Rows tagged **Rotation** appear in the queue within about 15 seconds.

You need the "Rules" permission (`rules.manage`) to edit clock wheels. Also check that the songs library actually has songs. See [Clock wheels](clock-wheels.md) and [How the station decides what plays](how-the-station-plays.md).

### The Dashboard says OFF, or the next song does not start

The big status button on the **Dashboard** reads **AUTO**, **MANUAL** or **OFF**:

- **OFF**: the station is in automatic mode but has nothing to play, so it plays silence (usually the queue is empty, see above). **OFF** is not a mode you switch to; the button cannot be clicked while it shows **OFF**.
- **MANUAL**: the queue does not advance by itself. After the current item ends the station waits until someone clicks **Next** in the **Now Playing** box. Click the status button to switch back to **AUTO** (clicking it again switches to **MANUAL**). Both need the "Playout" permission (`playout.control`).

See [The queue and the dashboard](queue.md).

### A rule or clock-wheel slot plays at the "wrong" hour

Days and times of weekly and interval schedule rules and of clock-wheel slots are **UTC** (the editors label them "UTC"). Only a **Specific date & time** rule is entered in your browser's local time. Convert your local time to UTC when you set them up. See [Schedule](schedule.md) and [Clock wheels](clock-wheels.md).

## "The station is not broadcasting"

A yellow banner on every page, a warning on **System Status** and a message in the web player say this when **no output** (neither HLS nor Icecast) is running. The programme itself keeps going (queue, schedule and play history), but no listener hears it.

There are two causes:

- **Both outputs are saved as off.** Open **Settings → Stream Settings**, switch on **HLS** or **Icecast** (or both), click **Save changes**, then **Apply and Restart**.
- **An enabled output could not start.** The message then starts with "No output is running" and gives the reason (for example a missing Icecast source password). Fix the reason; the **Outputs** section of **System Status** shows it per output.

Stream Settings needs the "Stream" permission (`settings.stream`). See [Stream settings: HLS and Icecast](stream-settings.md).

## Listeners hear nothing

Work through these in order:

1. Is the station broadcasting at all? If the banner above is shown, fix that first.
2. Is the right output on? Look at **System Status → Outputs**. HLS links (`/master.m3u8`) work only while HLS is **On air**; Icecast links (`/stream/low`, `/stream/high`) only while Icecast is **On air**. A link to an output that is off answers "not found" by design.
3. Did you save a change but not apply it? See the next question.
4. Is something actually playing? Check the **Dashboard** (not **OFF**) and the queue, see [Nothing plays](#nothing-plays-dead-air).
5. Listen yourself with the **Monitor** in the top bar in **Stream** mode: that is what listeners get. See [Live mic and the Monitor](live-mic-and-monitor.md).

After **Apply and Restart**, an encoder restart or an Icecast restart, the Icecast links answer "not found" for a few seconds while the encoder reconnects; players retry by themselves. When the server's web server is restarted, every Icecast listener is cut off at once; the web player reconnects by itself, other players and apps may need Play pressed again. HLS listeners barely notice.

### I saved a stream setting but nothing changed

Expected: **Save changes** only saves. Nothing goes on air until you click **Apply and Restart**. While the saved settings differ from what runs, the page shows "The saved settings are not applied." with the differences. **Apply and Restart** restarts only the outputs that changed; their listeners drop for a few seconds, listeners of the other output do not.

What the apply can answer:

- *The encoder is not running, so nothing was sent. The saved settings will apply when it starts.*: nothing to do; they go on air as soon as the encoder starts.
- An error for one output, for example *Icecast output enabled but ICECAST_SOURCE_PASSWORD is not set for the encoder; the Icecast output is not running*: that output stays off and the other one is unaffected. The server's operator must set the variable and recreate the encoder, then apply again.
- *The encoder did not answer within … s. Check System Status; the change may still be applying.*: look at **System Status → Outputs**; if it does not settle, ask the server's operator to look at the encoder's log.

## The Icecast switch is disabled

On **Stream Settings** the **Icecast** switch is greyed out, with the note "Icecast is not configured: set ICECAST_SOURCE_PASSWORD and ICECAST_ADMIN_PASSWORD in .env and recreate the stack to use it." **System Status → Icecast** reads **Idle** with "Not configured".

The server has no Icecast passwords. The server's operator must set both `ICECAST_ADMIN_PASSWORD` and `ICECAST_SOURCE_PASSWORD` in `.env` (the install script generates both; on an older install re-run it, or generate each with `openssl rand -hex 24`) and run `docker compose up -d`. HLS is not affected either way.

If only the source password is missing, the switch works but the encoder refuses the Icecast output: it stays off and **System Status** shows the **Encoder** as **Degraded** with the reason.

## Listener count shows 0, too few or too many

The headphone chip in the top bar shows the total of both outputs; hover it to see the split, for example "Listeners (HLS 3 + Icecast 1, all players)".

- **0 although the stream plays:**
  - An output that is off always counts 0.
  - Icecast share stuck at 0: **System Status → Icecast** reads **Down** or **Not configured**. Fix the Icecast admin password (see above); until then Icecast minutes are stored as 0.
  - HLS share stuck at 0 after an upgrade: the server's web server log says `WARNING: HLS listeners are NOT counted`. The server is running with an old compose file; the server's operator must take the current one and run `docker compose up -d`. Until then HLS listeners are not counted (the HLS share reads 0), no per-minute listener figures are stored while HLS is on air and the "listeners at start" figure of a play stays empty.
- **Too low (stuck at 1 or 2) behind a reverse proxy, CDN or tunnel:** the web server sees every listener with the proxy's address. The server's operator must configure the web server to trust that proxy (README "Troubleshooting").
- **Too high:** every player counts, including test players and the panel's own **Monitor** in Stream mode. An HLS player counts for 60 seconds after it last asked for the stream; someone playing both outputs counts twice.
- **Jumps when an output is switched on or off:** expected. The two outputs count differently and listeners take a moment to reconnect.

See [Reports, listeners and system status](reports-and-status.md).

## Podcasts

### Adding a feed is refused: "feed URL points to a private/internal address"

For safety the server refuses feeds (and their covers and episodes) hosted on a private, local or internal network address. If the feed really is on your own network, the server's operator can allow it with `PODCAST_ALLOW_PRIVATE_NETWORKS=true` for the api and recreate it. This also lets every feed reach the server's internal network, so use it only if you trust your feeds.

### An episode was skipped right away

The publisher's server failed (a broken or removed episode link, a server error, a live stream or a playlist instead of a file, or an address the safety check refused). The station moves on to the next item at once. Episodes are never stored on your server: they are streamed from the publisher while they play, so playback depends on the publisher being up.

### A "latest episode" step or rule never airs, or "Play latest next" is refused

The error reads "no episode matches (… already aired)". That is **Skip if already played** working: once the newest episode has aired, a latest (or second latest) pick is skipped and never falls back to an older episode. Turn **Skip if already played** off to replay it, or pick a random episode instead. An episode that only sits in the queue, or one whose stream failed before any audio, does not count as aired.

### "podcast is not active", or a planned podcast row turns SKIPPED

The podcast was deactivated (the **Active** switch on its card). Adding its episodes is refused and planned rotation rows are skipped. Switch it back on.

A podcast cannot be deleted while a clock-wheel step, a schedule rule or a queued item still uses it. A deleted podcast keeps its history; adding the same feed URL again restores it.

### A podcast seems to run past its end

Expected: an episode always plays to its real end, and its duration is only what the feed claims. The station stops an episode that runs far over (by 10 minutes or 25 %, whichever is more).

See [Podcasts](podcasts.md).

## External streams (relays)

### Saving a relay is refused: "this URL cannot be relayed"

A relay URL must start with `http://` or `https://` (not `rtmp://`, `icy://`, `srt://` and so on), and its host must not be a private, local or internal network address. For a source on your own network, the server's operator can set `RELAY_ALLOW_PRIVATE_NETWORKS=true` for both the api and the encoder and recreate both.

A relay saved before this check existed, with a URL that is now refused, does not start: a one-time relay is marked **FAILED** (edit and save it to arm it again), a recurring one skips that occurrence.

### A relay shows FAILED

The station waits up to 10 seconds for the source to deliver audio. If nothing comes, the station goes back to the queue instead of leaving dead air. A one-time relay is then marked **FAILED** (edit and save it to arm it again); a recurring one goes back to **STOPPED** and tries again at its next occurrence. Check that the URL plays in a normal player.

Relays need the "Relays" permission (`relays.manage`). See [External streams (relays)](external-streams.md).

## Uploads

| Message | Meaning |
| --- | --- |
| `file must be an audio file` | The file is not an audio file (as reported by the browser). Upload an audio file. |
| `coverArt must be an image file`, `logo must be an image file` | The picture you chose is not an image file. |
| `File too large` | Audio files (and cover art sent with a song) are limited to 200 MB, a station logo to 5 MB. |
| `the image must be a JPEG, PNG, WebP or GIF file` | Cover art and logos are checked by their content, not their name. SVG is refused on purpose. Convert the image. A song whose embedded picture is in another format is imported without a cover. |
| "You don't have permission to do that." | You lack the upload permission for that kind (for example `library.music.upload`). See below. |

Replacing the audio file of an existing item needs both the kind's upload and edit permissions.

### Deleting a song, jingle or ad is refused

The error says it is *still used by schedule rule "…" -- remove it from that rule first* or *still pending in the queue -- remove it first*. Remove it from that rule, or remove the queue item, first. Rotation rows filled in by clock wheels do not block a delete: they are dropped and the queue is refilled.

### Song metadata search says "MusicBrainz is busy right now"

MusicBrainz limits how often anyone may ask it. Wait a few seconds and search again.

See [Songs library](songs-library.md) and [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md).

## Users and access

### A menu item is missing or a button is greyed out

The panel hides or disables what your permissions do not allow:

- Pages you may not open are missing from the sidebar: **Reports**, **System Status**, **Stream Settings**, **Users** and **Audit Log**. Opened by address they show "No permission".
- Buttons you may not use are disabled. Hover one: the tooltip names the permission it needs, for example "You don't have permission to do this (needs "Music: Upload")".
- Settings pages you may read but not change show a "Read only" note.

Ask a user who manages users to grant the permission in **Settings → Users**. Permission changes apply without logging out: switch to another browser tab and back, or wait up to 10 minutes. If an action still answers "You don't have permission to do that.", the server refused it; the server's decision is what counts. See [Users, permissions and the audit log](users-and-permissions.md).

### I was logged out right after someone edited my account

Expected after a password reset, a role change, deactivation or **Log out everywhere**. These also end your live-mic broadcast. Changing only your permissions does not log you out.

### "at least one active admin must remain" or "you cannot … yourself"

Lockout protection. The last active admin cannot be demoted or deactivated, and nobody can deactivate or demote themselves or remove their own "Users" permission. Create or promote another admin first.

### A user forgot their password

A user who manages users (`users.manage`) opens **Settings → Users**, edits the user and types a new password in **Reset password**. This logs that user out everywhere. Only an admin can do this for an admin.

You cannot reset your own password there; use **Change password** in the user menu in the top bar (it needs your current password).

### Nobody can log in as an admin

The server's operator resets the first admin account (the one created at install time):

1. In the server's `.env`, set `SEED_ADMIN_RESET_PASSWORD=true` and set `SEED_ADMIN_PASSWORD` to the new password.
2. Run `docker compose up -d`. On start the admin's password is reset, the account is re-activated and made an admin again, and its two-step login is removed.
3. Log in with the new password.
4. Set `SEED_ADMIN_RESET_PASSWORD=false` again. While it is `true`, every start resets the password and logs the admin out.

### I cannot get past the second step of the login

Use a recovery code, or ask a user manager for **Reset two-step login** in **Settings → Users**. An app code is refused when the phone's clock is wrong: set it to automatic time. See [Account security](account-security.md).

If it happens to several users at once, ask the server's operator what changed: a new `JWT_SECRET` makes every authenticator app setup unusable, and a new station address makes every passkey unusable. Recovery codes keep working in both cases.

### Someone still shows as online after closing the panel

A closed browser tab is removed at once when possible, otherwise after 45 seconds (for example when the computer lost its connection or went to sleep).

## Live mic

### "The browser only allows microphone access on HTTPS…"

Browsers allow the microphone only on `https://` addresses (or `http://localhost`). Opening the panel by a plain `http://` network address from another computer can never use the mic. The server's operator should give the station a real domain name, which turns on HTTPS automatically.

### "The live mic is full"

Up to 4 presenters can be on air at once. Someone has to stop first, or a user with the "Manage others" permission (`live.manageOthers`) uses **Replace** on one of them. Your own session in another tab never blocks you: going on air replaces it.

### Echo, or voices sound doubled

A long, repeating echo means someone on air is listening to the stream on speakers: their mic sends everyone back on air. Every presenter must wear headphones. Doubled or "phasey" voices mean two presenters with open mics are in the same room; use one session per room.

### My voice is about a second behind the music

Expected: the mic reaches the station a little under a second after you speak. Talk to the music, do not wait for it.

### The broadcast ended after an encoder restart

Expected: go on air again.

See [Live mic and the Monitor](live-mic-and-monitor.md).

## Monitor

### The Monitor is Off after reloading the page, or says "Starting…" forever

Browsers only allow sound to start after a click, so the Monitor always starts **Off** after a reload: pick **Stream** or **Realtime** again. If it stays at "Starting…", the output device it uses may have been unplugged (the Monitor never switches to another device by itself; pick one in its popover), or, in **Stream** mode, the stream itself cannot be fetched (see [Listeners hear nothing](#listeners-hear-nothing)).

### "Relay not available in Realtime -- use Stream to hear it"

In Realtime mode a relay is played straight from its source, which the browser may refuse. Switch the Monitor to **Stream**.
