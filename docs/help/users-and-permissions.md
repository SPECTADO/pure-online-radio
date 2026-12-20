# Users, permissions and the audit log

Give every person who works on the station their own login, with exactly the permissions their job needs, and see who changed what in the audit log.

## How access works

Every user has a **role** and, for managers, a set of **permissions**.

| Role | What it can do |
|---|---|
| **Admin** | Everything, including permissions added in later versions. An admin never needs individual permissions ticked. |
| **Manager** | Exactly the permissions ticked on the user, nothing else. |

Reading is open to every logged-in user: the libraries (including listening to and downloading audio), the queue, the schedule, clock wheels, external streams and most settings pages. Permissions control what a user may **change**. A few pages are not readable at all without their permission; they disappear from the sidebar and show **No permission** if opened by address:

| Page | Permission needed |
|---|---|
| **Settings → Stream Settings** | Stream settings (`settings.stream`) |
| **Settings → Users** | Users (`users.manage`) |
| **Settings → Audit Log** | Audit log (`audit.view`) |
| **Reports** | Reports (`reports.view`) |
| **System Status** | System status (`system.view`) |

On other pages the panel follows the permissions like this:

- A section the user can do nothing with is hidden (for example the voice-track recorder without the voice-track upload permission).
- A button the user may not use is greyed out. Hover over it to see which permission it needs, for example *You don't have permission to do this (needs "Music: Upload")*.
- A settings page the user may read but not change shows a **Read only** note and a disabled form.

> **Note:** A permission change takes effect on the user's next action, without logging them out. Their panel updates when they switch back to its tab (or within 10 minutes). If they click something they just lost, they get *You don't have permission to do that.*

## Permissions reference

The user dialog shows the permissions in these groups. The key in code font is what you see in the audit log and in server messages.

### Library

| Group | Permission | Allows |
|---|---|---|
| Music | **Upload** (`library.music.upload`) | Add songs and replace a song's audio file. |
| Music | **Edit** (`library.music.edit`) | Metadata, categories, mix points, activate and deactivate songs. |
| Music | **Delete** (`library.music.delete`) | Delete songs. |
| Jingles | **Upload**, **Edit**, **Delete** (`library.jingles.upload`, `.edit`, `.delete`) | The same for jingles. |
| Ads | **Upload**, **Edit**, **Delete** (`library.ads.upload`, `.edit`, `.delete`) | The same for ads. |
| Voice tracks | **Upload / record**, **Edit**, **Delete** (`library.voicetracks.upload`, `.edit`, `.delete`) | The same for voice tracks; upload includes recording in the browser. |
| Podcasts | **Subscribe** (`library.podcasts.subscribe`) | Add a podcast feed. |
| Podcasts | **Edit** (`library.podcasts.edit`) | Edit and refresh feeds. |
| Podcasts | **Delete** (`library.podcasts.delete`) | Delete a podcast. |
| Categories | **Manage categories** (`library.categories.manage`) | Create, rename and delete categories (shared by every media kind). |

> **Note:** Replacing the audio file of an existing song, jingle, ad or voice track needs both that kind's **Edit** and its **Upload**. Changing cover art is an edit.

### On air and live

| Group | Permission | Allows |
|---|---|---|
| On air | **Queue** (`queue.manage`) | Add to the queue, play next, remove, reorder, clear rotation; fire any jingle. |
| On air | **Playout** (`playout.control`) | Skip to the next item (**Next**) and switch between **AUTO** and **MANUAL**. |
| On air | **Scratch pad: play** (`scratchpad.play`) | Fire and stop the jingles on the scratch pad (only those). |
| On air | **Scratch pad: edit** (`scratchpad.edit`) | Change which jingles are on the scratch pad. |
| On air | **Relays** (`relays.manage`) | Schedule, edit and stop external stream relays. |
| Live mic | **Go on air** (`live.broadcast`) | Your own live mic session and the live music level. |
| Live mic | **Manage others** (`live.manageOthers`) | Stop or take over someone else's live mic session. |

Your own live mic session, even one open in another tab or on another device, needs only **Go on air**. See [Live mic and the Monitor](live-mic-and-monitor.md).

### Programming, settings and system

