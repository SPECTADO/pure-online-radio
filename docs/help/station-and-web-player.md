# Station settings, web player and scratch pad

The station's name, logo, links, clock format and time zone; the colours of the public web player and the code to put it on other websites; and the ten jingle buttons of the Dashboard's scratch pad.

## Station Settings

**Settings → Station Settings** holds what the station is called and how it presents itself. The name, description, logo and links appear in the public web player (the page at `/`, the popup and the window layout of an embed); the name also appears at the top of the panel's sidebar.

Every logged-in user can open the page. Changing it needs the **Station** permission (`settings.station`); without it the page is read-only and **Save changes** is disabled.

![The Station Settings page with the Branding, Display and Links sections.](images/station-settings.png)

### Fields

| Section | Field | What it does |
| --- | --- | --- |
| Branding | **Station name** | The station's name. Required. |
| Branding | **Short description** | A line or two about the station, shown in the player's window layout. Optional. |
| Branding | **Logo (square image)** | The station logo. JPEG, PNG, WebP or GIF, up to 5 MB. SVG is not accepted. |
| Branding | **Remove current logo** | Shown when a logo is set and no new file is chosen. Removes the logo on save. |
| Display | **Clock time format** | **12-hour (3:45 PM)** or **24-hour (15:45)**. Used for every time shown in the panel, for every user. |
| Display | **Station time zone** | An IANA zone name such as `Europe/Prague` or `UTC` (default `UTC`). Reports use it for month boundaries, and the listener charts for their hour marks. It does **not** change clock-wheel windows or the weekly and interval times of schedule rules and relays, which are always UTC. **Use browser time zone** fills in the zone of your computer. |
| Links | **Add link** | Adds a row: a platform (**Website**, **Facebook**, **Instagram**, **Twitter / X**, **YouTube**, **TikTok**, **Email**, **Other**) and its address. **Other** also has a **Label**. **Remove** deletes the row. |

### Editing the station

1. Open **Settings → Station Settings**.
2. Change the fields you need. To replace the logo, choose a new file; a preview shows next to the file picker.
3. Click **Save changes**.

> **Tip:** Write link addresses in full, starting with `https://`. For **Email**, use `mailto:hello@station.example` or a plain e-mail address. The public player leaves out a link it cannot open safely.

> **Note:** A link row with an empty address is dropped when you save. An unknown time zone is refused: the field turns red with "Unknown time zone: use an IANA name such as Europe/Prague or UTC."

The queue planning horizon and the default crossfade lengths belong to the same station record but are edited on **Settings → Queue Rules** and need a different permission; see [Queue rules (rotation)](queue-rules.md).

## The web player

Listeners hear the station through one web player that comes in three forms:

| Form | How a listener gets it |
| --- | --- |
| **The station page** | Opens your station's address, `https://<your address>/`. The player is a card in the middle of the page. |
| **Embed** | You (or anyone) paste the embed code into a page of another website. |
| **Popup** | A visitor clicks a popup link on a website; the station page opens in a small window of its own, so listening continues while they browse. |

The player plays HLS when it is on air, otherwise Icecast (see [Stream settings: HLS and Icecast](stream-settings.md)). Listeners can switch between low and high quality. When no output runs, the player says "The station is not broadcasting right now." and retries by itself.

It has two layouts:

- **Window**: a card with the logo, name, description, cover, artist and title, Play, volume, links and the low/high choice. Used by the page at `/`, the popup and a window-layout embed.
- **Bar**: one row with cover, station and title, volume, the quality choice, a menu with the links, and Play. It hides parts as it gets narrower. This is the default embed.

### Player colours

**Settings → Web Player** sets the colours, in two schemes of four colours each:

![The Web Player page with the window and embed bar colours and a live preview of each.](images/web-player.png)

| Scheme | Used by |
| --- | --- |
| **Window colours** | The player page, the popup window and an embed in the window layout. |
| **Embed bar colours** | The bar embedded in other websites. |

| Colour | What it paints |
| --- | --- |
| **Surface** | The player's background |
| **Text** | Main text and icons |
| **Accent** | Play button, Live dot, equalizer |
| **On accent** | The icon inside the Play button |

Every other shade in the player is mixed from these four. Changing colours needs the **Station** permission (`settings.station`).

1. Open **Settings → Web Player**.
2. Pick a colour with the swatch, or type it as `#rrggbb` (for example `#d94f37`). Any other form is refused: "A colour is written as #rrggbb."
3. Check the **Preview** under each scheme: it is the real player, drawn with the colours in the form before you save.
4. Click **Save colours**.

**Reset to defaults** puts the default colours back into the form; click **Save colours** to keep them.

> **Note:** The preview needs the player served from the address the panel is open on. If you see "The preview needs the player served from this address", you are on a development server; the colours still save.

### Putting the player on another website

The lower half of **Settings → Web Player** generates the code. Anyone who can open the page can use it; nothing is saved. The code uses the address the panel is open on, so open the panel on the station's public address before copying.

**Embed code**

1. Under **Embed code**, choose the **Layout**: **Window** or **Bar** (the default).
2. Click **Copy** and paste the code into the HTML of the other website.

The code is a script line plus a `<spectado-player>` tag. The tag can be placed anywhere, more than once; the script is needed once per page. The player takes the width of its container.

> **Warning:** Do not change the address `/embed/player.js` in code you have handed out. A site with a strict Content Security Policy must allow your station's address for scripts, connections, images and media, or the player will not load there.

**Popup link**

1. Under **Popup link**, choose the **Window** size: **Tall (400 × 760)** or **Wide (880 × 440)**. It is only the starting size; the player adapts when the window is resized.
2. Change the **Link text** if you like (default "Listen live").
3. Click **Copy** and paste the link into the other website.

A second click on the link reuses the open player window instead of starting a second stream. Without JavaScript, or when popups are blocked, it opens the player in a new tab.

## Scratch Pad

The Dashboard has a **Scratch Pad** of 10 buttons that fire jingles on air with one click. **Settings → Scratch Pad** decides which jingle sits on which button.

![The Scratch Pad settings with ten Dashboard buttons, three of them assigned to jingles.](images/scratch-pad.png)

Changing the buttons needs the **Scratch pad: edit** permission (`scratchpad.edit`). Firing them from the Dashboard needs **Scratch pad: play** (`scratchpad.play`) or the permission to manage the queue (`queue.manage`); see [The queue and the dashboard](queue.md).

1. Open **Settings → Scratch Pad**.
2. Click a button under **Dashboard buttons**. The **Assign button N** window opens.
3. Search with **Search jingles…** and click a jingle, or click **— Empty —** to clear the button.
4. Repeat for other buttons, then click **Save changes**.

Nothing changes on the Dashboard until you save.

> **Note:** Only active jingles from the jingles library can be assigned (see [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md)). On this page, a button whose jingle was deleted or deactivated shows **Missing**. On the Dashboard, a deleted jingle's button shows **Missing** and cannot be fired; a deactivated jingle's button still shows its title, but firing it is refused ("jingle is not active"). Assign another jingle or empty the button.

## Related pages

- [Stream settings: HLS and Icecast](stream-settings.md)
- [The queue and the dashboard](queue.md)
- [Users, permissions and the audit log](users-and-permissions.md)
- [Reports, listeners and system status](reports-and-status.md)
