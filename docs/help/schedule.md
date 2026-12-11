# Schedule

Schedule rules put a fixed block of songs, jingles, ads, voice tracks or podcast episodes on air at a set moment: once at a date and time, every week at a time, at a repeating interval, or after every so many songs.

## What a schedule rule is for

The station normally plays from the rotation that [clock wheels](clock-wheels.md) build, plus anything you add to the queue by hand. A schedule rule is for the things that must happen at a known moment, whatever the rotation is doing:

- the news jingle at the top of every hour,
- an ad break every 20 minutes during the day,
- a recorded show or voice track on a given date,
- the latest episode of a podcast every Monday morning,
- a station ID after every 4 songs.

To relay another station or a live remote broadcast at a set time, use [External streams](external-streams.md) instead. They use the same triggers but play a stream URL rather than items from the library.

## How a rule reaches the air

A rule does not play anything directly. When it is due, it **fires**: it puts its items into the queue, in the order you set, as one block. The station checks the rules about every 15 seconds, so a rule fires up to 15 seconds after its time.

Items placed by a rule come before everything else waiting in the queue:

1. Items from schedule rules that have fired (oldest first).
2. Items you added to the queue by hand.
3. Rotation items from the clock wheels.

The rotation is not thrown away; it continues after the scheduled block. For the full picture see [How the station decides what plays](how-the-station-plays.md).

On the [Queue and the Dashboard](queue.md), rows placed by a rule carry a **Scheduled** tag. A rule that will fire within the next hour also shows there in advance, as a greyed preview row with its expected time and item count. A rule with the **Every X songs played** trigger is never previewed, because it has no fixed time.

## The Schedule page

Open **Schedule → Schedule** in the sidebar. The page has two parts.

![The Schedule page with three rules and their trigger, items, insertion and active state, and the empty Upcoming list.](images/schedule.png)

The rules table lists every rule:

