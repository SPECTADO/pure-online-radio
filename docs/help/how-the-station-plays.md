# How the station decides what plays

The station plays one item after another from a single queue. This page explains where the items in that queue come from (manual additions, schedule rules and clock-wheel rotation), which one wins when several are waiting, and what can interrupt or play on top of the queue: relays, the live mic and jingles.

## The short version

- Everything the station plays comes from **one queue**. When the current item ends, the station takes the next item from that queue.
- Three sources put items into the queue. When the station needs the next item, it takes one in this order:
  1. **Schedule items**: blocks fired by a rule on **Schedule → Schedule**. Once a rule fires, its items wait at the front of the queue.
  2. **The manual queue**: anything a person added with **Add to queue** or **Play next**.
  3. **Rotation**: items the clock wheels plan in advance (**Schedule → Clock Wheels**). Rotation only plays when the other two are empty.
- **External streams** (relays) do not go through the queue. A relay takes over the output, the queue pauses, and the queue continues when the relay ends.
- **The live mic** and **scratch pad jingles** play on top of whatever is on air. They lower the music but do not use or change the queue.
- If all three sources are empty, the station plays **silence** and checks the queue again every few seconds. It never plays a filler tone.

## The queue

You can see the queue on **Queue** and, shorter, in **Up Next** on the **Dashboard**. Each row shows when it is expected to start (**Starts at**), plus a tag that shows where it came from:

| Tag | Source | Can you reorder it? | Can you remove it? |
|---|---|---|---|
| **Scheduled** | A schedule rule that has fired | No | Yes |
| (no tag) | The manual queue | Yes, among the other manual items | Yes |
| **Rotation** | A clock wheel | Yes, among the other rotation items | Yes (one at a time, or all with **Clear rotation**) |

The Queue page also shows rows in grey italics for schedule rules and external streams that will fire within the next hour. These previews are not in the queue yet, so you cannot remove them.

![The Queue page with Rotation items, an AD, and a Scheduled preview row for the hourly station ID.](images/queue.png)

The **Planned till** time in the Queue page header shows how far ahead the queue is filled.

The start times are estimates, calculated by adding up the lengths of the items. Skips, interruptions and the live mic shift them. Only the order of the queue is fixed.

> **Note:** An item leaves the queue the moment the station takes it to play, and it is recorded as played at that moment. If you skip it, it does not come back.

## Source 1: the manual queue

Use the manual queue for one-off requests and changes made by hand.

- **Add to queue** puts the item at the end of the manual queue. You can find it on **Songs Library**, **Jingles Library**, **Ads Library**, **Voice Track**, in the episode list on **Podcasts**, and in **Quick Add** on the Dashboard and the Queue page.
- **Play next** puts the item at the front of the manual queue. You can find it in **Quick Add** and in a podcast's episode list.

Manual items play before any rotation item. Fired schedule items still play first.

Adding, removing and reordering items needs the **Queue** permission (`queue.manage`).

See [The queue and the dashboard](queue.md) for the step-by-step tasks.

## Source 2: schedule rules

A **schedule rule** on **Schedule → Schedule** is a short, ordered list of items (songs, jingles, ads, voice tracks or podcast episodes). The rule puts that list into the queue at a given moment. Use schedule rules for anything that must happen at a known time or rhythm: the news intro at the top of the hour, an ad break, a pre-recorded voice track, the weekly podcast.

### When a rule fires

You choose this with **Trigger**:

| Trigger | Fires |
|---|---|
| **Specific date & time** | Once, at **Date & time**. The rule then switches itself off. |
| **Day of week + time** | On each selected day in **Days (UTC)**, at **Time of day (UTC)**. |
| **Repeat interval** | Every **Repeat every (minutes)**, counted from **Window start** (midnight if empty) and stopping at **Window end** (end of the day if empty), on the selected days, or every day if no day is selected. |
| **Every X songs played** | After every N songs, counting songs from any source. Jingles, ads, voice tracks and podcasts are not counted. |

A repeat interval is counted from the window start. For example, every 30 minutes with no window fires at :00 and :30 of every hour (UTC).

### What firing does

You choose this with **Insertion**:

- **As soon as possible (finish current item first)**: the rule's items go to the front of the queue. They play, in order, as soon as the current item ends. They go ahead of the manual queue.
- **At the time (interrupt current item)**: the same, and the station also cuts to the first item right away. If a song is on air and the first item is a song, the station crossfades. Otherwise it cuts.

### Rule limits

