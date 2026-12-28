# Saga user guide

Start with installation and project setup, then use the sections for the work you
want to do. Commands below are available in Obsidian's Command palette (`Ctrl+P`).

## Contents

- [Requirements and installation](#requirements-and-installation)
- [Set up a project](#set-up-a-project)
- [Binder](#binder)
- [Scene overview](#scene-overview)
- [Chapter overview](#chapter-overview)
- [Continuous manuscript editor](#continuous-manuscript-editor)
- [Formatting and prose analysis](#formatting-and-prose-analysis)
- [Style sheets and Consistency](#style-sheets-and-consistency)
- [Comments](#comments)
- [Dictionary and Thesaurus](#dictionary-and-thesaurus)
- [Projects and Series](#projects-and-series)
- [Lore and internal links](#lore-and-internal-links)
- [Lore History](#lore-history)
- [Lore explorer](#lore-explorer)
- [Lore relationships](#lore-relationships)
- [Story planning](#story-planning) · [Beat Sheet](#work-in-the-beat-sheet) · [Pacing](#review-pacing)
- [Plotlines and Threads](#plotlines-and-threads)
- [Timelines](#timelines)
- [Knowledge](#knowledge)
- [Custom calendars](#custom-calendars)
- [Maps and geography](#maps-and-geography)
- [Geographical Atlas](#geographical-atlas)
- [Project and Series statistics](#project-and-series-statistics)
- [Writing History and goals](#writing-history-and-goals)
- [Name generator](#name-generator)
- [Where Saga stores your data](#where-saga-stores-your-data)
- [Backups and troubleshooting](#backups-and-troubleshooting)

## Requirements and installation

Saga needs **Obsidian 1.15.1 or later** on desktop. I develop and test it on
**Windows**; macOS and Linux are untested, and it does not run on mobile. See
[Compatibility and known limitations](README.md#compatibility-and-known-limitations).

### Install Saga

Saga is not yet listed in Obsidian's Community plugins browser, so it is installed
by hand from a release.

1. Download `main.js`, `manifest.json`, and `styles.css` from a
   [Saga release](https://github.com/SagaPlugin/obsidian-saga/releases).
2. Open your vault's folder in File Explorer and locate `.obsidian/plugins/`
   (use your own configuration folder if you changed Obsidian's default). The
   `.obsidian` folder is hidden by default; show hidden items if you can't see it.
3. Create a `saga` folder inside `plugins` and copy the three files into it.
4. Restart Obsidian, or reload the app.
5. Open **Settings → Community plugins**, turn on community plugins if necessary,
   and enable **Saga**.
6. Open **Settings → Saga** to configure your first project. Hover the small **i** after a
   setting's name to read what it does. Saga's settings also appear in Obsidian's
   settings search.

### Enable optional features

1. Enable Obsidian's **Bases** core plugin for Saga's Timeline, Lore explorer,
   Plotline timeline, Story structure, and Statistics views.
2. Reload Saga after enabling Bases if its views are unavailable.
3. Enable and configure the **Templates** core plugin if you want to insert
   templates into manuscript scenes. Saga's Add Lore templates have a separate setting.

4. Enable Harper and its automatic checking to see suggestions in the active
   manuscript scene. Saga detects compatible Harper releases automatically, so
   you can update Harper without waiting for a matching Saga release.

### Update Saga

1. Back up your vault, including its `.obsidian` folder. See
   [what to back up](#back-up-a-saga-workspace).
2. Disable Saga under **Community plugins**.
3. Replace `main.js`, `manifest.json`, and `styles.css` in `.obsidian/plugins/saga/`
   with the new release's files. Don't delete the folder: it also holds your
   settings (`data.json`) and Writing History.
4. Enable Saga again, or restart Obsidian.

Updates keep your settings and projects, and Saga does not convert or rewrite your
files when you open them afterward. See the release notes for changes. Keep the backup
from step 1 until you are happy with the new
version; it is your way back to the previous one.

### Turn off or uninstall Saga

Turning Saga off under **Community plugins** leaves everything in place:

- Scenes, Lore, Timeline events, Plotlines, and Threads stay ordinary Markdown notes
  with readable properties and links. Numeric ordering prefixes stay in filenames.
- The planning Canvas stays a normal Canvas, with readable cards and connections.
- Base files still open, but Saga's own Base views (Timeline, Lore explorer,
  Plotlines, Story structure, Statistics) are unavailable until Saga is enabled again.
- Maps, Lore History, Knowledge, and Lore relationships stay in their files, as JSON
  data that only Saga displays.

Enabling Saga again picks up where you left off. Writing done while Saga is off is
not counted in Writing History.

Obsidian's **Uninstall** button deletes Saga's plugin folder, including `data.json`
(projects, settings, comments, statuses, calendars, and style sheets), the
`writing-history` folder, and the records Saga keeps for undoing splits and merges and
for Scrivener imports. Your notes, Canvas files, maps, Lore History, Knowledge, Lore
relationships, and snapshots in the vault are not affected. To keep the option of
reinstalling later, copy `.obsidian/plugins/saga/` somewhere safe first, or run
**Saga: Back up writing history**, which saves a backup in your vault.

## Set up a project

A **project** is one book. Its **manuscript root** contains scene notes; its
**Lore root** contains worldbuilding notes; its **Planning root** holds planning
files and related material. These are folders in your vault.

1. Open **Settings → Saga → Book projects** and choose **Add project**.
2. Expand its card and enter a **Project name**.
3. Set **Manuscript root** to your scene folder, using an existing folder or
   the folder-creation action. Existing Markdown notes can be used as scenes;
   see [what Saga creates](#what-saga-creates-in-your-vault) for how they are renamed.
4. Set **Standalone lore root** for Lore, and **Planning root** for planning and
   related views. Keep these separate from the manuscript and resolve any
   **Needs attention** messages.
5. Select the project under **Active project**. One project is active at a time.
6. Run **Saga: Open manuscript binder sidebar**, or click the folder-tree ribbon icon.
7. Select the project header or a folder in the Binder to open its manuscript.

Setting a Planning root normally creates and registers the project's primary
Planning Canvas automatically. Optional features can be configured later.

### What Saga creates in your vault

Saga creates files only in the places described here, and it never permanently
deletes your notes: anything you remove through Saga goes to Saga's Trash folder or
to Obsidian's trash, after you confirm.

- **Manuscript root:** new scenes and folders you create. Every note and folder in
  the active manuscript root carries a numeric ordering prefix such as `01_`. When
  a folder of existing notes becomes a manuscript root, Saga renames those without
  a prefix, keeping their current order; notes added later from outside the Binder
  are renamed the same way. Attachments and other non-Markdown files are left alone.
- **Beside the manuscript root:** a `Trash` folder, created the first time you move
  something to Trash, and a `Snapshots` folder if you have snapshots from before Saga
  kept them in the hidden `.saga` folder.
- **At the vault root:** a hidden `.saga/snapshots` folder, created with your first
  snapshot (see [Where snapshots are kept](#where-snapshots-are-kept)).
- **Planning root:** the primary Planning Canvas, a folder per project for its
  Plotlines, Threads, Timeline events, and cover, and the Base files you create with
  **Create … Base** commands. `Maps`, `Lore history`, `Knowledge`, and
  `Relationships` folders appear when you create your first map, start History for a
  Lore note, save your first Knowledge item, or save your first Lore relationship or
  relationship type.
- **Lore root:** Lore notes you create with **Add lore**, and an `Images` folder
  for imported Lore pictures.

Saga does not edit your prose on its own unless you turn on **Automatic lore
linking**, which is off by default.

### Before you move folders or import

- Back up your vault before moving or renaming a project's root folders, joining or
  leaving a Series, or importing writing history or maps.
- Rename and move root folders inside Obsidian, not in your system's file explorer.
  Saga follows renames made in Obsidian and updates its settings. A folder moved
  outside Obsidian is reported as missing in its project card until you point the
  setting at the new location.
- Snapshots belong to the project, not to the folder: moving or renaming the manuscript
  root keeps them. Older snapshots in a `Snapshots` folder stay where they were.

### Import a Scrivener project

Saga can turn a Scrivener 3 project's Draft (Manuscript) into a book's manuscript and add
its daily Writing History, without exporting from Scrivener. The Scrivener project is only
read, never changed.

1. Configure the book and set its **Manuscript root** to an empty folder, or to a new
   folder inside an existing one. Saga does not merge into existing manuscript content.
2. In **Settings → Saga → Book projects**, expand the book and choose **Import…** beside
   **Import Scrivener project** (below **Cover image**), then select the `.scriv` folder.
3. Review what will be imported: scenes, comments, highlights, statuses, Writing History
   days (new and already imported). **Not imported** lists anything that stays behind, such as images,
   labels, keywords or document notes. Then choose **Import**.

Save in Scrivener before you start. Saga imports what you reviewed: if that content changed
by the time you choose **Import**, it asks for a new review, and changes made after the
import has started are not included.

Folders and documents become numbered folders and scenes in Binder order. A folder's own
text becomes its first scene. Each Scrivener paragraph becomes one line; empty lines appear
only where the Scrivener text has an empty paragraph. Typed paragraph indents are dropped,
because Saga indents paragraphs itself. Highlighted text is highlighted in Saga too, in
Saga's highlight colour rather than Scrivener's. Comments keep their text and stay attached to the
same words. If the folder held notes that you deleted, their old comments are removed so
they cannot attach to the imported scenes; the review says so, and a copy is kept in Saga's
plugin folder. A document's status becomes the Binder status of the same name, and Saga adds
any status it does not have yet. Document synopses become scene summaries. A folder synopsis
fills an empty Chapter summary when that folder has a connected Chapter group. Planning
adds one card per scene. Imported days never count twice, and imported text is not counted
as typing. If an import is interrupted, Saga keeps what it wrote and shows a recovery record
the next time you choose **Import…**.

## Binder

### Create and organize scenes

1. Right-click a folder and choose **New Scene** or **New Folder**.
2. Use folders for chapters; place chapter folders inside act folders if needed.
3. Click a folder to stack all its Markdown descendants. Click a scene to focus
   it in the current stack or open its note.
4. Drag an item above, below, or into another item using the drop indicator.
5. Right-click an item and choose **Rename** to change its displayed title.
6. Middle-click a scene to open it in a new tab while keeping the current selection.

Order is stored in numeric filename prefixes, which the Binder hides in labels.
Reordering changes filenames. New items receive a prefix automatically, including
notes added to the manuscript outside the Binder.

### Work with several items

1. Hold `Ctrl` and click to toggle individual rows in the selection.
2. Hold `Shift` and click to select a range of visible rows; use `Ctrl+Shift`
   to add a range.
3. Drag a selected row to move the selection together. Group moves append items
   to the destination folder in their relative Binder order.
4. Right-click the selection for batch statuses, snapshots, HTML export, **Export (advanced)…**, or Trash.
5. Click a single row normally to return to an ordinary selection.

### Filter the Binder with a Narrative lens

A Narrative lens shows only the scenes that match conditions you choose, in the Binder
and in the manuscript stack, for example every scene from one character's point of view.

1. Click the **filter** button at the right of the Binder's label row.
2. Choose **Add condition** and pick a POV character, a Lore note (assigned to the scene,
   mentioned in it, or either), a Plotline, a Thread, a Promise or Payoff, a Tension range,
   or a Binder status. Add more conditions and choose **Match all** or **Match any**.
3. Check the live count of matching scenes, then choose **Apply lens**.
4. Select the project or a folder as usual: the stack shows only its matching scenes, in
   their usual order, with their chapters and acts.
5. To change the lens, click the lens pill beside the button; its `×` clears the lens.

To reuse a lens, choose **Save criteria**, name it, and keep it for **This project** or,
in a Series, **This Series**. Saved lenses appear as pills at the bottom of the dialog:
click one to apply it, or use **Manage presets** to edit or remove them. The Scene
overview and Chapter overview filters use the same dialog and presets. A Timeline's
**Filter** uses the same dialog with presets of its own.

A lens never changes your notes. The project card still shows the whole manuscript's
totals, and right-click actions such as statuses, snapshots, and Trash act on the real
folders, including scenes the lens hides. Dragging is turned off while a lens is active.
A scene you open from elsewhere, or create while the lens is on, stays visible with a faint
eye marker until you change the lens. Saved lenses are kept; an applied lens is cleared
when you switch projects or restart Obsidian.

### Track revision status

1. Open **Settings → Saga → Binder statuses** to customize status names, icons,
   and colors.
2. Right-click a scene or folder and open **Status**.
3. Toggle one or more statuses, or choose **No status**.

Statuses apply to the selected rows; a folder's status does not assign statuses to
its descendants. Removing a status that items still carry asks for confirmation first,
because it is cleared from all of them.

### Save and restore snapshots

1. Right-click a scene, folder or multiselection and choose **Create snapshot**. On the
   project card it saves the **whole manuscript**: every scene and folder, including any
   hidden by a Narrative lens. The Snapshots workspace has the same **Snapshot whole
   manuscript** button.
2. Add an optional label and confirm.
3. To restore, right-click the target and choose **Restore from snapshot**.
4. Choose a snapshot (the newest are listed first, named by item, label, scope and time;
   older in-vault snapshots follow), then confirm.

The confirmation offers **Save the current text as a snapshot first**, unchecked by
default; check it to be able to undo the restore by restoring that snapshot. Either way
Saga copies the current text first and puts it back if the restore fails. A restore keeps
the target's name and path; a folder or the whole manuscript gets exactly the snapshot's
contents, including removing items added since. Snapshots preserve files, not Saga
settings or comments; they are not a complete vault backup.

A snapshot changed outside Saga (by another program) can be read and copied but is not
restored. A snapshot whose record is damaged is listed as unavailable with its location.

### Review changes since a snapshot

1. In the manuscript stack, click the **Snapshot review** button (history icon) in the
   view header, or run **Snapshot review: turn on or off**.
2. Choose the snapshot to compare with. It stays chosen while you move around the
   book and is forgotten when you switch books.
3. Choose how to see the changes:
   - **Margin** (default): a green bar beside added or changed lines, a red dot where text
     was removed, a dotted grey rule for a formatting change.
   - **Inline**: added text tinted green, removed text struck through in red (it is not
     part of your text and is never copied with it), formatting changes underlined dotted.
   - **Original**: the snapshot's text, formatted like the stack and read-only. You can
     select and copy it. Choose Margin or Inline to return to your text exactly as you left it.
4. **Prose** compares the readable text (link syntax is ignored); **Markdown** compares
   the exact source, including formatting and links.
5. Use the arrows to step through the differences. Pills show the count and any scenes
   the snapshot does not cover.

If Harper is enabled, it is turned off for the stack while review is on, so its marks
don't compete with the review marks. A **Harper checking** button appears beside the
Snapshot review button to turn it back on for the stack; closing review restores Harper.

Scenes are matched by their scene ID, so renamed and moved scenes still match. Against a
whole-manuscript snapshot, a scene added since (including the new half of a split) is
marked as an addition and counted as a new scene. A scene without an ID, or one outside
a scene or folder snapshot, is shown as not in the snapshot rather than as new.

### Recover a passage

Open a difference by clicking its margin mark, by Ctrl-clicking (Cmd-clicking on macOS)
a marked passage, by clicking removed text, or by right-clicking it and choosing
**Inspect difference**. The popover shows the earlier and current wording and offers:

- **Remove addition**, **Recover passage**, **Restore original wording** or **Restore
  original formatting**, depending on the change. It applies at once and Ctrl+Z undoes it.
- **Copy text from the snapshot**, always.

A recovery is not counted in Writing History, and neither is its undo or redo. Some
changes are copy-only, with the reason shown: a passage containing a link (it may point
elsewhere now), a change that cuts through other formatting, a scene whose file uses
Windows (CRLF) line endings, a snapshot changed outside Saga, and older in-vault
snapshots.

### Manage and compare snapshots

Open **Snapshots** from the project card's menu, **Review snapshots** on a scene, folder
or selection, or the **Open snapshots** command.

- Search and filter the archive; select a snapshot to **Preview** its text in captured
  order (find scenes, go to a scene, copy) or **Compare** it.
- **Compare** sets the snapshot against the current manuscript (including unsaved edits)
  or another snapshot. The table lists every scene under its folders with its changes
  (modified, added, removed, renamed, moved, reordered, not covered) and word counts.
  Click a scene for the two versions side by side; **Back to all scenes** returns.
- **Review in manuscript** opens the stack with review on and that snapshot chosen.
- **Edit label** changes the label and description; **Delete** asks first and follows
  Obsidian's **Deleted files** setting. If the system trash refuses a snapshot, Saga asks
  whether to delete it permanently instead.

### Where snapshots are kept

New snapshots are kept in `.saga/snapshots/<project ID>/` at the vault root, one folder
per snapshot with a `manifest.json` record and the copied files in `content/`. The files
are ordinary Markdown you can open in any text editor.

- Obsidian does not show or index folders whose names start with a dot, so renames, link
  updates, search and other plugins never change your snapshots.
- **Obsidian Sync does not sync folders whose names start with a dot**, so snapshots stay
  on the device where you took them. Other sync and backup tools may skip hidden folders
  too; check yours if you rely on it.
- The folder stays when Saga is uninstalled.
- Snapshots taken before this storage are still in the `Snapshots` folder beside the
  manuscript root and keep working. Moving them into `.saga` by hand hides them from Saga.

### Cut scenes and chapters from the manuscript

Cut material you want to keep, but not in the book, without moving or trashing it.

1. Right-click a scene, folder, or multi-selection and choose **Cut from manuscript**.
   A cut row has a faint, struck-through title and a small scissors icon. Everything
   inside a cut folder is cut with it.
2. Keep working on it as usual: it stays in the Binder, opens in the manuscript stack,
   and keeps its Planning cards, Timeline Events and Knowledge records.
3. To bring it back, right-click it and choose **Return to manuscript**.

Cut scenes don't count toward the book: they're left out of exporting the entire book,
word totals and goals, Project and Series statistics, and Pacing. Exporting a Binder
selection includes the cut scenes it covers and warns you. A cut chapter has no
chapter number, and the chapters after it are renumbered; Timeline Events in it keep
their connection, show a scissors marker, and get their chapter number back when
the chapter returns. Nothing is renamed, copied, or deleted.

### Move items to Trash

1. Right-click a scene, folder, or multi-selection and choose its Trash action.
2. Review the confirmation and approve the move.
3. To recover content, find it in Saga's project-specific folder under **Trash**
   beside the manuscript root, then move it back with Obsidian's File explorer.

This Trash is a vault folder, separate from the operating system's Recycle Bin.
The manuscript root itself cannot be moved to Trash from the Binder.

### Split and merge scenes and chapters

1. To split a scene, place the cursor where the new scene should begin (or select text: the split happens at
   the start of the selection), right-click, and choose **Split scene from here**. This works in the continuous
   manuscript editor and in a scene opened as an ordinary note.
2. To start a new chapter at that point instead, choose **Split chapter from here**. The rest of the scene and
   the chapter's later scenes move into a new chapter right after the current one.
3. To merge, select consecutive scenes, or consecutive chapter folders, in the Binder, right-click the one that
   should remain, and choose **Merge N scenes** or **Merge N chapters**.
4. If the change affects connected material, such as Timeline events, Lore History, Knowledge, comments, the
   planning Canvas or conflicting scene properties, a review lists what will change and asks for any choices.
   **Cancel** changes nothing.
5. Choose **Undo** on the notice that follows, or later **Undo last manuscript restructuring** from the
   project card's menu or the command palette.

New items keep the original title with **(New)**, then **(New 2)** and so on. Your prose is not rewritten,
apart from links updated to point at their new places: a split divides it exactly, and a merge joins the scenes
in Binder order with a blank line between them.
Merged scenes and emptied chapters move to the project's Trash, and links, events, and other connections move
to the item that remains. A split divides a scene's word goal between the two scenes; a merge adds the goals
together. Undo is available for the latest change in each book, even after restarting
Obsidian, until you make another one; it refuses rather than overwrite text you changed in the affected
scenes since. If Obsidian closes during a change, Saga tells you at the next start: open the book and run
**Review interrupted manuscript restructuring** to roll it back or complete it.

### Export to HTML

1. Right-click a folder and choose **Export Manuscript to HTML**, or choose
   **Export selection to HTML** for a multi-selection.
2. Choose the destination folder in the vault and complete the export dialog.
   If a file with that name already exists, Saga asks before replacing it; choose
   **Cancel** to keep it and enter another name or folder.
3. Open the exported HTML for reading, sharing, or further conversion.

Exports follow manuscript order. Internal links become readable text rather than
Obsidian-only link syntax. The export uses the text you see, including edits not saved yet. If
a scene can't be read, or it is open twice with different unsaved text, the export stops and names
the scene; nothing is written. With a Narrative lens active, only the scenes the Binder shows are
exported.

### Export (advanced)

Compile a book or part of it into one DOCX, PDF, EPUB, HTML, Markdown, or plain-text file.

1. Right-click the project card, a folder, a scene, or a multi-selection and choose
   **Export (advanced)…**.
2. Check **Scope**: the selection, or **Entire book**. From the project card with a Narrative
   lens active, choose **Shown by the Narrative lens** or **Entire book**. A selection always
   exports what the Binder shows for it. Click the list button beside the scope to see every
   folder and scene the export will contain.
3. Choose a **Preset** and **Format**. **Standard manuscript** is a submission-style Word
   document (12 pt Times New Roman, double spacing, one-inch margins, page numbers and the
   `Surname / TITLE / page` header); **Reading copy** is a PDF, **Ebook** an EPUB, and
   **Clean manuscript** a Markdown file.
4. Adjust **Structure** (chapter headings, chapter label, Part headings, scene titles,
   scene separator), **Book** (title page, word count, front and back matter, cover, highlight
   colour, contents) and, for DOCX and PDF, **Page layout** (page size, margins, font, spacing,
   indent, chapter page breaks, page numbers, and the running header). Only options the format
   uses are shown.
5. Fill in **Book details** once: title, author, contact lines, language, and front and back
   matter notes (for example a dedication or acknowledgments note kept outside the manuscript).
   They are saved with the project.
6. Choose **Export…**, then the file name and folder in your system's Save dialog. Progress
   shows in the dialog; **Cancel export** stops before anything is written.

Changes apply to this export only. A preset remembers the format, headings, separators, and page
layout. Use the `…` menu beside the preset to **Save as new preset**,
or to **Update** or **Delete** one of your own presets; the dialog reopens on the last preset
you used. Chapters come from your folders and keep their book-wide numbers in an excerpt. A
folder named like `Chapter 7 The storm` is not given a second "Chapter 7" line. Comments,
properties, block IDs and link markup are left out, images are embedded in DOCX, PDF, EPUB
and HTML, and anything Saga had to simplify is listed in the completion notice. Exporting never
changes your notes, and an export that can't read a scene stops rather than saving an incomplete file.

Saga refuses to save inside Obsidian's configuration folder, to replace a note or one of its
own files, or to create Markdown inside your manuscript, Lore or Planning folders, where it
would be picked up as content. Different word processors and PDF viewers can lay out the
same file slightly differently.

## Scene overview

### Open the overview

1. Right-click the Binder's project card and choose **Scene overview**.
2. Use **Metadata**, **Planning**, **Narrative**, or **Revision** at the top right to switch tabs.
3. Use **Columns** to hide or show columns; Saga remembers them for each tab.

The table shows the whole manuscript in Binder order. Click a folder's arrow to
collapse it, and double-click a scene to open it in the manuscript.

### Find and select scenes

1. Type in the search field to match scene titles, folder titles, or shown values.
2. Choose **Filter** to add conditions such as a POV character, a Lore note, a
   Plotline, a Thread, a Promise, Tension, or a Binder status, then **Apply filter**.
3. Choose **Missing** to show only scenes without a value, such as no POV character
   or no word goal.
4. Click a scene to select it, `Ctrl`-click to add or remove one, and `Shift`-click
   to select a range. Click a folder to select all of its scenes, including those
   in collapsed folders.

The overview's filters and selection never change the Binder or the stack.

### Edit several scenes

1. On **Metadata**, select scenes, then choose **POV**, **Characters**,
   **Locations**, **Lore**, **Plotlines**, or **Status**.
2. Choose what to do: fill missing, set, or clear a POV character; add, remove, or
   replace other values; or apply or remove statuses.
3. Choose the values, review how many scenes will change, then choose **Apply**.

Other values in each scene are kept, and links that no longer point to a note are
never removed. If a scene can't be changed, for example because it is busy in an
editor, Saga lists it with the reason and updates the others.

### Plan scenes

1. On **Planning**, click a scene's **Summary**, **Goal**, **Conflict**, or **Outcome** and type.
   Press `Enter` or click elsewhere to save, `Shift+Enter` for a new line, and `Escape` to cancel.
2. Click a scene's **Tension** to choose a value from 1 to 10, or **Not set**. To change
   several scenes, select them and choose **Set tension**.

These are the same fields as in the Plot panel, saved in each scene's properties. If a
scene changed while you were typing, Saga keeps your text in the cell and lets you choose
**Save my text** or **Use saved text**.

### Track word goals

1. In **Narrative**, choose **Project goal** for the book, click a folder’s goal
   cell for that folder, or click a scene’s goal cell for one scene. To change
   several scenes, select them and choose **Set word goal**.
2. Enter a word count and save it, or choose **Clear goal**. Each target is independent.

An explicit project or folder goal counts all saved words in scope, even under a filter.
The target icon marks a folder’s own goal. A sigma (Σ) marks the total of its
scene goals, with progress from those scenes. Clearing the folder goal restores
that total. Hover for counts, coverage and remaining words. Choose **Set goal**
when the folder has neither target.
The same tab shows each scene's plot point assignments, Plotlines, Threads, Promises
and Payoffs. Click a **Plot points** pill to open that beat.
A whole-chapter assignment appears on the folder row, and muted on each of the chapter's
scenes, which it covers too.

### Track revision passes

Revision passes are your own editing passes, such as Structure, Dialogue, Line edit, or
Proofread. They are separate from Binder statuses and don't have to be done in order.

1. On **Revision**, choose **Manage passes**. Add passes by name, or choose **Add suggested
   passes** for Structure, Continuity, Dialogue, Line edit, and Proofread.
2. Turn on **Modified since review** for a pass if you want to see when a completed scene's
   prose has changed since you marked it. Formatting, link markup, and hidden properties
   never count as a change.
3. Click a scene's cell to mark that pass complete or not reviewed. Click a folder's cell, or
   choose **Mark passes**, to mark the selected scenes, the scenes shown, the whole manuscript,
   or a whole chapter at once. Saga shows what will change before anything is saved.
4. Folders show how much of each pass is done, and the summary row shows overall progress.
   **Incomplete** shows only scenes that still need a pass.

In a Series, passes can belong to the Series and apply to every book; each book keeps its own
progress and can hide a Series pass it doesn't use. Project and Series statistics show the
same progress.

## Chapter overview

### Open the overview

1. Right-click the Binder's project card and choose **Chapter overview**, or run
   **Saga: Open chapter overview**.
2. Use **Planning**, **Narrative**, or **Progress** at the top right to switch tabs.
3. Use **Columns** to hide or show columns, and the search field to find a chapter by
   its title, its planning text, or an ending type such as `cliffhanger`.

The table lists your chapters in Binder order under their Acts, including chapters that
have no scenes yet. Create, rename, and move chapters in the Binder; the table follows.
Double-click a chapter's name to open it in the manuscript. **Open planning canvas**, at
the top right of this and the Scene overview, shows the project's Planning Canvas.

### Find chapters

1. Choose **Filter** to show only chapters with a certain ending type, emotional tone, or
   plot point, or chapters with a scene that matches, such as a POV character or a Thread.
   With several conditions, choose **Match all** or **Match any**, then **Apply filter**.
2. Choose **Missing** to show only chapters without a value, such as no hook.
3. Use **Save criteria** in the filter to keep conditions you use often.

The Binder isn't filtered.

### Plan your chapters

1. On **Planning**, click a cell and type. Press `Enter` or click elsewhere to save,
   `Shift+Enter` for a new line, and `Escape` to cancel.
2. Use **Purpose**, **Hook**, **Ending**, and **Change** to answer the question shown in
   each empty cell. All of them are optional.
3. Point at an **Ending** cell to choose its type. Equal types line up, so you can see
   when several chapters in a row end the same way.
4. Choose an **Emotional tone** from the list, or type your own.
5. Open a chapter with its arrow and choose **Add idea** to note something for it.

These texts are kept on the chapter's group on the Planning Canvas, and each idea is an
Idea card connected to that group. The Canvas doesn't need to be open. A chapter without
a group gets one when you first save something for it. The same fields are in the Plot
panel when you select the chapter on the Canvas.

### Follow storylines by chapter

**Narrative** shows the plot points, Plotlines, Threads, Promises and Payoffs, and POV
characters of each chapter's scenes. Point at a value to see which scenes it comes from.

Choose the plus under **Plot points** to assign a plot point to the whole chapter, which
gives it to every scene in the chapter. The chapter's own plot points have an `×` to remove
them. Muted ones belong to single scenes; change those on the scene.

### Track progress

**Progress** shows each chapter's status, scenes, words, and word goal. Click a status or a
goal to change it, or choose **Project goal** for the whole book.

## Continuous manuscript editor

### Write across scenes

1. Select a folder or several Binder items to open them as a manuscript stack.
2. Allow the selected scenes to load; every selected scene loads automatically, with
   no lazy loading as you scroll. A large selection can take a few seconds, but once
   loaded you can scroll, search, and jump anywhere in it without anything reloading.
3. Write in any scene. Saga saves each scene to its original Markdown note.
4. Use arrow keys at scene boundaries to move to the neighboring scene, or click
   its text. Blank space beside scene dividers also lets you enter adjacent scenes.
5. Follow word and character totals and the active scene in the status display.
   Selecting text shows its word count in parentheses after the active scene's total.

Typing `...` inserts an ellipsis (`…`) in stacked scenes and ordinary manuscript
notes. Pasted and existing text is left unchanged.

Internal links show as their readable text while you write, and raw HTML, for example
from a template, renders in place.

The stack edits note bodies. Use the scene's ordinary note for its properties.
Other plugins that require Obsidian's native editor may need that ordinary note too.

### Show note properties

1. Open a manuscript scene as an ordinary note, using the Binder's middle-click
   action if you want to keep the stack open.
2. Use the note header's properties visibility action to show or hide its frontmatter
   in supported reading/editing modes.
3. Use Obsidian's native Properties editor for metadata, or Source mode for raw YAML.

### Find and replace in the stack

1. Focus the manuscript and press `Ctrl+F`. The search covers every scene in the stack,
   including unsaved edits, and matches the text you see, so link labels count but hidden
   link targets don't.
2. Type a query and use the next/previous arrows, or `Enter` and `Shift+Enter`, to move
   through matches across scenes. `Alt+Enter` highlights all of them.
3. Turn on **Match case**, **Whole word**, or **Regular expression** as needed. **Search
   in** limits the search to narration or dialogue, and **Include hidden link text** also
   finds link targets (for finding only; they can't be replaced).
4. To replace, click the chevron (**Show replace**) to open the Replace row, or run
   **Saga: Find and replace in manuscript**, which has no hotkey until you assign one.
   `Ctrl+H` belongs to Obsidian's own editor and doesn't reach the stack.
5. Type the replacement. **Replace** changes the current match and stays on it so you can
   check the result; press it again to move on. The swap arrows exchange the two fields.
6. **Replace all…** opens a review listing every change by scene. Uncheck any you want to
   keep, then choose **Replace N**.
7. Press `Escape` to close the bar and select the current match.

With **Regular expression**, `$1`, `$<name>` and `$&` in the replacement insert captured
text. **Preserve case**, in the sliders menu, follows the case of each whole-word match.

**Links.** The sliders menu also sets what happens to a match inside a link: **Preserve
links** (the default) changes the wording and keeps the link, **Remove links** keeps the
new wording without the link, and **Skip links** leaves linked matches alone. You can change
it in the review too. A replacement never points a link somewhere new.

Saga refuses a match it can't change safely, such as one that crosses formatting or would
detach a comment, and shows the reason. **Replace all** waits until every scene has loaded.
**Undo last replacement**, the undo button in the Replace row, reverses your latest
replacement or **Replace all**, even after you have moved to another note; each scene also
keeps its ordinary `Ctrl+Z`. Replacements count as writing in Writing History, and undoing
them the same day takes them back out.

Find and Replace works on the stack. In a scene opened as an ordinary note, use Obsidian's
own search and replace.

### Adjust the writing surface

1. Open **Settings → Saga → Manuscript presentation**.
2. Set **Manuscript width** and toggle **Paragraph indents** as preferred.
3. In **Typewriter Scrolling**, enable typewriter-style
   positioning and choose a **Vertical anchor**.
4. Continue writing: positioning follows edits, while manual scrolling and caret
   movement remain under your control. The anchor applies to the whole stack,
   including when you write in later scenes.

These options change presentation, not the text stored in your notes.

### Use separate windows

1. Drag the manuscript stack's tab, the Binder's tab, or both out of the main window,
   or choose **Move to new window** from a tab's menu. They can also share one window
   side by side, for example with **Split right**.
2. Write, format and review as in the main window. The writing rails stay on the stack
   while you use the Binder or open side panels.
3. Side panels such as Comments, Plot and Lore Details open in the main window's
   sidebar and follow the stack.

- Clicking a tab in the main window moves the writing rails and side-panel context to that
  tab, as switching tabs does. Click back into the stack to return them.
- In its own window the Binder works as usual, including dragging. A scene that is not
  in the stack opens in the main window's current tab.
- Word and character totals appear only in the main window's status bar.

### Insert a template

1. Enable and configure Obsidian's **Templates** core plugin.
2. Right-click in an editable stacked scene and choose **Insert template**.
3. Select a template. Its body is inserted at the selection or right-click position.

Use Saga's scene context menu for the stack; the core Templates command targets
native Markdown editors. Template properties are not inserted into a stacked body.

## Formatting and prose analysis

### Format your writing

1. Focus a manuscript note or stacked scene and select text where needed.
2. Use the Formatting rail at the left edge of the writing area for headings, bold,
   italic, strikethrough, underline, highlight, lists, checklists, indentation, undo,
   or redo.
3. Use **More headings** for additional heading levels, or **Clear formatting**
   to remove supported formatting from the selection.

The Analysis rail sits at the right edge, beside the scrollbar. When the margin beside
your text is too narrow for a rail, it retracts to a slim handle at the edge so it never
covers your writing. Hover the handle for half a second, or click it, to show the rail;
it retracts again shortly after you leave it. With the keyboard, Tab to the handle and
press Enter or Space.

In the stack, `Ctrl+B` and `Ctrl+I` toggle bold and italic. These fixed shortcuts
do not follow remapped Obsidian hotkeys.

### Review prose

1. Open a manuscript note or a folder's manuscript stack.
2. Open the Analysis rail's **Highlighting** menu and turn on sentence length,
   paragraph length, dialogue, passive voice, filter words, show-versus-tell, or
   **Word watcher**, which marks `-ly` adverbs and your own forbidden words.
   **Clear all** turns them off again.
3. Open **Editorial** from the Analysis rail. In a stack it analyzes the selected scenes
   together.
   - **Metrics** covers readability, sentence and paragraph structure, vocabulary,
     dialogue and narration, stylistic candidates, and punctuation. Hover a value for its
     definition.
   - **Prose** has **Vocabulary**, **Sentence starters**, **Sentence rhythm**, **Dialogue**,
     and **Sensory language** reports, which you can narrow to narration or dialogue.
     Every occurrence opens the exact text.
   - **Consistency** and **Style sheet** are described in
     [Style sheets and Consistency](#style-sheets-and-consistency).
4. Open **Echo Finder** to review repeated **Words** and **Phrases**, either **Nearby**
   or across all occurrences on the page. Click a word to highlight it in the writing
   surface and list its occurrences.
5. Adjust length thresholds under **Sentence & Paragraph pacing**, and word lists
   under **Lexicon Lists**, in Saga Settings.
6. Right-click a flagged adverb and choose **Ignore adverb** to add an exception.

Passive-voice and show-versus-tell highlights are English review suggestions.
They do not rewrite your prose or determine whether a sentence needs changing.

## Style sheets and Consistency

A style sheet records the conventions you've chosen for a book: spelling, how titles
and numbers are written, punctuation, preferred terms, and exceptions. **Consistency**
lists the places where your text varies or departs from those choices. Neither changes
your prose unless you choose a replacement.

### Keep a style sheet

1. Open **Editorial** from the Analysis rail and choose **Style sheet**. It shows the
   conventions in effect for the active book, and lists those not set.
2. Choose **Manage style sheet…** to change them.
3. Under **General**, set **Spelling** (British or American), **Titles without a name**
   (capitalized or lower case), and **Spell out numbers below** a number you choose.
4. Under **Punctuation**, choose double or single quotation marks for dialogue, curly or
   straight quotation marks and apostrophes, and your ellipsis and dash forms. The
   serial (Oxford) comma can be recorded for reference; Saga doesn't check it.
5. Under **Terminology**, add a preferred form and the variants to flag, such as *grey*
   instead of *gray*. **Match case** also flags other capitalizations of the preferred form.
6. Under **Exceptions**, add forms that are always acceptable. An exception can be limited
   to sentences containing some text, or can record that two similar names belong to
   different people (*Billy* and *Milly*).

Choosing single quotation marks for dialogue also changes what dialogue highlighting,
Editorial, Echo Finder, and Find's **Search in** treat as dialogue. Typing `...` still
becomes `…`; if your style sheet prefers another ellipsis, Consistency reports it.

In a Series, the Series has a style sheet of its own that every book follows. In **Manage
style sheet**, choose **This project** or the Series to edit either. A book can
**Override** or **Disable** a Series rule for itself, and **Clear override** follows the
Series again. A book that joins a Series keeps its own rules. A book that leaves stops
following the Series; its overrides are kept but no longer used.

### Give characters their own style

A character style sheet records how one character speaks and narrates: what they call
people and things, forms only they use, a spelling, title, or number convention that
differs from the book's, and words they never use.

1. In **Manage style sheet**, open **Characters** and choose **Add character…**. This
   book's POV characters are offered first.
2. Set **Spelling**, **Titles without a name**, or **Numbers** where the character
   differs from the book, or **Any (not checked)** to check none of them in their voice.
3. Add **Terminology** (*Mum*, not *Mother*), **Avoid** for words they never use, and
   **Exceptions**.
4. Limit a rule to the character's narration or their dialogue where needed, for a
   narrator who writes *Eleanor* while the character says *Mum* aloud.

A character's rules apply in their voice: the narration of scenes where they are the POV
character, and dialogue Saga attributes to them. Saga attributes dialogue only from tags
in the same paragraph, such as *Mara said*, or *I said* in that character's POV scene.
Dialogue with only action beats, a pronoun tag (*she said*), or a name several characters
share belongs to nobody, and only the book's general rules apply there. Every finding in
a voice says how Saga worked out the speaker. In a voice the character's rules come
first, so a character who prefers *color* isn't flagged by the book's British spelling.

The **Style sheet** tab lists each character's sheet and where it applies; its filter
icon applies a Narrative lens showing that character's POV scenes. In a Series, a
character sheet can belong to the Series, and a book can adjust it with **Change for this
book**. A sheet follows its character's note when you rename or move it. If the note is
deleted, the sheet is kept and marked **Character note missing**; use **Choose
character…** to assign it to another note.

### Check consistency

1. Open **Editorial** and choose **Consistency**. It checks the same text as the rest of
   Editorial: the stack (narrowed by a Narrative lens if one is active) or the open
   manuscript note.
2. Review the findings, grouped by category: terminology, spelling, capitalization,
   compound words (*firelight*, *fire-light*), punctuation, numbers, and Lore names.
   - A **Variant** means the text uses several forms and your style sheet doesn't say
     which you prefer. Saga never decides by which form is more common.
   - A **Deviation** goes against a rule in your style sheet.
3. Expand a finding to see its forms, counts, and occurrences. Click an occurrence to
   show it in the manuscript.
4. Act on it:
   - **Set as preferred…** turns a form into a style sheet rule, and **Allow variants…**
     records an exception. In a Series, or where the forms occur in a character's voice,
     you choose which style sheet receives it.
   - The replace icon at the end of an occurrence fixes just that occurrence; for a
     variant, you choose the form.
   - **Replace all N…** corrects every occurrence of a deviation after the same review
     as Find and Replace. **Open in Find** fills in the Find bar instead (not for findings
     in a character's voice).
   - **Ignore** hides a finding until you switch projects.
5. **Undo last replacement** reverses your latest correction.

For Lore, Saga reports a title or alias written with different capitals, and a
capitalized word one or two letters away from a Lore name (*Nilly* for *Billy*). If they
really are different names, choose **Different names…**. Saga never corrects these on
its own. Corrections follow the link handling of Find and Replace, so a corrected word
inside a link keeps its link by default.

Consistency's word lists (British and American spellings, compound words, and titles) are
English and deliberately cautious. Recognizing single-quoted dialogue is a best guess: a
plural possessive such as *the boys' toys* can end a passage early.

## Comments

1. Select text in a manuscript note or stacked scene.
2. Right-click and choose **Add comment**, or use the Comments panel's add button.
3. Write the comment body. Press `Enter` to commit; use `Shift+Enter` for a new line.
4. Open **Comments** from the Analysis rail to see the current note's or stack's
   comments, with their scene and chapter context.
5. Click a comment to reveal its passage; hover highlighted prose for a preview.
6. Select a comment and use **Remove selected comment** to delete it.

To go from the manuscript to a comment, right-click its commented text and choose
**Open comment**: the Comments panel opens with that comment's card selected.

Cards are listed in manuscript order and show when each comment was created.

- **Resolve** a comment with its check button. It is kept, leaves the **Open** list
  and is no longer highlighted in the manuscript; **Reopen** it from the **Resolved**
  or **All** list.
- **Open / Resolved / All** chooses which comments are listed. It never changes them.
- The **eye** button hides or shows comment highlights in the manuscript. Comments,
  the list and navigation work the same while they are hidden; the choice is remembered.
- Pick a **color** dot to tint a comment's highlight and card; the first dot returns
  to the default.
- Cards start collapsed to their quote, location, status and first line. The
  **chevron** expands one to edit it, and expanded cards stay expanded after a reload.
- **Unavailable** means the commented text was deleted or can no longer be located
  with certainty. The comment is kept: select the new text in the manuscript and
  choose **Reattach to selection**. Undoing the deletion restores it by itself.
  **Note missing** marks a comment whose note was deleted; it is listed while the
  manuscript stack is open and can be reattached the same way.

Comments are stored in Saga settings, not in the Markdown prose. Include Saga data
in backups; restoring a file snapshot can leave a comment's passage unavailable.

## Dictionary and Thesaurus

1. Select a word or phrase in the writing surface.
2. Right-click and choose **Dictionary** or **Thesaurus**.
3. Read the sidebar result, or use its browser-opening action if the embedded
   page is unavailable or cramped.
4. To change sites, edit the URL templates under **Settings → Saga → Dictionary
   and thesaurus**. Each must contain `{query}`; use reset to restore a default
   (Wiktionary and WordHippo). From Obsidian 1.16, a site that does not allow other
   pages to show it stays empty in the sidebar. Use its browser-opening action, or
   choose another site.

Analysis rail buttons also open these panels. Lookups load the configured website;
selected query text is sent to it. See [privacy and external access](README.md#privacy-and-external-access).

## Projects and Series

### Switch projects and choose covers

1. Use **Settings → Saga → Active project** to choose a book.
2. Within a Series, use the Binder's book ribbon to switch between its members.
3. Expand a project's Settings card and use **Cover image** to choose a vault
   image or import one from your computer (up to 60 MB).
4. Remove the cover through the same setting when desired; removing its association
   leaves the image file in the vault.

The Binder's project card shows the cover and the project's totals.

### Share a world across books

1. In Saga Settings, choose **Add series** and name it, then configure its shared
   **Lore root** and optional **Planning root**.
2. Set each book's **Series membership** to that Series and choose its **Series order**.
3. Review each book's effective roots. Manuscripts stay separate; members use the
   Series Lore and Planning roots.
4. Configure shared Lore types and Timeline categories in the Series card.
5. Use the Series versions of Timeline, Plotlines, Lore explorer, and Statistics
   to explore the books together.

A standalone project's **New series** action can explicitly transfer its existing
standalone Lore to a new Series. Joining an existing Series does not automatically
merge the old Lore or Maps into it.

### Leave or remove a project

1. Before leaving a Series, choose **Standalone Planning root for leaving Series**
   in the project's card.
2. Change **Series membership** to **Standalone** and review the resulting roots.
3. To remove configuration, use **Remove project** and confirm. Vault files remain in place,
   but the project's Saga settings and its comments cannot be restored. Comments belong to
   their book: a new project that reuses the same folders starts without them.
4. Remove or reassign all members before removing a Series. **Remove series** also asks
   for confirmation.

Changing membership can move project planning files. It does not copy shared Lore
or Maps into a standalone project; check what the book should use afterward.

## Lore and internal links

Any Markdown note inside the project's Lore root is Lore. It needs no special format;
Saga reads its properties and adds its own panels around it.

### Create Lore from prose

1. Configure a Lore root for the active project or its Series.
2. Select a name or phrase in a manuscript scene, right-click, and choose **Add lore**.
3. Choose an existing destination folder inside the Lore root, a title, and a Lore type.
4. Choose a template if available, then fill in its properties and heading content.
5. Review book applicability when working in a Series and create the note.

After successful creation, Saga links the selected words to the new note while
preserving their visible wording. To add another name for existing Lore, select
the wording and choose **Add alias** instead.

### Configure types and templates

1. Edit **Lore types** in the standalone project or owning Series card.
2. Add or configure types and their associated properties to fit your world.
3. Set **Settings → Saga → Add lore templates → Templates folder** to a vault folder
   containing Markdown templates.
4. Add **Exact-folder assignments** to offer particular templates for a destination.
   Assignments do not extend automatically to subfolders.
5. Use **Configure history defaults** for a chosen template if new Lore should
   start with particular historical fields enabled.

### Edit Lore details and images

1. Open a note inside the active Lore root. **Lore Details** opens in the sidebar.
2. Set its type and available type-specific properties, or edit ordinary note properties.
3. Type `[[` in supported text or list properties to choose a linked note.
4. Use **Add property** for an existing vault property; create new property names
   in Obsidian's native Properties editor.
5. Use the gallery controls to select vault images or import computer images,
   and manage the note's displayed images.
6. Pin the panel if you want it to stay on that note while navigating elsewhere.
7. In a narrow panel, a thin orange line beside the **Lore details** heading means that some
   buttons don't fit. Scroll over the buttons to reach them, or widen the panel. Plot does the same.

The panel's **Relationships** section lists the note's
[Lore relationships](#lore-relationships).

### Browse a Lore image gallery

1. Use **Add image** to import images or associate an existing vault image.
   Computer images can be up to 60 MB each; a larger one stops that import, and
   nothing is copied.
2. Use the arrows beneath the displayed image to cycle through linked images.
3. Open **Image gallery** for thumbnails; select one and use **Set active** to
   choose the displayed image.
4. Use the gallery's unlink action to remove an association. Image files remain
   in the vault.

### Set book applicability

1. Open a Series Lore note and find **Lore scope** above the note body.
2. Choose **Series-wide**, toggle the relevant book buttons, or choose **Unclassified**.
   Expand the scope row if some choices are hidden.
3. Review unclassified notes before expecting automatic linking or project-scoped
   views to use them.

Series-wide Lore uses an empty `saga-books` list. A missing property is unclassified
in a Series; it does not mean all books. Standalone Lore without that property is
available to its standalone project.

### Link and review manuscript mentions

1. Enable **Automatic lore linking** in the project card to link matching titles
   and aliases after editing pauses.
2. Use status-bar controls to pause or cancel a running job when needed.
3. Open **Internal links** from the Analysis rail and choose **Scan active view**
   to scan the current note or stack explicitly.
4. Expand an **Active links** card to reveal occurrences. Click one to show its
   passage or use **Open** for the linked note.
5. Use **Unlink** to remove markup while keeping the words, or **Unlink and keep
   unlinked** to prevent that occurrence from being linked again.
6. Review **Issues** for ambiguous or inapplicable matches; choose a candidate
   for one occurrence, or use the offered manuscript-specific remembered choice.
7. Review kept-unlinked occurrences and choose **Allow linking** to remove an exclusion.

The panel's pause toggle controls automatic linking for the current session.
An ordinary **Unlink** may be linked again later. Right-clicking a link and choosing
**Review/remove link** opens the review panel before any removal.

**Clear Lore links**, the unlink icon beside the pause toggle, removes the Lore link
markup from the current note or stack while keeping your exact wording. It asks first,
naming how many links and notes are affected, and pauses automatic linking. Links to
other notes and properties are left alone. There is no single undo: each note undoes in
its own editor.

When you rename or move a Lore note, Obsidian updates the links to it. Saga keeps the
words those links show in your manuscript unchanged, and tells you about any note where
it couldn't be sure. This works for renames made in Obsidian while Saga is running.

A link that uses only a name several notes share, such as `[[Beth]]`, is listed under
**Issues** as an **Ambiguous link**: Obsidian silently opens the first match, marked
**Opens now**. Choose **Link to this note** beside the right one; your wording is kept.

Obsidian's **New link format** setting decides whether updated links keep full paths.
Saga works most reliably with **Path from vault folder**. While another format is set,
Saga shows a **Link format** card under **Issues** and a note on **Automatic lore
linking** in the project card, each with **Use full link paths**, which changes the
setting only when you click it.

## Lore History

History records changes within the fictional story. Use [snapshots](#save-and-restore-snapshots)
for manuscript revision copies instead.

### Choose what changes over time

1. Open a Lore note and run **Saga: Configure history for this Lore note**.
2. Check the properties and headed sections that change through the story.
3. Leave shared, timeless information unchecked; it remains **Persistent**.
4. Review and apply the configuration.

### Save and position states

1. Use **New state** in Lore Details or History to capture a new state boundary.
   Later ordinary edits develop the current state; earlier tracked values are retained.
2. Open **History** from Lore Details or run **Saga: Open history for this Lore note**.
3. Open **States** and choose a saved state.
4. Use its assignment action to associate it with an Event, Scene, or Chapter.
   An unassigned state remains readable but has no invented story position.
5. Use **World time** or **Manuscript order**, the slider, and previous/next controls
   to browse what is known at a point in the story.
6. Use History's field or section edit controls to correct historical values;
   check which state the edit addresses before saving.
7. Choose **Back to note** to return to normal Markdown editing.

Persistent fields use the current note while browsing. Labels such as **Last
confirmed**, **Unresolved**, or **Needs repair** indicate limits in the available history.

### Reset or delete states

1. Open **History → States**.
2. Use **Reset** beside **Initial state** to replace its Historical values with the
   current note's values. Review the confirmation; newer states are kept.
3. Use a saved state's trash icon to delete it after confirmation. Deleting a past
   state leaves the current note unchanged.
4. Deleting the current state reverts the note's Historical fields to the latest
   remaining saved state in capture order, or Initial state if none remain.
   Persistent content stays current; review the named state before confirming.

Initial state cannot be deleted. To correct values instead, select a past state
and use its edit controls, or edit the ordinary note for the current state.

### Save Lore states with an event

1. Create a Timeline event and choose its Characters and Location.
2. Under **New lore states**, check only the notes for which you want a new state.
3. Review the selection and create the event.
4. For an existing event, use **New lore states** in Event Details.
5. Click an Event Details Lore-state pill to inspect that note's state at the event.

Selecting participants alone never creates states. Use the displayed repair action
if an interrupted operation needs attention before continuing.

## Lore explorer

### Browse and customize a Lore table

1. With Planning and Bases configured, run **Saga: Create Lore Explorer Base**
   and open `Lore explorer.base` in the project's planning folder.
2. Use the **Lore** tab, type chips, search, and available applicability filters
   to choose the notes shown.
3. Choose columns with **Properties**; sort, resize, and reorder columns to suit the table.
4. Select a note to preview its content and properties, or open its note or History.
5. Use **Save as a new view** to retain a named setup; **Update saved view** saves
   later presentation changes.
6. Run **Saga: Create Series Lore Explorer Base** for the shared Series view.

Saved views retain table presentation, not search text, book filters, or a historical
position. Member books can borrow views from the Series and its other members.

### Explore historical Lore

1. Open **Chronology** and choose **World time** or **Manuscript order**.
2. Choose **At a point** and move the slider to inspect tracked values at that point.
3. Choose **By lore** for one note's states and changes; select comparison states
   to inspect properties and prose side by side.
4. Choose **Compare**, select a note and fields to compare, then choose a saved
   state for each of the two columns. Use Previous/Next to inspect another note.
5. Use **Open history** to work with a note's underlying states.

**Not tracked** means the property has no historical tracking for that note;
the explorer does not substitute its current value as a past fact.

## Lore relationships

Lore relationships record how Lore notes are connected: family, friends and rivals,
members of an organization, who commands whom, who owns or made what. Any two Lore notes
can be related, whatever their type, and two notes can have several relationships at
once. Saga never works relationships out from your prose or links; you add each one.

Relationships are kept in Saga's own file in the Planning root, not in your notes, so
they don't appear in Obsidian's graph, backlinks, or Properties. The books of a Series
share them. The project needs a Planning root before you can save one.

### Add a relationship

1. Open a Lore note. In **Lore Details**, find the **Relationships** section and choose
   **Add relationship**, or the `+` beside a label to add another of that kind.
2. Choose the relationship as this note reads it. For a relationship with a direction,
   the choice sets it: *Parent of* makes this note the parent, *Child of* the child.
3. Choose the other note. Notes that apply to the active book are listed first.
4. Optionally add a description, and choose when it **Starts**: **From the start**,
   **At an Event**, or **At a Scene**.
5. Save it.

The section groups the note's relationships by label, with the related notes as pills.
Click a pill to open that note, or use its pencil to edit and its trash icon to delete.
A small mark after a name shows a note that doesn't apply to the active book.
Relationships that have ended are listed as **Former**. The section's icons open the
note in the Relationships workspace and the **Relationship types** dialog.

### Choose relationship types

Saga starts you with common types, such as *Parent of*, *Sibling of*, *Married to*,
*Friend of*, *Rival of*, *Mentor of*, *Member of*, *Commands*, *Owns*, and *Part of*.
Open **Relationship types** from the Relationships section to add, rename, recolour, or
remove types, or choose **New relationship type…** while adding a relationship.

- A **mutual** type reads the same from both notes, such as *Sibling of*.
- A **directional** type has a source and a target, such as *Mentor of*, with an optional
  reverse label, *Student of*, for the target's side.
- A **role** of Parentage, Partnership, or Hierarchy places the type in the Family tree
  and Hierarchy views.

A type's direction can't change while relationships use it. Create a type with the
direction you want and reassign them instead. Removing a type that is in use asks, for
each of its relationships, whether to delete it or move it to another type.

### Explore relationships

1. Choose **Relationships** in the Binder project card's menu, the **Open in
   Relationships** icon in Lore Details, or run **Saga: Open relationships**.
2. The workspace centres on one note and shows the notes related to it, out to the number
   of **Layers** you choose (1 to 4). A `+N` on a card counts relationships to notes not
   shown.
3. Switch between **Network**, **Family tree**, **Hierarchy**, and **List**.
4. Use **Find or centre a Lore note** to find a note in the view or centre on another.
   Double-click a card to centre on it, and use **Back** to return.
5. **Filter** chooses the relationship types, Lore types, and, in a Series, the books whose
   Lore is shown, and whether to show former relationships.
6. Select a card or a connection to see it in the panel at the right: open the note,
   **Centre here**, **Add relationship**, **Hide from view**, or edit or delete a
   relationship.

The surface works like a Canvas: drag across empty space to select cards, drag with the
right or middle button to pan, and use the wheel to zoom. Drag from the handle on a card's
right edge to another card to relate the two, or to empty space to choose the other note.
Drag Lore notes from the File explorer onto the surface to add them. **Arrange** lays the
cards out again, and **Labels** shows every connection's label. A view shows up to 150
notes.

**Family tree** places parents above their children and partners side by side, and
**Hierarchy** places superiors above the people and things below them. Generations and
levels come from your relationships: you can move a card along its row but not to
another row. Saga assumes nothing, so two parents of one child aren't treated as
partners. Notes in a loop, or without such relationships, are set apart below.
**List** shows the relationships of the current view, or **All relationships**, as a
table you can search, edit, and delete from.

### Save relationship maps

1. Arrange a view the way you want, click the **map** button in the toolbar, and choose
   **Save this view as a map…**.
2. A map keeps exactly the notes in it, with their positions in each view. Every
   relationship between them appears by itself.
3. In a map, the search adds a note. Select a card to **Remove from map**, or a connection
   to **Hide in this map**. The map button also offers **Rename map…** and **Delete map…**.

Removing a note from a map, hiding it, or deleting a map never deletes a note or a
relationship. **Delete relationship** removes the relationship everywhere, after you
confirm.

### Record how relationships change

A relationship holds from the start of the story until you record a change.

1. Edit the relationship in Lore Details and choose **Change relationship…**, or use the
   `+` in **Relationship changes** in an event's **Event Details**.
2. In **Becomes**, choose another type, the same relationship read the other way (the
   student becomes the mentor), or **Ended**.
3. In **At**, choose the Event or Scene where it changes, add a note if you like, and save.

An ended relationship is kept as a former one, with its history. Choosing **Change
relationship…** on it again resumes it (**Resume relationship**). Use **Delete
relationship** only for mistakes.

**Edit relationship** corrects what you recorded without adding history. For a
relationship that has changed, it also lists each period with **Edit change** and
**Remove change**, and **Insert an earlier change** adds backstory.

You can also record changes while creating an event: in **Add timeline event**, use
**Stage relationship change** under **Relationship changes**. They are saved once the
event exists. If only that save fails, the event is kept and **Retry relationship
changes** tries again.

### See relationships at a point in time

1. In the Relationships workspace, click the point button (it reads **Latest**) to open
   **Point in time**.
2. Choose **World time** or **Manuscript order**, then move through the story with the
   slider or **Previous point** and **Next point**, or choose an event.
3. The view shows the relationships as they were then. Relationships not yet begun or
   already ended are hidden and counted in the corner. A dashed connection may have
   changed around that point; its tooltip says why.

Select a relationship to see its history, and choose **Show the relationships at this
change** to jump there. **List** adds a **Status** column. A change at a Scene can't be
placed in World time, and one at an undated event can't be placed exactly, so Saga marks
the relationship as possibly changed instead of guessing. Lore History's **Open in
Relationships at this point**, and **Open History at this Event** in the workspace, move
between the two.

### Repair relationships

Renaming or moving a Lore note within the Lore root keeps its relationships. If a note
is deleted, moved out of the Lore root, or renamed while Saga isn't running, its
relationships show as dashed. Choose **Reconnect** to pick the note, or delete the
relationship. Restoring the note at its old place reconnects it.

Relationships are saved in `Relationships/relationships.json` in the Planning root, and
maps in `Relationships/maps/`. If a save is interrupted, run **Saga: Review interrupted
Relationships operation**. If two synced devices change relationships at once, the later
save is refused rather than merged.

## Story planning

### Open and use the Planning Canvas

1. Set the project's effective Planning root and open its **Primary planning canvas**
   from Settings or Obsidian's File explorer.
2. Run **Saga: Open plot panel**, or use the Analysis rail's Plot button.
3. Select a scene card, chapter group, idea card, or connection to inspect it in Plot.
4. Pin Plot details to retain the selection while navigating.
5. Use **Add scene** on the registered Canvas to create a manuscript scene.
6. Use **Add chapter** to create a chapter group and its manuscript-folder connection.

Only the registered primary Canvas receives manuscript synchronization. Scene cards
refer to real notes: duplicating a managed card creates a new scene, and deleting
one goes through the scene's Trash confirmation. Synchronization works both ways: scenes
and chapters you create, rename, or move in the Binder appear on the Canvas, and chapter
groups follow folder renames and moves. Whatever Saga adds to the Canvas goes
next to what it belongs to, and Saga never rearranges cards you placed yourself.

### Describe scenes and chapters

1. Select a scene in the manuscript or on the Canvas.
2. In **Scene details**, enter Summary, Goal, Conflict, and Outcome.
   To rename the scene, double-click its title at the top of the Plot panel.
3. Set **Tension** from 1 to 10 for inclusion in structure charts.
4. Assign POV and participating characters, locations, and other Lore explicitly.
   A prose mention alone does not make an assignment.
5. Use chapter groups to organize scene cards; moving a scene between connected
   chapters updates its manuscript-folder placement.
6. To bring the Canvas back in line with your folders, run **Saga: Reconcile planning
   chapters with manuscript folders**, or choose **Reconcile chapters with folders** from
   the Canvas's right-click menu. It adds missing chapter and act groups and takes scene
   cards and chapters back to their folders and acts, including a chapter you dragged
   out of its act. Its notice lists what changed and how many problems were left; each
   problem has its own notice.
7. An act folder's chapters stand in an act group. Select a group that is not a chapter
   to connect it to an act folder in Plot, or choose **Disconnect folder** to keep it as
   an ordinary group that reconciliation leaves alone.

### Add story-structure beats

1. Choose **Add plot points** on the Planning Canvas, or open **Story Structure
   Library** from the Beat Sheet. Choose **Inspect** to preview the beats.
2. Select a framework for this book: Three-Act Structure, Eight-point plot, Save the
   Cat! Beat Sheet, The Hero's Journey, Seven-Point Story Structure, Story Circle, or
   one of your own. When switching, **Keep previous plot points**
   retains the outgoing cards, text and connections. Choosing the earlier
   framework again reactivates them.
3. To make your own, choose **New structure** or duplicate a framework from its
   row menu. Give it a name and at least one named beat. You can export and
   import custom structures as `.saga-structure.json` files. After editing a
   shared definition, use **Review update** in each book that should adopt it.

### Work in the Beat Sheet

1. Right-click the Binder’s project card and choose **Beat sheet**, or choose
   **Open in Beat Sheet** on a beat card on the Canvas.
2. Select a beat. Expand its guidance for questions and related beats, then
   write its **Synopsis**. The same text appears on its Canvas card. Use
   **Add idea on Canvas** to explore an alternative alongside it.
3. Under **Manuscript**, choose **Assign existing** for scenes or a whole chapter,
   or **Create scene** to start writing. A direct arrow from the beat card to a
   scene or chapter on Canvas makes the same assignment.
4. While writing, expand **Plot points** in the Plot panel and pick a beat for
   its synopsis and placement. **Open Beat Sheet** returns to its detail.

Mark a beat **Developed** when it is ready, or **Intentionally omitted** to leave
it out of coverage while keeping its card and connections.

### Review pacing

1. Right-click the Binder’s project card and choose **Story structure**. Saga
   opens the book’s Pacing Base and creates it if needed. You can also open it
   from **Storylines & focus → Story structure** in Plot. Enable Obsidian’s
   Bases core plugin for this dashboard.
2. Choose **Current manuscript** for saved words, **Target manuscript length**
   for progress against your book goal, or **Scene order** for an unwritten
   draft. Under **Planned lengths**, **Scene plan** uses individual scene goals.
   **Chapter plan** shows the same tension curve and beat markers using chapter
   folder goals. Scenes are spaced evenly within each chapter budget to estimate
   their positions. Check the coverage below the chart if positions are missing.
3. Use **Edit targets & goals** to change the book goal or a beat’s personal
   placement target. For a Moment assigned to several scenes, set a primary scene
   in the Beat Sheet to choose which placement to compare. A Phase covers the
   spans of its assigned scenes and chapters.

The Base filter changes which Tension points appear. Beat placement still uses
the full manuscript order.

### Track Promises and Payoffs

1. Right-click in the introducing scene and choose **Add promise**. This works in
   the stacked manuscript or the scene's own note, with or without selected text.
2. Right-click in the scene where the Promise resolves and choose **Add payoff**.
   Choose an unresolved Promise, enter the Payoff text and an optional Title,
   and choose **Continue from** if its Idea chain has several eligible endings.
   Saga connects the Payoff to the chosen chain and scene, even when the Canvas is closed.
3. To build the relationship on the Canvas yourself, classify text cards as Promise
   and Payoff in Plot's Card details and draw **Scene → Promise → Payoff → Scene**.
4. Review Promise tracking in Plot for **Resolved**, **Unresolved**, and **Needs attention**.
5. Resolve cycles, broken connections, or multiple reachable Payoffs explicitly.

One Promise can resolve to one Payoff; a Payoff can resolve several Promises.
Threads are a separate planning tool.

## Plotlines and Threads

### Group scenes into Plotlines

1. Open Plot's **Storylines & focus** block and use the Plotlines add action.
2. Enter the name, summary, type, and optional color.
3. Select a scene and add memberships in its **Plotlines** section.
4. Assign a scene to several Plotlines when appropriate; Canvas edges do not set memberships.
5. Run **Saga: Create Plotlines Base** and open `Plotlines.base` for lanes showing
   member scenes in manuscript order.

### Follow a Thread

1. Create a Thread from **Storylines & focus** or **New thread** on the Canvas.
2. Use **Add thread event** for an Introduction, Mention, Development, Clue,
   Escalation, Reveal, Payoff, Resolution, or custom event.
3. Associate the event with its Thread and connect it to the relevant scenes.
4. Review **Threads** in Scene details and the Thread's progress in **Storylines & focus**.
5. Use a Resolution event or the Thread's resolution control when it is resolved.

### Focus and continue storylines across books

1. Click a Plotline, Thread, or Promise row in **Storylines & focus** to emphasize
   its material on the Canvas.
2. Choose **Clear focus** to restore the ordinary view.
3. For Series continuity, use **Continue from earlier project** to create a local
   continuation, or **Connect existing plotline/thread** for an existing local segment.
4. Run **Saga: Create Series Plotlines Base** to see connected Plotlines and Threads
   across the ordered books.

Matching names do not connect storylines. Each book retains its own scenes and
cards; continuity is an explicit relationship between local segments.

## Timelines

### Create an event

1. Configure a Planning root for the active project.
2. Select prose in a manuscript scene, right-click, and choose **Add timeline event**.
   Alternatively, run **Saga: Create Timeline Base**, open it, and choose **New event**.
3. Enter an event title, Date, Time, optional Event order, and Category.
   Use **Note body** for longer detail or to edit the selected-text excerpt.
   For something that lasts, such as a siege or a journey, check **Duration** and enter
   an **End date**.
4. Choose Characters and a Location; optionally request **New lore states**, stage
   **Knowledge** acquisitions, or stage **Relationship changes**.
5. From a Timeline, choose a Scene if needed, or use **Add scene** to create one.
6. Review and create the event. From manuscript text, Scene and Chapter are automatic
   and selected prose supplies the event body without changing the manuscript.

**New event** always creates for the active project, including from a Series Timeline.
Adding a scene or category in the dialog creates it immediately; cancelling the event
does not remove it. Set up categories, with their icons and colours, under **Timeline
categories** in the project's or Series' Settings card.

A duration runs from the start of its Date to the end of its End date, so an End date
the same as the Date covers that whole day, month, or year. A duration has no Time, but
Event order still applies. Elsewhere in Saga, such as Knowledge, Lore History, and maps,
a duration counts as happening at some point within its range. Tools that read only
Obsidian's **Date** property see a duration as its start date.

### Explore and edit events

1. Open `Timeline.base` in the project's planning folder; choose its Saga Timeline view.
2. Choose **World time** for dates or **Manuscript order** for narrative placement.
3. Use search and the chapter, category, and storyline filters; pan and zoom to
   inspect events. Choose **Filter** to show only events with the characters, locations,
   plotlines, or threads you pick, or within a date range: **Match all** with two
   characters or plotlines finds the events they share. For a range, click the
   first and the last day in the calendar, or type dates such as `1200` or `Jan 1200`.
   Either end can stay empty, and an event that lies only partly inside is shown too.
   Save a filter for this project or its Series with **Save criteria**. Plotlines and
   threads belong to an event's Scene, and filtering by them needs the timeline's
   project, or a project in its Series, to be active.
4. Select an event to open **Event Details** and edit its supported fields or notes.
   Its arrows step to the previous or next event in world time. Pin it to keep that
   event open while you select others or open Lore notes.
5. Open its event note for native Properties or ordinary note editing.
6. Run **Saga: Create Series Timeline Base** for the combined view, with project filters
   and book lanes.

When a few events lie far from the rest, World time shortens the empty time between
them to a narrow band that says how much is skipped, so the main story keeps its room.
Choose the band's label, or the fold button beside the zoom controls, to see the gap at
its true length.

Dates can be partial or absent. Saga keeps unknown or overlapping chronology explicit.
Event order breaks otherwise unresolved ordering; it does not supply a missing date.

In World time, durations have rows of their own above and below the moments, drawn
across their whole range. Once a Timeline has a duration, the **Type** filter shows
moments or durations only. In **Event Details**, check **Duration** to add an End date,
or uncheck it to make the event a moment again.

An event with a Scene is always in that Scene's chapter: choosing a Scene sets the
Chapter, and the Chapter follows when you move the scene. An event with only a Chapter
stays with that chapter when you reorder, split, merge, or cut chapters through Saga,
which updates its number; changes made in Obsidian's File explorer aren't followed. An
event can name a chapter you haven't written yet; Event Details says the book doesn't
have it.

## Knowledge

Knowledge is a ledger of the information your story turns on: secrets, clues,
discoveries, and revelations. For each item you record which characters learn it and
where, and the Scene where the reader first learns it. Saga never works this out from
prose, attendance, POV, or Lore, and nothing has to be filled in. A character with no
recorded acquisition is shown as **Not recorded**, never as not knowing.

Characters learn in **World time**, at events. The reader learns in **Manuscript
order**, at Scenes. Saga keeps the two apart even when a book is told in order.

### Record what characters learn

1. Open **Knowledge** from the Binder project card menu, or run **Saga: Open knowledge**.
2. Choose **New item** and enter a title, an optional description, and any related Lore.
3. In the item, choose **Record acquisition**, pick one or more characters, and choose
   where they learn it:
   - **Initial**: they already know it at the start of the story's chronology.
   - **Event**: they learn it during a Timeline event, and know it after that event.
   - **Scene**: they learn it during a manuscript Scene. No World date is implied.
   - **Unassigned**: you intend the acquisition but have not placed it yet.
4. A character learns an item once until they forget it (see below). To move an
   acquisition, use the character's pencil (**Edit acquisition**); only where they learn
   it changes. The `×` removes that character from the record.

You can also record acquisitions from an event's **Event Details** panel, where the
acquisition is at that event, and from the **Knowledge** fold of a Scene in **Plot**.
When you create an event with **Add timeline event**, its **Knowledge** row stages
acquisitions that are saved with the new event, together with any **New lore states**.
Participants and POV are suggested, never chosen for you.

### Forgetting and learning again

A learner can forget an item and learn it again later, for example a character with
temporary amnesia, or an organization whose files are destroyed until the secret comes out
again. Forgetting is recorded, never worked out, and removes nothing: the learner's
records stay as their history of the item.

1. In the item, choose **Record forgetting**. Only learners who currently know the item
   are offered.
2. Choose where they forget it: an **Event**, a **Scene**, or **Unassigned**. Knowledge
   known from the start can be forgotten later, but forgetting is never **Initial**.
3. To learn it again, record an acquisition as usual. A learner must forget an item
   before learning it again.

You can also record forgetting from **Event Details**, from a Scene's **Knowledge** fold in
**Plot**, and in **Add timeline event** by choosing **Forgets** when you stage. If the
Timeline proves that someone forgets before they learn, or learns twice without forgetting
between, Saga refuses the change and names both records. When the order can't be told, for
example with an undated event, the record is kept and the state shows as uncertain. The
reader never forgets.

### Choose who can learn

By default only Character notes can learn an item. To let other Lore types learn,
such as a police force, a guild, or the general public, choose **Learner types** in the
Knowledge toolbar and turn the types on. Location can never learn. In a Series the
choice applies to every book. Turning a type off keeps the acquisitions already recorded
for its notes: they still count, and you can still edit or remove them. Its notes are
just no longer offered for new acquisitions.

### Mark where the reader learns it

In an item, choose **Assign disclosure** (or **Change disclosure**) and pick the Scene
where the reader first learns it. From Plot, the reader action (`glasses`) in a Scene's
Knowledge fold starts at that Scene and lets you choose the item. An item has at most
one reader disclosure, separate from any character's acquisition. If you move the Scene
or reorder the books of a Series, the disclosure follows the Scene. Moving another
Scene never reassigns it.

### Find and connect items

- Search item titles and descriptions. **Filter** narrows the list by learners who
  know, don't know or forgot an item, the event where it is learned, Plotlines, Threads, or
  items with no storyline. In a Series, choose **Series** or **Active project**.
- Connect items to Plotlines and Threads from the item (**Edit assignments**) or from
  **Edit plotline** and **Edit thread** (**Related knowledge**). In **Storylines &
  focus**, **Knowledge · N** opens the workspace filtered by that storyline.

### Compare characters and review the reader

- **Comparison** shows what the learners you choose know at a date, or just after an
  event. Each cell reads **Knows**, **Doesn't know**, **Forgot** (they learned it, then
  forgot it), **Not recorded**, or **Needs attention**, or says why it cannot tell, for
  example when the event is dated only by month. The arrows step through dated events.
  **Filter** chooses which items are compared; with a date or event chosen, its learner
  conditions use that point, so someone who forgot and later learned again counts as
  **Forgot** at a point in between.
- **Reader** lists the reader's first disclosures in reading order, Scene by Scene,
  followed by items with no disclosure and disclosures that need repair.

### Follow knowledge on the Timeline

1. In a Timeline Base, use the **Events / Knowledge** switch, or choose **Show on
   Timeline** in an item. If the Base has no Knowledge view, Saga adds one and leaves
   its other views and filters as they are.
2. Choose an item to see one lane per character, starting when they know it and ending
   where they forget it. **All
   tracked** shows one lane per item; you can also follow one character, Plotline, or
   Thread.
3. A striped lane start means the event leaves the moment open: it has no Time of day,
   or only a month or year. Click the Timeline to count who knows at that point.
4. In **Manuscript order**, markers show where acquisitions are presented and a reader
   lane shows the disclosures. This shows the telling, not who knows what at that time.
5. Anything Saga cannot place on the Timeline, such as Scene-only, unassigned, or
   undated acquisitions, is listed below it with the reason.

Saga creates `Knowledge/knowledge.json` in the Planning root the first time you save an
item; the books of a Series share one ledger. Deleting an item asks first and lists the
Plotlines and Threads that still refer to it. Removing an acquisition never deletes the
event, Scene, or Lore note. If saving an event with Knowledge is interrupted, run
**Saga: Review interrupted Knowledge operation**.

## Custom calendars

### Define a calendar

1. Expand the project card in Saga Settings and find **Custom calendar**.
2. Choose **Add calendar**, enter a name, and choose a **Start from** structure.
3. Define divisions largest first, using named periods or numbered divisions and
   their lengths.
4. Expand **Advanced** for supported leap rules, clock units, phases, and date formatting.
5. Review the preview and save.
6. Choose the calendar's star action and enable **Use for new events**.

New events use that choice; existing events keep their own calendars and revisions.

### Share and convert calendars

1. In a Series card, create a **Shared calendar** and enable **Share with members**.
2. In each participating project card, enable **Use shared Series calendar**.
3. Under **Calendar conversions**, choose **Add conversion** to relate fixed-length
   units with an exact ratio and matching anchor dates.
4. Use the calendar choice in World-time views to choose the display calendar.
5. Review the stated count and reasons for events that cannot be converted.

Standalone projects also have conversions between their own calendars. A conversion
lets views compare dates; it does not rewrite Event notes.

### Change an event or calendar definition

1. Enter a custom event date from its largest division downward; stop early for
   a whole period. Choose a phase or recognized clock time where available.
2. To change an existing event's calendar or revision, open Event Details and choose
   **Change calendar…**.
3. Review the proposed conversion, or enter the target date when no exact value can
   be supplied, then save. A duration converts both its Date and its End date.
4. Edit a definition through its Configure action in Settings. Arithmetic changes
   create a new revision; review the effect on existing events before saving.
5. Convert older events individually when needed. There is no batch update yet.
6. Use **Duplicate** to start another definition from an existing calendar.
7. Use **Remove** only for an unused calendar. Calendars referenced by notes,
   conversions, or the enabled new-event default cannot be removed.

Custom-dated events appear undated to tools that only read Obsidian's native **Date**.
Avoid Base filters that exclude empty Date values if you want custom events included.
Back up Saga settings before downgrading to a version without custom calendars.

## Maps and geography

### Create or open a map

1. Create or open Location Lore and set its **Kind** in Lore Details: World,
   Continent, Country, Region, City, or Village for its own map.
2. Set **Parent** and **Population** where relevant. These describe Lore;
   they do not place a pin on a map.
3. Click the map action beside the note name, or run **Saga: Open map for active location**.
4. In the middle of the empty map, choose **Generate**, **Import image**, **Import Azgaar
   map**, or **Use atlas**. Saga shows only the ones this map can use.

The first button in the map toolbar says what the map is made from, and the arrow beside
it holds the other sources, in case you change your mind later. The rest of the toolbar is icons:
rest the pointer on one to see its name. In a narrow pane, the ones that don't fit are
in the **…** menu at the far right.

Saga checks each map file before it uses it. It remembers the result on your device, so
after the first time, opening a map in a new session only checks the files that
changed. After a Saga update that changes these checks, the first opening can take longer again.

Natural features and Sites can be placed on containing maps. Their map action navigates
to a containing map when known rather than generating a separate map.

### Generate a landscape or settlement

1. Open **Configure** or the generation action and review the recipe or City/Village
   profile, dimensions, detail, and available parameters.
2. Review generation and apply it. Cities and Villages can be generated independently
   or as child maps of placed settlements on a Region.
3. Use **Layers** for visibility and **Views** for named presentations of the same geography.
4. Lock the **Seed**, under the arrow beside **Regenerate**, when comparing changes on the same seed.
5. Use **Regenerate** for the whole map, or its arrow for a new version of one layer. The
   dialog says what changes, what stays, and what else to know. Your placements stay unless
   you tick **Also clear my placements**.
6. Look at **Messages**, the triangle in the toolbar. It turns orange when there is something
   for you to do, with a button to do it. For stale layers that is **Update stale layers**,
   which makes them again with the settings they have.

Opening a Location that has no map creates an empty one. If you then choose **Generate Region child map**
(or Country, or Continent) on its parent map, Saga fills that empty map. Once you have changed
anything in it, the parent map offers **Bind existing child map** instead, and your map stays as it is.

**Width** and **Height** are the size of the Region, Country or Continent itself, from border to
border or coast to coast. The map around it is larger. The map's details show both. A Region you
made in an earlier version keeps its size: **Configure** shows how large its land really is, and
regenerating keeps to that. With an influence drawing your paint comes first, so either the width
or the height can come out smaller. Once regenerated, a Region can't be opened in Saga 0.9.2 or earlier.

**Landform** sets how a Region or Country lies to the sea:

- **Landlocked** has no coast.
- **Coastal** has the sea on the side you choose with **Coast direction**. The seed decides what the coast is
  like: fairly straight, with coves and lagoons, with headlands, with a gulf, or with sea on a second side too.
- **Peninsula** has the sea on three sides and other land on the fourth. **Coast direction** says where it points.
- **Island** is one main island, and **Archipelago** is several islands of different sizes without a mainland.
- **Unconstrained** leaves the choice to the seed.

**Inland water**, under **Geography**, gives a Region, Country or Continent one large water inside its land, apart from
the lakes counted above it:

- **Inland sea** has no way out. Rivers end in it.
- **Large lake** has one river that leaves it and runs to the sea or to the edge of the map.

Each of them is a place on the map, called **Inland sea** or **Large lake** with a number until you link it to a note
or choose **Rename**. It stands in the middle of the water. The place of a large lake is also on the linked map whose
area holds that spot, but the place of an inland sea is only on the map the sea belongs to. A World that happens to have
a sea with land all around gets a place for it too. Cities on a large lake can be ports, as on a coast.

The Regions or Countries around a large lake share it, so their borders meet out on the water. That includes a map you
placed there yourself. Maps you make from an area
on the shore show the same water at the same place, and syncing them works as on any other coast.

With a locked seed, a Country or Continent keeps its shape and gains the water. If you use an influence drawing, your
paint comes first, and Saga tells you when it leaves no room for the water. A linked map shows the waters of its parent map
instead, but a map you made before its parent keeps its own. An archipelago has no room for one. A map with an inland water can't be opened in Saga 0.9.2 or earlier.

Small coves and lagoons only show at a higher **Detail**. For any other shape, such as a narrow land bridge,
paint land and sea with an influence drawing. On an archipelago every island has its own roads, because
generated roads don't cross the sea. A map with a peninsula or an archipelago can't be opened in
Saga 0.9.2 or earlier. Maps you made earlier keep their shape until you regenerate them.

**Configure** leaves out what cannot work with maps you already have. For example, a Country
cannot be an archipelago around a
Region that is too large for one of its islands, and it cannot be smaller than its largest Region. The information button beside the setting tells you which map is the reason.

When you place Regions with a coast in a new Country, the Country's land goes where they leave room for it:
beyond the land border of a coastal Region or a peninsula, and clear of an island or an archipelago. **Coast direction**
decides when several coasts would do.

The step where you place existing maps also asks what the sea of a map with a coast is. **Open sea** joins it to the
sea of the Country or Continent. **Inland sea** closes it, so the Region lies on the shore of a sea with land all around.
**Large lake** closes it too, with a river that leaves the lake. In a landlocked Country you choose between the last two, and on
an archipelago or a World it is always open sea. You can change your choice whenever you regenerate the parent map.

The map itself doesn't change. If you chose Large lake, it still shows a sea until you regenerate it, and after that it shows
the lake. Two maps with different waters need some land between them, and Saga tells you when they are too close. A map where you
chose Inland sea or Large lake can't be opened in Saga 0.9.2 or earlier.

When you make a parent map for maps you already have, such as a Country for its Regions, **Configure**
starts with a biome, temperature, and moisture that match them. A World takes only the moisture. These are
only starting values, so change them as you like. A map you have already generated keeps its settings.

Landscapes at World, Continent, Country, and Region scale are generated with terrain,
coasts, rivers, lakes, biomes, forests, mountains, and road networks. Generated Cities
develop from their site's rivers, coasts, harbours, lakes, islands, or elevation, with
streets, building fabric, historical centres, fortifications, and surrounding
countryside. Generated Villages combine settlement forms and livelihoods, with several
drawing styles.

Cold maps can have forests and settlements. With a **Forest** biome or ground cover, or with
enough moisture, conifer forest grows far into the cold, while dry or open ground stays tundra.
Villages and Cities can stand on snow-covered ground, but not on permanent ice, which covers the
land at the lowest **Temperature** settings and high ground a little earlier. Maps you made in an
earlier version keep their forests, tundra, and ice until you regenerate their climate and terrain. If a new map
shows forest where its older parent map shows tundra, regenerate the terrain of the parent.

Region and Country maps show their climate. In the cold, snow lies on open ground, trees, and
mountains, more the colder it is. In dry country the mountains take the warm colour of the land.
The mountains and forests are illustrations that follow the map: ranges stand where the high ground is,
with rivers in their valleys. You can switch each of them off with **Forest cartography** and
**Mountain cartography** under **Layers**.
This is only how the map is drawn, so it also applies to maps you made earlier, without
regenerating them.

If you give a City or Village without a Region a larger population, it may no longer fit its map.
When you regenerate it, **Resize the frame** makes the whole map again at the size it now needs.
It is ticked for you, unless you chose the width and height of the map yourself; untick it to
keep the size it has. A resized map has new ground, so check your own places afterwards.

#### Village parameters

Each choice changes something you can see on the map:

- **Settlement form** sets the layout. **Planned** has a straight street, back lanes, and
  even plots; **Linear** is one long street; **Dispersed** has hamlets and outlying farms.
- **Primary livelihood** and **Supporting activity** decide the work places and how the
  land is used, such as wide fields, hedged pasture, managed woods, or heath round a mine.
- **Cluster compactness**, **Village core**, and **Satellite dispersion** set how close
  together people live. **Development history** decides who has a plot of their own.
- **Building character** changes roofs, gardens, fences, walls, and outbuildings, but not
  the roads, plots, or number of homes. It shows best when you zoom in on a few houses.
- **Surroundings** chooses between a close view among hedged fields and a wider one with
  large open fields.
- **Palisade** encloses the whole village or, if it is spread out, its core.

A Village without a Region gets its own roads to the edge of the map, unless it is an
island.

A line under a setting tells you when another choice limits it, and **Automatic** shows
what it means for this village.

In a Village map made with an earlier version of Saga, the village itself keeps its look
until you regenerate the map. The land around it is illustrated right away (see below).
Regenerating lays the village out again, so its streets and houses will differ. Back up
the map first if you want to keep it: once regenerated, it can't be opened in Saga 0.9.2
or earlier.

A map generated as a child of a placed area or settlement keeps continuity with its
parent: it inherits the parent's land, elevation, rivers, lakes, places, and forests
inside its footprint, then adds its own finer detail. It inherits roads and trails too.
Children of imported Azgaar maps also inherit states and provinces.

The map of an area gets natural borders and coasts, finer than the ones on the parent
map. A border can run a little differently than on the parent, but the maps of
neighbouring areas always fit together.

Mountains, dry land and forests carry over as well. Where the parent map shows a mountain
range, the new map has one too, running the same way, with finer ridges and valleys. A dry
area stays dry, with some green along its rivers. The details are the new map's own, so
smaller patches of forest or grassland can differ.

Rivers carry on from one map to the next. Where a river crosses a border, it leaves one map
and enters the next at the same place and about as wide. That includes some smaller rivers
the parent map doesn't show. Lakes keep their place, and a small lake gets a natural shore,
so its outline can differ from the parent map.

The sea is shallow and deep in the same places on both maps, and on the maps of neighbouring
areas.

Every place on the parent map is also on the map of its area: cities, villages, sites, and
natural features, at the same spot. They count towards the number of places you asked for.
The new map's landscape makes room for them, so a city by a river is still by that river and
no village ends up in a lake. A place out at sea, such as a wreck, stays on the parent only.
If the parent shows a city right on a river, the city’s own map builds it on the nearest bank,
while its place on the parent stays where it is.
Forests and mountain ranges lie where the parent draws them, and areas you drew yourself come
along too.

Every road and trail the parent map draws is on the map below it as well, with its class and
name, whether Saga made it or you drew it. On an imported Azgaar map that goes for every
scale, from the World down to a Region. Roads end at the same towns, cross the same rivers,
and go on at the same place on the other side of a border. Where a lake or cliff is in the
way on the more detailed map, the road goes round it. If there's no way round nearby, it
stays where the larger map draws it, and its details say **Forced route**.

A primary road you draw on a Region up to its border also appears on the Country, and stays
where you drew it. A change to a Country's roads reaches its Regions when you save, and on
other maps a few seconds later.

When you later add, move, or remove a place on the parent map, the map below it follows by
itself after a few seconds, while you keep working. The same goes for forests, mountain
ranges, and areas you drew. Saga waits as long as you are editing one of the two maps, and it
leaves the landscape as it is. What you pinned, named, or linked on that map stays. If
something is left to do, the map says so and offers **Sync from parent**. You can remove a village,
site, or natural feature on the map that made it, but not on the maps below. A city that is on
several maps can only be removed after **Detach geography**.

Maps made in earlier versions stay as they are. Their borders and coasts follow the
straight edges of the parent map, an area beside a land border can show a sea that
its parent map doesn't have, deep sea can lie in other places than on the parent, mountains, dry land, trails, and most places can be missing, and a river can end at
the border. To change that, regenerate the whole map:

- Its landscape is made anew, but its pinned places stay where they are.
- Back up both the map and its parent map first. Once a child map is created or
  regenerated as a whole in this version, neither of the two can be opened in Saga 0.9.2
  or earlier.
- The border it shares with another map from an earlier version stays straight, so the two
  keep fitting.
- If a natural border would leave out a place that has its own map, or one that is on both
  maps, the map keeps its straight border. The dialog names the place. Move it further
  inside and regenerate the map again.

If you made a map first and its parent map later, regenerating the first map keeps its
border and the places where its rivers leave. What lies inside is made anew from its own
settings.

A parent map made around maps you already have continues what they show at their border.
A mountain range or large forest the border cuts runs on, and other land fades gradually into the
parent's own landscape. How far depends on its size: a great desert goes a long way, a small
wood hardly at all. A lake the border cuts is shown whole. The Regions or Countries around your maps are laid out
with them in mind, so several of them usually share a border with each. Your first maps are never changed. A parent map from an earlier version
does this once you regenerate it as a whole, and Saga 0.9.2 or earlier can no longer open it
after that. Back up both maps first.

Generation never creates or changes Lore notes, and removing or regenerating a map never
deletes Lore facts. Map-generated population is provisional; the Population you enter for
a Location remains a separate Lore fact.

City and Village views show illustrated woods, marsh, grass, rock, sand, and snow by
default, on all the land to the edge of the map. The illustration follows the terrain and
climate of the map, and it never changes the map itself. On Cities you made earlier it now covers the whole map too,
without regenerating them, and fields beside a river end neatly at its bank. Toggle **Ground cartography** under **Layers** to hide or
show it per view.

A City's drawing shows what kind of street you are looking at: main streets are the widest and
palest, with dark kerbs, streets are narrower, and lanes and alleys are gravel or earth. Better-off Cities pave
more of them. Where a street meets a river it has a bridge, a town wall crosses on arches, and
a riverside street near the water becomes a stone quay. All of this follows the streets, walls, and rivers
already on your map, so it also applies to Cities you made earlier, without regenerating them.

A City by a sea or a lake has docks to match its size and trade: one or two for a small town, eight or so for 100,000 people
and more than twenty for the largest. More trade gives more docks, and so do shipping, fishing and the **Waterfront** founding pattern. Most
stand near the dockside market and the others in small groups along the quay. If a wall runs along the water, a few docks have a gate
through it and a timber landing below the wall leads to the rest. If the shore has little room, the City gets fewer docks, and a large City
may get a second harbour. Cities by the water that you made earlier show as out of date and get their docks when you regenerate them.
Their streets stay the same unless they get a second harbour, but the fields around them are laid out anew.

A City on a larger river has timber landing stages with moored boats, more for a larger City with more trade. They stand along the quay, or
where there is no quay, at the end of a short path from the nearest street. They stay clear of bridges and leave the middle of the
river open. Rivers less than 12 m wide have none. The stages are only part of the drawing, so Cities you made earlier show them without regenerating.

Choose what a City is built like with **Theme**, beside **Style** in the map toolbar. When you create a City, its first dialog asks for it too, under **Structure**. **European** is the look I describe below, and what every City has unless
you choose otherwise. **Desert** has flat-roofed houses of mud brick and plaster round inner courts, with palms, pools for the wealthy, cloth over the shops, dye vats and
kilns in the workshops, vaulted stores, and inns built round one large court. Its temples have a tiled dome, a forecourt and a slender tower, its palaces an arcaded court, and
its fortresses, walls and gates are of mud brick with flat tops. A market with room for it gets a covered bazaar beside the stalls, piers are of stone and landing stages of palm wood, and
farms and hamlets are walled yards with palms. On its Region map the City takes on sandy tones. **Chinese** has walled compounds: separate halls under grey tiled roofs, round one or more courts,
with a gate to the street. Rich houses have more courts, roofs that sweep up at the corners, now and then green ridges, and a garden with a pond, pines and bamboo; poor ones are thatched. Rows of narrow
shophouses with signs and cloth line the busy streets, and inns, offices, shrines, workshops, stores and watch houses each have their own form. Streets are of beaten earth, with stone slabs where the City can
pay for them. The town stays grey, and coloured roofs mark its great buildings: green for the government hall, or yellow when **Civic importance** is Great,
and yellow, green or blue for temples and monasteries. In a poor City these are grey too. Temples have a pagoda, monasteries several halls behind each other, and fortresses broad walls of grey brick. Town walls are broader and have halls on
their gates and corners. A market with room for it gets a hall beside the stalls and paper umbrellas, junks and small covered boats lie at piers of stone, and farms and hamlets are yards of thatched and tiled halls with bamboo
and ponds. On its Region map the City is grey. **Fantasy** has rows of houses under slate roofs in blue, sea green and grey, a few in moss green, ochre or rust, with eaves that draw in and corners that sweep out. About one building
in thirteen is round: a dome of slate petals, or a hall with rounded ends. Rich houses have roofs in two tiers, slender round towers, ponds and golden trees; poor ones are low, under turf, thatch and mossy slate, and beyond the walls
turf houses stand in green gardens. Shops have cloth and round signs, inns a tall dome, workshops a round kiln house, offices two towers on a stone terrace, and shrines a dome among golden trees. Streets are of pale stone. Along the main
ones stand blue lamps, and from a comfortable City on a narrow channel of light; a poor City has beaten earth and no lights.
Its great buildings are of white stone: a citadel of platforms, one on the other, about a tall white tower, round or shaped like a hexagon, an octagon or a star; temples with a roof like a star among golden trees; monasteries round a garden with a ring of covered walk; and halls with a tower at every corner, with one more over the middle when
**Civic importance** is Great. A poor City builds them in rough grey stone. Town walls have round towers under pointed roofs, and white towers at the gates. A market has a circle of blue runes about its fountain, stalls under small swept roofs, and a hall where there is room for one. Slender boats
with curled ends lie at piers of pale stone, and farms and hamlets have turf-roofed and round houses in green gardens. On its Region map the City is slate blue. **Classical** is a town of Greek and Roman antiquity. Its houses stand round open courts under low tiled roofs in faded red, orange and straw. Rich houses have a garden with columns, flower beds and a pool behind them; poor ones
are small, round a bare yard, under worn tile or thatch, and beyond the walls low houses stand among vines and olive trees. Crowded quarters have tall tenements round a narrow light well. Shops have a tiled porch, inns a stable yard, workshops basins, kilns or jars, stores rows of narrow roofs, offices a porch of columns, and shrines are
small temples with an altar. Now and then an office is a bathhouse, with a pool and a dome. Main streets are of large stone slabs, with a row of columns on both sides in a wealthy City.
Its great buildings are strictly regular and mostly of white stone: temples on steps with columns all round and an altar in front, now and then a round one under a dome; a sanctuary in place of a monastery, with a small temple in a garden behind columns; a long government hall with a rounded end behind a forecourt, with an
open half-round theatre where there is room; and forts with square towers and straight rows. When **Civic importance** is Great, a dome under gilded tiles stands beside the government hall. A poor City builds in rough yellowish stone under ordinary tiles. Town walls have square towers, some under low tiled roofs, and arched gates.
Squares have covered walks with columns along the sides where no street comes in, a pool and statues, and a large market a hall round a court. Round ships with one square sail and galleys with oars lie at piers of pale stone. Farms have a yard with a wine press and rows of large jars, a round threshing floor, and olives and vines. On its Region map the City is tile red. **Norse** is a town of wood, as in medieval Scandinavia. Long, narrow houses under dark tarred, silver-grey or brown shingle stand with one end to the street,
a narrow gap between each and the next. Behind them lie yards with small buildings: a storehouse on posts, a cookhouse, a byre or a bathhouse, with stacked firewood, birches, spruces and rowans. Rich houses have a cross wing, a gallery and gables painted red or ochre, and a small herb garden;
the poor live in small cabins under boards or turf, and beyond the walls stand low longhouses under turf. Along a quay and in waterfront quarters houses form close rows with their ends to the water and boards laid between them. Shops have booths under striped sailcloth, inns a long hall with stables behind, workshops a smithy, a tannery or stacked timber and, near the water, a boat being built, stores
rows of storehouses on posts, offices a porch and a ring of benches, shrines small roofs stacked in steps beside an old tree, and watch houses a log tower under a tall pointed roof. Main streets are laid with logs, except in a poor City, and in a wealthy one other larger streets too.
Its great buildings are of wood too, each alike on both sides of its middle: temples with three to five black roofs stacked in steps and a slender spire; in place of a monastery either a sacred grove, with old trees round a ring of standing stones, or a timber monastery round a green yard; a very long government hall with curved sides on a low green mound, with carved heads on its gables;
and forts that are a round bank of earth and logs with a gate on each side, or a stout log tower where there is little room. When **Civic importance** is Great, the government hall is larger, with a raised middle and gilded gables. A poor City builds under grey boards and turf, without carving or paint. Town walls are grassed banks faced with logs, with a roofed walk on top, square log towers under pointed roofs and a tower over each gate.
Squares have a floor of boards with a roofed well or an old tree in the middle, and a large market a long open hall on posts and stalls under striped cloth. Longships and broad trading ships lie at wooden piers with boat sheds. Farms have a longhouse under turf, storehouses on posts, hay drying on racks and a pen. On its Region map the City is dark brown and silver-grey. Accepting the profile redraws the City at once; nothing needs regenerating, and you can switch back the
same way. The theme never changes streets, blocks, walls, population or the land, and Saga never picks one for you. A Desert or Classical courtyard house or a Chinese compound is the home of several households, so in those
themes the map draws fewer houses than Statistics estimates. Fields, woods and Villages look the same in every theme. A City with a theme other than European can't be opened in Saga 0.9.3 or
earlier, so update Saga on all your devices first. **Style** is something else: it decides how the map is drawn, and works with every theme.

Houses in the old town stand in closed rows that turn with crooked streets, and gaps become walled yards and
gardens. The outer quarters have looser rows with kitchen gardens, fences and trees. Farms and hamlets among the fields have their own houses, barns, yards and gardens. Zoom in to tell buildings apart:
shops have a striped canvas over the street, stores a hoist, workshops a broad chimney, and inns dormers and
galleries. Poorer Cities have more thatch and timber. Cities you made earlier get these houses too, and their
streets, population and statistics stay the same.

### Navigate, place, and connect Locations

1. Drag empty map space to pan, use the wheel to zoom, and use **Fit** to return to the frame.
2. Select a point or area to open its inspector, or use the Locations table.
3. Use its **Create/Link Location** actions to associate geography with Lore.
4. Place an unplaced Location explicitly. To move a point, press and hold for half
   a second before dragging; `Shift`-drag always pans, and `Escape` cancels a move.
5. Use available child-map actions and parent navigation to move between scales. A City or
   Village map belongs to its Region, and also opens from every Country, Continent, and World
   map that shows the place.
6. Places and roads reach linked child maps by themselves. A changed landscape or border
   doesn't, unless you choose it: see **Keep linked maps current** below.

#### Keep linked maps current

**To change the area of a map that has its own map**, edit the area on the parent map and choose
**Apply and pin**. Leave **Then update Locations here and the map of …** ticked. Saga saves the
border, updates the generated Locations on the parent map, and gives the other map its new
border. New ground gets villages, sites, and natural features, and shared forests and ranges
continue over it. New cities come only from the parent map. The places the map already had stay
where they are. If the border moves between two mapped areas, both maps are updated.

**After you regenerate one of two linked maps**, choose **Update both maps** in **Messages** or
under **Linked geography**. The dialog lists the steps in order, such as making the parent map
again around its child, and what they replace. You confirm once. Each step is saved on its own,
so if you cancel, the finished steps stay. Back up both maps first if a whole map is made again.

**Sync from parent**, **Take child's changes**, and **Update both maps** keep the map's seed, even
if it isn't locked, so the result stays as close to the old map as possible. **Regenerate** picks a
new one unless you lock it.

A place can be on several linked maps, for example a city on a Country and on its Region.
Its details name the other maps under **Also on**: select one to open it at that place. The
Locations table marks such places with a small icon.

- **One note.** Linking or unlinking a note on one map does it on every map that shows the
  place. Nothing moves, and the note's Parent stays as it is.
- **Different notes.** If another map has another note for the place, Saga asks which one to
  use on all of them. The other note is kept and only loses this link. If the note is already
  placed somewhere else on one of the maps, Saga stops and tells you where.
- **Links from earlier versions.** A note may be linked on one map only. The details say so,
  and **Link on every map** completes it. **Choose one note** settles two different notes.
- **One name.** A place with a note is called what the note is called. Without a note, use
  **Rename**, and every map takes the new name. A village, site, or other point that Saga
  generated is also pinned, so generating the locations again keeps it.

### Draw areas and routes

1. Choose **New area** and an available administrative or semantic kind, such as a
   Forest or Mountain area where supported.
2. Use Brush, Lasso, Erase, or the available terrain-patch tool to shape it.
3. Review the preview and choose **Apply**, or cancel without saving the draft.
4. Right-click and choose **Add new route**; click waypoints, choose its available
   route class, and apply the route.
5. Select existing routes or areas to inspect and edit them. On supported procedural
   maps, use **Route connections** for Auto, Required, or Blocked connection intent.
6. Use removal actions with care: unplacing, unlinking Lore, and removing an object
   have different effects, shown by the action and confirmation.

Tools vary with map source and scale. Image maps offer drawn areas and routes
without inferring physical terrain from the artwork.

### Guide landscape generation

1. Open **Influence drawing** on a supported independent procedural landscape map.
2. Paint or lasso Land, Sea, relief, water, or cover using the available strengths.
3. Choose **Apply** to save the drawing.
4. Regenerate the affected geography and review the result; lock the seed to compare revisions.

The drawing guides generation. Applying it alone does not reshape the current map,
and it is not a direct terrain editor.

### Use an image map

1. Choose **Import image** and select a still PNG, JPEG, or WebP from the vault or computer.
2. Review source replacement if the map has content. Saga copies imported artwork
   into its managed vault images folder.
3. Place Locations and draw areas and routes over the image.
4. Use ruler calibration: mark two points and enter their known real-world distance
   to enable physical distance readouts.
5. After replacing an image, review alignment and recalibrate before relying on
   placements or measured journeys.

Images supply artwork, not automatically traced terrain or roads. SVG, PDF,
animations, and live image URLs are not supported map sources.

### Import an Azgaar map

1. Export **Full JSON** from Azgaar's Fantasy Map Generator.
2. Open an empty independent World, Continent, Country, or Region map in Saga.
3. Choose **Import Azgaar map** and select the JSON file.
4. Review size, retained and omitted content, warnings, and child-map detail.
5. Enter kilometres per unit if the source distance unit needs an explicit conversion.
6. Choose **Import map** when satisfied.

The import brings in the map's terrain, areas, names, roads, and trails.
Import does not create Lore. City/Village imports, `.map`, SVG, and GeoJSON exports
are not supported by this importer. Imported physical layers are protected against
procedural regeneration.

### Follow characters and journeys

1. Create Timeline events with explicit Characters and Locations, and place the
   relevant Locations on the map.
2. Enable the map's Timeline overlay and choose **World time** or **Manuscript order**.
3. Set filters and range, then use the slider or playback controls to follow the story.
4. Select a journey to inspect endpoints, certainty, route, and available distance.
5. Use **Set travel route** and checkpoints, or the image-map journey tools,
   to specify travel where supported; review and apply the draft.
6. Use Replay and Loop to review travel. Each journey takes playback time in proportion
   to its estimated travel time. Resolve **Needs review** instructions after moving
   endpoints or changing roads they depend on.

Unplaced Locations and uncertain chronology remain explicit. A direct line is not
evidence of a known road; an uncalibrated image supplies no physical distance.

### Estimate travel time

1. Select a journey and, under its transportation, choose **Set**.
2. Choose how the character traveled: **By foot**, **Horse**, **Vehicle**, or a mode of
   your own with its average speed. Choose a **Pace**, and an **Endurance** if the
   default doesn't suit the traveller.
3. Save it. Journey details show the estimated travel time, including nights and rest
   days, in your custom calendar's units where the calendar is converted. Project and
   Series statistics show the same estimate.

Selecting a route on a map or the Atlas gives the same estimate for a mode and pace you
choose, without any events. **Plan travel**, beside **Measure** in the map toolbar,
compares the routes between any two places or points: click a start and an end, and
nothing is saved. A mode you created for one journey is offered for others while some
journey uses it.

Travel times are estimates. Terrain, road class, weather, and load are not taken into
account, and a straight line or approximate end is labelled as such.

## Geographical Atlas

The Atlas is a shared real-world map for the project or Series. Its map connection
and road-routing connection are separate and off by default. See
[privacy and external access](README.md#privacy-and-external-access).

### Place your story on a real-world map

1. Run **Saga: Open geographical atlas**, or choose **Use atlas** for a Location.
2. Review the connection disclosure, or configure a local source as described below.
3. Use the Atlas Location controls to add an existing Location or create one.
4. Use **Locate on atlas**, pan the crosshair to its position, and choose **Place here**.
5. Draw areas and routes, change map style or layers, follow Timeline journeys, and
   use **Find location** to search your placed Locations.
6. Use **Open primary map**, **Back to atlas**, or **Back to map** to navigate
   between Atlas placements and a Location's other map.

The Atlas does not search real-world place names or automatically place notes.

### Store map data locally

1. Open **Settings → Saga → Geographical Atlas** and choose **Local file** as Map source.
2. Choose a computer folder for local map files and required resources.
3. Use the provided download actions for resources and map data, reviewing sizes first,
   or provide compatible OpenFreeMap MBTiles and resource bundles.
4. To save a region, frame it and choose **Save this area offline**.
5. If you need an online preview first, use **Find an area online**, review its
   one-time disclosure, then save an area or choose **Finish**.

Local reading depends on the desktop runtime; Saga reports missing capabilities or
resources. Whole-planet data is large. Local display makes no map requests;
downloading data and online road routing are separate explicit actions.

Downloads replace existing files only when complete. An interrupted or cancelled
download leaves your current files in place; start it again to resume or retry.
Saga refuses a resource bundle that would unpack to more than 2 GB or wouldn't
fit on the drive. A saved area can't be named `tiles`, the whole planet's file name.

### Follow roads

1. Start a route or select a journey between placed Locations.
2. Choose **Follow roads** and a supported car, bicycle, or walking profile.
3. Review and enable the separate online road-routing connection when prompted.
4. Review the returned course and save it. Saved routes remain usable offline.
5. Draw by hand for invented or historical roads, or when routing is unavailable.

Road following uses today's road network. Nothing requests a new course during
ordinary playback. Turn connections off under **Settings → Saga → Geographical Atlas**.

## Project and Series statistics

1. Configure Planning and Bases, then run **Saga: Create Statistics Base**.
2. Open `Project statistics.base` in the project's planning folder.
3. Explore its pages for manuscript composition, character presence, storylines,
   Lore, chronology, geography, journeys, and writing activity.
4. Click linked rows or chart items to inspect the underlying notes where offered.
5. Use Base filters to narrow scene-based statistics; inventory sections such as
   events or Promise cards retain their own scope. On Narrative, compare the
   whole-book beat counts with placements among the scenes shown.
6. Run **Saga: Create Series Statistics Base** and open `Series statistics.base`
   to compare books, characters, storylines, and worldbuilding across the Series.

**Project statistics** cover manuscript length and composition by act, chapter, and
scene, with reading-time and page estimates; character presence, absence, and POV;
Plotline and Thread coverage; Promise and Payoff completion; plot-point placement,
whole-book beat counts, and manuscript goal progress; revision pass progress; chronology,
including flashbacks and narrative time per chapter; Lore usage and History; geography
and map coverage; character journey distances and estimated travel times; and writing
activity.

**Series statistics** compare books and their individual word targets, track characters
as they appear, return, or are absent across books, follow storylines through the Series,
and show how shared Lore and geography expand.

These views read saved content and assignments and store nothing new. Names, bars, and
chart items lead back to the relevant notes, Canvas cards, or manuscript chapters. Reading
time, page counts, and travel times are estimates and labelled as such. Missing metadata
or distances remain unknown. Writing History measures activity rather than the
manuscript's current length.

## Writing History and goals

### Review writing activity

1. Write in a configured manuscript with Saga running; tracking starts automatically.
2. Run **Saga: Open writing history**, or click its bar-chart ribbon icon.
3. Choose all projects, a project, or a Series, then Day, Week, Month, Year, or Custom.
4. Switch Words/Characters and compare added, removed, and net values.
5. Explore the chart, activity calendar, streaks, records, milestones, and breakdown.
   Click a chart column, a calendar day, a record, or a breakdown row to look closer;
   **Back** returns one step at a time.

Tracking records observed editing, including paste and deletion, in native and
stacked manuscript editors. It does not count pre-existing text, file imports,
external synchronization, snapshot restores and passage recoveries (or their undo), or
writing while Saga was disabled. Series activity
reflects membership at the time of writing.

### Set goals

1. Open Writing History and select a project, Series, or all-projects scope.
2. Use goals controls to set a daily, weekly, or monthly word target.
3. Choose net words or words added.
4. Review progress and streaks of met goals in Writing History or the scope's Statistics.

### Export, import, and back up activity

1. Use **Export** for CSV totals over all recorded days in the chosen scope, or
   **Saga: Export writing history as CSV** for all projects.
2. Use **Import** or **Saga: Import writing history from CSV** for compatible daily
   net totals, such as Scrivener history exports.
3. Choose the target project, resolve ambiguous date order, and review skipped rows
   and already-imported days before confirming.
4. Run **Saga: Back up writing history** for a restorable JSON backup in the vault root.
5. Run **Saga: Restore writing history from backup** to replace activity data with
   a validated backup; Saga retains a pre-restore backup.

Saga CSVs are reports, not restore files, and cannot be re-imported. Imports retain
a pre-import backup; restore that backup to undo an import.

## Name generator

### Load your lists

1. Prepare UTF-8 `.csv` name lists in a folder on your computer, using comma-separated
   names, one name per line, or a table with one recognized name column such as `name`.
2. Use filename labels such as `Forenames` or `Surnames`, for example
   `Forenames-Female.csv`. Separate labels with spaces, punctuation, or underscores.
   Unrecognized types are treated as forenames with a warning. Files are read directly
   from the folder, without subfolders.
3. Set **Settings → Saga → Name generator → Name lists folder**, using **Browse…**
   or pasting the full folder path.
4. Run **Saga: Open name generator**, or use the person ribbon icon, and wait for loading.

A UTF-8 list can have one name per line or comma-separated names on one or more
lines. Apostrophes, accents and quoted fields are supported. If your CSV has a
header, use one name column with a label such as `name`, `forename`, `surname`,
`first name` or `family name`. Saga ignores the other columns, including counts.
Keep forenames and surnames in separate files. Use filename labels such as
`Forenames` and `Surnames` to identify the list type, and separate words such as
`Male`, `Female` or `Unisex` to label forename lists.

Malformed CSV or invalid encoding stops the load with an error. A folder can
hold up to 2,000 lists of up to 8 MB each, with 64 MB allowed in total. After
editing files externally, choose **Reload lists**. Use **Retry loading** after
correcting an error.

### Generate and use names

1. Select lists to use; search filters filenames, and Select all/Clear all also
   affect lists hidden by search.
2. Choose forename count, gender filter, initials, alliteration, double-barreled
   surnames, and text constraints as needed.
3. Use **Set forename** or **Set surname** to fix the first part literally.
   Starts/ends/contains filters apply only to the first forename; surname filters
   apply to each generated surname half.
4. Adjust the requested count, then choose **Generate names**.
5. Use a result's Copy or Insert icon to copy it or replace the selection in the
   active editable note or manuscript scene. Add spaces or punctuation yourself.

Gender uses whole filename labels: Male does not match Female. Male/Female prefer
selected lists with that label, falling back to unisex or unlabelled lists only
when no matching list is selected. Either uses all selected forename lists.

Names are sampled across eligible entries without a rarity ranking. Short batches
keep all results found and explain why fewer names were returned. A project is not required.

## Where Saga stores your data

| What | Where | Format |
| --- | --- | --- |
| Scenes and chapters | Manuscript root | Markdown notes and folders |
| Snapshots | Hidden `.saga/snapshots/<project ID>/` at the vault root; older snapshots in `Snapshots/<project>/` beside the manuscript root | Copies of your notes and folders, with a JSON record per snapshot |
| Binder Trash | `Trash/<project>/`, beside the manuscript root | Your notes and folders |
| Lore notes and their images | Lore root, with pictures in its `Images` folder | Markdown notes and image files |
| Beat synopses, planning state, Ideas and assignments | Primary Planning Canvas in the Planning root | Native Canvas cards, metadata and edges |
| Plotlines, Threads, Timeline events, cover image | The project's folder inside the Planning root | Markdown notes and image files |
| Timeline, Plotlines, Lore explorer, Story structure, and Statistics views | The Planning root or the project's folder | `.base` files |
| Maps, the Geographical Atlas, and imported map images | `Maps/` in the Planning root | JSON files managed by Saga; images in `Maps/Images` |
| Lore History | `Lore history/` in the Planning root | JSON files managed by Saga |
| Knowledge items, acquisitions and reader disclosures | `Knowledge/knowledge.json` in the Planning root | A JSON file managed by Saga |
| Lore relationships, relationship types, and relationship maps | `Relationships/` in the Planning root: `relationships.json`, with maps in `maps/` | JSON files managed by Saga |
| Projects, Series, settings, comments, statuses, custom calendars, style sheets and character style sheets, revision passes and progress, saved Narrative lenses, structure library and adopted frameworks, project and folder word goals | `.obsidian/plugins/saga/data.json` | Saga's settings file |
| Writing History | `.obsidian/plugins/saga/writing-history/` | JSON files managed by Saga, with automatic backups in its `backups` folder |
| Undo and recovery records for splitting and merging | `.obsidian/plugins/saga/manuscript-restructuring/` | JSON files managed by Saga |
| Records of interrupted Scrivener imports, and of earlier comments an import removed | `.obsidian/plugins/saga/scrivener-imports/` | Text records managed by Saga |
| Writing History backups and CSV exports you make | Vault root | JSON and CSV files |
| Name generator lists, local Atlas map files | The folders you chose on your computer | Your CSV files; downloaded map data |

Saga also remembers on your device which map files it has already checked. This is kept
in Obsidian's own browser storage, not in your vault. You don't need to back it up:
if it is missing, Saga checks the files again.

In a Series, the shared Lore and Planning roots are the Series' own, so its Lore,
Lore History, Knowledge, Lore relationships, and maps are shared by all its books.

The `Lore history`, `Knowledge`, and `Relationships` folders also hold a `transactions`
folder. Saga records each larger save there while it happens, so that an interrupted
save can be rolled back or finished. If you configure
History defaults for Lore templates, the same kind of record is kept in a `Saga template
history recovery` folder in your Templates folder. Leave these folders in place and
include them in backups.

Notes, Canvas files, and Base files are yours to read and edit in any way. The JSON
files that Saga manages are readable text, but they are checked strictly when
loaded: Saga refuses a file it cannot validate and reports the problem rather than
guessing, so avoid editing them by hand.

### Copy a project to another vault

Saga refers to folders by their paths inside the vault. To move a project:

1. Copy the project's manuscript, Lore, and Planning root folders, keeping the same
   folder paths in the new vault.
2. Copy `.obsidian/plugins/saga/` as well, including `data.json` and
   `writing-history`. To keep snapshots, also copy the hidden `.saga` folder at the
   vault root.
3. Enable Saga in the new vault and check each project card in **Settings → Saga**.
4. Choose the Name generator and local Atlas folders again if they are in a
   different place on the new computer.

Comments, statuses, calendars, style sheets, and revision progress live in `data.json`,
so copying the notes alone leaves them behind.

## Backups and troubleshooting

### Back up a Saga workspace

1. Back up the full vault, including its hidden Obsidian configuration folder.
2. Include Saga's plugin folder, with `data.json` and `writing-history`, for
   project settings, comments, statuses, calendar definitions, style sheets, Writing
   History, and other preferences.
3. Keep the Planning and Lore roots with the manuscript, including Maps, Lore History,
   Knowledge, Relationships, images, and Timeline files, rather than backing up only
   scene notes.
4. Use **Back up writing history** for a portable activity backup.
5. Back up external Name generator lists or local Atlas files separately.

Snapshots are a revision aid inside your vault, not a backup: they are lost with
the vault, Obsidian Sync does not copy them, and they do not include Saga's settings or
comments. Include the hidden `.saga` folder in your own backups if you want to keep them.

### Recover from a mistake

- **A scene or folder you moved to Trash:** find it under `Trash/<project>/` beside
  the manuscript root and move it back with Obsidian's File explorer.
- **An unwanted revision:** recover single passages with **Snapshot review**, or use
  **Restore from snapshot** on the scene or folder. Check **Save the current text as a
  snapshot first** to be able to undo the restore the same way.
- **A Writing History import or restore:** restore the automatic `pre-import` or
  `pre-restore` backup that Saga saved before the change.
- **A deleted Lore History state:** deletion cannot be undone in Saga. Restore the
  `Lore history` folder from your own backup.
- **A deleted Lore relationship or relationship map:** a deleted relationship cannot be
  restored in Saga; restore the `Relationships` folder from your own backup. A deleted
  map goes to the trash. To end a relationship in the story without losing it, record a
  change to **Ended** instead of deleting it.
- **A replacement:** use **Undo last replacement** in the Find bar or Consistency, or
  `Ctrl+Z` in the scene.
- **Anything else:** restore the affected files and Saga's plugin folder from your
  most recent vault backup.

### A command or view is missing

1. Check that Saga is enabled and the intended project is active.
2. Resolve **Needs attention** in its project/Series card and check effective folders.
3. For Planning-related views, check that a primary Planning Canvas is registered.
4. For Base views, enable Bases, reload Saga, and use the matching **Create … Base** command.
5. Open the file from File explorer. Creation commands preserve existing files;
   they do not reset an edited Base or open it automatically.

### Content looks incomplete

1. For a Base view, check both its native Base filters and Saga's view filters.
2. For missing Lore, check effective root, type, and book applicability.
3. For missing custom dates, check native Date filters, display calendar, and conversions.
4. For map markers or journeys, check explicit Location placement and Event participants.
5. For Writing History, run **Saga: Show writing history diagnostics** and review
   attribution or storage messages; manuscript length is not activity history.

### A save or operation needs repair

1. Read the warning and keep affected files and any retained drafts or recovery data.
2. Resolve competing edits or configuration problems before retrying.
3. Use the feature's explicit repair action when offered, including History/Event repairs.
   After an interruption, run the matching **Review interrupted …** command: Knowledge
   operation, Relationships operation, or manuscript restructuring.
4. If the issue persists, note what you did, the exact warning, and your Saga,
   Obsidian, and operating-system versions, then [report it](README.md#support-and-feedback).
   Describe the situation or use a small test vault rather than sharing your manuscript.

When using another plugin's editor command, open the scene note directly if that
tool requires Obsidian's native editor rather than the manuscript stack.
