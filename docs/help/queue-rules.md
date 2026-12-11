# Queue rules (rotation)

**Settings → Queue Rules** controls how the automatic rotation fills the queue: how far ahead it plans, how long songs crossfade by default, and how soon the same artist, album or song may come back.

## What these settings affect

The rotation is the music that [clock wheels](clock-wheels.md) add to the queue on their own whenever nothing else is planned. Everything on this page applies to that rotation, with one exception: the crossfade defaults apply to every song that plays, however it got into the queue.

Items you add by hand on the **Queue** page and items fired by a [schedule](schedule.md) rule are not filtered by the separation rules. Their plays still count as history, so the rotation keeps its distance from them. See [How the station decides what plays](how-the-station-plays.md) for how the three sources of the queue fit together.

## Who can change them

Every logged-in user can open the page. Saving needs the **Rules** permission (`rules.manage`, in the *Programming* group of a user's permissions). Without it the page shows a "Read only" note and every field and **Save changes** button is disabled. See [Users, permissions and the audit log](users-and-permissions.md).

The page has three sections, and each one has its own **Save changes** button. Saving one section does not save the others. Under each section, **Last updated** shows when it was last saved.

![The Queue Rules page with the Queue Planning, Crossfade Defaults and Separation Rules sections.](images/queue-rules.png)

## Queue Planning

| Field | Default | Limits | What it does |
| --- | --- | --- | --- |
| **Plan the queue ahead by (minutes)** | 240 (4 hours) | 1 to 1440 (24 hours) | How much music the rotation keeps planned ahead of what is playing now. |

About every 15 seconds the station adds up the length of everything already waiting in the queue: scheduled items, manual items and rotation items. If that is less than this value, the rotation picks more songs, jingles, ads and podcast episodes from the active clock wheel until the queue covers it. The **Queue** page shows how far ahead the queue is planned.

Choosing a value:

- **Shorter** (for example 60 minutes): new songs, changed categories and edited clock wheels reach the air sooner, because fewer items have already been picked. Upcoming lists are shorter.
- **Longer** (for example 480 minutes): presenters and listeners see further ahead. But each pick is fixed once it is made. A song you add to the library today won't be considered until the already planned rotation has played.

> **Note:** The api refuses any value over 1440 minutes (24 hours). On top of that, the rotation never keeps more than 1000 of its own items waiting in the queue. With normal songs and jingles a 24-hour horizon stays well under that limit.

> **Tip:** Lowering the value does not remove anything already planned. To make the rotation start over with your new settings, use **Clear rotation** on the **Queue** page. That needs the queue permission. The rotation plans fresh items within about 15 seconds. See [The queue and the dashboard](queue.md).

## Crossfade Defaults

| Field | Default | Limits | What it does |
| --- | --- | --- | --- |
| **Default mix-in (seconds)** | 5 | 0 or more, in steps of 0.5 | How long a song fades in over the end of the previous one. |
| **Default mix-out (seconds)** | 5 | 0 or more, in steps of 0.5 | How long a song fades out at its end while the next one starts. |

These values only apply to a song that has no mix-in or mix-out of its own. You set those in the **Crossfade mix points** section of the song's editor (see [Songs library](songs-library.md)). A fade is always cut short so it never runs past the song's own length. Set a value to 0 if you want no fade on that side.

The defaults apply to every song on air, not only to rotation songs.

## Separation Rules

Separation rules set the minimum time before the rotation may repeat the same artist, the same album or the exact same track.

| Field | Default | Limits | What it does |
| --- | --- | --- | --- |
| **Artist separation (minutes)** | 60 | 0 or more | No song by the same artist within this many minutes. |
| **Album separation (minutes)** | 90 | 0 or more | No song from the same album within this many minutes. |
| **Song separation (minutes)** | 120 | 0 or more | The same track won't come back within this many minutes. |

Set a value to 0 to turn that rule off.

How the rules are checked:

- A rule compares songs by the exact **Artist** and **Album** text stored in the library. "The Beatles" and "Beatles" count as different artists. A song with no artist or album is never blocked by that rule.
- The check looks at both songs that really played (from any source) and songs the rotation has already planned earlier in the queue. That way, the planner does not put the same artist twice into the next hour.
- **Song separation** also applies to jingle and ad steps: the same jingle or ad is not repeated within that time. Artist and album separation apply to songs only. Podcast steps ignore the separation rules.
- Times are measured from when an item is *expected* to play. The rotation plans ahead, so this is an estimate.

### When the rules can't all be met

The rotation never leaves a step empty just because of separation. If no item in a step's pool passes all three rules, it first ignores the artist and album rules and keeps only the song rule. If nothing passes even that, it ignores separation for that pick. A small category with long separation times therefore leads to repeats, not silence.

> **Tip:** If one artist comes back too often, the step's pool is usually too small for the separation times you chose. Add more songs to the category or shorten the separation. Check also the selection strategy of the step in the [clock wheel](clock-wheels.md#step-reference).

Changing the rules affects new picks only. Items already planned stay in the queue until they play or until you use **Clear rotation** on the **Queue** page.

## Related pages

- [Clock wheels](clock-wheels.md) decide *what kind* of item comes next. This page decides how far ahead and with what spacing.
- [Schedule](schedule.md), for items that must play at a fixed time.
- [The queue and the dashboard](queue.md)
- [Troubleshooting and FAQ](troubleshooting.md)
