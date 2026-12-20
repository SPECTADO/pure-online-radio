# Getting started

How to sign in to the control panel for the first time, find your way around it, and get a new station on air in one day.

## Signing in for the first time

The control panel lives at `/manage/` on your station's address, for example `https://radio.example.com/manage/`.

The first admin account is created automatically on the first start of the stack. Its username and password come from the installation:

- **Installed with the install script:** the script asked for an **Admin username** (default `admin`) and an **Admin password**. If you left the password empty, it generated one. It printed both at the end (`Admin login: ...`) and saved them as `SEED_ADMIN_USERNAME` and `SEED_ADMIN_PASSWORD` in the install directory: in the `.env` file (a hidden file), or, if you chose to keep the settings inside `docker-compose.yml`, in the `# setting:` lines at the top of that file.
- **Installed from the compose file by hand (for example in Portainer):** they are the `SEED_ADMIN_USERNAME` (default `admin`) and `SEED_ADMIN_PASSWORD` values you set.

To sign in:

1. Open `/manage/` in your browser.
2. Enter the **Username** and **Password** on the **Spectado Control Panel** screen.
3. Click **Sign in**.

If your account has two-step login (an authenticator app or a passkey), a second screen asks for the code or passkey after the password. If your station requires it and you have not set it up yet, the panel walks you through it. See [Account security](account-security.md).

![The Spectado Control Panel sign-in screen with Username, Password, Sign in, Sign in with a passkey and a Help link.](images/login.png)

The **Help** link under the sign-in form opens this help in a new tab, without signing in.

If you opened a deep link (a bookmark to a specific page) while signed out, you land on that page after signing in. Otherwise you land on the **Dashboard**.

