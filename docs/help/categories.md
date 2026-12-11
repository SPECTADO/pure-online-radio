# Categories

Categories are named groups of songs and jingles, such as "Hits", "Oldies" or "Station IDs". Clock wheels use them
to decide which group each rotation step plays from; you also use them to filter the libraries.

## What categories are for

- **Clock wheels.** Each Song, Jingle or Ad step of a clock wheel can be limited to one category. Song and Jingle
  steps can also be limited to a tag; ads have no tags, so an Ad step ignores its tag field. The step then picks
  only active items from that category. With **All categories** the step can pick any active item of its kind.
  See [Clock wheels](clock-wheels.md).
- **Library filters.** **Songs Library** and **Jingles Library** have a category filter, and the songs library can
  add or remove a category on many songs at once.
- **System status.** **System Status** (needs the **System status** permission, `system.view`) shows **Active
  items by category**: how many active songs, jingles and ads each category holds. See [Reports, listeners and system status](reports-and-status.md).

Categories are not used by schedule rules (which name exact items) or by the queue rules (which set separation and
crossfade defaults). See [Schedule](schedule.md) and [Queue rules (rotation)](queue-rules.md).

An item can be in any number of categories. The categories list is shared by songs, jingles and ads.

> **Tip:** Plan categories around what your clock wheels need to choose between, for example "Current",
> "Recurrent", "Gold" for music and "Station ID", "Sweeper" for jingles. Use tags for finer, ad hoc distinctions.

## The ALL category

`ALL` is a system category, marked **System** in the list:

- Every song, jingle and ad is always in `ALL`. You never pick it; the category picker does not even show it, and
  says **Always also added to "ALL".**
- It cannot be renamed, deleted, or removed from songs.
- Ads are only ever in `ALL`: an ad cannot be given another category.

> **Note:** Because ads are only in `ALL`, a clock wheel **Ad** step limited to any other category never finds an
> ad. Leave Ad steps on **All categories**.

## Managing categories

Open **Library → Categories**. Every logged-in user can see the list (sorted by name). Creating, renaming and
deleting need the **Manage categories** permission (`library.categories.manage`). Without it the add form is
hidden and **Rename** and **Delete** are disabled.

![The Categories page with the New category name field, the ALL system category and Rename and Delete buttons on the others.](images/categories.png)

### Create a category

1. Type the name in **New category name**.
2. Click **+ Add**.

A name is 1 to 64 characters. Two categories cannot have the same name; a duplicate is refused with
*category "\<name>" already exists*. Capitals count: "Hits" and "hits" are two different names.

You can also create a category from the upload and edit dialogs of songs and jingles (see
[Assigning categories](#assigning-categories)).

### Rename a category

1. Click **Rename** on the category's row.
2. Edit the name and click **Save** (or press Enter). **Cancel** or Escape leaves it unchanged.

Renaming keeps every assignment and every clock wheel step that uses the category.

### Delete a category

1. Click **Delete** on the category's row.
2. Confirm with **Delete category** in the **Delete category** dialog.

The songs and jingles in the category are not deleted; they just lose that category.

The confirmation dialog says a clock-wheel step that uses the category "will fall back to all categories". That
does not happen: the delete is refused instead, as described below.

A category that a clock wheel step still uses cannot be deleted. The panel then shows
*category "\<name>" is still used by clock wheel "\<wheel>" -- change that step first*. Edit that clock wheel, set
the step to another category (or **All categories**), save, and delete again. This protects you from a step
silently widening to every song or jingle on air.

## Assigning categories

### In the upload and edit dialogs

The **Categories** field in **Upload songs**, the song edit dialog and the jingle upload and edit dialogs is a
row of category buttons:

1. Click a category to select it (it turns dark); click it again to deselect it.
2. To create a new one on the spot (needs **Manage categories**), type it in **New category name** under the
   buttons and click **+ Add**. The new category is selected straight away.
3. Save the dialog (**Upload**, **Save changes** and so on). Nothing changes until you do.

In a batch upload the categories you pick are applied to every file of the batch.

### Many songs at once

In **Library → Songs Library**:

1. Tick the songs (use the search and filters first to narrow the list).
2. Click **Add/remove category** in the selection bar.
3. Choose **Add to selected** or **Remove from selected**, pick the category, and click **Apply**.

This needs the music **Edit** permission (`library.music.edit`). See [Songs library](songs-library.md).

## What happens on air

- A clock wheel step limited to a category picks only **active** items that are in it (and carry the step's tag,
  if it has one).
- If a step finds nothing (an empty category, or only inactive items), that rotation slot is skipped and the next
  step is tried. If no step of the clock wheel finds anything, nothing is planned from it and the server log shows
  *no step of the active clock wheel has eligible media -- nothing to fill*.
- Changing an item's categories affects only what is planned from then on; songs already planned in the queue
  stay.

See [How the station decides what plays](how-the-station-plays.md) for the full picture.

## Related pages

- [Songs library](songs-library.md)
- [Jingles, ads and voice tracks](jingles-ads-voice-tracks.md)
- [Clock wheels](clock-wheels.md)
- [Users, permissions and the audit log](users-and-permissions.md)