| Group | Permission | Allows |
|---|---|---|
| Programming | **Rules** (`rules.manage`) | Schedule rules, clock wheels, separation rules (queue rules), the planning horizon and default mixes. |
| Settings | **Station** (`settings.station`) | Station name, description, links, logo, time format and time zone. |
| Settings | **Stream** (`settings.stream`) | The stream encoder settings; affects the whole broadcast. See [Stream settings](stream-settings.md). |
| System | **System status** (`system.view`) | Open **System Status**. |
| System | **Users** (`users.manage`) | Create and edit users and their permissions. |
| System | **Audit log** (`audit.view`) | Open **Settings → Audit Log**. |
| System | **Reports** (`reports.view`) | Open **Reports**: the monthly airplay report and listener statistics. See [Reports, listeners and system status](reports-and-status.md). |

## Templates

The **Template** list in the user dialog fills in a role and a set of permissions in one click. Templates are only a starting point: they are not stored on the user, so changing what a template contains in a later version never changes existing users. When the ticked permissions match no template, the user shows as **Custom**.

| Template | Role | Permissions |
|---|---|---|
| **Admin** | Admin | Everything, including permissions added later. |
| **Station manager** | Manager | Everything except Users, Audit log and Stream settings. |
| **Program director** | Manager | The whole library, queue, playout, both scratch pad permissions, rules, relays, live mic (including managing others) and System status. |
| **Presenter** | Manager | Live mic, scratch pad play, queue and playout; uploads and edits voice tracks. |
| **Music editor** | Manager | Upload, edit and delete music; manage categories. |
| **Read-only** | Manager | Nothing: can see everything that is open to every user, change nothing. |

## Managing users

Open **Settings → Users**. You need the **Users** permission (`users.manage`). The table lists every user with their **Role**, their **Permissions** (**All** for admins, the template name if it matches one, otherwise **Custom** with the number of permissions) and their **Last login**. Your own row is marked **You**; deactivated users are greyed out and marked **Inactive**.

![The Users page with the Require two-step login for everyone switch and three users, their role, permissions, two-step login and last login, and the Edit, Reset two-step login, Log out everywhere and Deactivate buttons.](images/users.png)

### Creating a user