> **Warning:** Change the admin password right after the first sign-in (see [Your account menu](#your-account-menu)). Changing `SEED_ADMIN_PASSWORD` in `.env` later has no effect on an existing admin: the account keeps the password it has.

> **Note:** If you are locked out of the admin account, the server operator can set `SEED_ADMIN_RESET_PASSWORD=true` in `.env` for one start. That sets the admin's password back to `SEED_ADMIN_PASSWORD`, re-activates the account, restores the Admin role and logs it out everywhere. Set it back to `false` afterwards, otherwise every start resets the password again. See [Troubleshooting](troubleshooting.md).

## The panel layout

The panel has a sidebar on the left, a top bar, and the page itself.

![The panel with the sidebar on the left, the top bar and the Dashboard of the station Radio Aurora.](images/dashboard.png)

### The sidebar

The station name is at the top of the sidebar. Below it:

| Entry | What it is for |
| --- | --- |
| **Dashboard** | What is playing now, the next hour, on-air controls, the scratch pad and Quick Add. |
| **Queue** | The full resolved queue. See [The queue and the dashboard](queue.md). |
| **Library** | **Songs Library**, **Jingles Library**, **Ads Library**, **Voice Track**, **Podcasts**, **Categories**. |
| **Schedule** | **Schedule**, **External Streams**, **Clock Wheels**. |
| **Settings** | **Station Settings**, **Web Player**, **Stream Settings**, **Queue Rules**, **Scratch Pad**, **Users**, **Audit Log**. |
| **Listeners** | Listener charts for 24 hours and 30 days, and what played in the last 6 hours. |
| **Reports** | Listener and play reports. |
| **System Status** | Health of every part of the system. |

**Library**, **Schedule** and **Settings** are groups: click the name to open or close them. At the bottom of the sidebar are the version number and a **GitHub** link.

Some entries are hidden from users who lack the permission for them: **Stream Settings**, **Users**, **Audit Log**, **Listeners**, **Reports** and **System Status**. A group with no visible entry disappears. Pages every user may read stay visible, but buttons a user may not use are disabled with a tooltip that names the missing permission. See [Users, permissions and the audit log](users-and-permissions.md).

While anyone is on the live mic, a red **ON AIR** box appears at the top of the sidebar on every page, with one row per presenter and a stop button. See [Live mic and the Monitor](live-mic-and-monitor.md).

### The top bar

From left to right:

- **Monitor** (a pill, for example **Monitor off** or **Stream · ~6 s behind**). Click it to listen to the station from the panel: **Off**, **Stream** (the real broadcast, a few seconds behind) or **Realtime** (an approximation with no delay). The mode always starts **Off** after a page reload. See [Live mic and the Monitor](live-mic-and-monitor.md).
- **Listener count** (a headphone icon and a number). The current number of listeners, HLS plus Icecast; hover it to see the split, click it to open the **Listeners** page (with the **System status** permission). It appears once the first reading arrives. It includes the panel's own Stream monitor. See [Reports, listeners and system status](reports-and-status.md).
- **Who is online** (for example **2 online** and round initials chips). Everyone signed in to the panel. A chip is grey when online, amber when that user has the mic ready, red when on air (pulsing while talking). A small green dot marks users who can control the broadcast. Click it for the full list.
- **Encoder status badge**. Whether the station is actually broadcasting:

| Badge | Meaning |
| --- | --- |
| **Live** | The encoder is running and at least one output (HLS or Icecast) is running. |
| **No output** | The encoder runs, the programme keeps playing, but no output is enabled: listeners hear nothing. |
| **Degraded** | The encoder runs, but reports that one of the running outputs (HLS or Icecast) is unhealthy. |
| **Off Air** | The panel is connected, but no recent signal from the encoder: it is down or restarting. |
| **Checking…** | Connected, waiting for the first signal from the encoder. |
| **Connecting…** / **Offline** / **Connection error** | The panel's own live connection to the server is not up. Live updates on the page stop until it reconnects. |

- **Help**. Opens the help page for the screen you are on, in a new browser tab, so the work on the current page stays open.
- **Your account menu** (your name, a dot, and your role). See below.

When no output is running, a yellow banner on every page also says **The station is not broadcasting.** Users who may change stream settings get an **Open Stream Settings** link in it. See [Stream settings: HLS and Icecast](stream-settings.md).

### Dialogs

Editing and uploading happen in dialogs over the page. The title bar with the **✕** stays at the top while you scroll a long dialog. **✕**, **Cancel** and the Escape key close it; if you changed something and did not save, the dialog first asks **Close and discard them?**: click **Keep editing** to go back to your changes (Escape does the same) or **Discard changes** to close.

### Your account menu

Click your name in the top right corner. The menu shows **Signed in as** your username and three actions:

- **Change password**. Opens the **Change password** dialog: enter your **Current password**, a **New password** and **Repeat new password**, then click **Change password**. The new password needs at least 8 characters and at most 72 bytes (72 plain letters or digits, fewer with accented letters). Your other sessions (other browsers and devices) are logged out; this one stays signed in.
- **Log out everywhere**. Ends every session of your account, including this one, on every device. Use it if you signed in on a shared or lost computer.
- **Log out**. Ends this session only.

Any signed-in user may change their own password and log out; no permission is needed.

## The Dashboard

The **Dashboard** is the home page. It shows the station clock, and:

- **Now Playing**: the current item with its cover, artist and album, a progress bar and the remaining time. **Next** skips to the next item.
- **Up Next**: what plays in the next hour, with expected start times. Items are tagged **Scheduled**, **Rotation** or **External stream**. Manually added and rotation items can be dragged to reorder them. A **… more** link opens the **Queue** when there is more.
- **Status**: a large **AUTO** / **MANUAL** / **OFF** button and the live mic buttons. **AUTO** plays the queue continuously; **MANUAL** stops after each item until someone clicks **Next**; **OFF** means there is nothing to play. Click the button to switch between AUTO and MANUAL.
- **Scratch Pad**: ten buttons that fire jingles on top of the music. Assign them under **Settings → Scratch Pad**.
- **Quick Add**: search songs, jingles, voice tracks and podcasts and add them to the queue (**Add to queue**, or **Play next** to put an item first in the manual queue).

Skipping and switching the mode need the playout control permission (`playout.control`). Reordering and Quick Add need the queue permission (`queue.manage`); without it, Quick Add is hidden and the list cannot be dragged. Firing a scratch-pad jingle needs `scratchpad.play` or `queue.manage`. Details: [The queue and the dashboard](queue.md).

## First-day checklist

A fresh installation already has an **ALL** category, a global artist/album/song separation rule, and a **Default** clock wheel (the fallback wheel that fills any time no other wheel covers; it can be edited but not deleted). Work through these steps as the admin to get a real programme on air. To understand how the pieces fit together first, read [How the station decides what plays](how-the-station-plays.md).

1. **Set up the station.** In **Settings → Station Settings**, set the **Station name**, **Short description** and **Logo (square image)**, the **Clock time format** and the **Station time zone** (an IANA name such as `Europe/Prague`; **Use browser time zone** fills in yours). Reports use the time zone for month boundaries. Click **Save changes**. See [Station settings, web player and scratch pad](station-and-web-player.md).
2. **Choose the stream outputs.** In **Settings → Stream Settings**, enable HLS, Icecast or both, pick codecs and bitrates, click **Save changes**, then **Apply and Restart** to put the change on air. Saving alone changes nothing on air. See [Stream settings: HLS and Icecast](stream-settings.md).
3. **Create categories.** In **Library → Categories**, add the categories your music falls into (for example genres or eras). Rotation picks songs by category. See [Categories](categories.md).
4. **Upload songs.** In **Library → Songs Library**, click **Upload song**, then assign each song to categories. See [Songs library](songs-library.md).
5. **Add jingles, ads and voice tracks** if you use them, in **Library → Jingles Library**, **Ads Library** and **Voice Track**. See [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md).
6. **Set the queue rules.** In **Settings → Queue Rules**, check the planning horizon, the default crossfade and the artist, album and song separation times. See [Queue rules (rotation)](queue-rules.md).
7. **Build a clock wheel.** In **Schedule → Clock Wheels**, edit the **Default** wheel or click **New Clock Wheel**, and add steps that pick songs (and jingles) by category. See [Clock wheels](clock-wheels.md).
8. **Schedule fixed items.** In **Schedule → Schedule**, click **New rule** for anything that must play at a set time, such as a station ID at the top of the hour or an ad break. See [Schedule](schedule.md).
9. **Set up the web player.** In **Settings → Web Player**, adjust the public player and copy its embed code for your website. See [Station settings, web player and scratch pad](station-and-web-player.md).
10. **Create users.** In **Settings → Users**, click **+ New user** for each presenter or editor and give them only the permissions they need. Users are never deleted, only deactivated. See [Users, permissions and the audit log](users-and-permissions.md).

When you are done, open the **Monitor** in the top bar, choose **Stream**, and listen: that is exactly what your listeners hear. The encoder status badge should show **Live**.

> **Tip:** The admin role holds every permission. For day-to-day work, consider creating a personal account for yourself with only the permissions you use, and keep the admin account for administration.

## Where to go next

- [How the station decides what plays](how-the-station-plays.md)
- [The queue and the dashboard](queue.md)
- [Live mic and the Monitor](live-mic-and-monitor.md)
- [Troubleshooting and FAQ](troubleshooting.md)
- [Glossary](glossary.md)