| Column | Meaning |
| --- | --- |
| **Name** | The name you gave the rule. |
| **Trigger** | A one-line summary, for example `Weekly: Mon/Wed/Fri at 08:00` or `Every 30 min, every day (06:00–22:00)`. |
| **Items** | How many items the rule plays each time it fires. |
| **Insertion** | **At the time** or **As soon as possible** (see [Insertion](#insertion-as-soon-as-possible-or-at-the-time)). |
| **Active** | **Yes** or **No**. An inactive rule never fires. |
| **Last triggered** | When the rule last fired. |

**Upcoming** lists items that rules have already put into the queue and that have not played yet, with the time they were scheduled for and the rule they came from (up to 50). It shows "Nothing materialized yet -- due items will show up here." when there are none. Rules that have not fired yet are not listed here; look at the Queue page for the one-hour preview.

> **Note:** Every logged-in user can see the Schedule page. Creating, editing and deleting rules needs the **Rules** permission (`rules.manage`). Without it the buttons are shown but disabled. See [Users, permissions and the audit log](users-and-permissions.md).

## Creating a rule

1. Click **New rule**. The **New schedule rule** dialog opens.
2. Enter a **Name**.
3. Choose a **Trigger** and fill in the fields it shows (see [Triggers](#triggers)).
4. Choose the **Insertion** (see [Insertion](#insertion-as-soon-as-possible-or-at-the-time)).
5. Add the items under **Items (played in this order)** (see [Adding items](#adding-items)).
6. Leave **Active** ticked so the rule can fire.
7. Click **Save**.

![The Edit dialog of a schedule rule with a Day of week + time trigger on Friday at 18:00 and five items.](images/schedule-rule.png)

A rule needs at least one item. Saving without one shows "Add at least one song, jingle, ad, voice track, or podcast to this rule."

> **Tip:** You can also schedule a voice track straight from **Library → Voice Track**: the **Schedule** button on a recording opens the same dialog with the recording already added as an item and a **Specific date & time** trigger ready.

## Triggers

| Trigger | Fields | Fires |
| --- | --- | --- |
| **Specific date & time** | **Date & time** | Once, at that moment. |
| **Day of week + time** | **Days (UTC)**, **Time of day (UTC)** | Every selected day at that time. |
| **Repeat interval** | **Days (UTC; none selected = every day)**, **Repeat every (minutes)**, **Window start**, **Window end** | Every N minutes within a daily window. |
| **Every X songs played** | **Every N songs played** | After every N songs. |

> **Warning:** Days and times for **Day of week + time** and **Repeat interval** are in **UTC**, not your local time, and there is no station time zone for them. A weekly rule meant for 08:00 in Prague in winter (UTC+1) must be set to 07:00 UTC, and it moves by an hour when daylight saving time starts or ends. The **Specific date & time** picker, on the other hand, uses your browser's local time.

### Specific date & time

Pick the moment in **Date & time**. The picker has **Now** and **Clear** buttons.

- The rule fires once and then switches itself to inactive (the **Active** column shows **No**).
- A time in the past is not an error: the rule fires once, at the next check after you save it.
- To run a fired one-time rule again, open **Edit**, set a new date and time, tick **Active** again and save. Changing the time re-arms the rule; without **Active** ticked it still will not fire.

### Day of week + time

Click the day buttons (**Sun** to **Sat**) to select one or more days, and pick the **Time of day (UTC)**. At least one day and a time are required.

### Repeat interval

- **Repeat every (minutes)** is required.
- The window limits the repeats to part of the day. **Window start (UTC, optional, default midnight)** and **Window end (UTC, optional, default end of day)** can be left empty.
- Repeats are counted from the window start. With a window starting at 06:00 and a 30-minute interval, the rule fires at 06:00, 06:30, 07:00 and so on. With no window they are counted from midnight UTC.
- The window end is exclusive: a window ending at 22:00 has no repeat at exactly 22:00.
- The window must end after it starts on the same day. An overnight window such as 22:00 to 06:00 is refused; create two rules instead (22:00 to end of day, and midnight to 06:00).
- Leave all day buttons unselected to repeat every day.

### Every X songs played

Enter **Every N songs played**. Only songs count; jingles, ads, voice tracks and podcast episodes do not. The count starts again from zero each time the rule fires, and also when you change the trigger.

### Late and missed occurrences

- A **Day of week + time** or **Repeat interval** occurrence fires at most 5 minutes late (for example after a short server restart). An occurrence that is further in the past is skipped. This means a new weekly rule saved more than 5 minutes after today's time first fires on the next selected day, not straight away.
- If a rule is due again while the items from its previous firing are still waiting in the queue, it skips that occurrence rather than stacking a second block behind the first. This can happen with a short interval when a long item is on air, or while playout is stopped. The server log shows `schedule rule due again before its previous occurrence was played -- skipping this occurrence`.

## Insertion: As soon as possible or At the time

The **Insertion** field decides what happens to the item on air when the rule fires.

| Option | What listeners hear |
| --- | --- |
| **As soon as possible (finish current item first)** | The current item plays to its end, then the rule's block starts. This is the default. |
| **At the time (interrupt current item)** | The current item is cut off and the block starts at once. |

Use **At the time** only where the exact moment matters more than the music, for example a time signal or the start of the news. Even then the block starts up to 15 seconds after the set time.

## Adding items

The **Items (played in this order)** section of the dialog:

1. Type in the search field ("Search songs, jingles, ads, and voice tracks by title…"). It finds active songs by title or artist and active jingles, ads and voice tracks by title, and shows up to 10 matches.
2. Click **Add** next to a match. It is added to the end of the list.
3. Drag the rows to change the order. The block plays from top to bottom.
4. Click **Remove** to take an item out.

Inactive library items cannot be added. A song, jingle, ad or voice track that a rule uses cannot be deleted from the library either: the delete is refused with a message naming the rule ("still used by schedule rule ... -- remove it from that rule first").

### Podcast episodes

When at least one podcast is active, a podcast row appears under the search field:

1. Choose the podcast.
2. Choose the episode: **Latest episode**, **Second latest (latest − 1)**, **Random episode**, or **Specific episode…**.
3. Tick **Skip if already played** if the item should be left out when that episode has already been on air.
4. Click **Add** (or **Pick…** for a specific episode, which opens a list of the podcast's episodes to choose from).

For **Latest episode**, **Second latest (latest − 1)** and **Random episode** the episode is chosen when the rule fires, so a weekly rule always plays the newest episode. These items show the tag "resolved when it fires" and an estimated length of 30 minutes. A podcast item that cannot play when the rule fires (the podcast was deactivated, the episode has already aired and **Skip if already played** is on, or there is no episode) is left out; the rest of the block still plays. If nothing at all is left, the rule plays nothing that time and does not cut the item on air, even with **At the time**.

Podcast episodes are streamed from the publisher when they play and always play to their natural end. See [Podcasts](podcasts.md).

## Editing, pausing and deleting

- **Edit** opens the same dialog. Saving replaces the rule's whole item list.
- To pause a rule without losing it, untick **Active** and save.
- **Delete** asks for confirmation in the **Delete schedule rule** dialog. It cannot be undone.

> **Note:** Editing or deleting a rule does not touch items it has already put into the queue. They still play. To stop them, remove them from the queue (see [The queue and the dashboard](queue.md)).

## Schedule rules and clock wheels

Clock wheels are the station's background format: they keep the queue filled with rotation music hours ahead. Schedule rules are interruptions on top of that format. When a rule fires, its block plays before the waiting rotation items, and the rotation then continues where it was. A rule does not remove or shorten rotation items, so a long block pushes the rest of the planned rotation later.

If you want a jingle or an ad to be part of the regular hour structure, a step in a [clock wheel](clock-wheels.md) is usually the better tool. Use a schedule rule when it must happen at a set time or after a set number of songs regardless of the wheel.

## Related pages

- [Clock wheels](clock-wheels.md)
- [External streams (relays)](external-streams.md)
- [The queue and the dashboard](queue.md)
- [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md)
- [Podcasts](podcasts.md)
- [How the station decides what plays](how-the-station-plays.md)
