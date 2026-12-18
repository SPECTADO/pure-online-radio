# Glossary

Short definitions of the words used in the control panel and in this help, with a link to the page that explains each one in full.

## Programme and playout

### Queue

The ordered list of what plays next. It holds three kinds of rows, played in this order: due **Scheduled** items, the **Manual queue** (items added by hand), and **Rotation** rows filled in from clock wheels. When it is empty the station plays silence. See [The queue and the dashboard](queue.md).

### Manual queue

Songs, jingles, ads, voice tracks or podcast episodes added by hand with **Add to queue** or **Play next**. They play before rotation. See [The queue and the dashboard](queue.md).

### Rotation

Queue rows the station fills in by itself from the active clock wheel, planned a few hours ahead (the planning horizon in **Settings → Queue Rules**). Tagged **Rotation** in the queue. See [How the station decides what plays](how-the-station-plays.md).

### AUTO / MANUAL / OFF

The playout status shown on the big button on the **Dashboard**. **AUTO**: the station moves to the next item by itself. **MANUAL**: it waits for **Next** after each item. Clicking the button switches between the two. **OFF** is not a mode you choose: it means the station is in AUTO but has nothing to play. See [The queue and the dashboard](queue.md).

### Clock wheel

A repeating recipe for rotation: an ordered list of steps such as "a song from this category, then a jingle". The station cycles through the steps of the wheel that is active at the moment. The **Default** wheel is always there, cannot be deleted and plays whenever no other wheel's slot matches. See [Clock wheels](clock-wheels.md).

### Step

One line of a clock wheel: what to pick (**Song**, **Jingle**, **Ad** or **Podcast**), from which category (or **All categories**) and optionally with which tag, and how (**Random**, **Least recently played** or **Weighted (favor stale tracks)**; for a podcast, which episode). See [Clock wheels](clock-wheels.md).

### Slot

