# Clock wheels

A clock wheel is an ordered list of steps (a song from a category, a jingle, an ad, a podcast episode) that the station plays in a loop to fill the queue automatically. You can give each wheel days and times of the week, and the **Default** wheel covers every other time.

## How clock wheels fill the queue

Clock wheels are the lowest of the three sources of the queue. Scheduled items play first, then items added by hand, then the rotation from clock wheels. See [How the station decides what plays](how-the-station-plays.md).

About every 15 seconds the station checks how much is planned in the queue. If it covers less than the planning horizon set in **Settings → Queue Rules** (4 hours by default), it adds items one at a time until it does:

1. It works out when the next item is expected to start: now plus the length of everything already waiting.
2. It finds the wheel that is active at that moment. This is the active wheel with a matching day and time window or, when no wheel matches, the **Default** wheel.
3. It takes the wheel's next step and picks an item for it, using the step's filters, the [separation rules](queue-rules.md#separation-rules) and the step's selection strategy.
4. It adds that item to the end of the queue, tagged **Rotation**, and moves on to the next step.

Some things to know:

- **Steps play in order and then repeat.** When the last step is done, the wheel starts again at step 1.
- **Each wheel remembers where it stopped.** When a wheel's time window comes back (tomorrow, next week), it carries on from the step after the last one it used, not from step 1.
- **A wheel is not tied to the clock.** Step 1 does not wait for the top of the hour. The steps simply follow each other, and how long a loop takes depends on the lengths of the songs that were picked. To play something at an exact time (news at 12:00, a station ID on the hour), use a [schedule](schedule.md) rule.
- **Wheel changes happen between items.** The wheel is chosen for each item's *expected* start time. A song that starts at 09:58 plays to its end, and the next wheel takes over after it. Skips, scheduled items and live breaks shift the real times, so a hand-over can come a few minutes early or late.
- **A step with nothing to play is skipped.** If no item matches a step (empty category, no ad running at that time, podcast already played), the station moves on to the next step. If no step of the wheel can supply anything, nothing is added. When the queue runs empty, the station plays silence.

> **Warning:** On a new install the **Default** wheel has no steps. Until you add at least one step to it, the rotation adds nothing for the Default wheel's times and the station is silent whenever the queue is empty. If another wheel with steps has a window within the planning horizon, the rotation skips ahead and plans that wheel's items, and they play as soon as the queue reaches them, which can be before that wheel's window starts. Give the Default wheel steps first.

## Who can change clock wheels

Every logged-in user can see the **Clock Wheels** page and each wheel. Creating, editing and deleting a wheel needs the **Rules** permission (`rules.manage`). Without it, **New Clock Wheel**, **Edit** and **Delete** are disabled. See [Users, permissions and the audit log](users-and-permissions.md).

## The Clock Wheels page

Open **Schedule → Clock Wheels**. The page shows:

- **A week grid**: one column per day (Sun to Sat) and hours 00 to 24 down the side. Each active wheel with a time window is a coloured block. The grey background is the **Default** wheel, which fills everything else. Hover over a block to see the wheel's name and times. If no active wheel has a time window yet, the page says that the Default wheel fills all 24/7.
- **A card for each wheel**, with its name, a badge (**default**, **active** or **inactive**) and how many slots and steps it has. Click a card to open the wheel.

Inactive wheels, and wheels without any time window, don't appear in the grid.

![The Clock Wheels page with the week grid of active wheels and a card for each wheel.](images/clock-wheels.png)

## The Default wheel

There is always exactly one **Default** wheel. It comes with the installation and can't be deleted.

- It has no days or times of its own. It plays whenever no other active wheel matches.
- It is always on. Its edit form has no **Active on** section and no **Active** checkbox.
- You can rename it and change its steps.

Most stations put their everyday format in the Default wheel and add other wheels only for shows or day parts that sound different.

## Creating a clock wheel

1. In **Schedule → Clock Wheels**, click **New Clock Wheel**. The **New clock wheel** window opens.
2. Enter a **Name**, for example "Morning show".
3. Under **Active on**, click **+ Add day/time window** and set it up (see [Day and time windows](#day-and-time-windows)). Add more windows if the wheel runs at several times.
4. Under **Rotation steps (played in order, then repeats)**, click **+ Add step** for each step and set it up (see [Steps](#steps)).
5. Leave **Active** ticked if the wheel should start working right away.
6. Click **Save**.

The new wheel appears in the grid and starts filling the queue as soon as the planned queue reaches its time window.

A wheel needs at least one step. Saving without one shows "Add at least one rotation step."

## Day and time windows

Each window is a set of days with a **From** and **To** time. A new window starts as Mon to Fri, 06:00 to 10:00.

- Click the day buttons (**Sun**, **Mon**, **Tue**, **Wed**, **Thu**, **Fri**, **Sat**) to switch days on or off. Selected days are dark.
- Set **From** and **To**. The window includes the **From** time and stops at the **To** time, so 06:00 to 10:00 ends just before 10:00.
- Click **Remove** to delete a window.

**Times are UTC.** The **UTC** label next to the times means exactly that: windows use UTC, not the station time zone from **Settings → Station Settings**. For a station in Prague, a 07:00 local morning show is 06:00 UTC in winter and 05:00 UTC in summer. A window does not follow daylight saving time, so you have to adjust it by hand when the clocks change.

**Overnight windows.** If **To** is earlier than **From**, the window runs over midnight. 22:00 to 06:00 with **Fri** selected covers Friday 22:00 to Saturday 06:00. Select the day on which the window *starts*. If **From** and **To** are the same time, the window lasts a full 24 hours from **From**: 00:00 to 00:00 covers the whole selected day, while 10:00 to 10:00 runs from 10:00 on the selected day to 10:00 the next day.

**No overlaps between active wheels.** At any moment, only one non-default wheel can match. If a window of the wheel you are saving overlaps a window of another active wheel on the same day, saving fails with "slot overlaps with an existing active clock wheel" and the other wheel's name. Change the times, or untick **Active** on one of the wheels. Inactive wheels are not checked.

> **Note:** A non-default wheel without any window never plays. It also isn't shown in the week grid.

## Steps

Each row is one step. Its number shows its position. Drag the handle (⠿) at the left of a row to reorder steps. Click **Remove** to delete one.

The first drop-down is the kind of step: **Song**, **Jingle**, **Ad** or **Podcast**. Voice tracks can't be a step: you play them with a [schedule](schedule.md) rule or add them to the queue by hand (see [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md)).

### Step reference

For **Song**, **Jingle** and **Ad** steps:

| Control | Default | What it does |
| --- | --- | --- |
| Category (**All categories** or a category name) | **All categories** | Picks only from items in this category. See [Categories](categories.md). |
| **tag (optional)** | empty | Picks only items that have this exact tag, written exactly the same, capitals included. Leave empty for no tag filter. |
| Selection strategy | **Random** | How one item is chosen from the items that match (see below). |

Only active items are picked. Deactivated songs, jingles and ads are never used.

Selection strategies:

- **Random**: any matching item, all equally likely.
- **Least recently played**: always the item whose last play was longest ago. An item that never played comes first. This gives the most even rotation, but in a fixed order.
- **Weighted (favor stale tracks)**: random, but an item that hasn't played for a long time is more likely. Items that never played are very likely. This gives a rotation that is even but not predictable.

"Last played" includes items the rotation has already planned further up the queue, not only real plays. The [separation rules](queue-rules.md#separation-rules) are applied before the strategy.

### Ad steps

- Ads don't have tags, so the **tag (optional)** field does nothing on an **Ad** step.
- Ads are always in the **ALL** category only. Leave the category at **All categories** (or choose **ALL**). Any other category has no ads, so the step is always skipped.
- An ad is picked only if its run (start and end date in the ads library) includes the time the ad is *expected* to play. If no ad is running then, the step is skipped and the wheel moves on.

### Podcast steps

When you choose **Podcast**, the row shows different controls:

| Control | Default | What it does |
| --- | --- | --- |
| Podcast (**Choose a podcast…**) | none | Which podcast. Required: saving without one shows "Choose a podcast for step N." |
| Episode | **Latest episode** | **Latest episode**, **Second latest (latest − 1)** or **Random episode**. |
| **Skip if already played** | off | If the chosen episode has already aired, or is already waiting in the queue, the step is skipped. The station does not fall back to an older episode. |

The list shows active podcasts. An inactive podcast stays selected in a step that already uses it (marked "(inactive)"), but the step is skipped while the podcast is inactive. The episode is picked when the item is planned and checked again just before it plays, so a new episode published in the meantime can still make it. Separation rules and selection strategies don't apply to podcast steps. See [Podcasts](podcasts.md).

> **Tip:** **Latest episode** with **Skip if already played** turned on plays each new episode once. The step then stays silent until the next episode is published.

## Viewing, editing and deleting a wheel

Click a wheel's card to open it. The page lists its **Slots** (time windows, with days shown as numbers: 0 = Sunday to 6 = Saturday) and its **Steps** in order.

![The page of the Daytime wheel with its slot (09:00 to 19:00 on days 1 to 5) and its ten steps.](images/clock-wheel-editor.png)

To change the wheel, click **Edit**. The same form opens in a window titled **Edit "name"**. Click **Save** when you are done.

![The Edit dialog of a wheel with its name, the Active on days and time window, and the rotation steps.](images/clock-wheel-edit.png)

> **Warning:** Saving a wheel removes all of its rotation items from the queue that haven't played yet. Within about 15 seconds the station plans new ones from the new steps. Items already playing and items from other sources are not affected.

To delete a wheel, click **Delete** on its page and confirm in the **Delete clock wheel** window. This cannot be undone. Its rotation items that haven't played yet are removed from the queue too, and from then on the **Default** wheel (or another matching wheel) fills its times. The **Default** wheel has no **Delete** button.

To pause a wheel without deleting it, click **Edit**, untick **Active** and save. Its times go back to the Default wheel.

## Examples

### A typical music hour

A Default wheel for an everyday music format, with categories "Current", "Recurrent" and "Gold" and jingles tagged `id`:

1. **Jingle**, **All categories**, tag `id`, **Random**
2. **Song**, Current, **Least recently played**
3. **Song**, Gold, **Weighted (favor stale tracks)**
4. **Song**, Current, **Least recently played**
5. **Song**, Recurrent, **Weighted (favor stale tracks)**
6. **Ad**, **All categories**, **Random**
7. **Song**, Current, **Least recently played**
8. **Song**, Gold, **Weighted (favor stale tracks)**

With songs of about 3.5 minutes and a short jingle and ad, one loop takes a little over 20 minutes, so the wheel runs nearly three times an hour: about 16 songs, 3 jingles and 3 ads. The loop doesn't start on the hour. If the station ID must play exactly at :00, add a weekly [schedule](schedule.md) rule for it and remove step 1.

### A weekday morning show

A wheel named "Morning show" with one window: **Mon** to **Fri**, 05:00 to 09:00 UTC. Its steps use a "Morning" category and a "Morning" jingle tag. Outside those hours, and all weekend, the Default wheel plays.

### A night show over midnight

A wheel named "Night" with one window: all seven days selected, **From** 22:00 **To** 05:00 UTC. It covers 22:00 to 05:00 every night. It can't also have a 04:00 to 06:00 window in an active "Morning" wheel, because those times overlap.

### A daily podcast

Add a **Podcast** step with **Latest episode** and **Skip if already played** to an afternoon wheel. The new episode plays the first time the wheel reaches that step after it is published, and the step is skipped after that.

## Related pages

- [Queue rules (rotation)](queue-rules.md): planning horizon, crossfades and separation rules
- [Schedule](schedule.md): items at fixed times
- [The queue and the dashboard](queue.md): where rotation items appear, and **Clear rotation**
- [Categories](categories.md), [Songs library](songs-library.md), [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md), [Podcasts](podcasts.md)
- [Troubleshooting and FAQ](troubleshooting.md)
