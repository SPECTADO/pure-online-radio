# Stream settings: HLS and Icecast

How the station's programme reaches listeners: the two outputs (HLS and Icecast), their codecs and bitrates, how a change goes on air with **Apply and Restart**, and what listeners hear while no output runs.

## What the two outputs are

The station sends the same programme through up to two **independent outputs**. Each has its own **Enabled** switch, its own codec and its own low and high bitrate. You can run both, one, or none.

| Output | Listener address | Good for |
| --- | --- | --- |
| **HLS** | `https://<your address>/master.m3u8` (low and high in one address; the player picks by itself) | The web player and mobile players, time-shift (going back a little), optional Low Latency HLS |
| **Icecast** | `https://<your address>/stream/low` and `https://<your address>/stream/high` | Internet radios, car radios, VLC and other apps that expect a classic MP3/AAC radio stream |

- With both outputs on, the station's own [web player](station-and-web-player.md#the-web-player) and the panel's Monitor use HLS. With only one on, they use that one. They follow a change by themselves.
- The **low** quality is mono at 44.1 kHz, the **high** quality stereo at 48 kHz.
- Two outputs on means two encodes: expect roughly twice the encoder CPU of one.
- The listener count in the panel and in reports is the **sum** of both outputs. Someone listening on both is counted twice. See [Reports, listeners and system status](reports-and-status.md).

## Who can use this page

**Settings → Stream Settings** needs the **Stream** permission (`settings.stream`), described in the panel as "Encoder settings; affects the whole broadcast". Without it the item is not in the sidebar. It is an administration permission: the "Station manager" template does not include it. See [Users, permissions and the audit log](users-and-permissions.md).

## The page at a glance

From top to bottom, **Stream Settings** shows:

1. A banner when the saved settings are not on air yet (see [Putting a change on air](#putting-a-change-on-air-apply-and-restart)).
2. **Listener URLs**: the addresses of the saved outputs, each with a **Copy** button.
3. The **HLS** card and the **Icecast** card, side by side on a wide screen.
4. **Save changes**, with the time of the last update.

![The Stream Settings page with the listener URLs, the enabled HLS card and the disabled Icecast card.](images/stream-settings.png)

### Listener URLs

These are the addresses to give to apps, players and radio directories. They are built from the station's public address and show only the outputs that are **saved** as enabled. They work once the settings are applied. With no output enabled the card says "No output is enabled."

You do not need these for the web player: it finds the right stream by itself.

> **Note:** The address of an output that is off answers "not found". Links saved in third-party apps stop working while that output is off.

## Field reference

### Fields of both outputs

| Field | What it does | Allowed values |
| --- | --- | --- |
| **Enabled** switch | Switches the output on or off. An output that is off keeps its settings (shown dimmed) and uses them when you switch it on again. | On / off |
| **Codec** | The audio format of both qualities of this output. | **AAC** or **MP3** |
| **Low bitrate (kbps)** | The bitrate of the low quality (mono, 44.1 kHz). | 32 to 320 |
| **High bitrate (kbps)** | The bitrate of the high quality (stereo, 48 kHz). | 32 to 320, at least the low bitrate |

### HLS only

| Field | What it does | Allowed values |
| --- | --- | --- |
| **Segment length (seconds)** | How long each piece of the stream is. Shorter means faster start and seek, more requests. | 1 to 30 |
| **Segment count** | How many segments the playlist keeps. Together with the length it sets how far back a listener can rewind. | 3 to 30 |
| **Low Latency HLS** (**On** / **Off**) | Cuts the delay behind the live mix from about 16 to 32 seconds down to roughly 1 to 2 seconds. Requires the **AAC** codec. | On / Off |

Under the segment fields the page shows the resulting time-shift window, for example "~32s time-shift/DVR window at these values" for a segment length of 4 and a count of 8.

> **Note:** **Low Latency HLS** cannot be switched **On** while the HLS codec is **MP3** ("Switch the codec to AAC above to enable this."). An enabled HLS output with MP3 and Low Latency on cannot be saved.

### Defaults of a fresh install

| Output | Enabled | Codec | Low / high bitrate | Other |
| --- | --- | --- | --- | --- |
| HLS | on | AAC | 64 / 256 kbps | segment length 4 s, segment count 8, Low Latency HLS off |
| Icecast | off | MP3 | 64 / 128 kbps | |

> **Tip:** MP3 is the most compatible choice for Icecast: every browser and player plays it.

## Changing a setting

1. Open **Settings → Stream Settings**.
2. Change the fields of the output you want, or flip its **Enabled** switch.
3. Click **Save changes**.

Problems are listed in red inside the card before you save (for example a high bitrate lower than the low one); **Save changes** stays disabled until they are fixed.

> **Warning:** **Save changes** only saves. Nothing that is on air changes until you use **Apply and Restart** (or until the encoder restarts). After saving, the page tells you "Stream settings saved -- use Apply and Restart to put them on air".

### Switching both outputs off

If you save with both outputs off, the panel asks first (**Stop broadcasting?**). Confirm with **Save anyway**. Once that is applied the station stops broadcasting; see [When the station is not broadcasting](#when-the-station-is-not-broadcasting).

## Putting a change on air: Apply and Restart

While the saved settings differ from what the encoder runs, the page shows an amber banner, **The saved settings are not applied.**, naming which output and which fields differ, what the encoder runs now, and what **Apply and Restart** will do.

1. Make sure your changes are saved. **Apply and Restart** uses the **saved** settings, not unsaved edits on the page.
2. Click **Apply and Restart** in the banner.
3. Read the confirmation, **Apply stream settings now?**. It names each output that will start, stop or restart, and the ones that are not touched (for example "HLS will restart. Icecast is not touched: it keeps playing.").
4. Click **Apply and Restart** to confirm.

What it interrupts:

- Only the outputs named as starting, stopping or restarting change. The music, queue, live mic and relays keep running, and a playing track is not restarted or skipped.
- Listeners of a **restarted** output drop for a few seconds; their players reconnect by themselves. Listeners of an output that is not touched hear nothing unusual.
- Switching an output **on or off** changes which listener URLs work. Apps and links that use a stopped output stop working. The web player follows by itself.

### When Apply does not succeed

| What you see | What it means |
| --- | --- |
| "The encoder is not running. The saved settings apply when it starts." | The encoder is offline. Nothing to apply now; the saved settings go on air when it starts. |
| A red toast "Couldn't apply the stream settings: ..." | The encoder refused an output, an output did not come up in time, or the encoder did not answer. The message says why and what runs now. |
| **The encoder reports:** followed by a reason, on this page | An output is not running as saved, or is unhealthy, for the reason given (for example Icecast missing its source password). The same reason shows in [System Status](reports-and-status.md). |

An output that was saved on but keeps failing is retried by the encoder on its own; the banner clears once it works. More in [Troubleshooting](troubleshooting.md).

## When Icecast is unavailable

The Icecast output needs two passwords set by whoever installed the station: `ICECAST_SOURCE_PASSWORD` and `ICECAST_ADMIN_PASSWORD` in the server's `.env` file (the install script generates both).

- **Admin password missing:** the Icecast **Enabled** switch is greyed out (you can still switch an Icecast output that is already on off) and the card says "Icecast is not configured: set `ICECAST_SOURCE_PASSWORD` and `ICECAST_ADMIN_PASSWORD` in `.env` and recreate the stack to use it." The server administrator has to add them and recreate the containers.
- **Only the source password missing:** the switch works and the setting saves, but the encoder refuses to start Icecast. Apply fails, and the page shows **The encoder reports:** "Icecast output enabled but ICECAST_SOURCE_PASSWORD is not set for the encoder; the Icecast output is not running". Icecast stays off and HLS is not affected.

## When the station is not broadcasting

With no output running, the programme keeps going (the queue advances, the schedule fires, plays are recorded) but nothing reaches listeners.

- Every page of the panel shows a banner: **The station is not broadcasting.** No output (HLS or Icecast) is running, so listeners hear nothing. Users with the Stream permission get an **Open Stream Settings** link in it.
- The web player says "The station is not broadcasting right now." and keeps retrying quietly.
- System Status shows a warning.

The banner follows what the encoder actually runs, not the saved settings: it also appears when an output is saved on but failed to start. To bring sound back, switch an output on, **Save changes**, then **Apply and Restart**. Nothing else needs restarting.

## Related pages

- [Station settings, web player and scratch pad](station-and-web-player.md): the player listeners use and how to embed it.
- [Live mic and the Monitor](live-mic-and-monitor.md): listening to what goes out.
- [Reports, listeners and system status](reports-and-status.md): listener counts per output and the encoder's state.
- [Troubleshooting and FAQ](troubleshooting.md)
