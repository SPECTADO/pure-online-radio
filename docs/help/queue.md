# The queue and the dashboard

The **Dashboard** is the on-air desk: what is playing now, what comes next, the playback mode, the live mic and the scratch pad jingle buttons. The **Queue** page shows the full list of everything that is planned to play, and lets you add, reorder and remove items.

## What the queue is

The station plays one item after another from a single queue. Items get into it in three ways, and the station always takes the next item in this priority order:

1. **Scheduled** items: a block fired by a schedule rule (see [Schedule](schedule.md)). Once its time has come, it plays before anything else.
2. **Manual** items: songs, jingles, ads, voice tracks and podcast episodes that someone added by hand.
3. **Rotation** items: the automatic fill planned by the clock wheels (see [Clock wheels](clock-wheels.md)). The station keeps the queue filled ahead as far as the planning horizon set in **Settings → Queue Rules** (see [Queue rules](queue-rules.md)).

This order is fixed. Moving a rotation item above a manual one in the list would not change what plays first, so the panel does not allow it. When the queue is completely empty, the station plays silence.

For the full picture of how these sources work together, see [How the station decides what plays](how-the-station-plays.md).

## The Dashboard

Open **Dashboard** in the sidebar. The large clock at the top right shows the current time in your browser's time zone, in the 12-hour or 24-hour format chosen in **Settings → Station Settings**. The start times on the Dashboard and the Queue page are in your browser's time zone too.

![The Dashboard with Now Playing, Up Next, the AUTO status button, the mic buttons, the Scratch Pad and Quick Add.](images/dashboard.png)

### Now Playing

Shows the cover art, title, artist and album of the item on air, a progress bar and the time remaining (for example `-2:41`). When nothing is playing, the title reads "Off air".

Podcast episodes have only an estimated length, because the length a feed announces is often wrong. Their countdown starts with "≈", and if the episode runs longer than the estimate the bar keeps moving and the time switches to "… elapsed". The episode always plays to its real end.

**Next** skips to the next item in the queue. From one song to another it crossfades like a normal song change; when either side is not a song (a jingle, ad, voice track or podcast episode), the change is a straight cut. Needs the `playout.control` permission (**Playout**).

> **Note:** If you are on air with the live mic, the next song waits until your last words have reached the broadcast (about one second, never more than three), so the music does not start over the end of your sentence.

> **Note:** While an external stream (relay) is on air, **Next** does nothing. Stop the relay on the **External Streams** page instead (see [External streams](external-streams.md)).

### Status: AUTO, MANUAL and OFF

The large button in the **Status** section shows and switches the playback mode:

| Label | What it means |
|---|---|
| **AUTO** | Normal operation. When an item ends, the next one starts by itself. |
| **MANUAL** | The item on air plays to its end, then the station holds silence until someone clicks **Next**. Use it when a presenter wants to start each item by hand. |
| **OFF** | The station is in AUTO mode but has nothing to play (silence, usually because the queue is empty). The button cannot be clicked in this state. |

Click **AUTO** to switch to MANUAL, and click **MANUAL** to switch back to AUTO. Switching back to AUTO while the station is sitting in silence starts the next item immediately. Changing the mode needs the `playout.control` permission (**Playout**).

> **Warning:** MANUAL stays MANUAL even during the silence after an item ends. If nobody clicks **Next**, the station stays silent on air.

Next to the mode button are the **Mic ready** and **off air** buttons (the second one reads **ON AIR** while you broadcast), and below it the live mic panel. Those are described in [Live mic and the Monitor](live-mic-and-monitor.md).

### Up Next