A day-of-week and time range during which a clock wheel is active, for example Monday to Friday 22:00–06:00. Slot times are UTC. Slots of active wheels may not overlap. See [Clock wheels](clock-wheels.md#day-and-time-windows).

### Schedule rule

A rule that puts a fixed block of items (songs, jingles, ads, voice tracks, podcast episodes) on air at a given moment: a **Specific date & time**, a **Day of week + time**, a **Repeat interval**, or **Every X songs played**. It either waits for the current item to finish (**As soon as possible**) or interrupts it (**At the time**). Scheduled items play before everything else in the queue. Weekly and interval times are UTC. See [Schedule](schedule.md).

### Queue rules

Station-wide settings for rotation on **Settings → Queue Rules**: how far ahead the queue is planned (**Queue Planning**), the default mix-in and mix-out (**Crossfade Defaults**), and the **Separation Rules** (how long before the same artist, album or song may play again). See [Queue rules (rotation)](queue-rules.md).

### Separation rules

Minimum gaps between plays of the same artist, album or song. Rotation respects them and relaxes them only when nothing else fits, so a slot is never left empty. See [Queue rules (rotation)](queue-rules.md).

## Library

### Category

A label you give library items (for example "Hits" or "Station IDs"). Clock-wheel steps pick by category. See [Categories](categories.md).

### Song

A music track in **Library → Songs Library**, with its title, artist, album, cover art and rights details (used in the airplay report). See [Songs library](songs-library.md).

### Jingle

A short station sound (ident, sweeper, bed). A jingle can be queued like a song, picked by a clock-wheel step, or fired over the music from the **Dashboard**'s scratch pad. See [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md).

### Ad

A commercial spot, kept separately from jingles so it can be scheduled and reported on its own. See [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md).

### Voice track

A short spoken link, recorded in the browser or uploaded as a file on **Library → Voice Track**, trimmed there, and then queued or scheduled to air. See [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md).

### Podcast

An RSS feed the station subscribes to. Its episodes can be queued by hand, by a clock-wheel step or by a schedule rule. Episodes are never stored on the station's server: they are streamed from the publisher while they play. See [Podcasts](podcasts.md).

### Scratch pad

A grid of jingle buttons on the **Dashboard** for firing jingles live. Which jingle sits on which button is set on **Settings → Scratch Pad**. See [Station settings, web player and scratch pad](station-and-web-player.md).

## Live and relays

### External stream (relay)

Another internet radio stream (an `http://` or `https://` address) that the station takes over and rebroadcasts for a time, for example a news feed or a remote show. It is scheduled like a schedule rule and stops when the source ends, at a set time or after a set duration (**When it stops**). See [External streams (relays)](external-streams.md).

### Live mic

Going on air with your microphone straight from the browser (**ON AIR** on the **Dashboard**). The music is turned down while you talk. Up to 4 presenters can be on air at once. Needs HTTPS. See [Live mic and the Monitor](live-mic-and-monitor.md).

### Monitor

The listening control in the top bar, for hearing the station inside the panel. **Stream** plays exactly what listeners get (a few seconds behind); **Realtime** replays an approximation of the current mix in the browser with no delay (without other presenters' voices); **Off** plays nothing. See [Live mic and the Monitor](live-mic-and-monitor.md).

### Presence

The indicator in the top bar of who else is logged in to the panel right now. See [Users, permissions and the audit log](users-and-permissions.md).

## Broadcasting

### Output

One way the station is delivered to listeners. There are two, **HLS** and **Icecast**, each switched on and off separately, each with its own codec and two qualities (low and high bitrate). Either, both or none may run; with none the station is "not broadcasting". What is on air is shown in **System Status → Outputs**. See [Stream settings: HLS and Icecast](stream-settings.md).

### HLS

HTTP Live Streaming: the stream is cut into short segments that players download one after another. Used by the station's web player by default; the address is `/master.m3u8`. Good for browsers and phones, a few seconds of delay. See [Stream settings: HLS and Icecast](stream-settings.md).

### Icecast

The classic internet-radio stream: one continuous connection per listener, at `/stream/low` and `/stream/high`. Plays in almost any player or app. Available only when the server has its Icecast passwords. See [Stream settings: HLS and Icecast](stream-settings.md).

### Apply and Restart

The button on **Settings → Stream Settings** that puts saved stream settings on air. **Save changes** only saves; **Apply and Restart** then starts, stops or restarts only the outputs whose settings differ. Listeners of a restarted output drop for a few seconds. See [Stream settings: HLS and Icecast](stream-settings.md).

### Listener

One player receiving the stream, counted by the headphone chip in the top bar. For HLS it is a distinct player that fetched the stream in the last 60 seconds; for Icecast an open connection. The chip shows the sum of both. Every player counts, including the panel's own Monitor in **Stream** mode. See [Reports, listeners and system status](reports-and-status.md).

### Airplay report

The monthly list of everything that aired, with rights details and listener figures, for collecting societies, on the **Reports** page. Downloadable as CSV. See [Reports, listeners and system status](reports-and-status.md).

### System Status

The page showing the health of every part of the station, which outputs are on air, listener history, queue and storage figures. See [Reports, listeners and system status](reports-and-status.md).

## Users

### Role

Each user is either an **Admin** or a **Manager**. An admin can do everything, including anything added in later versions. A manager can do exactly what their permissions allow. See [Users, permissions and the audit log](users-and-permissions.md).

### Permission key

One thing a manager may do, such as "Music: Upload" (`library.music.upload`) or "Stream" (`settings.stream`). Reading is open to every logged-in user; changing things needs the matching key. Without it the panel hides the page or disables the button and its tooltip names the key. **Templates** (Admin, Station manager, Program director, Presenter, Music editor, Read-only) pre-fill a set of keys when you create or edit a user. See [Users, permissions and the audit log](users-and-permissions.md).

### Audit log

The record on **Settings → Audit Log** of who logged in and who changed what, kept for 90 days. See [Users, permissions and the audit log](users-and-permissions.md).

### Two-step login

A second proof after the password: a code from an authenticator app (OTP) or a passkey. Optional per user, unless an admin requires it for everyone. See [Account security](account-security.md).

### Passkey

A login key stored on your phone, computer or security key and unlocked with your fingerprint, face or device PIN. It can replace the password or be the second step. See [Account security](account-security.md).

### Recovery code

One of 10 single-use codes that let you in when your phone or passkey is lost. See [Account security](account-security.md).
