# Live mic and the Monitor

Presenters can talk on air straight from the browser, with the music turned down under their voice; up to four presenters can be on air at once. The **Monitor** in the top bar lets anyone logged in listen to the station from inside the control panel.

## Before you go live

- **Use headphones.** The microphone runs without echo cancellation. Anything your speakers play (the stream, the Monitor) goes straight back on air.
- **The panel must be opened over HTTPS** (or on `localhost`). Browsers only allow the microphone on a secure page.
- **The browser asks for microphone access** the first time. Allow it.
- **Permission:** going on air needs the `live.broadcast` permission (**Go on air**). Without it, the mic buttons and mic settings are hidden on the Dashboard.

Your voice reaches the broadcast about one second after you speak, and listeners hear it after the stream's own delay on top of that. This is normal.

## Going on air

The live mic controls are in the **Status** section of the **Dashboard**, next to the AUTO/MANUAL button (see [The queue and the dashboard](queue.md)).

1. Optional: click **Mic ready**. This opens the microphone without going on air, so **ON AIR** later starts instantly. The button shows "Warming up… ready in N s" (Safari only; other browsers are ready at once) and then "Mic ready ✓". Speak and watch the **Input level** meter.
2. Click **off air**. The button changes to "Opening mic…", then "Connecting…", then **ON AIR** (red).
3. Talk. The music fades down to the music volume while your voice is coming through.
4. To finish, click **ON AIR** again. The button shows "Stopping…" while your last words play out, then "off air".

After you go off air the microphone stays open as **Mic ready**, so your next **ON AIR** is instant. Click **Mic ready ✓** to release the microphone; the browser's microphone indicator stays on until you do, or until you leave or reload the page.

> **Note:** In Safari, a freshly opened microphone is very quiet for its first few seconds. If the mic was not ready yet, **ON AIR** counts down ("Mic in 5…") and goes on air by itself at zero. Click it during the countdown to cancel. Using **Mic ready** first avoids the wait.

You can move between panel pages while on air; the broadcast continues. Closing or reloading the tab ends it (the browser asks you to confirm first). A broadcast is ended automatically after 6 hours.

### What happens to the music

- The music is turned down only while your voice is actually arriving, not the moment you click **ON AIR**. It comes back up about one second after you stop talking, and it stays down through short pauses (up to about 2 seconds).
- The queue keeps running underneath. Songs change on their own as usual.
- If you click **Next** on the Dashboard while on air (or just after going off air), the next song waits until your last words have been broadcast, so it does not start over the end of your sentence.

### The ON AIR banner and the sidebar

While anyone is on air, the Dashboard shows a list "ON AIR by \<name> since \<time>" under the Status buttons, and every page shows an **ON AIR** box in the sidebar (with a presenter count when there are several). A red dot next to a name pulses while that presenter is talking. Your own sessions say "you", and "(another tab)" when they run in a different tab or device.

In the top bar, each logged-in user has a chip: grey when online, amber while their mic is ready (pulsing while it warms up), red while on air.

## Mic settings

Below the level meter is a **Mic settings** block. It is collapsed by default and shows a one-line summary (device, mic volume, music volume, voice processing). Click it to open. Whether it is open is remembered in this browser.

| Setting | What it does |
|---|---|
| **Microphone** | The input device. "System default" uses the computer's default input. Device names appear after the microphone has been used once. Cannot be changed while on air. |
| **Mic volume** | Your voice level, 0 % to 400 % (up to +12 dB). Default 100 %. |
| **Voice processing** | Cuts rumble below 80 Hz and evens out loud and quiet speech. On by default. |
| **Music volume** | How loud the music stays under your voice, 0 % to 100 %. Default 30 %. |
| **Test microphone** | Opens the mic and runs the level meter without going on air. Click **Stop test** to end it. |

**Microphone**, **Mic volume** and **Voice processing** are saved in this browser only, so each presenter sets their own. **Music volume** is one station-wide setting shared by every presenter: changing it changes it for everyone, immediately if someone is on air.

### The level meter

The **Input level** bar shows your microphone's peak level. It runs while the mic is ready, during a test and on air; otherwise it says "Click "Mic ready" or "Test microphone" to check your level."

- Green: fine. Yellow: loud (above −12 dB). Red: very loud (above −3 dB).
- **clip** lights up when the input is too loud and distorts. Lower **Mic volume** until it stays dark while you talk normally.

### Messages you may see

| Message | What to do |
|---|---|
| "The microphone is muted by the browser or the system -- unmute it to be heard." | Unmute the mic in the operating system or the browser. |
| "Audio capture is paused by the browser. Keep this tab visible; trying to resume." | Bring the tab back to the front. |
| "Weak connection: your audio isn't reaching the encoder steadily…" | Your network is unstable; listeners may hear short gaps. Use a wired or better connection. |
| "Your broadcast continues in your other tab or device." | You went on air somewhere else; that session replaced this one. |
| "Your broadcast was taken over by another user." | Someone replaced you because the mic was full. |
| "The broadcast was stopped elsewhere (another user, or your other tab or device)." | Someone with **Manage others** clicked **Stop** on your session, or you stopped it from another tab. |
| "The broadcast reached its maximum length and was ended." | 6 hours have passed. Go on air again. |