Lists the items expected to start within the next hour, each with its expected start time, title, artist and a kind badge (SONG, JINGLE, AD, VOICE_TRACK, PODCAST), plus a **Scheduled** or **Rotation** tag where it applies (see [Tags](#tags)). If more is planned, a "… N more" link at the bottom opens the **Queue** page. If nothing is queued, the section says "The queue is empty."

With the `queue.manage` permission you can drag manual and rotation items to reorder them, the same way as on the Queue page (see [Reordering items](#reordering-items)).

### Scratch Pad

Ten buttons, each assigned to a jingle. Click a button to play that jingle over the music right now: the music is turned down under it and comes back when the jingle ends. An inactive jingle is refused. While a jingle plays, its button turns dark blue, fills with a progress bar and shows the time left; click it again to stop the jingle early.

A button labelled "Empty" has no jingle assigned; "Missing" means the assigned jingle no longer exists. Buttons are assigned under **Settings → Scratch Pad** (see [Station settings, web player and scratch pad](station-and-web-player.md)).

Playing a scratch pad jingle does not touch the queue. It needs the `scratchpad.play` permission (**Scratch pad: play**) or the `queue.manage` permission (**Queue**).

### Quick Add

The same search box as on the Queue page, see [Adding items](#adding-items).

## The Queue page

Open **Queue** in the sidebar. The page shows every item still to play, merged with the scheduled blocks and relays that will start within the next hour, in time order.

![The Queue page with Planned till, Clear rotation, Quick Add and the list of items with their start times, kind and duration.](images/queue.png)

The header shows **Planned till** with the time the last queued item is expected to end. This is how far ahead the queue is currently planned.

### The columns

| Column | What it shows |
|---|---|
| **Starts at** | The expected start time. The first row also shows a live countdown, for example "(in 2:41)". |
| **Title** | Title and artist, plus a tag that says where the item came from (see below). |
| **Kind** | The media kind badge. For an upcoming scheduled block it shows how many items the block has; for an upcoming relay it shows "Relay". |
| **Duration** | The item's length. |

Start times are estimates: they add up the lengths of the items before them, starting from when the item on air is expected to end. A skip, a manual start or MANUAL mode shifts everything after it.

### Tags

| Tag | Meaning |
|---|---|
| (no tag) | A manual item that someone added by hand. |
| **Rotation** | Planned automatically by a clock wheel. |
| **Scheduled** | A block from a schedule rule. A shaded row in italics is a preview of a block that has not fired yet. |
| **External stream** | A preview of a relay that will start at that time (see [External streams](external-streams.md)). |

Podcast rows can carry extra chips: "… · resolved at play time" means the episode (for example the latest one) is picked again when the item starts, so a newer episode published in the meantime wins; "skip played" means it is skipped if that episode has already aired. See [Podcasts](podcasts.md).

Preview rows (italic, scheduled blocks and relays that have not fired yet) cannot be removed or moved here. Change them on the **Schedule** or **External Streams** page.

### Adding items

Adding needs the `queue.manage` permission (**Queue**). Without it the **Quick Add** section is hidden.

1. In **Quick Add** (on the Queue page or the Dashboard), type part of a title into the box "Search songs, jingles, and voice tracks by title…". Songs also match by artist.
2. Up to 10 matches appear. Only active items are listed. Ads are not searched here.
3. Click **Add to queue** to put the item at the end of the manual items, or **Play next** to put it at the top of the manual items.

A toast confirms the action ("Added "…" to the queue" or ""…" will play next").

> **Note:** **Play next** puts the item ahead of the other manual items and the rotation, but a scheduled block that is already due still plays first. It does not interrupt the item on air; click **Next** on the Dashboard if you want it now.

If at least one podcast is active, Quick Add also has a podcast row:

- Choose the podcast in the drop-down.
- **Queue latest** adds its newest episode at the end of the manual items; **Play latest next** puts it at the top. The episode is picked again when the item starts.
- **Pick episode…** opens the episode list, where you can queue a specific episode.

The buttons are disabled while the podcast has no episodes.

You can also add items from the library pages: each row there has its own add-to-queue actions (see [Songs library](songs-library.md), [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md) and [Podcasts](podcasts.md)). That is the way to queue an ad by hand.

### Reordering items

Reordering needs the `queue.manage` permission (**Queue**). Rows you can move show a ⠿ handle.

1. Press on a row and drag it (the drag starts after a small movement, so a plain click does nothing).
2. Drop it where you want it.

Rules:

- You can move manual items among manual items, and rotation items among rotation items. Dragging a manual item onto a rotation item (or the other way round) does nothing, because the priority between the two groups is fixed.
- Scheduled blocks and previews cannot be moved; they play at their time.
- Dragging works on the Queue page and in the Dashboard's **Up Next**.

### Removing items

1. Click **Remove** on the row. Needs the `queue.manage` permission (**Queue**).
2. Confirm with **Remove** in the **Remove from queue** dialog.

You can remove manual, rotation and fired scheduled items. An item that has already started playing can no longer be removed; use **Next** on the Dashboard to skip it.

### Clear rotation

**Clear rotation** (top right, shown only while there are rotation items) removes every clock-wheel item from the queue at once. Confirm in the **Clear rotation** dialog. Manual and scheduled items stay.

This is a "start the rotation over" button, not a way to stop it: the clock wheels refill the queue on their own shortly after (the planner runs every 15 seconds). Use it after you changed a clock wheel and want the new plan to take effect now. Needs the `queue.manage` permission (**Queue**).

## Read-only access

Every logged-in user can see the Dashboard and the Queue. Without `queue.manage` the lists are read-only: no drag handles, **Remove** and **Clear rotation** are disabled with a tooltip, and **Quick Add** is hidden. Without `playout.control`, **Next** and the mode button are disabled. See [Users, permissions and the audit log](users-and-permissions.md).

## Updates

Both pages update live: when anyone adds, removes or reorders an item, or the item on air changes, the lists refresh within a moment for everyone. The Queue page also reloads on its own every 10 seconds as a fallback.

## Related pages

- [Live mic and the Monitor](live-mic-and-monitor.md)
- [How the station decides what plays](how-the-station-plays.md)
- [Clock wheels](clock-wheels.md)
- [Schedule](schedule.md)
- [Queue rules (rotation)](queue-rules.md)
