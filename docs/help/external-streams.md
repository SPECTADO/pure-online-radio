# External streams (relays)

An external stream (a relay) puts another audio stream on your station's air: a live remote broadcast, a partner station, or a recorded programme at a URL. You give it a URL and a trigger, and the station switches to it at that time and back to its own programme afterwards.

## What listeners hear

While a relay plays, it replaces the station's music: listeners hear the external stream instead of the queue. The queue waits and nothing in it is used up. When the relay ends, is stopped, or fails, the station goes back to the queue.

- Listeners see the relay's **Name** as the current title (in the web player and in Icecast players), so give it a name you are happy to show.
- Switching to and from a relay is a hard cut, not a crossfade.
- If a second relay starts while one is playing, the new one takes over.

Relays use the same triggers as [schedule rules](schedule.md), except **Every X songs played**. There is no button to start a relay by hand; to start one right away, see [Starting a relay now](#starting-a-relay-now).

## Which URLs can be relayed

- The URL must start with `http://` or `https://`. Other kinds of address (`rtmp://`, `srt://`, `icy://` and so on) are refused.
- An ordinary Icecast or Shoutcast stream URL, an audio file URL, or an HLS playlist URL served over HTTP(S) works.
- A user name and password in the URL are allowed, for a password-protected mount: `https://user:password@stream.example.com/live`.
- By default the address must be on the public internet. A host that resolves to a private, loopback or link-local address (a machine on your own LAN, `localhost`, `192.168.x.x`, `10.x.x.x` and similar) is refused.

The URL is checked when you save the relay and again just before it starts. A refused URL shows `this URL cannot be relayed: ...` with the reason.

> **Note:** To relay a source on your own network, the server administrator sets `RELAY_ALLOW_PRIVATE_NETWORKS=true` for both the api and the encoder services and recreates them. This is a server setting, not something you can change in the panel. See [Troubleshooting and FAQ](troubleshooting.md).

## Creating a relay

You need the **Relays** permission (`relays.manage`) to create, edit or cancel relays. Without it the buttons are shown but disabled. Every logged-in user can see the list. See [Users, permissions and the audit log](users-and-permissions.md).

1. Open **Schedule → External Streams** and click **New stream**. The **New external stream** dialog opens.
2. Enter a **Name** (shown to listeners while it plays).
3. Enter the **Stream URL**.
4. Choose a **Trigger** and fill in its fields:
   - **Specific date & time**: once, at the **Date & time** you pick (in your browser's local time).
   - **Day of week + time**: every selected day (**Days (UTC)**) at the **Time of day (UTC)**.
   - **Repeat interval**: every **Repeat every (minutes)**, optionally limited to selected days and a daily window.
5. Choose the **Insertion** (see [When the relay starts](#when-the-relay-starts)).
6. Choose **When it stops** (see [When the relay stops](#when-the-relay-stops)).
7. Click **Save**.

![The Edit dialog of an external stream with its URL, a Specific date & time trigger and a forced stop after 120 minutes.](images/external-stream-edit.png)

The triggers work exactly as described in [Schedule: Triggers](schedule.md#triggers), including the rule that weekly and interval days and times are in **UTC**, and that a weekly or interval occurrence fires at most 5 minutes late. The station checks relays about every 15 seconds.

A relay due within the next hour shows on the [Queue and the Dashboard](queue.md) as a greyed preview row with an **External stream** tag.

## When the relay starts

| Insertion | What happens |
| --- | --- |
| **At the time (interrupt current item)** | The relay starts at once and cuts off whatever is on air. |
| **As soon as possible (finish current item first)** | The relay waits until the item on air is about to end, then starts. If nothing is on air, or the end of the current item is not known, it starts at once. |

The station checks every 15 seconds, so with **As soon as possible** the relay starts within the last 15 seconds of the item on air and can clip up to that much of its end. The item that was on air when a relay starts is not resumed afterwards; the station continues with the next item in the queue.

With **As soon as possible**, a podcast episode on air is never cut: its length is only an estimate, so the relay waits for the next item and starts near the end of that one instead.

> **Warning:** A **Day of week + time** or **Repeat interval** relay must start within 5 minutes of its time, like a schedule rule. With **As soon as possible**, if the item on air (a long track, or a podcast episode) runs past those 5 minutes, that occurrence is missed and the relay waits for the next one. Use **At the time** for a repeating relay that must not be missed. A one-time relay has no such limit; it just waits.

## When the relay stops

| **When it stops** | Use it for | Extra field |
| --- | --- | --- |
| **When it ends (on-demand finishes, or the live feed drops)** | A recorded programme or file that has a natural end. | none |
| **Forcefully, at a specific time** | A live broadcast that must end at a fixed moment. Only allowed with the **Specific date & time** trigger. | **Stop at** (browser local time) |
| **Forcefully, after a duration** | A live slot of a known length, also for repeating relays. | **Duration (minutes)** |

> **Warning:** A live stream often never "ends". What happens when its connection is lost depends on how it is lost: after a connection error the station keeps reconnecting (listeners may hear silence meanwhile) and the relay stays on air, while a source that closes the stream cleanly ends a **When it ends** relay. For a live source, choose one of the **Forcefully** options so the station is sure to come back to its own programme.

The stop time is checked about every 15 seconds, so a forced stop can come up to 15 seconds late.

## The External Streams list

![The External Streams page with one SCHEDULED relay.](images/external-streams.png)

| Column | Meaning |
| --- | --- |
| **Name** | The relay's name. |
| **URL** | The stream URL. |
| **Trigger** | A one-line summary of the trigger. |
| **Stops** | **When it ends**, **Forced, at a time** or **Forced, after a duration**. |
| **Status** | See below. |

| Status | Meaning |
| --- | --- |
| `SCHEDULED` | Waiting for its first start. |
| `PLAYING` | On air now. |
| `STOPPED` | Has played and ended. A repeating relay starts again at its next occurrence. |
| `FAILED` | A one-time relay that could not start. It stays failed until you edit it and give it a new date and time. (A repeating relay never becomes `FAILED`; it goes back to `STOPPED` and tries again next time.) |
| `CANCELLED` | Cancelled. It never plays again. |

### Editing and cancelling

- **Edit** works for `SCHEDULED`, `STOPPED` and `FAILED` relays. It is disabled while a relay is `PLAYING` and after it is `CANCELLED`. Saving a `FAILED` relay sets it back to `SCHEDULED`, but a one-time relay only starts again if you also change its **Date & time**: changing the date and time is what arms a one-time relay that has already been due (failed or played) again.
- **Cancel** opens the **Cancel external stream** dialog. Confirm with **Cancel stream**, or click **Back** to keep it. Cancelling a relay that is `PLAYING` stops it immediately and the station returns to its queue.
- A cancelled relay stays in the list with status `CANCELLED` (it is kept for the play history). It cannot be edited or started again; create a new one instead.

## Starting a relay now

There is no **Start** button. To put a relay on air straight away:

1. Click **New stream** (or **Edit** an existing one that is not playing).
2. Set **Trigger** to **Specific date & time** and click **Now** in the date picker.
3. Set **Insertion** to **At the time (interrupt current item)**.
4. Choose how it should stop and click **Save**.

It starts within about 15 seconds. To take it off air, click **Cancel**.

## When a relay fails

- **The URL is refused when it is due** (for example its host now resolves to a private address): the relay does not start. A one-time relay becomes `FAILED`; a repeating one skips this occurrence, goes back to `STOPPED` and tries again next time. The server log shows `external stream not started: its URL may not be relayed`.
- **No audio arrives within 10 seconds of the start** (wrong URL, server down, a format that cannot be decoded): the station goes back to its queue rather than staying silent. A one-time relay becomes `FAILED`; a repeating one becomes `STOPPED` and tries again at its next occurrence.
- **The connection drops after it has started playing**: the station keeps trying to reconnect until the relay ends, is stopped or is cancelled.

To retry a `FAILED` relay, click **Edit**, correct the URL if needed, set a new **Date & time** (for example with **Now**) and save. Saving without changing the date and time does not start it.

## Listening to a relay in the panel

The header **Monitor** has two modes. **Stream** plays what your listeners get, including the relay, and is the reliable check. **Realtime** plays the relay straight from its source URL in your browser; that fails, for example, for an `http://` relay when the panel is opened over `https://`, and the Monitor then says "Relay not available in Realtime -- use Stream to hear it." See [Live mic and the Monitor](live-mic-and-monitor.md).

## Related pages

- [Schedule](schedule.md)
- [The queue and the dashboard](queue.md)
- [Reports, listeners and system status](reports-and-status.md) (relays can be included in the airplay report)
- [Troubleshooting and FAQ](troubleshooting.md)
