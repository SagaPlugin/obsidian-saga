# Changelog

Notable changes to Saga are listed here, newest first. Until version 1.0, a release can
both add features and fix problems. Any release that changes how your files or settings
are stored will say so here, with what to back up first.

## 0.9.4 — 2026-12-28

A large update for City maps: six themes to choose from, redrawn buildings, streets, and
land, and docks and river landings. The map toolbar is tidier, and zooming in on a City
no longer freezes Obsidian.

### Before you update

Installing this version doesn't change your map files, and the Cities you already have get
the new drawing without being regenerated. But a City with a **Theme** other than European
**can't be opened in Saga 0.9.3 or earlier**. Update Saga on all your devices before you
choose one, and back up your vault first. A City that you regenerate to get docks still opens
there, but shows as out of date.

### Added

- **City themes.** Choose what a City is built like with **Theme**, beside **Style** in the
  map toolbar: **European**, **Desert**, **Chinese**, **Fantasy**, **Classical**, or
  **Norse**. Each has its own houses, shops, temples, government halls, forts, walls,
  markets, docks, and farms, for rich and poor Cities, and its own colours on the Region
  map. Your Cities stay European until you choose otherwise. Changing the theme redraws the
  City at once, and never changes its streets, population, or land.
- **Docks that fit the City.** A small town by a sea or a lake has one or two docks, and the
  largest ports more than twenty. More trade gives more docks, and a large City may get a
  second harbour. Cities by the water that you already have show as out of date, and get
  their docks when you regenerate them.
- **River landings.** Cities on larger rivers have timber landing stages with moored boats.

### Changed

- **Redrawn Cities.** Houses stand in closed rows that turn with the streets, with yards
  and gardens behind them, and you can tell shops, inns, workshops, and stores apart. Town
  walls have gatehouses and towers, main streets stand out from lanes, and bridges and quays
  meet the water. Farms and hamlets have houses and barns of their own.
- **City land to the edge of the map.** Woods, fields, marsh, snow, dunes, and rocks are
  drawn on the whole map, following its terrain and climate.
- **One map toolbar.** Every kind of map has the same row of icons in the same order. The
  first button says what the map is made from, and its arrow holds the other sources and the
  **Seed**. In a narrow pane, what doesn't fit moves into a **…** menu.
- **An empty map shows how to start.** Its choices, such as **Generate** and **Import
  image**, are in the middle of the map.
- **Large maps respond faster.** In a project with very many maps, redrawing a large map
  could take more than a minute. It now takes about two seconds.

### Fixed

- Zooming in on a City map no longer freezes Obsidian.

## 0.9.3 — 2026-12-26

A large update for the map generator: maps that open much faster, natural shapes and
coasts, inland seas, forests and settlements in the cold, redrawn mountains and Villages,
and linked maps that stay current by themselves. It also fixes splitting, merging, and
templates on Obsidian 1.16.2.

### Before you update

Installing this version doesn't change your maps. But some maps that you make, regenerate,
or sync in it **can't be opened in Saga 0.9.2 or earlier**:

- a Region or a Village that you generate or regenerate;
- a child map that you make, regenerate as a whole, or sync, and its parent map;
- a parent map that you generate as a whole around maps you already had;
- a peninsula or an archipelago, and any map with an inland sea or a large lake of its own
  or around it.

Other maps whose terrain you regenerate do open there, but show different ground cover and
read as out of date. Back up your vault before you update, and back up a map and its
parent map before you regenerate or sync them.

### Added

- **Countries and coasts of every shape.** New Countries are no longer nearly round, and
  coasts vary: straight, with coves and lagoons, headlands, a gulf, or sea on two sides.
  **Landform** has two new choices, **Peninsula** and **Archipelago**, for Regions and
  Countries. A Country made around existing Regions lies where they leave room for it, and
  every bit of their islands and shores stays theirs.
- **Inland seas and large lakes.** **Inland water** in Configure gives a Region, Country,
  or Continent an inland sea, where rivers end, or a large lake with a river that leaves
  it. Maps on its shore show the same water at the same place and level, also after
  syncing and changing borders.
- **Regions on an inland sea or a large lake.** When you place a map with a coast in a
  Country or Continent, you choose whether its sea is open, an inland sea with land all
  around, or a large lake. A landlocked Country can now hold such a Region.
- **Named waters.** Every inland sea and large lake is a place you can link or rename, on
  Worlds too, and cities on a large lake can be ports.
- **Forests and settlements in the cold.** Cold maps can have large conifer forests, and
  Villages and Cities can stand on snow-covered ground. Only permanent ice stays empty.
- **Illustrated land around Villages.** Woods, marsh, grass, rock, sand, and snow are drawn
  all the way to the edge of the map, following its terrain and climate. This also applies
  to Villages you already have. Turn it off with **Ground cartography** under **Layers**.
- **Update both maps.** After you regenerate one of two linked maps, this button does the
  rest in the right order.
