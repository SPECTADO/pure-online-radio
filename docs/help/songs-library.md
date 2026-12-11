# Songs library

The songs library holds every music track the station can play. Here you upload songs, correct their metadata and
rights credits, set crossfade mix points, assign categories and tags, and take songs off rotation or delete them.

## What you see on the page

Open **Library → Songs Library**. Every logged-in user can see the list and preview songs; changing anything needs
the music permissions described in [Permissions](#permissions).

![The Songs Library with search, category and status filters, and a row per song with categories, plays and Add to queue and Edit buttons.](images/songs-library.png)

The table has these columns:

| Column | What it shows |
| --- | --- |
| (play button) | **Play preview** / **Pause preview**: plays the song in your browser only, not on air. |
| (picture) | The cover art, or an empty grey square when the song has none. |
| **Title**, **Artist**, **Album** | The song's metadata. An empty album shows as a dash. |
| **Categories** | Every category the song belongs to, including `ALL`. |
| **Duration** | Length of the audio file. |
| **Plays** | How many times the song has played on air. |
| **Last played** | When it last played, or **Never**. |
| **Active** | **active** or **inactive** (see [Active and inactive songs](#active-and-inactive-songs)). |

Each row also has **Add to queue** and **Edit** buttons.

A preview started on this page stops when you leave the page.

### Search, filter and sort

Above the table (shown once the library has at least one song):

- The search box (**Search by title, artist, album…**) matches any part of the title, artist or album, ignoring
  case.
- The category filter (**All categories** or one category) shows only songs in that category.
- The status filter (**All statuses**, **Active**, **Inactive**).

Click a column heading (**Title**, **Artist**, **Album**, **Duration**, **Plays**, **Last played**) to sort by it;
click it again to reverse the order. The list starts sorted by title, A to Z. Songs that have never played always
sort last under **Last played**, in either direction.

When a search or filter is active, a line under the table says **Showing X of Y songs**.

> **Note:** Changing the search or a filter clears your selection, so a song you can no longer see is never part of
> a batch action by accident.

## Uploading songs

You need the **Upload** permission for music (`library.music.upload`).

1. Click **Upload song** (top right). The **Upload songs** dialog opens.
2. Under **Audio file(s)**, choose one file, or several to upload a batch.
3. With a single file, you can also fill in:
   - **Cover art (optional)**: an image. If you leave it blank, cover art embedded in the file's tags is used.
   - **Title**, **Artist**, **Album**: leave them empty to take the values from the file's tags.
4. Optionally enter **Tags (comma-separated)** and pick **Categories** (see [Categories and tags](#categories-and-tags)).
5. Click **Upload** (or **Queue N songs** for a batch).

![The Upload songs dialog with audio and cover art pickers, title, artist, album, tags and categories.](images/song-upload.png)

The dialog closes at once and the upload continues in the background (see [The upload tray](#the-upload-tray)).
The new songs appear in the list when each upload finishes.

### What is filled in automatically

| Field | Taken from, in this order |
| --- | --- |
| Title | What you typed, then the file's title tag, then the file name without its extension. |
| Artist | What you typed, then the file's artist tag, then **Unknown Artist**. |
| Album | What you typed, then the file's album tag, else empty. |
| Cover art | The image you chose, then the picture embedded in the file, else none. |
| Duration | Measured from the file. |
| Composer, lyricist, publisher, ISRC, year | The file's tags, when it carries them. |

New songs are **active** and always belong to the `ALL` category in addition to the ones you picked.

### Batch uploads

When you select more than one file, the title, artist, album and cover art fields disappear: each song reads its
own title, artist, album and cover art from its own tags. The **Tags** and **Categories** you enter are applied to
every file in the batch.

> **Tip:** Fix the tags in your files before a large batch upload. Files without tags arrive titled by their file
> name and with the artist **Unknown Artist**.

### Supported files and limits

- The audio file must be an audio file as your browser reports it. Common formats such as MP3, AAC/M4A, Ogg, WAV,
  FLAC and AIFF work.
- An audio file can be at most 200 MB.
- Cover art must be a JPEG, PNG, WebP or GIF image (checked by its content, not its name). Other images are
  refused with *the image must be a JPEG, PNG, WebP or GIF file*.
- If the length of the audio cannot be read, the upload is refused with *could not determine the audio duration of
  this file -- re-export it (e.g. as MP3/WAV/FLAC) and try again*.

### The upload tray

Uploads from any library page share one tray in the bottom-right corner of the panel. It stays while you move
between pages.

- The header shows **Uploading N files…** while uploads run, then **Uploads**.
- Each file has a progress bar and a status: **waiting…**, **uploading** (with a percentage), **done** or the error
  message if it failed.
- At most three files upload at the same time; the rest wait.
- **✕** next to a waiting file cancels it; next to a finished or failed file it removes the row. A file that is
  already uploading cannot be cancelled from the tray.
- **Clear finished** removes the done and failed rows.

A message also pops up when each file finishes or fails.

> **Warning:** The tray lives in your browser tab. Reloading or closing the tab drops files that are still waiting
> or uploading; upload them again.

## Editing a song

You need the **Edit** permission for music (`library.music.edit`).

1. Click **Edit** on the song's row. The dialog **Edit "\<title>"** opens.
2. Change what you need (the sections are described below).
3. Click **Save changes**.

![The Edit dialog of a song with title, artist, album, the MusicBrainz search, rights and credits, tags, categories and crossfade mix points.](images/song-edit.png)

Nothing in the dialog is saved until you click **Save changes**, with one exception: **Apply** in the online
metadata search saves at once (see below).

### Title, artist and album

Edit **Title**, **Artist** and **Album** directly. Clearing **Album** removes it.

### Search metadata online (MusicBrainz)

1. Check that **Title** (and ideally **Artist**) are close to right.
2. Click **Search** in the **Search metadata online (MusicBrainz)** box. Matches are listed with title, artist,
   album and year, or **No matches found.**
3. Click **Apply** next to the right match.

**Apply** saves straight away: it sets the title, and the artist and album when the match has them. It sets the
year only if the song has no year yet. If the match has cover art, that replaces the song's current cover art. If
MusicBrainz cannot be reached you see an error and nothing changes.

### Rights and credits

Open the **Rights & credits** section (it starts open when the song already has any of these values). These fields
feed the airplay report (see [Reports, listeners and system status](reports-and-status.md)).

| Field | Notes |
| --- | --- |
| **Composer** | Several names: separate them with `;`. |
| **Lyricist** | Several names: separate them with `;`. |
| **Publisher** | Free text. |
| **ISRC** | Up to 32 characters, stored in capitals, e.g. `CZA011800123`. |
| **Year** | A four-digit year, e.g. `1998`. Anything else is refused with *Year must be a four-digit year, e.g. 1998*. |

Only the fields you actually change are saved, so values that were filled in from the file's tags in the meantime
are not overwritten by an old copy of the form. Clear a field to remove its value.

### Tags and categories

- **Tags (comma-separated)**: free words such as `summer, slow`. A clock wheel step can be limited to a tag.
- **Categories**: click a category to select or deselect it. See [Categories and tags](#categories-and-tags).

### Crossfade mix points

The **Crossfade mix points** box sets where this song fades in at its start and fades out at its end when it is
mixed with the songs around it. The text above the waveform shows the station's current default fade lengths,
which are set in **Settings → Queue Rules** (see [Queue rules](queue-rules.md)).

The waveform editor:

- **▶** / **⏸** plays and pauses the song in your browser, with the time shown next to it.
- The blue region is the mix-in, the orange region the mix-out. Drag a region's edge (the line with a dot on top)
  to move it. A region is never shorter than 0.1 s.
- Click anywhere else on the waveform to jump playback there.
- Below the waveform, the current **Mix-in** and **Mix-out** ranges are shown.

Under the waveform you can type exact values in seconds: **Mix-in point (s)**, **Mix-in duration (s)**,
**Mix-out point (s)**, **Mix-out duration (s)**.

Defaults, when you have set nothing:

- Mix-in starts at the very beginning of the song and lasts the station's default mix-in length.
- Mix-out ends exactly at the end of the song and lasts the station's default mix-out length.

**Reset mix-in to default** and **Reset mix-out to default** clear your values for that side, so the song follows
the station defaults again (including later changes to them).

> **Note:** The waveform is drawn from the whole audio file, which your browser downloads and decodes when the
> dialog opens. With a long file this takes a moment (**Decoding waveform…**). If your browser cannot decode the
> format, the waveform shows **Waveform unavailable**; you can still type the values.

A mix-in or mix-out point must lie before the end of the song, or saving fails.

### Replacing the audio file or the cover art

- **Replace audio file (optional)**: choose a new audio file. This also needs the music **Upload** permission; without
  it the field is disabled. The song keeps its id, history, categories and metadata; the duration is measured
  again. Rights fields that are empty, and that you did not change in this dialog, are filled from the new file's
  tags. A mix point that would lie beyond the end of a shorter new file goes back to the default. The old file is
  deleted.
- **Replace cover art (optional)**: choose a new image (same rules as on upload).
- **Remove current cover art**: shown next to the current picture; tick it to delete the cover art on save.

### Active and inactive songs

**Active (eligible for playback)** controls whether the song can go on air:

- Clock wheels pick only active songs for rotation. A song a clock wheel already planned ahead before you made it
  inactive stays in the queue and still plays; remove it from **Queue** if it must not.
- An inactive song cannot be added to the queue by hand; the attempt fails with *song is not active*. The
  **Add to queue** button stays enabled, so you only see the error.
- A schedule rule that names the song still plays it, active or not.
- An inactive song keeps its history, categories and settings. Untick the box to take a song off rotation without
  deleting it, and tick it again to bring it back.

## Working with several songs at once

Tick the box at the start of each row (or the box in the heading row to select every song shown). A bar appears
with **N selected** and these actions:

- **Add/remove category** (needs the music **Edit** permission): opens **Add/remove category**. Choose **Add to
  selected** or **Remove from selected**, pick a category, and click **Apply**. The `ALL` category is not offered.
- **Delete selected** (needs the music **Delete** permission): see [Deleting songs](#deleting-songs).
- **Clear selection**.

## Adding a song to the queue

**Add to queue** on a row puts the song at the end of the manual queue. It needs the **Queue** permission
(`queue.manage`). See [The queue and the dashboard](queue.md).

## Deleting songs

You need the **Delete** permission for music (`library.music.delete`).

1. Tick the songs to delete.
2. Click **Delete selected**.
3. Confirm with **Delete** in the **Delete songs** dialog.

> **Warning:** Deleting removes the audio files and the cover art permanently. It cannot be undone. To take a song
> off air for now, make it inactive instead.

A delete is refused, and nothing is deleted, if any selected song:

- is part of a schedule rule: *"\<title>" is still used by schedule rule "\<name>" -- remove it from that rule first*
  (see [Schedule](schedule.md));
- is waiting in the queue, added by hand or by a schedule rule: *"\<title>" is still pending in the queue -- remove
  it first* (see [The queue and the dashboard](queue.md)).

The message ends with *(nothing was deleted)*.

Songs that a clock wheel has only planned ahead do not block a delete: those planned entries are dropped and the
clock wheel fills the gap with other songs.

## Categories and tags

Categories group songs (and jingles) so a clock wheel step can draw from one group, for example "Hits" or
"Night". Every song is always in the `ALL` category as well; you never have to pick it.

In the **Categories** picker (in the upload and edit dialogs), click a category to select it. With the
**Manage categories** permission you can also create a category on the spot: type the name in **New category
name** and click **+ Add**; the new category is selected straight away. More in [Categories](categories.md).

Tags are free words. A clock wheel step can ask for songs with one tag, alone or together with a category. See
[Clock wheels](clock-wheels.md).

## Permissions

| Task | Permission |
| --- | --- |
| See the list, preview songs | Any logged-in user |
| **Upload song**, **Replace audio file** | Music: **Upload** (`library.music.upload`) |
| **Edit**, online metadata search, **Add/remove category** | Music: **Edit** (`library.music.edit`) |
| **Delete selected** | Music: **Delete** (`library.music.delete`) |
| Create a category from the picker | Categories: **Manage categories** (`library.categories.manage`) |
| **Add to queue** | On air: **Queue** (`queue.manage`) |

A button you are not allowed to use stays visible but is disabled, with a tooltip. The **Music editor** preset in
**Settings → Users** grants all three music permissions plus **Manage categories**. See
[Users, permissions and the audit log](users-and-permissions.md).

## Related pages

- [Categories](categories.md)
- [Clock wheels](clock-wheels.md)
- [Queue rules (rotation)](queue-rules.md)
- [How the station decides what plays](how-the-station-plays.md)
- [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md)
- [Reports, listeners and system status](reports-and-status.md)