1. Click **+ New user**.
2. Enter the **Username**: 3 to 64 characters, letters, digits, dot, dash or underscore. It is case-sensitive and cannot be changed later.
3. Optionally enter a **Display name** (up to 80 characters). It is shown on air and to other users instead of the username.
4. Enter a **Password** (see [Password rules](#password-rules)).
5. Pick a **Template**, then adjust the ticks under **Permissions** if needed. Hover over a permission to see what it allows.
6. Only an admin can set the **Role** to **Admin (every permission)**.
7. Click **Save**.

Give the new user their username and password; they can change the password themselves afterwards.

### Editing a user

Click **Edit** on the user's row. You can change the display name, template, role, permissions and the **Active** box, and set a new password in **Reset password** (leave it empty to keep the current one). Click **Save**.

![The Edit dialog of a user with display name, Reset password, Template, Role and the permission ticks.](images/user-edit.png)

What happens when you save:

- **Reset password**, **unticking Active** or **changing the role** logs the user out on every device at once.
- **Unticking Active** (deactivating) also takes them off the live mic.
- Removing **Go on air** from a user who is on the live mic stops their session.
- Other permission changes apply on the user's next action without logging them out.

You cannot reset your own password here (use **Change password**, below), and on your own account the **Active** box is not shown and the **Role** cannot be changed.

### Deactivating a user

There is no delete: a user's name stays on everything they created, so a user is deactivated instead.

1. Click **Deactivate** on the user's row (or untick **Active** in the edit dialog and click **Save**).
2. The user is logged out at once, taken off the live mic and can no longer log in.

Click **Activate** on the same row to let them back in with their old password and permissions.

### Logging a user out everywhere

Use this when a user may have left a session open somewhere, or after a device was lost.

1. Click **Log out everywhere** on the user's row.
2. Confirm with **Log out everywhere** in the dialog.

The user is logged out on every device and has to log in again. Their password and permissions do not change.

### Resetting two-step login

The **Two-step login** column shows who has an authenticator app (OTP) or passkeys. Use the reset when a user has lost them and has no recovery code left.

1. Make sure it is really that person who asks.
2. Click **Reset two-step login** on the user's row and confirm.

This removes the user's app setup, passkeys, recovery codes and trusted browsers, and logs them out everywhere. They then sign in with the password alone. Setting a new password in **Edit** does **not** remove them.

### Requiring two-step login

An admin can switch on **Require two-step login for everyone** on the same page. You need a working app or passkey of your own first. It applies at each user's next login, at the latest after 7 days; use **Log out everywhere** on a user to apply it at once. See [Account security](account-security.md).

## Who may grant what

Admins can do everything on this page. A manager with the **Users** permission has limits, so that nobody can give themselves or a colleague more power than they have:

- Only an admin may create or edit an admin, change anyone's role, or grant the **Users** permission. An admin's row shows **Edit** disabled with *Only an admin can edit an admin*.
- A manager may grant only permissions they hold themselves. Other permissions are shown but locked in the dialog (*You can only grant permissions you hold yourself*).
- A manager may reset the password or the two-step login of, deactivate, reactivate, log out everywhere, or remove permissions from only a user whose every permission they could grant themselves. For anyone else (for example another user manager, or a user with a permission the manager lacks) those controls are disabled with *This user holds permissions you could not grant yourself*, and the password field is replaced by a note.
- Only an admin may change **Require two-step login for everyone**.
- Nobody may deactivate themselves, remove their own admin role or remove their own **Users** permission.
- At least one active admin must always remain. The panel refuses a change that would leave none (*at least one active admin must remain*).

Refused attempts are recorded in the audit log.

> **Warning:** If every admin is locked out, the panel cannot help. The server administrator can reset the first admin's password: set `SEED_ADMIN_RESET_PASSWORD=true` and the new `SEED_ADMIN_PASSWORD` in the server's `.env`, start the stack once, log in, then set `SEED_ADMIN_RESET_PASSWORD=false` again (while it is `true`, every start resets that admin's password and logs it out). The reset also reactivates that admin, gives it the Admin role back and removes its two-step login. See also [Troubleshooting](troubleshooting.md).

## Your own account

Click your name in the top-right corner of the panel. The menu offers:

- **Change password**: enter your **Current password**, the **New password** and **Repeat new password**, then click **Change password**. The new password must differ from the current one. Your other sessions (other browsers and devices) are logged out; this one stays logged in until its login would have ended anyway. Repeated wrong current passwords are throttled like logins.
- **Account security**: an authenticator app, passkeys, recovery codes and trusted browsers. See [Account security](account-security.md).
- **Log out everywhere**: ends every session of yours, including this one.
- **Log out**: ends this session only.

Changing your password and logging out everywhere also end your live mic session.

### Password rules

- At least **8 characters**.
- At most **72 bytes**. That is 72 plain letters or digits, fewer with accented letters or other non-English characters, which take two or more bytes each. A longer password is refused with *The password is too long*.

## The audit log

Open **Settings → Audit Log**. You need the **Audit log** permission (`audit.view`).

![The Audit Log with the Action, From and To filters and a row per event.](images/audit-log.png)

The log records logins (also failed ones) and how they were confirmed, password changes, changes of two-step login, user and permission changes, and every successful change made in the control panel: uploads, edits, deletes, queue and playout actions, schedule rules, clock wheels, settings, relays and the live mic. Moving the live music level fader is not logged. Events are kept for **90 days**, then deleted automatically.

Each row shows:

| Column | Content |
|---|---|
| **Time** | When it happened. |
| **User** | Who did it; empty for a failed login with an unknown user. |
| **Action** | What was done, for example `song.delete`, `queue.skip`, `stationSettings.update` or `auth.login`. |
| **Target** | What kind of thing was changed, with its ID. |
| **Details** | Extra facts: the names of the fields that were sent, file names, refused permissions. Never passwords or field values. |

> **Note:** The field names in **Details** are the fields the panel *sent*, not only the ones that changed: many forms send every field on save.

### Filtering

- **Action**: type an action name. A value ending in a dot is a prefix: `song.` shows every song action.
- **From** and **To**: limit to a date range.
- Click a name in the **User** column to show only that user's events, and an action in the **Action** column to show only that action.
- **Clear filters** resets everything.

The log shows 50 events per page; use **Previous** and **Next** to page through it.

## Related pages

- [Account security: two-step login and passkeys](account-security.md)
- [Getting started](getting-started.md)
- [Live mic and the Monitor](live-mic-and-monitor.md)
- [Reports, listeners and system status](reports-and-status.md)
- [Troubleshooting and FAQ](troubleshooting.md)
