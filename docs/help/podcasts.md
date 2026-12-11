# Podcasts

How to add a podcast by its RSS feed, browse and queue its episodes, rotate them with clock wheels and schedule rules, and what happens on air when the publisher's server has a problem.

## How podcasts work

A podcast is an RSS feed you subscribe to on **Library → Podcasts**. The station reads the feed regularly and lists its episodes. Episode audio is **never downloaded or stored** on your server: when an episode airs, it is streamed live from the publisher's server through your station's own server. That means:

- Podcasts take no storage space (only the cover image is copied).
- An episode can only air while the publisher's server is reachable. If it is not, the episode is skipped (see [When something goes wrong](#when-something-goes-wrong)).
- Durations come from the feed and are only estimates. The panel shows them with **≈**. An episode always plays to its real end and is never crossfaded.

Every logged-in user can see the podcasts and their episodes and preview them. Adding, changing and deleting need permissions (see [Permissions](#permissions)).

## Adding a podcast

1. Open **Library → Podcasts**.
2. Paste the feed address into **Podcast RSS feed URL (https://…)**.
3. Click **Add podcast**. The button shows **Fetching feed…** while the station downloads the feed.

On success you see "Added "\<title>" (N episodes)", and the podcast appears in the list with its cover, author and latest episode. A new podcast is refreshed every 30 minutes; you can change that on its card.

The feed is refused with a message when:

| Message | What it means |
| --- | --- |
| `this feed is already added` | The same feed URL is already in the list. |
| `feed has no audio episodes` | The feed has no items with an audio file. |
| `feed returned HTTP <code>` | The publisher's server answered with an error (for example 404). |
| `feed did not respond within 15 s` / `feed download took longer than 60 s` | The server is too slow. |
| `feed is larger than 20 MB` / `feed redirected too many times` | The feed is too big, or redirects more than 5 times. |
| `feed URL points to a private/internal address` | The address leads into a private network (see the note below). |
| `could not fetch feed: <reason>` | Any other network problem, for example a name that does not resolve. |

> **Note:** For security, the station refuses every podcast address (feed, cover image or episode audio) that leads to a private, local or internal network address. If you really host feeds on your own LAN, the server operator can set `PODCAST_ALLOW_PRIVATE_NETWORKS=true`, which also lets a feed reach the stack's internal services. Leave it off otherwise.

## The podcast card

Each podcast is a card showing the cover, title, author, number of episodes, **Latest:** episode with its date, and **Last fetched** (how long ago the feed was last read successfully). Badges:

- **inactive**: the podcast is switched off (see below).
- **fetch error**: the last refresh failed. Hover over the badge to see why.

Controls on the card:

| Control | What it does |
| --- | --- |
| **Active** | Switch the podcast on or off. |
| Refresh interval | **Refresh every 15 min**, **30 min**, **1 h**, **3 h**, **6 h** or **Refresh daily**. How often the station reads the feed. |
| **Refresh** | Read the feed now. Shows "Refreshed "\<title>" (N episodes)" or the reason it failed. |
| **Queue latest** | Add the newest episode to the end of the manual queue. |
| **Play latest next** | Add the newest episode to the top of the manual queue, so it plays after the current item (a scheduled block that is due still goes first). |
| **Delete** | Remove the podcast (see [Deleting a podcast](#deleting-a-podcast)). |
| **▸ Episodes** | Open the episode list. |

**Queue latest** and **Play latest next** do not lock in today's newest episode: the queue entry is marked **Latest · resolved at play time**, and the station picks the newest episode again when the entry starts. If a new episode is published in the meantime, the new one plays.

### Switching a podcast off

Clear **Active** to pause a podcast without deleting it. While it is inactive:

- the feed is not refreshed;
- nothing new can be queued from it: **Queue latest** and **Play latest next** are disabled, the episode list says "This podcast is inactive. Activate it to queue episodes.", and it disappears from the Dashboard's Quick Add;
- clock-wheel steps and schedule rules that use it are skipped;
- its entries already waiting in the queue are skipped when their turn comes.

Ticking **Active** again refreshes the feed shortly afterwards.

## Browsing and queueing episodes

Click **▸ Episodes** on a card. Episodes are listed newest first, 25 per page (**‹ Prev**, **Next ›**). Each row shows the date, the estimated duration (**≈ 45:12**) and these badges:

- **In queue**: the episode is already waiting in the queue.
- **played \<date>**: when it last aired. Hover to see how many times.
- **not in feed**: the publisher has removed it from the feed (see below).

Type in **Search episodes by title…** to filter. The play button previews the episode in your browser (not on air).

To queue one specific episode, click **Add to queue** (end of the manual queue) or **Play next** (top of the manual queue; due scheduled items still play first). This episode is fixed: it plays even if a newer one comes out.

### Episodes no longer in the feed

Publishers often keep only their recent episodes in the feed. An episode that disappears from the feed is not deleted: tick **Show episodes no longer in the feed** to list it, marked **not in feed**. You can still queue it by hand, as long as the publisher still serves the audio file. Rotations (latest, second latest, random) only use episodes that are still in the feed. The newest 1000 removed episodes per podcast are kept.

### Queueing from the Dashboard

The Dashboard's **Quick Add** has a podcast row (shown when at least one podcast is active): pick the podcast, then **Queue latest**, **Play latest next**, or **Pick episode…**, which opens the same episode list in a dialog. See [The queue and the dashboard](queue.md).

## Podcasts in clock wheels and schedule rules

Both clock wheels and schedule rules can play podcasts automatically. You choose which episode is played:

| Choice | Which episode |
| --- | --- |
| **Latest episode** | The newest episode in the feed. |
| **Second latest (latest − 1)** | The one before the newest. |
| **Random episode** | Any episode still in the feed. |
| **Specific episode…** | One episode you pick (schedule rules only). |

Latest and second latest are decided again when the item starts to play, so "latest" means latest at air time. A random pick is kept, unless by then that episode has left the feed (or, with **Skip if already played**, has aired), in which case another one is drawn.

**Skip if already played** (off by default): when the chosen episode has already aired, the item is skipped. It never falls back to an older episode. With **Random episode**, only episodes that have not aired yet are drawn. An episode counts as played only once it has really been on air; one that is merely planned, or that failed to stream, does not count.

> **Tip:** For a daily show, use **Latest episode** with **Skip if already played** on. The slot then plays each new episode once and is skipped on days when nothing new was published.

### In a clock wheel

1. Open **Schedule → Clock Wheels** and edit a wheel.
2. Add a step and set its kind to **Podcast**.
3. Pick the podcast in **Choose a podcast…**, then the episode choice, and tick **Skip if already played** if you want it.
4. Save the wheel.

Only active podcasts are offered. If a step's podcast is later switched off, it is listed as "(inactive)" and the step is skipped. See [Clock wheels](clock-wheels.md).

### In a schedule rule

In the **New schedule rule** (or edit) dialog, the items area has a podcast row (shown when at least one podcast is active):

1. Pick the podcast and the episode choice.
2. Tick **Skip if already played** if you want it.
3. Click **Add**, or for **Specific episode…** click **Pick…** and **Select** an episode in the dialog.

The added item shows "resolved when it fires" for a dynamic choice and "skip played" when the toggle is on. Until the rule fires, the schedule plans a dynamic item as 30 minutes long. See [Schedule](schedule.md).

## On air

- The Dashboard shows a podcast's remaining time with **≈**. When the estimate runs out and the episode is still playing, it switches to the elapsed time.
- An external stream (relay) set to start **as soon as possible** waits for the episode to end instead of cutting it. See [External streams (relays)](external-streams.md).
- Listeners see the podcast's name and the episode title as the track title, for example `Podcast name - Episode title`.

## When something goes wrong

**The feed cannot be read.** The card gets the **fetch error** badge (hover for the reason) and keeps all its existing episodes, which still play. The station retries on the podcast's refresh interval; click **Refresh** to retry at once. A feed that suddenly has no audio items is treated the same way: the existing episodes are kept.

**The episode audio cannot be streamed** (the publisher's server is down, returns an error, or the address is refused). The station skips the episode right away and moves on to the next item. The queue entry is marked as skipped, and the episode does not count as played, so a **Skip if already played** rule will still try it next time. The reason is written to the encoder's log.

**The stream stops in the middle.** If no audio arrives for about 25 seconds, the episode is ended and the station moves on. As a last resort, an episode that runs far beyond its expected length is also ended (for a duration the feed states: that duration plus 25 %, at least 10 minutes more).

> **Note:** Live streams (internet radio addresses) and playlist files in a feed are refused: a podcast episode must be a normal audio file. To rebroadcast a live stream, use [External streams (relays)](external-streams.md).

## Deleting a podcast

Click **Delete** on the card and confirm. The podcast stops refreshing and can no longer be queued. Its play history is kept for reports, and adding the same feed URL again brings it back.

Deleting is refused while the podcast is still in use, with one of these messages:

- `still used by clock wheel "<name>" -- remove that step first`
- `still used by schedule rule "<name>" -- remove it from that rule first`
- `still pending in the queue -- remove it first`

## Permissions

| Action | Permission |
| --- | --- |
| Add a podcast feed (the add form is hidden without it) | `library.podcasts.subscribe` |
| **Active**, refresh interval, **Refresh** | `library.podcasts.edit` |
| **Delete** | `library.podcasts.delete` |
| **Queue latest**, **Play latest next**, **Add to queue**, **Play next** | `queue.manage` |
| Podcast steps and items in clock wheels and schedule rules | `rules.manage`, as for any clock wheel or schedule rule change (see [Clock wheels](clock-wheels.md) and [Schedule](schedule.md)) |

See [Users, permissions and the audit log](users-and-permissions.md).

## Related pages

- [How the station decides what plays](how-the-station-plays.md)
- [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md)
- [Troubleshooting and FAQ](troubleshooting.md)
