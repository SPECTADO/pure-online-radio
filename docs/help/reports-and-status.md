# Reports, listeners and system status

How many people are listening, the monthly airplay report for collecting societies, and the **System Status** page that shows whether every part of the station is healthy and which outputs are on air.

## Who can see what

| What | Permission |
| --- | --- |
| The listener count in the top bar | None: every logged-in user sees it. Clicking it opens **Listeners** only with **System status**. |
| **Listeners** (listener charts for 24 hours and 30 days, what played in the last 6 hours) | **System status** (`system.view`). |
| **Reports** (airplay report, listeners over the month, CSV download) | **Reports** (`reports.view`), in the *System* group. The **Admin** and **Station manager** templates include it. |
| **System Status** | **System status** (`system.view`), in the *System* group. The **Admin**, **Station manager** and **Program director** templates include it. |

Without the permission the entry is missing from the sidebar, and opening the page by its address shows "No permission". See [Users, permissions and the audit log](users-and-permissions.md).

## Listener counting

### The listener count in the top bar

The headphone icon in the top bar shows how many players are receiving the stream right now. It appears once the first reading arrives and updates about every 10 seconds. Hover it to see the split, for example "Listeners (HLS 3 + Icecast 1, all players)". Click it to open the **Listeners** page (see [The Listeners page](#the-listeners-page)).

The number is the **sum of the outputs that are running**. The two outputs count differently:

| Output | What counts as one listener |
| --- | --- |
| **HLS** | A distinct player (address plus browser or app) that fetched the stream in the last 60 seconds. |
| **Icecast** | An open connection to `/stream/low` or `/stream/high`. It drops out a few seconds after the player closes it (a paused web player closes it). |

Things to know:

- **Every player counts**: the station's web player, apps, VLC, internet radios, and the panel's own **Monitor** in **Stream** mode. A test with any player counts too.
- **The sum is an approximation.** Someone who plays both outputs at once is counted twice, two browser tabs on Icecast count twice, and several people behind one home or office network address using the same browser count as one HLS listener.
- **An output that is off counts 0.** Right after an output is switched on, its share starts low while players reconnect.
- **After a restart of the server** the count starts from zero and climbs back within a few seconds.
- **Behind a reverse proxy, CDN or tunnel** every HLS listener may appear to come from one address, so the count is far too low until the server is configured to trust that proxy. See [Troubleshooting and FAQ](troubleshooting.md#listener-count-shows-0-too-few-or-too-many).

Once a minute the station stores the minute's listener figures (total, peak and the HLS / Icecast split). Reports and the listener charts are built from these minute figures, which are kept for 25 months.

## The Listeners page

Click the listener count in the top bar, or open **Listeners** in the sidebar. The page has three parts:

- **Listeners — last 24 hours**: the same chart as on System Status (5-minute averages and peaks, hour marks in the station time zone), with **Now**, **Peak (24 h)** and **Average (24 h)**.
- **Listeners — last 30 days**: hourly averages and peaks over the last 30 days, with day marks, **Peak (30 days)** with its date and time, and **Average (30 days)**. Stretches without data (the server was down) are shaded.
- **Played — last 6 hours**: everything that went on air in the last 6 hours, newest first: the start time, the kind (**Song**, **Jingle**, **Ad**, **Voice track**, **Podcast**, **Relay**, **Live**), the title and artist as they were when it played, where it came from (**Rotation**, **Schedule**, **Added by hand**, **Relay**, **Live mic**), how long it played (**playing** for the item on air now) and the listener count when it started. The list refreshes every 30 seconds.

For a whole month, the rights details and a CSV for collecting societies, use **Reports** below.

## Reports

Open **Reports** in the sidebar. The page has the airplay report at the top and the **Listeners over the month** chart below it. The **Station time zone** of **Settings → Station Settings** decides where a month starts and ends and the dates and times shown in the report; the page shows the zone in its top right corner. See [Station settings, web player and scratch pad](station-and-web-player.md).

![The Reports page with the month, kinds and view choices, the totals and the Listeners over the month chart.](images/reports.png)

### Choosing what to report

1. Pick the **Month** with the year and month lists. The page opens on the previous month.
2. Tick the **Kinds** to include: **Songs**, **Jingles**, **Ads**, **Voice tracks**, **Podcasts**, **External streams**, **Live mic**. Only **Songs** is ticked at first. At least one kind must be ticked.
3. Choose the **View**: **Summary** (one row per item, the default) or **Plays** (one row per play).

The report updates as soon as you change a choice. A play belongs to the month in which it *started*.

### The totals

Above the table:

| Total | Meaning |
| --- | --- |
| **Plays** | How many times something of the ticked kinds aired. |
| **Distinct songs** / **Distinct items** | How many different items aired ("songs" when only **Songs** is ticked). |
| **Total duration** | The total time actually played. |
| **Avg listeners per play** | The average listener count per play (see [The Summary view](#the-summary-view) for how a play's count is taken). |
| **Listener-hours** | The sum of each play's average listeners multiplied by its played hours. |

### The Plays view

One row per play, in time order: **Date**, **Time**, **Title**, **Artist**, **Album**, **Composer**, **Lyricist**, **Publisher**, **ISRC**, **Year**, **Kind**, **Duration** (how long it really played), **Listeners at start**, **Avg listeners**, **Peak listeners**, **Avg HLS listeners** and **Avg Icecast listeners**.

- **Listeners at start** is the count when the item started. It is empty when a running output could not be counted at that moment (a partial count would be too low).
- **Avg listeners** and **Peak listeners** come from the minute figures during the play; the two per-output columns are each output's share of the average. They are empty when no minute figure covers the play (for example the server was down).

### The Summary view

One row per item, most played first: the rights columns (**Title** to **Year**), **Kind**, **Plays**, **Total duration**, **Listeners (sum)**, **Avg listeners per play** and **Peak listeners**. A song that has since been deleted is grouped by its title and artist.

A play's listener count in this view is the **highest count seen while it was on air** (its peak, or its count at the start if that is higher). This gives a fair figure for long items such as podcast episodes and relays.

### Where the rights details come from

**Title**, **Artist**, **Album**, **Composer**, **Lyricist**, **Publisher** and **ISRC** are recorded at the moment an item airs. If a field was empty then and the song still exists, the song's current value is used, so credits you add later also appear for older plays. **Year** always comes from the song. Fill in the credits in the song's editor; see [Songs library](songs-library.md).

### Downloading the CSV

The table shows at most 500 rows. Click **Download CSV** for all of them, for the month, kinds and view you chose. The file is called, for example, `airplay-2026-11-summary.csv`.

The CSV is made for Excel with a Czech (or similar European) locale: semicolons between columns, a decimal comma (`12,5`), durations as `0:03:25`, dates as `YYYY-MM-DD`, and the same English column headers as the table. In other locales, open it with Excel's **Data → From Text/CSV** and set the separator to `;` and the decimal separator to `,`.

### Listeners over the month

The chart shows, for every hour of the month in the station time zone, the **Hourly average** and the **Hourly peak** of the total listener count, with the month's peak and its time above it. Hours without any minute figures (the server was down) are gaps, not zeros. "No listener samples for this month." means nothing was recorded.

## System Status

Open **System Status** in the sidebar. The page refreshes itself every 10 seconds; the time of the last update is in the top right corner.

If the page cannot get the status while it is open, a red box says why, and the cards show what the panel can tell without the server's answer (the time in the corner is then the last good answer):

| What the box says | What is marked **Down** |
| --- | --- |
| "The web server does not answer" | **Web server (Caddy)** and **API**: nothing reaches the server from your browser. |
| "The API does not answer (HTTP 502)" or 503 / 504 | **API**: the web server answers for it, the API itself does not. |
| "The API answers with an error" | **API**, and **Database (Postgres)** and **Redis** as possibly down: the API checks every sign-in against both, so one of them being down is the usual cause. |

Every other part is shown as **Unknown**, since only the API can check it. The page keeps trying every 10 seconds and shows the full status again as soon as the API answers. It is the first place to look when something is wrong (see [Troubleshooting and FAQ](troubleshooting.md#start-with-system-status)).

![The System Status page with a card per component and the HLS and Icecast outputs.](images/system-status.png)

### Components

One card per part of the station: **API**, **Database (Postgres)**, **Redis**, **NATS**, **Object storage (Garage S3)**, **Encoder**, **Icecast**, **Web server (Caddy)**, **Control Panel** and **Web Player**. Each card has a state and, where it applies, the uptime and a short message:

| State | Meaning |
| --- | --- |
| **Operational** | Working. |
| **Degraded** | Running, with a problem named in the message. |
| **Down** | Not working or not reachable. |
| **Unknown** | No report yet. |
| **Idle** | Deliberately not in use, for example **Icecast** while the Icecast output is off, or when Icecast is not configured on the server. |

Messages worth knowing:

- **Encoder** "no heartbeat received yet" or "no heartbeat for N s": the encoder is not running or not reporting. Nothing reaches listeners.
- **Encoder** "No output enabled: the station is not broadcasting", or "No output is running: …" with a reason: no output runs. A yellow warning at the top of the page says so too; the queue and schedule keep running. See [Stream settings: HLS and Icecast](stream-settings.md#when-the-station-is-not-broadcasting).
- **Encoder** "HLS writer unhealthy" or "Icecast push unhealthy (no progress, reconnecting)": an output runs but is in trouble.
- **Icecast** "No source connected: the encoder is not pushing to Icecast": the Icecast output should be running, but Icecast receives nothing.

When a service behind the figures further down cannot be reached, its section shows "Unavailable right now." instead.

### Outputs

What HLS and Icecast are doing **right now**, as the encoder reports it:

| Label | Meaning |
| --- | --- |
| **On air** | Running and healthy. The card shows what runs, for example the codec and bitrates. |
| **Unhealthy** | Running, but in trouble (the reason is shown). |
| **Not running** | Enabled, but it could not start (the reason is shown, for example a missing Icecast source password). |
| **Off** | Switched off. |

"Waiting for the encoder…" means no report has arrived yet; "No fresh heartbeat from the encoder" means the reports stopped (the encoder or the panel's live connection is down), so what the outputs do is unknown. This section is the truth about what listeners get; the saved settings on **Settings → Stream Settings** may differ until someone uses **Apply and Restart**. See [Stream settings: HLS and Icecast](stream-settings.md).

### Listeners — last 24 hours

**Now** (with the HLS / Icecast split), **Peak (24 h)** with its time, and **Average (24 h)** with the split, plus a chart of 5-minute averages and peaks over the last 24 hours, with hour marks in the station time zone. Stretches without data are shaded. The chart refreshes every minute.

### Queue, library and storage

- **Queue**: how many items are waiting (scheduled, rotation and manual) and how many of them were added by hand.
- **Library & Storage**: for songs, jingles and ads, how many are active out of the total, how many stored files they use, their size and their share of the storage. The total at the top covers everything stored, including cover art and the station logo.
- **Active items by category**: how many active songs, jingles and ads each category holds. See [Categories](categories.md).

### Web server routing

A diagram of how public addresses reach each part of the station (the web player, the panel, the api, the HLS and Icecast streams), coloured by the health of each part. An output that is off is greyed out and marked **Off**. It is mainly useful to whoever runs the server.

## Related pages

- [Stream settings: HLS and Icecast](stream-settings.md)
- [Songs library](songs-library.md) (rights and credits for the report)
- [Station settings, web player and scratch pad](station-and-web-player.md) (station time zone)
- [Users, permissions and the audit log](users-and-permissions.md)
- [Troubleshooting and FAQ](troubleshooting.md)
