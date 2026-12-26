# Saga

Saga turns Obsidian into a complete workspace for writing and worldbuilding, from a
single novel to a whole series. Draft in a continuous manuscript, revise with prose
analysis and snapshots, plan on a Canvas that stays in sync with your book, build a
world whose Lore changes through the story, place events on timelines in your own
calendars, map that world from continents down to villages, and track your progress
along the way. Your scenes and Lore remain ordinary Markdown notes in your vault, and
core writing works offline.

Saga is free and open source under the MIT license. This page is an overview of what
Saga offers; the [user guide](HELP.md) explains how to use every feature. Saga was
built largely with AI coding agents; please read the [disclaimer](DISCLAIMER.md).

## Support Saga

If Saga is helpful in your writing or worldbuilding, please consider buying me a coffee.

[![Donate](https://www.paypalobjects.com/en_US/i/btn/btn_donate_LG.gif)](https://www.paypal.com/donate/?hosted_button_id=NW622Z8M4KNX8)

## What Saga offers

### Write

The **Binder** is a sidebar tree over your manuscript folder, where folders are
chapters (and, if you like, acts) and notes are scenes. Select a folder or several
items and the **continuous manuscript editor** opens all of their scenes as one
writing surface, while every scene stays its own Markdown note. Every selected scene
is loaded up front, with no lazy loading as you scroll. A large manuscript can take a
few seconds to open, but from then on you can scroll, search, and jump anywhere in it
without anything reloading. Formatting and analysis tools sit in **writing rails** at
the edges of the page.

![The Binder with a book in three Acts beside the continuous manuscript editor and its writing rails](assets/screenshots/Binder%20and%20Manuscript%20stack.png)

The **Scene overview** and **Chapter overview** show the whole book as tables, where
you can plan scenes and chapters, edit many scenes' metadata at once, set word goals,
and see where plot points and storylines fall.

![The Scene overview’s Narrative tab, with plot points, Plotlines, Threads, Promises and word goals for each scene](assets/screenshots/Scene%20Overview%20Narrative.png)

### Revise

- **Prose analysis** highlights long sentences, dialogue, passive voice, filter words,
  adverbs, and words you want to avoid. **Editorial** reports readability, rhythm,
  vocabulary, and more, and **Echo Finder** finds repeated words and phrases. Saga
  points out where to look; it never rewrites your prose.

  ![Sentence length highlighted in the manuscript, with the Highlighting menu open](assets/screenshots/Manuscript%20Prose%20Analysis%20Text%20Highlight.png)
- **Style sheets** record your book's conventions for spelling, titles, numbers,
  punctuation, and terminology, and **character style sheets** record each character's
  own voice. **Consistency** finds where the text varies or departs from them, and
  corrects only the occurrences you choose.

  ![Editorial’s Consistency tab listing variants and deviations from the style sheet](assets/screenshots/Binder%20and%20Manuscript%20stack%20Editorial%20Consistency.png)
- **Comments** attach to passages without touching the text, and **Dictionary** and
  **Thesaurus** lookups open in the sidebar.

  ![The Comments panel beside the manuscript, with open and resolved comments](assets/screenshots/Binder%20and%20Manuscript%20stack%20Comments.png)
- **Statuses** and your own **revision passes** track where each scene stands.
- **Snapshots** keep earlier versions of a scene, a chapter, or the whole manuscript.
  Review what changed since a snapshot while you write, and recover single passages.

  ![Snapshot review showing additions and removals since a snapshot, inline in the manuscript](assets/screenshots/Binder%20and%20Manuscript%20stack%20Snapshot%20Revision.png)
- **Split and merge** scenes and chapters, with connected material following and an
  Undo that survives a restart, or **cut** material from the book without deleting it.
- **Export** a book or a selection to DOCX, PDF, EPUB, HTML, Markdown, or plain text,
  with presets for a standard manuscript, a reading copy, or an ebook.

### Build a world

Any Obsidian note inside your chosen Lore folder is Lore; it needs no special format.
Saga gives Lore types, properties, and an image gallery in the **Lore Details** panel,
creates new Lore from a name in your prose, and can link Lore into your manuscript
automatically (off by default).

![Lore notes by type in the file explorer, each marked with the books it applies to](assets/screenshots/Lore%20File%20Explorer.png)

**Lore History** lets Lore change as the story unfolds. Choose what changes over time,
such as a character's allegiance or a city's ruler, and save a new state whenever it
does, tied to a Timeline event, scene, or chapter. See what was true at any point, in
world time on your calendar or in manuscript order, and compare states side by side
in the **Lore explorer**, which also lays out all of your Lore as one table.

**Lore relationships** connect Lore notes: families, friendships and rivalries,
organizations and chains of command. Explore them as a network, a family tree, a
hierarchy, or a list, save arrangements as maps, and record how relationships change
through the story.

![The Relationships workspace: a network of relationships centred on one character](assets/screenshots/Lore%20Relationships.png)

### Plan the story

Planning happens on Obsidian's native Canvas. The primary **Planning Canvas** stays
in sync with the Binder and your manuscript folder in both directions: scene cards are
your real notes, and chapter and act groups match your folders. Add a scene on the
Canvas and its note is created; move a card to another chapter and the note moves with
it; create, rename, or move scenes and chapters in the Binder and the Canvas follows.
Record each scene's goal, conflict, outcome, tension, POV, and participants.

![The Planning Canvas: Chapter groups with scene cards, plot points and Promises](assets/screenshots/Planning%20Canvas%202.png)

- Add beats from **story structures** such as Three-Act Structure, Save the Cat!, or
  The Hero's Journey, or from your own. Develop them in the **Beat sheet**, and check
  pacing against your book's length.

  ![The Beat sheet for Save the Cat!, with a beat’s synopsis and its assigned scene](assets/screenshots/Beat%20Sheet.png)
- **Promises and Payoffs**, **Plotlines**, and **Threads** follow setups, storylines,
  and recurring clues through the book. In a Series, Plotlines and Threads continue
  from one book to the next and can be followed across every book in the Series.
- **Knowledge** tracks which characters learn each secret, and when, and where the
  reader learns it.

  ![The Knowledge workspace: who learns a secret, at which event or scene, and where the reader learns it](assets/screenshots/Knowledge.png)

### Place events in time

Create **Timeline** events from your manuscript or a Timeline view, and see them in
world time or manuscript order, for one book or a whole Series. Use standard dates or
**custom calendars** of your own, with leap rules, clocks, and phases, and compare
dates between calendars.

![The Series Timeline in a custom calendar, with book lanes and Event details](assets/screenshots/Series%20Timeline%20Event%20Panel.png)

### Map the world

Saga has its own **map generator**. It builds Worlds, Continents, Countries, and
Regions with terrain, coasts, rivers, biomes, and road networks, and Cities and
Villages with streets and buildings. Generated maps keep **continuity across scales**:
a map generated inside its parent inherits the land, rivers, and places already there
and adds finer detail, all the way down to a single City or Village.

![A generated Country map with one of its Regions selected](assets/screenshots/Map%20Generated%20Parent%20Country.png)

Alongside the generator are three more sources: your own **image** maps, **imports**
from Azgaar's Fantasy Map Generator, and the real-world **Geographical Atlas**. All
four work the same way. Give a Location note its map, place Locations, draw areas and
routes, move between parent and child maps, and follow characters' **journeys**
through the story with estimated travel times. The Atlas's online map and road routing
are optional and off by default.

![A generated Region map following a character’s journey, with its estimated travel time](assets/screenshots/Map%20Generated%20Region%20Travel%20Journey.png)

### Track progress

- **Project and Series statistics** cover manuscript length and composition,
  characters, storylines, structure, chronology, Lore, geography, and writing activity.

  ![The Project statistics overview: totals, manuscript distribution, character presence and storylines](assets/screenshots/Project%20Statistics%20Overview.png)
- **Writing History** records the writing you do, with goals, streaks, and CSV import
  and export.

  ![Writing History for a month: daily words added and removed, a writing calendar and records](assets/screenshots/Writing%20History.png)
- **Scrivener import** brings in a Scrivener 3 project's manuscript, comments,
  statuses, and writing history.

### Projects, Series, and more

Keep any number of books in one vault, each with its own manuscript, Lore, and
planning. A **Series** groups books in reading order and lets them share Lore,
planning, and optionally a calendar, with timelines, storylines, Lore, and statistics
across the whole Series. The **Name generator** creates character names from your own
CSV name lists.

## Requirements

- **Obsidian 1.15.1 or later on desktop.** I develop and test Saga on Windows.
  macOS and Linux have not been tested, and Saga does not run on mobile. See
  [Compatibility and known limitations](#compatibility-and-known-limitations).
- The **Bases** core plugin, for the Timeline, Lore explorer, Plotlines, Story
  structure, and Statistics views.
- The **Templates** core plugin, if you want to insert templates into scenes.

## Installation

Saga is not yet available in Obsidian's Community plugins browser, so it is
installed by hand:

1. Download `main.js`, `manifest.json`, and `styles.css` from a
   [Saga release](https://github.com/SagaPlugin/obsidian-saga/releases) or the latest release here:
   https://github.com/SagaPlugin/obsidian-saga/releases/latest/download/saga.zip
2. Create the folder `.obsidian/plugins/saga/` in your vault and copy the three
   files into it.
3. Restart Obsidian, then enable **Saga** under **Settings → Community plugins**.

The user guide covers [installation and updates](HELP.md#requirements-and-installation)
in more detail.

## Getting started

A **project** is one book. Under **Settings → Saga → Book projects**, choose **Add
project** and set three vault folders: a **manuscript root** for scenes, a **Lore
root** for worldbuilding notes, and a **Planning root** for the Planning Canvas,
timelines, and related views. Make it the **Active project**, then open the Binder
from the folder-tree ribbon icon and select a folder to start writing.

Existing Markdown notes can be used as scenes. Saga keeps their order with a numeric
prefix in each filename, adding one to notes that lack it.
[Set up a project](HELP.md#set-up-a-project) walks through each step and explains
what Saga creates in your vault.

## Your data

Scenes, Lore, Timeline events, Plotlines, Threads, the Planning Canvas, and Base files
are ordinary Markdown, `.canvas`, and `.base` files that you can open, sync, and back
up like any other note, and they stay readable with Saga turned off. Maps, Lore
History, Knowledge, and Lore relationships are JSON files that Saga manages in your
Planning root.
Snapshots are kept in a hidden `.saga` folder in your vault, which Obsidian Sync does
not sync.

Settings, projects, comments, statuses, calendars, style sheets, and Writing History
live in Saga's plugin folder, `.obsidian/plugins/saga/`. Obsidian's **Uninstall**
button deletes that folder, so back it up first. Updating replaces only the three
release files, and opening an existing project does not rewrite your files. The user guide explains
[where everything is stored](HELP.md#where-saga-stores-your-data) and
[what to back up](HELP.md#backups-and-troubleshooting).

## Compatibility and known limitations

- **Platforms.** Saga has been tested on Windows with Obsidian 1.15.1 and 1.16.2. It may work
  on macOS and Linux, but I have not tested it there and cannot support them yet.
  It is desktop-only and does not load on mobile.
- **Canvas planning.** Synchronizing the planning Canvas with your manuscript uses
  parts of Obsidian's Canvas that are not in Obsidian's public plugin API. Saga
  checks for them before use, but a future Obsidian update could disable Canvas
  planning features until Saga is updated. Your Canvas files and notes remain
  ordinary files either way.
- **Splitting and merging** moves files with the help of a part of Obsidian's Canvas
  that is not in its public API, checked for Obsidian 1.15.1 and 1.16.2. On another Obsidian
  version these actions refuse with an explanation until Saga is updated.
- **Harper.** Saga checks whether the installed Harper plugin can annotate the
  active manuscript scene. Compatible updates work automatically. Harper 2.13.0
  and 3.2.0 have been confirmed in Obsidian. If an update changes an interface
  Saga needs, manuscript annotations can become unavailable. Harper continues
  to handle ordinary notes independently.
- **Geographical Atlas.** The online map and road routing depend on free services
  run by third parties (OpenFreeMap and FOSSGIS), which have their own usage limits
  and may change or become unavailable. Road routing follows today's road network.
  Maps you have stored locally and routes you have already saved keep working.
- **Generated maps** are shaped through their settings, influence drawing, and
  regeneration. Detailed manual editing of generated terrain and buildings is not
  available yet. Saga can still refuse to generate a City when a road from its Region
  bends or enters in the sea or a lake, and a City or Village on permanent ice. The
  message says why.
- **Custom calendars.** After you change a calendar's arithmetic, existing events
  must be converted one at a time; there is no batch conversion yet. Events with
  custom dates appear undated to tools that read Obsidian's native **Date** property.
- **Prose analysis.** Passive-voice and show-versus-tell detection, and Consistency's
  word lists, are English-only.
- **Writing History** counts writing done in Obsidian's editors while Saga is
  running. It cannot reconstruct earlier writing, except through CSV import.

## Privacy and external access

Saga has no telemetry, advertising, account requirement, or paid features. Core
writing, generated maps, and image maps work entirely offline. A few optional
features connect to outside services:

- **Dictionary and Thesaurus** panels load Wiktionary and WordHippo by default, or
  the sites you configure. The site receives your lookup text and ordinary
  connection information such as your IP address and browser headers. The embedded
  pages can load their own third-party resources.
- **Geographical Atlas.** The online map comes from OpenFreeMap, served through
  Cloudflare, which receive the map areas you view. Road routing uses FOSSGIS's
  OSRM service, which receives your waypoint coordinates. The map and road-routing
  connections are separate, both are **off by default**, and each is turned on only
  after a disclosure of what is sent. Saga remembers your choices. Downloading
  map data for offline use also contacts OpenFreeMap when you start the download
  process, including the size check before you confirm. Offline area downloads
  are limited to 3,000 tiles and 50 MB each. These providers log
  requests under [OpenFreeMap's privacy policy](https://openfreemap.org/privacy/)
  and [FOSSGIS's privacy policy](https://www.fossgis.de/datenschutzerkl%C3%A4rung)
  (in German). Routes that follow roads show an OpenStreetMap credit on the map.

Some features access files outside your vault:

- The **Name generator** reads CSV files in the folder you configure. The **local
  Atlas** reads and writes map files in the folder you choose.
- **Imports** read the files you select. For Scrivener, you choose a `.scriv`
  folder. Saga reads its project index, the manuscript files needed for import,
  and any available Writing History. Saga leaves the source files untouched and
  writes the imported data into your vault.
- **Export (advanced)** can write outside the vault when you choose a destination
  in the system Save dialog. It stages the export in a temporary file beside the
  destination and remembers the last successful export folder. PDF printing also
  creates temporary HTML in your system's temporary folder for an offline print
  window. Saga closes the window and removes its temporary folder after printing.
- Folder dialogs can create new folders, and **Reveal** opens your file explorer.

## Support and feedback

Saga is a personal project that I maintain in my own time. I read bug reports and
suggestions, but I cannot promise response times or that every request will be
implemented.

- **Bugs and suggestions:** open an issue on
  [Saga's GitHub repository](https://github.com/SagaPlugin/obsidian-saga/issues). Include your
  Saga and Obsidian versions, your operating system, and the steps that cause the
  problem. Please do not attach real manuscript or Lore content; a small example
  vault or a description is enough.
- **Security problems:** report them privately, as described in
  [SECURITY.md](SECURITY.md), rather than in a public issue.
- **Email:** [SagaPlugin@proton.me](mailto:SagaPlugin@proton.me), for anything that doesn't suit a public
  issue.

## License

Saga is MIT licensed, copyright 2026 Petatorias. See [LICENSE](LICENSE) and the
[third-party notices](THIRD_PARTY_NOTICES.md) for the terms that apply to included
libraries and assets. Atlas geography uses
[OpenStreetMap data](https://www.openstreetmap.org/copyright) under the ODbL, with
OpenFreeMap and OpenMapTiles map and style credits. Downloaded fonts, styles, and map
data keep their own licenses. No purchase or API key is required for Saga's current
integrations, but the hosted services' own terms and availability still apply.
