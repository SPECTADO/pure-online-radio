# Jingles, ads and voice tracks

How to upload and manage jingles, ads with their active window, and voice tracks you record in the browser, and how each of them gets on air.

## What each library is for

| Library | Sidebar entry | Use it for | How it reaches the air |
| --- | --- | --- | --- |
| Jingles | **Library → Jingles Library** | Station IDs, sweepers, effects, promos: short branding items. | Clock-wheel **Jingle** steps, schedule rules, **Add to queue**, Quick Add, and the **Scratch Pad** buttons on the Dashboard. |
| Ads | **Library → Ads Library** | Commercials that may only run between two dates. | Clock-wheel **Ad** steps (only inside the ad's active window), schedule rules, **Add to queue**. |
| Voice tracks | **Library → Voice Track** | Pre-recorded presenter links ("that was..., coming up..."). | **Add to queue**, Quick Add, and schedule rules (the **Schedule** button). Not available as a clock-wheel step. |

Every logged-in user can open these pages, list the items and preview them. Changing anything needs a permission (see [Permissions](#permissions)).

## Uploading audio: what applies to all three

- Any audio file your browser recognises as audio is accepted, up to 200 MB per file. The server must be able to read the file's duration; if it cannot, the upload fails with "could not determine the audio duration of this file -- re-export it (e.g. as MP3/WAV/FLAC) and try again".
- If you leave **Title** empty, the title is taken from the file's ID3 tags, and if there is none, from the file name without its extension.
- Uploads run in the background. You can close the dialog as soon as you click **Upload**; progress is shown in the uploads tray (**Uploading N files…**), and the list refreshes when a file is done.
- The play button at the start of each row previews the file in your browser only. It does not go on air.

## Jingles

### Uploading jingles

1. Open **Library → Jingles Library** and click **Upload jingle**.
2. In the **Upload jingles** dialog, choose one or more files under **Audio file(s)**.
3. Fill in the fields (see the table below).
4. Click **Upload** (one file) or **Queue N jingles** (several files).

| Field | Meaning |
| --- | --- |
| **Title** | Only shown when you pick a single file. Empty = read from the ID3 tags. With several files, each jingle's title is read from its own tags. |
| **Type** | `STATION_ID`, `SWEEPER`, `SFX`, `PROMO`, `ADVERT` or `OTHER` (default). A label for filtering the list; it does not change how or when the jingle plays. With several files it applies to all of them. |
| **Tags (comma-separated)** | Free words, for example `morning, short`. A clock-wheel **Jingle** step can pick only jingles with a given tag. |
| **Categories** | The categories the jingle belongs to. A clock-wheel step can pick only jingles of one category. See [Categories](categories.md). |

### The jingles list

The table shows **Title**, **Type**, **Categories**, **Tags**, **Duration**, **Plays** (how many times it has aired) and **Active**. Above it you can search by title and filter by type (**All types**), category (**All categories**) and status (**All statuses**, **Active**, **Inactive**).

![The Jingles Library with type, category and status filters and four jingles of types PROMO, SWEEPER and STATION_ID.](images/jingles.png)

Row actions:

- **Add to queue** appends the jingle to the end of the manual queue. See [The queue and the dashboard](queue.md).
- **Edit** opens the edit dialog.
- **Delete** asks for confirmation, then removes the jingle and its audio file permanently.

### Editing a jingle

**Edit** opens a dialog with **Title**, **Type**, **Tags (comma-separated)**, **Categories**, **Replace audio file (optional)** and the **Active (eligible for playback)** checkbox. Click **Save changes**.

- Clear **Active** to take a jingle out of rotation without deleting it. Clock wheels no longer pick it, it disappears from Quick Add and schedule-rule search, and **Add to queue** and the Scratch Pad buttons are refused ("jingle is not active"). A copy a clock wheel already planned ahead, or a schedule rule that already names the jingle, still plays it; remove it from the queue or the rule if it must not.
- **Replace audio file (optional)** swaps the audio but keeps the jingle's title, tags, categories and play history. It needs the upload permission as well as the edit permission.

### Playing a jingle over the music

The Dashboard's **Scratch Pad** has buttons that fire a jingle at once, on top of whatever is playing (the music is ducked under it). Firing them needs the **Scratch pad: play** permission (`scratchpad.play`) or the queue permission (`queue.manage`). Which jingle sits on which button is set under **Settings → Scratch Pad**; see [Station settings, web player and scratch pad](station-and-web-player.md).

## Ads

An ad always has an **active window**: a start and an end date and time. Clock wheels only pick an ad whose window covers the planned play time.

### Uploading ads

1. Open **Library → Ads Library** and click **Upload ad**.
2. In the **Upload ads** dialog, choose one or more files under **Audio file(s)**.
3. With a single file you can set **Title** (empty = read from the ID3 tags).
4. Set **Active from** and **Active until**. Both are required, and **Active until** must be later than **Active from**. With several files the same window applies to every file.
5. Click **Upload** (one file) or **Queue N ads** (several files).

### The ads list and statuses

The table shows **Title**, **Active from**, **Active until**, **Duration** and **Status**. You can search by title and filter by status.

![The Ads Library with two ads, their active window and the status active now.](images/ads.png)

| Status | Meaning |
| --- | --- |
| **active now** | Enabled, and now is inside the window. |
| **upcoming** | Enabled, but the window has not started yet. |
| **expired** | Enabled, but the window has ended. |
| **disabled** | The **Active** checkbox is off. Clock wheels never pick it. |

Row actions are **Add to queue**, **Edit** and **Delete** (permanent, removes the audio file).

### Editing an ad

**Edit** lets you change **Title**, **Active from**, **Active until**, **Replace audio file (optional)** and **Active (eligible for playback within the window above)**. Click **Save changes**. To run a campaign again, move its window instead of uploading the file again.

![The Edit dialog of an ad with title, Active from, Active until, Replace audio file and the Active checkbox.](images/ad-edit.png)

> **Warning:** The active window is enforced when a clock wheel picks ads. An ad you add by hand with **Add to queue**, or put in a schedule rule, is not checked against its window: it plays even when it shows **upcoming** or **expired**. Only a **disabled** ad is refused by **Add to queue**. Check the status before queueing an ad by hand.

### Rotating ads with a clock wheel

Add a step with the kind **Ad** to a clock wheel. Ads are not sorted into categories (every ad is only in `ALL`), so leave the step on **All categories**: every enabled ad whose window covers the planned time is a candidate. Ads have no tags, so the step's tag field is ignored. If no ad is in its window, the step is skipped. See [Clock wheels](clock-wheels.md).

## Voice tracks

The **Voice Track** page has three parts: **Record**, **Edit recording** (after you stop recording) and **Recordings** (the list).

![The Voice Track page with the Record section and the Recordings list with Add to queue, Schedule, Download and Delete.](images/voice-tracks.png)

### Recording a voice track in the browser

1. Open **Library → Voice Track**.
2. In **Record**, pick a **Microphone** (or leave **System default**). The browser asks for microphone access the first time.
3. Click **Record**. The elapsed time runs next to the button. Click **Stop** when you are done.
4. The **Edit recording** section opens with the waveform:
   - Click the play button to listen; click on the waveform to jump to a point.
   - Drag on the waveform to select a range (drag the edges of a selection to adjust it).
   - **Trim to selection** keeps only the selected part.
   - **Remove selection** cuts the selected part out and joins the rest.
   - **Undo** reverts the last trim or cut (as many steps as you made).
5. Type a **Title** (required, for example "Morning show intro").
6. Click **Save voice track**, or **Discard** to throw the recording away.

The recording is saved as a WAV file and uploaded in the background. Editing happens only in your browser: nothing is stored until you click **Save voice track**, and leaving the page loses an unsaved recording.

> **Tip:** Recording needs a secure page (HTTPS or `localhost`) and microphone permission for the site. If the **Microphone** list stays empty or you get an error, check the browser's site permissions.

### Uploading a finished voice track

Click **Upload voice track**, choose one **Audio file**, optionally a **Title** (empty = ID3 tags or the file name), and click **Upload**. Voice tracks are uploaded one file at a time.

### The recordings list

**Recordings** shows **Title**, **Duration** and **Recorded** (when it was saved). Row actions:

- **Add to queue** appends it to the end of the manual queue.
- **Schedule** opens **New schedule rule** with the voice track already added as the item and its title as the rule name. Pick the trigger (by default **Specific date & time**, inserted **As soon as possible**) and click **Save**. See [Schedule](schedule.md).
- **Download** saves the audio file to your computer.
- **Delete** removes it and its audio file permanently.

Voice tracks cannot be renamed or edited after saving: to change one, delete it and record or upload it again.

## Deleting items that are still in use

Deleting a jingle, ad or voice track is refused while it is still needed, with a message such as:

- `"<title>" is still used by schedule rule "<rule>" -- remove it from that rule first`
- `"<title>" is still pending in the queue -- remove it first` (an item you or a schedule rule added to the queue)

Remove it from the rule or the queue, then delete again. Jingles and ads that a clock wheel has only planned ahead do not block the delete: those planned rows are dropped and the clock wheel plans something else.

## Permissions

| Action | Jingles | Ads | Voice tracks |
| --- | --- | --- | --- |
| Upload, replace the audio, record | `library.jingles.upload` | `library.ads.upload` | `library.voicetracks.upload` (also shows the **Record** section) |
| Edit details, active switch | `library.jingles.edit` | `library.ads.edit` | (no edit in the panel) |
| Delete | `library.jingles.delete` | `library.ads.delete` | `library.voicetracks.delete` |

**Add to queue** needs the queue permission (`queue.manage`), and the voice track **Schedule** button needs the rules permission (`rules.manage`). Buttons you may not use are shown disabled with a tooltip; without the voice-track upload permission the **Record** section is hidden. See [Users, permissions and the audit log](users-and-permissions.md).

## Related pages

- [How the station decides what plays](how-the-station-plays.md)
- [Clock wheels](clock-wheels.md)
- [Schedule](schedule.md)
- [The queue and the dashboard](queue.md)
- [Categories](categories.md)