While you are on air a small line at the bottom shows the audio format and the encoder's buffer and underrun counts. A growing underrun count means audio is arriving late.

For more problems, see [Troubleshooting and FAQ](troubleshooting.md).

## Several presenters at once

Up to **4** presenters can be on air at the same time, each from their own browser. Their voices are mixed together over the music.

- **One session per user.** If you go on air in a second tab or on another device, it replaces your own earlier session. Nobody else is affected.
- **Mic full.** When 4 other presenters are on air, the button reads **Mic full** and is disabled.
- **Stop.** Each row of the ON AIR list (and of the sidebar box) has a **Stop** button, except your own broadcast in this tab, which you end with the **ON AIR** button. Stopping your own session in another tab or device needs `live.broadcast`; stopping someone else needs the `live.manageOthers` permission (**Manage others**).
- **Replace.** When the mic is full, a user with both `live.manageOthers` and `live.broadcast` sees **Replace** next to each other presenter. It ends that presenter's session and puts you on air in their place.

> **Warning:** Presenters hear each other only through the public stream, which is delayed by a second or more on top of the mic delay. This works for taking turns, not for a real conversation. For back-and-forth talk, use a phone or video call on headphones and let one presenter go on air.

> **Warning:** Everyone on air must wear headphones. A presenter who plays the stream on speakers puts every voice back on air about a second later. The panel shows a reminder while several presenters are on air.

> **Tip:** Several people in one room should share one microphone path (a hardware or USB mixer into one browser), not open one browser mic each. Two open mics in one room sound hollow and echoey.

## The Monitor

The **Monitor** is the pill at the left of the top bar, on every page. It lets you listen to the station without opening the public player. Every logged-in user can use it.

Click the pill to open its panel. The pill shows the current mode, for example "Monitor off", "Stream · ~8 s behind" or "Realtime · approx.", with a coloured dot: green while playing, amber while starting or reconnecting, red on an error.

### Modes

| Mode | What you hear |
|---|---|
| **Off** | Nothing. |
| **Stream** | The real broadcast, exactly as listeners hear it, a few seconds behind. With an HLS output the pill shows how many seconds behind; with only Icecast running it says "Stream · delayed". |
| **Realtime** | An approximation with no delay: the browser replays the current songs, crossfades, jingles and the music ducking itself. Other presenters' voices are not included, and neither is your own. |

Use **Stream** to check what really goes out. Use **Realtime** to follow the programme without the stream delay, for example to time a talk-over; it is not a measurement of the broadcast and may be a fraction of a second off.

The mode always starts **Off** after the page is reloaded, because the browser only allows sound to start after a click. **Volume** and **Output** (the playback device, in browsers that support choosing one) are remembered in this browser.

### Status messages

| Message | Meaning |
|---|---|
| "Waiting for the encoder…" | The Monitor is waiting for the station to report what is playing. |
| "No output is running: the station is not broadcasting." | Stream mode: neither HLS nor Icecast is on. Sound starts by itself once an output is switched on (see [Stream settings: HLS and Icecast](stream-settings.md)). |
| "Stream error -- reconnecting…" | The stream dropped; the Monitor retries on its own. |
| "Encoder silent" | Realtime mode: no news from the encoder for 15 seconds. |
| "Relay not available in Realtime -- use Stream to hear it." | An external stream is on air and the browser cannot play it directly. Switch to **Stream**. |

When you play a preview in a library page, the Monitor is muted while the preview plays ("(muted)" on the pill).

### Headphones and "Hear my mic"

The Monitor's panel has an **I'm on headphones** button. Confirm it once per page session (a reload asks again). It is needed when:

- you are on air and want to turn any monitor mode on;
- anyone is on air and you want to turn **Stream** on;
- you want to use **Hear my mic (headphones only)**.

If you go on air while the Monitor is playing and you have not confirmed headphones, the Monitor switches itself **Off** and tells you why.

**Hear my mic (headphones only)** plays your own microphone into your headphones with almost no delay, in any mode including Off. It does not put you on air. A **Mic level** slider sets how loud you hear yourself. In **Stream** mode you also hear your voice a few seconds later from the broadcast, which the panel points out.

## Related pages

- [The queue and the dashboard](queue.md)
- [Users, permissions and the audit log](users-and-permissions.md)
- [Stream settings: HLS and Icecast](stream-settings.md)
- [Troubleshooting and FAQ](troubleshooting.md)
- [Glossary](glossary.md)