- **A rule never stacks up.** If a rule is due again while its previous items are still waiting unplayed, the new occurrence is skipped (not postponed).
- **The station checks rules every 15 seconds.** A rule fires up to 15 seconds after its time.
- **A missed time is not made up later.** A weekly or interval occurrence fires at most 5 minutes late, for example after a short restart. A rule created after today's time first fires at the next occurrence. A **Specific date & time** rule whose time has already passed still fires once.
- **A podcast item can be dropped.** If its podcast is inactive, or **Skip if already played** applies and the episode has already aired, that item is left out and the rest of the block still plays. If nothing is left, the rule does nothing this time and does not interrupt the current item.

Creating and editing rules needs the **Rules** permission (`rules.manage`). See [Schedule](schedule.md) for the editor.

## Source 3: clock wheels (rotation)

A **clock wheel** is a recipe for continuous programming. It has two parts:

- **Rotation steps**: an ordered list of instructions such as "a song from category Current hits, least recently played", then "a jingle tagged *id*". The steps are used in order, and after the last one the wheel starts again from the first. A step is a **Song**, **Jingle**, **Ad** or **Podcast**. Voice tracks cannot be used in a wheel.
- **Active on**: one or more day/time windows (UTC) when the wheel is in charge, for example Mon–Fri 05:00–09:00.

There is always one **Default** wheel. It has no time windows: it covers every moment that no other active wheel covers. It cannot be deleted. Two active wheels cannot have overlapping windows, and the panel refuses to save one that overlaps. So at any moment exactly one wheel is in charge: the one whose window covers that moment, or Default.

The weekly grid on **Schedule → Clock Wheels** shows which wheel is in charge when.

### How the rotation is planned

Every 15 seconds the station checks how much is waiting in the queue: schedule items, manual items and rotation together. If that is less than the planning horizon (**Plan the queue ahead by (minutes)** on **Settings → Queue Rules**, default 240 = 4 hours, at most 1440 = 24 hours), the station adds rotation items until the horizon is covered. For each new item it:

1. Works out the item's estimated start time: the end of everything already in the queue.
1. Picks the wheel in charge at that estimated time.
1. Takes that wheel's next step.
1. Picks a concrete song, jingle, ad or episode for the step:
   - only active items that match the step's category (or **All categories**) and tag (ads have no tags, so an ad step ignores the tag field);
   - for an ad, only ads whose **Active from**–**Active until** dates include the estimated start time;
   - then the [separation rules](#separation-rules);
   - then the step's choice method: **Random**, **Least recently played** or **Weighted (favor stale tracks)**. The weighted method picks at random, but tracks that have not played for longer are more likely.

If nothing matches a step (an empty category, every ad outside its dates), that step is skipped and the wheel moves to its next step. If no step of the wheel can supply anything, the rotation stops filling and tries again 15 seconds later. A wheel with no steps at all (for example the **Default** wheel on a fresh installation) plans nothing. When the queue runs out, the station goes silent.

> **Warning:** The rotation is planned ahead of time, so changing wheels does not change rotation items that are already planned. Saving or deleting a wheel removes only that wheel's own waiting rotation items; new ones are planned at the end of the queue within about 15 seconds, not in the same places. Creating a new wheel, or changing a wheel's time windows, does not remove items the **Default** wheel (or another wheel) has already planned for those hours. With a 4-hour horizon, the new wheel may only take effect up to 4 hours later.

To replan the rotation now, use **Clear rotation** on the Queue page (needs the **Queue** permission, `queue.manage`). It removes all waiting rotation items. Manual and schedule items stay. The rotation refills within about 15 seconds.

> **Note:** Rotation items play strictly in queue order, not at their estimated time. If the station runs late (manual additions, long schedule blocks, a relay) or early (skips), the switch from one wheel's music to the next happens later or earlier than the window says. The station never waits for a time window, so drift never causes silence.

### Separation rules

The **Separation Rules** section on **Settings → Queue Rules** sets the minimum time, in minutes, before the rotation may repeat the same **artist**, **album** or exact **song**. The defaults are 60, 90 and 120. The song value also stops the same jingle or ad from repeating within that time through the rotation.

The rotation checks both what has actually played and what it has already planned. When no item satisfies all three rules, the rotation drops the artist and album rules and keeps only the exact-repeat rule. If nothing satisfies even that rule, it picks from everything that matches the step. A step is never left empty because of separation.

Separation rules apply **only to rotation**. Manual additions and schedule rules always play exactly what you chose.

### Podcast steps

A podcast step picks the **Latest episode**, the **Second latest (latest − 1)** or a **Random episode** of one podcast. Separation and the choice method do not apply. With **Skip if already played**, an episode that has already aired, or is already waiting in the queue, makes the step a miss. The step does not fall back to an older episode. The episode is chosen again when the item reaches the air, so "latest" means latest at air time. See [Podcasts](podcasts.md).

Editing wheels, the planning horizon and separation rules needs the **Rules** permission (`rules.manage`). See [Clock wheels](clock-wheels.md) and [Queue rules (rotation)](queue-rules.md).

## Schedule or clock wheel: which to use when

| You want... | Use |
|---|---|
| The general sound of the station: which music, in what mix, with station IDs between songs | **Default** clock wheel |
| A different music mix for a daypart or a show (morning drive, night, weekend) | A clock wheel with **Active on** windows |
| Something at an exact time: news intro at :00, the 18:00 ad break, a recorded show | A schedule rule (**Day of week + time** or **Repeat interval**) |
| Something once, on a given date | A schedule rule (**Specific date & time**). A voice track can open this directly with **Schedule** on the **Voice Track** page. |
| An ad break or station ID after every N songs | A schedule rule (**Every X songs played**), or a jingle/ad step every N steps in the wheel |
| A live programme from another station or server | An external stream, see below |
| A one-off request right now | **Add to queue** / **Play next** |

In short: **a clock wheel decides what fills the time, and a schedule rule decides what happens at a time.** A wheel never plays anything at an exact moment: its time windows only choose which recipe the rotation uses. A rule has no music of its own: it plays its short list and then hands back to the rest of the queue.

## What can interrupt or play over the queue

### External streams (relays)

An external stream on **Schedule → External Streams** relays another audio stream (an http/https URL) on air. Its **Trigger** and **Insertion** fields work like a schedule rule's, except that **Every X songs played** is not offered.

- **As soon as possible**: the relay starts at the first 15-second check at which the current item has 15 seconds or less left, so up to the last 15 seconds of that item can be cut. It never cuts into a podcast episode: it waits until the episode has finished.
- **At the time**: the relay cuts in right away.

> **Warning:** An **As soon as possible** relay with a **Day of week + time** or **Repeat interval** trigger waits at most 5 minutes. If the current item (a long track or a podcast episode) is still playing 5 minutes after the trigger time, that occurrence is skipped and the relay next starts at its following occurrence. Use **At the time** when the relay must not be missed. A **Specific date & time** relay is not limited this way.

While a relay is on air, the queue is paused. Nothing is taken from it, fired schedule items (even **At the time** ones) wait, and **Next** on the Dashboard does nothing. When the relay ends, the queue continues with its next item. The item that was cut off does not come back. **When it stops** decides when the relay ends:

- **When it ends (on-demand finishes, or the live feed drops)**
- **Forcefully, at a specific time** (**Stop at**)
- **Forcefully, after a duration** (**Duration (minutes)**)

If the relay produces no audio within about 10 seconds, the station goes back to the queue. A **Specific date & time** relay is then marked as failed; a repeating one is tried again at its next occurrence. A new relay that starts while another is playing replaces it.

Managing relays needs the **Relays** permission (`relays.manage`). See [External streams (relays)](external-streams.md).

### The live mic

A presenter going on air does not stop or change the queue. Their voice is mixed on top of whatever is playing (a queue item or a relay), and the music fades to **Music volume** while they talk. If a presenter clicks **Next** while talking, the station waits until their last words have gone out before changing the song. See [Live mic and the Monitor](live-mic-and-monitor.md).

### Jingles: in the queue or over the music

A jingle can reach the air in two different ways:

- **As a queue item** (from **Add to queue**, a schedule rule or a wheel step): it plays as its own item between other items, with a hard cut and no crossfade. Ads, voice tracks and podcast episodes behave the same way.
- **As an overlay** (from the **Scratch Pad** on the Dashboard): it plays on top of the current item and lowers the music while it plays. It does not use or change the queue.

Only song-to-song changes crossfade. A song followed by anything else plays to its real end.

## AUTO and MANUAL

The big **Status** button on the Dashboard switches between **AUTO** and **MANUAL**. It needs the **Playout** permission (`playout.control`).

- **AUTO** (normal): when an item ends, the next one starts by itself.
- **MANUAL**: the current item plays to its end, and then the station stays silent until someone clicks **Next**. Nothing is taken from the queue while it waits. An **At the time** schedule rule still cuts in on its own, but everything after its first item again waits for **Next**. Switching back to AUTO while the station waits starts the next item at once.
- **OFF** is shown when the station is in AUTO but has nothing to play. It is a state, not something you can select.

## The full order, in one list

When the station needs the next item:

1. A relay on air has the output, and nothing is taken from the queue.
1. In MANUAL mode, nothing is taken until someone clicks **Next** (except an **At the time** rule cutting in).
1. Otherwise the next item is the first of:
   1. schedule items that have fired, oldest first, each block in its own order;
   1. the manual queue, top first;
   1. rotation items, in queue order.
1. If all are empty, the station plays silence and checks again every few seconds.

The live mic and scratch pad jingles play on top at any time.

## Times are UTC

All day and time-of-day fields for clock-wheel windows and schedule/relay triggers are **UTC**. The panel labels them that way. The station time zone on **Settings → Station Settings** is used only for reports and the listener history, not for programming.

- Convert local times yourself. For example, 06:00 in Prague is 05:00 UTC in winter (CET) and 04:00 UTC in summer (CEST).
- Because UTC does not change with daylight saving time, your programming moves by an hour in local time when the clocks change. Adjust the wheels and rules then if that matters.
- The one exception is **Date & time** of a **Specific date & time** trigger. You enter it in your browser's local time, and it is converted for you.
- The times the panel *shows* (the Dashboard clock, **Starts at** on the Queue page, **Planned till**) are in your browser's time zone, not UTC.

## Worked example

A music station in Prague (winter time, UTC+1) wants this:

- current hits and older songs mixed all day, with a station ID between every few songs;
- a calmer mix at night;
- a news intro at the top of every hour;
- an ad break every 6 songs;
- a partner station's live show relayed on Sundays from 18:30 to 19:30 local time.

The setup:

1. **Library and categories:** songs are in the categories *Hits* and *Gold*, calm songs in *Chill*, and station IDs are jingles with the tag `id`. See [Categories](categories.md).
1. **Default** wheel (**Schedule → Clock Wheels**, open **Default**, **Edit**), with these **Rotation steps**:
   1. **Song**, *Hits*, **Weighted (favor stale tracks)**
   1. **Song**, *Gold*, **Least recently played**
   1. **Song**, *Hits*, **Weighted (favor stale tracks)**
   1. **Jingle**, **All categories**, tag `id`, **Random**
1. A **New Clock Wheel** called *Night*:
   - **Active on**: every day **From** 22:00 **To** 05:00 UTC (23:00–06:00 local). An end time earlier than the start runs past midnight.
   - Steps: **Song** *Chill* **Least recently played**, twice, then a **Jingle** tag `id`.
1. A schedule rule *News intro*:
   - **Trigger**: **Repeat interval**, **Repeat every (minutes)** 60, no window.
   - **Insertion**: **At the time (interrupt current item)**.
   - **Items**: the news-intro jingle.
1. A schedule rule *Ad break*:
   - **Trigger**: **Every X songs played**, 6.
   - **Insertion**: **As soon as possible (finish current item first)**.
   - **Items**: two ads.
1. An external stream *Partner show*:
   - **Trigger**: **Day of week + time**, **Sun**, 17:30 UTC.
   - **Insertion**: **As soon as possible**.
   - **When it stops**: **Forcefully, after a duration**, 60 minutes.

What happens on a Tuesday afternoon:

- The rotation keeps about 4 hours of Default-wheel songs and IDs planned in the queue: Hits, Gold, Hits, ID, and again.
- A listener request is added with **Play next**. It plays right after the current song, before the planned rotation.
- At 14:00 UTC the *News intro* rule fires and cuts the current song. The jingle plays, then the station continues with the manual queue (if anything is in it) and then the rotation.
- After the 6th song since the last break, the *Ad break* rule fires. The two ads play when the current song ends.
- From about 22:00 UTC, rotation items planned for that time come from the *Night* wheel. Because planning goes by estimated times, the switch can land a few minutes earlier or later.
- On Sunday at about 17:30 UTC, when the current song ends, the partner show takes over the output and the queue waits. (A normal song ends well within the 5-minute limit; if a long podcast episode were on air instead, that Sunday's relay would be skipped.) *News intro* fires at 18:00 UTC but cannot cut into the relay, so it waits at the front of the queue. At 18:30 UTC the relay is stopped, the news intro plays, and the queue continues.

If the *Night* wheel is created at 20:00 UTC with a 4-hour horizon, the Default wheel has already planned the hours until midnight. Click **Clear rotation** on the Queue page so that the night hours are planned from the new wheel.

## Related pages

- [The queue and the dashboard](queue.md)
- [Clock wheels](clock-wheels.md)
- [Schedule](schedule.md)
- [Queue rules (rotation)](queue-rules.md)
- [External streams (relays)](external-streams.md)
- [Live mic and the Monitor](live-mic-and-monitor.md)
- [Podcasts](podcasts.md)
- [Glossary](glossary.md)