- **Resize a City or Village without a Region.** When its population outgrows the map,
  regenerating offers to resize the map with it.

### Changed

- **Maps open faster.** A landscape map you open again appears almost at once, maps with
  linked maps open much faster, and after a restart Saga only checks the map files that
  changed.
- **Linked maps show the same land.** A new child map has natural borders and coasts that
  fit those of its neighbours, and carries on the mountains, climate, rivers, lakes,
  places, forests, roads, and sea depths of its parent map. A parent map made around
  existing maps continues what they show at their border. An existing map gets this when
  you regenerate it as a whole.
- **Linked maps stay current by themselves.** Places, forests, and roads you change on a
  parent map reach its child maps in the background. When you change the area of a map, one
  confirmation updates both maps, with new places on the new ground.
- **One place, one note, one name.** Linking, unlinking, or renaming a place on one map does
  it on every linked map that shows it. Saga asks when two maps have different notes, and
  the details show which other maps have the place.
- **Every Village setting shows on the map.** Form, livelihood, history, building character,
  surroundings, and palisade each change something you can see, and a Village without a
  Region has roads to the edge of its map. An existing Village keeps its layout until you
  regenerate it.
- **New mountains and forests on Region and Country maps.** Mountains are connected ranges
  with worn summits, rough slopes, and the green of the land climbing their valleys, and
  forests are made of uneven trees that stand out from each other. This also applies to
  maps you already have, without regenerating them.
- **Region and Country maps show their climate.** In the cold, snow lies on open ground,
  trees, and mountains, and in dry country the mountains take the warm colour of the land.
  This applies to existing maps too.
- **New Regions have natural shapes and the size you ask for.** They are long, broad, or
  bent like the Regions of a Country. **Width** and **Height** are now the size of the
  Region itself, not of the map around it.
- **A new parent map suits the maps you already have.** When you make a Country, Continent,
  or World for existing maps, Configure starts with a biome, temperature, and moisture that
  match them. A World takes only the moisture.
- **Impossible map settings are greyed out.** Configure no longer offers what your existing
  child maps rule out, and says which map is the reason.
- **Clearer map dialogs.** Regenerating and syncing say in a few words what changes, what
  stays, and what to watch for. The message triangle turns orange only when there is
  something to do, with the button beside it, and every sync shows its progress.

### Fixed

- **Obsidian 1.16.2.** Splitting and merging scenes and chapters works again, and so does
  **Insert template** in the continuous manuscript.
- Text at the start of a scene is no longer hidden when the line that closes its properties
  ends in spaces.
- Obsidian no longer crashes when you change the border of a linked map, or update, detach,
  delete, convert, or import a map, in a folder with very many large maps.
- Fewer maps are refused. A child map can be generated where you already opened an empty map,
  a coastal Country around an inland Region always finds a coast, and Cities no longer fail
  because of their mesh, a stream at their centre, or a street that crosses the water. A City
  whose place lies on a river is built on the nearest bank.
- An inland area beside a land border no longer gets a sea on its own map. Regenerate an
  existing map as a whole to correct it.
- Forests and mountain ranges no longer go missing when a child map gets a new border, and
  ground added on two opposite sides of a map is no longer missed.

## 0.9.2 — 2026-12-20

### Fixed

- In Lore Details, **Add image**, **Add relationship**, and **Add property** are whole again
  instead of running out of the panel.
- In Plot, the add buttons with a label, such as **Add thread** and **Add plotline**, have
  their full width again.

## 0.9.1 — 2026-12-20

Better filters and long gaps in the Timelines, and tidier panel headers. Nothing
changes in how your notes are stored.

### Added

- **Timeline filters.** The project and Series Timelines have a **Filter** button. Show
  only events with the characters, locations, Plotlines, or Threads you choose, or within
  a date range on any calendar. Match all or any of your conditions, and save the filters
  you use often for a project or a Series.
- **Long gaps in World time.** When a few events lie far from the rest, the empty time
  between them shrinks to a narrow band that says how much is skipped. Choose its label,
  or the fold button beside the zoom controls, to see the true length.
- **Pin in Event Details.** Keep one event open while you select others or open Lore
  notes.

### Changed

- **Filter** replaces the Timeline's separate Character and Location dropdowns.
- The Timeline's chapter filter and the Knowledge timeline's learner choice are now
  search fields, which are quicker to use in long books.
- Timeline toolbars stay on one line in much narrower views.
- Lore Details and Plot show their buttons beside the panel heading, so long titles have
  the full width. When some buttons don't fit, a thin orange line shows that you can
  scroll to more.

### Fixed

- Escape closes a filter dialog again after you choose **Clear**.

## 0.9.0 — 2026-12-16

The first public release of Saga, for Obsidian 1.15.1 or later on Windows desktop. The
[README](README.md) shows what Saga offers, and the [user guide](HELP.md) explains how to
use it.
