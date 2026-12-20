# Interactive map

Status: plan, revised 2026-11-30 after a research swarm. Nothing built. **No UI is built before the design phase (step 0) is approved.**

- Research notes (local, private): `E:/gdt-playground/refs/map/`. Files:
  - `recommendation.md`
  - the two critiques
  - four lane reports
  - `appsample-features.md`
  - `scratch/transforms.json`
- Open decisions are marked **[user]**.

## Goal

A map of Teyvat on teyvat.me that looks like the in-game map, drawn from the game's own map art. On top of it goes the account's own progress:
- which waypoints, Statues and domains are unlocked;
- which areas are revealed and how explored they are;
- later, the chests Capture saw.

The map works signed out. A signed-in account (or guest) sees its own state.

## What we have

- **Map art and geometry, from the game client:** `E:/gdt-playground/map`, built 2026-10-19.
  - Tiles: 512 px WebP pyramids for 18 maps (Teyvat, Enkanomiya, the Chasm, Sea of Bygone Eras, Simulanka, Ancient Sacred Mountain, Lunar Highlands, Temple of Space, Golden Apple, teapots…). That is 9,284 files, 80 MB.
  - Geometry: one map square is 1,024 game units; screen right = −z, up = +x.
  - Canvas renderer that matches the game's zoom within 0.02%.
  - Underground: `layers.js` has every layer group, floor outline and floor point. The floor pictures (253, placed from the client's `Floor_<id>` prefabs) are in the auto-macro-builder copy. **No floor switch was ever finished.**
- **Points, newer set:** Tea Time's `assets/points.json` (7.2, 2026-11-23).
  - Teyvat: 1,031 points over 7 maps: 681 waypoints, 65 Statues, 77 domains, 65 other teleports. Then the Frost Moon's waypoints and transits, plus Enkanomiya, the Chasm, the Sea, Ancient Sacred Mountain and Temple of Space.
  - Ours is 7.1, Teyvat only: 641 / 63 / 77.
  - The builder moves into genshin-game-data and is rebuilt per patch, so neither copy stays the source.
- **The account's map state, already uploaded** as `gi_exploration`:
  - unlocked points per scene;
  - revealed areas;
  - exploration per area;
  - Statue levels, domains cleared, offerings, reputation.

  Shown today on Collections → World.
- **HoYoLAB's official map.** Facts checked 2026-11-30:
  - **Contents:** 90,360 points on Teyvat under 719 labels. Chests: 3,600 on Teyvat (Common 1,485 / Exquisite 1,131 / Precious 392 / Luxurious 176 / Remarkable 416); about 4,000 over 7 maps.
  - **Coordinates:** already game units. Our own fit over 818 shared points gives `map = (−z − 748.2, −x + 2327.8)`, scale 1.000, median error 4 units. Six other maps fit too, each with its own scale.
  - **CORS:** the API allows only `act.hoyolab.com`, so teyvat.me pages cannot read it.
  - **Terms:** the COGNOSPHERE terms forbid copying, republishing or scraping service content.
- **Packets (7.2):**
  - Entity-appear is command 4469, list on field 2. The gadget fields are unchanged from 7.1: gadget_id, group, config, state, position.
  - Gadget states: 0 = closed, **101 = locked** (a puzzle chest), 102 = opened, which is never sent.
  - Real tiered chests are an allow-list of 136 gadget ids (`SceneObj_*Chest_<kind>_Lv1-5`), not GadgetExcel `type == Chest` (321 ids, which include investigation spots and props).
  - Positions repeat exactly between sightings.
  - The 7.2 opening message (7.1's `WorldChestOpenNotify`) is **not yet proven** on a real trace.

## Phases

### The user's direction from the first design round (2026-11-30)

- **A public page like `/fun`**, open signed out.
  - Signed in: marks are stored with us and Capture fills them.
  - Signed out: everything is stored in this browser only (the Fun pattern).
- **It shows everything**, not just what can be collected: teleports, chests, puzzles, oculi, enemies, local specialties, ores…
- **Icons are the game's own, from our datamine:** the chest icon (closed / opened), oculus item icons, enemy portraits (`UI_MonsterIcon_*`), item icons, waypoint, statue, domain marks.
- **Layout:**
  - A's floating top-left menu, like appsample and the official map;
  - C's detailed sidebar;
  - D's floor picker;
  - not B.
- That combination is option E on the design canvas: https://claude.ai/artifact/W3HEqFL9T3SipmARDV2RBB.
- **Approved by the user on 2026-11-30, after three rounds of polish.** The marker rules agreed in those rounds:
  - Waypoints, Statues of The Seven and domains use the game's own map marks, with no pin.
  - Everything else is a standard round pin with a point, with the game's icon inside, sized per icon from its measured empty margin so the visible art fills about 80% of the head. All pins are one size.
  - Chests use the game's generic chest icon (`UI_Icon_Chest_Normal` / `_Open`) on a pin filled by tier: grey Common, blue Exquisite, purple Precious, gold Luxurious. Tier dots sit on top of the pin: 1 dot, 2 side by side, 3 as a triangle, 4 as a 2×2 square.
  - Enemies show their portrait cropped to a circle, with "×N" for a group.
  - Not yet seen: a dashed ring and "?". Opened or found: 30% opacity plus a ✓ (opened chests use the open-chest icon).
  - Zoomed out: only waypoints, Statues and domains, with a "Zoom in to see chests, enemies and more" note.
  - Signed out: "Saved in this browser" plus Sign in in the bar.

### 0. Design phase (before any UI)

A/B/C/D options in Claude Design on the Tracker Design System, asked with the question tool. Cover:
- where the map lives (its own section, Collections → World, or a public `/map` like `/fun`);
- the full-screen layout at 390 / 1366 / 1920 px;
- the filter panel and category groups;
- point states (unlocked / locked / opened / seen), never by hue alone;
- the floor panel;
- the point card;
- the account switcher on the public page.

### 1. The map, the account's unlocked points, underground floors

- **Game data:** a new `@gdt/game-data/map` section, built from the dump plus the client decoder and rebuilt per patch (a `patch-checklist.md` step). It holds:
  - maps, regions, layers and floors;
  - points per scene (id, kind, position, floor, name text key in 15 languages).
- **Tiles:**
  - On gi-cdn (workers.dev), never teyvat.me.
  - Static, about 9.3k files.
  - Their own service-worker cache.
  - Per patch, rebuild only the maps that changed.
- **Viewer:** the canvas renderer as a Vue component (no new dependency), with:
  - map switcher and region list;
  - search;
  - filters by kind;
  - a link per point (`?p=<scene>:<id>`).
- **Underground floors:**
  - A floor panel opens when a point on a floor is picked, and a "show layers" toggle draws every floor.
  - The floor art goes over the base map, which dims.
  - Dotted lines run from a floor's entrances to the picked point.
  - Floor pictures come from the `Floor_<id>` prefabs.
- **Personal layer:** from the newest capture that shared `gi_exploration`; it follows gi_off and time travel.
  - Unlocked vs locked waypoints, Statues and domains.
  - Revealed areas.
  - A "left to explore" list of areas under 100%, most left first.
  - Statue levels in the region panel.
- **"Open on HoYoLAB"** on every point: a link to their map at the same spot, with our transform turning game units into their coordinates. Their chests, puzzles and guides stay one click away. It carries none of their data.
  - Verify the link format in a browser first.
- **Not in phase 1:** shading areas at 100% as "all chests done". The area table has no outlines (WorldAreaConfigData rows carry none), and it would tell the player nothing the game's own % doesn't.
- **Modes:** guest and demo through the route emulation; staff Inspect read-only.
- **Cost:** tiles static ($0). The personal layer reads data the account already loads; no new D1 rows.

**Built (map-p2, the user's pick "A: Like the game" on https://claude.ai/artifact/TnGMf5ggNAzXNFw9PuqmpN, 2026-12-05): the map border.** Outside the open world the canvas draws a dark layer (`rgb(7, 10, 26)` at 0.9) with a sparse star tile fixed to the screen, then the edge as a 2 px teal line over a 10 px glow at 0.25, and a 1 px pale inner line (CSS px at every zoom; no shadows or filters), over the tiles and floor pictures and under names and pins. It hides the unreleased placeholder land and the ground past the tiles. Data: gi-cdn's static `border/index.json` (`{rev, maps}`, 5-minute pointer) and `border/<rev>/<map>.json` (`{v: 1, map, edge, inner}`, flat rings in game units, the outside filled even-odd), built from the game's own fog masks in the gi-cdn repo. Tracker: `src/data/map-border.ts` (reader, rings to picture px, look), `map-border-data.ts` (loader: the pointer once, one file per map once its first tiles are asked for, a failure retried no sooner than 5 minutes; a map not listed or a failed file draws nothing), `MapCanvas.vue` `drawBorder` (paths built once per file). Dev fixture: `dev/map-border/` (made up), `VITE_BORDER_HOST=/dev/map-border/`.

**Built (map-p2, 2026-12-08, the user's third review of the border): opaque outside, narrow smooth fade, twinkling stars, bubbly edge.** The outside is cut out of the map's canvas (`destination-out`) over the stars' canvas and a box of `rgb(7, 10, 26)`, so it is opaque: nothing of the tiles or the unreleased placeholder land shows, and names and pins drawn after stay on top. The fade is about 40 game units (3-18 CSS px): one stroke of the outside colour per device px (6-40), wider ones fainter, with alphas (`fadeAlphas`) chosen so the stacked strokes leave each band at a smoothstep darkness (`fadeDarkness`), fully dark on the edge and with no visible step. The edge is two rows of dark round dots (a `[0, spacing]` dash with round caps: radius 6 px every 23 px and 9.5 px every 37 px) centred on it, each with the same soft rim, drifting 2.2 and -1.5 px a second the opposite ways so their union wobbles, at 0.55 of that size at the farthest zoom (`bubbleScale`); `BORDER_BUBBLES` turns them off. Only the stretches of the edge near the view are stroked. The stars are a canvas under the map's: per 60 px cell of the sky, 0-2 stars from a hash of the cell (`starsInCell`: size, brightness, own twinkle period 2-7 s, phase and depth, about a third twinkling clearly; no tile, so no repeat), painted in 20 brightness steps (one filled path each), moving 4% of every pan by a CSS translate of a canvas 64 px larger than the view on every side (laid out again only past half that). One animation loop (stars 24 times a second, the map 15 times a second for the bubbles' drift) runs only while the outside is in view (the edge near the view, or the view's centre off the map: `insideRings`), the tab is visible and motion is allowed; reduced motion draws everything once, still. The faint edge line and the CSS-animated star layers are gone. Measured (puppeteer, CPU x6, 1366 px): the border adds about 1 ms to a pan frame, a star tick costs about 1.3 ms; the bubbles' cost is the map's own redraw, 15 a second while the edge is in view.

**Built (map-p2, 2026-12-09, tracker 1.21.11, the user's review of Track left: "the marker should follow view port dynamically"): the edge follows the panels' outline.** The rail's and the right column's wrappers are as tall as the map, so the free rectangle stopped at the kinds panel's right edge all the way down; they are now `data-map-obstacle="group"` and each panel inside is measured by itself. `layoutEdge` takes the view and the panels: a point is off screen only when it is outside the view or under a panel, and each pin and chip is slid outwards from the free rectangle's edge to the view's edge or the panel beside it (`slideOut` in `map-track.ts`), so below the kinds panel the pins sit by the rail and below the region panel by the zoom buttons. The map is drawn at once when its box changes size (it was drawn a frame late, so it blinked empty while the app's sidebar slid). The app's sidebar has Map between Collections and Endgame (`MAP_SECTION` in `shell/nav.ts`: the public route, lit as its own entry; staff Inspect has no Map tab).

**Built (map-p2, 2026-12-08, the user's fourth review of the border, after 1.21.9: "the border just break", the outside edge jagged, the inside line gone, the fade too small and not like the game's soft noise, the stars no longer twinkling): smooth edge, line back, wide cloudy fade, stars that show.** The bubbles and the 15-a-second redraw of the map for them are gone: the map canvas is never redrawn on a timer. The edge is smoothed once per file (`softEdge` in `map-border.ts`): the file's ring resampled every 8 game units, smoothed with a Gaussian of 16 units, then moved into the map by the farthest any smoothed point lay outside the file's edge (`slip`, about 6 units on Teyvat; 5 of 15,157 points stay outside, by at most 0.9 units) plus a gentle wobble of 0-5 units (three waves of 160, 90 and 50 units, each a whole number of times round the ring; at a cape the inset stops at 0.6 of the bend's radius so the curve never folds). It is drawn as quadratic curves through the midpoints, built into `Path2D`s once per file for five point strides (`edgeStride`: points at most 3 CSS px apart for the cut and the line, 6 for the fade) and stroked whole: stroking a prebuilt path costs far less than tracing the part in view every frame. A view finds whether the edge is near it from boxes of 32 points (`ringChunks`). The line is back: 1.5 CSS px of `rgb(86, 206, 176)` at 0.6 over an 8 px glow at 0.07, on the smooth curve. The fade reaches about 95 game units (10-48 CSS px, then its blur's tail): one stroke `0.6` of the width each side of the edge, painted with a cloud noise in the outside colour (alpha 0.5-1, a 256 px tiling value noise of 16 cells, two octaves, turned 0.5 rad, each cell 110 game units or 1.2 times the fade's width in units, fixed to the map) and blurred by `0.4` of the width (`ctx.filter`), then a plain one `0.3` wide blurred by `0.15`, so it is dark at the edge and comes in deeper here and shallower there (measured: a quarter to two thirds dark 24 px in, gone between 55 and 90 px); without canvas blur, stacked thin strokes. The stars: on the live site they did run (the loop is gated only by the outside in view, a visible tab and reduced motion; the first look's breathing, which the user saw, was itself behind `prefers-reduced-motion: no-preference`, so the user's browser does not ask for reduced motion), but about 0.7 stars per 60 px cell, most 0.5-0.7 px and at 0.3-0.75 brightness, with only a third twinkling and those bright only briefly, so nothing visible changed. Now 0-3 per 56 px cell (1.5 on average), 0.7-2 px, 0.5-1 bright, half twinkling with a depth of 0.55-0.9 on their own 2.5-6 s clocks and a rounder curve; the twinkling half is its own canvas repainted 15 times a second (bucketed by brightness, small stars as squares), the steady half another canvas painted once per layout, both in one box moved for the parallax (unchanged, 4%). No fault in the data or the culling was found at the user's place; the old dash pattern restarted at the ring's first point, far from there. Measured (puppeteer, CPU x6, the border's added draw time per pan frame, before → after, 2000 / 1366 / 390 px): whole Teyvat +1.0 → +1.1 / +0.6 → +0.5 / +0.5 → +0.5 ms, a level-4 coast +0.5 → +1.2 / +0.5 → +0.1 / +0.9 → +1.0 ms, the user's place +0.2 → +0.7 / +1.0 → +0.9 / +0.6 → +0.6 ms; a star tick 0.35-1.45 ms (was 0.7-2.1 plus a 2-5.5 ms map redraw 15 times a second).

**Built (map-p2, 2026-12-09, the fifth look of the border, after the user's video of the game's own edge, "here is how ingame map border looks"): like the game.** The map is no longer darkened towards the edge: it keeps its full colour up to the line. The edge is one bright teal line (`rgb(78, 212, 214)`) that looks brushed. The ring is resampled every 4 game units (was 8) and smoothed with a Gaussian of 11 units (was 16), moved in by the slip and the gentle wobble as before (`softenRing`), then `edgeStrands` crinkles it into the map (three noise waves of 16, 44 and 130 units, the finest with straight kinks, summed about zero and spread, 0-11 units deep, plus a nick of 2.5-7 units on about half of every 200 units; never outwards, so the cut still hides everything past the file's edge) and makes two more strands off it, out 0-5 units and in 0-2.4 units, by slow noise that is zero over long stretches. The band between the strands is filled even-odd and the middle stroked 3.4 units wide (1.4-9 CSS px), so the width comes and goes like a brush stroke and grows with the zoom; the band is skipped when its strands are under half a px off. Moves towards the side a curve bends to stop at 0.3 of the bend's radius, the least within 24 units: no fold on the made-up coast's square corners or on Teyvat (0 self-crossings in all three strands, 0 of 30,315 middle points past the file's edge). The glow is one blurred stroke painted with a teal noise picture fixed to the map (patches of 150 units or three times the glow's width), laid with `destination-over` after the cut, so it lands only in the cut-away outside and the map is untouched: 15 CSS px plus 90 units out (18-300 px; the game's glow grows slower than its zoom). The pale inner line is back from the file's own `inner` rings (the game's second line: 105-126 units inside the edge on Teyvat, one ring each side in straits), smoothed with a Gaussian of 30 units (`innerLine`; 0 self-crossings), 9 units wide (1.3-22 px) in two soft strokes, one stroke when under 3 px. The outside is `rgb(15, 20, 32)` with two layers of large soft clouds (noise pictures of 230 and 520 px cells, turned differently so no repeat shows) painted on the steady stars' canvas when the sky is laid out, so they follow the 4% parallax and never animate; the stars are unchanged. The border is built in steps (`borderSteps`, one task each, then the paths a stride at a time; 74-83 ms in all on a desktop, the longest task being one ring's smoothing, about 25 ms there) into paths for six strides (up to 32). Measured (puppeteer, CPU x6, the border's added draw time per pan frame, mean, 2000 / 1366 / 390 px): whole Teyvat +1.1 / +0.1 / +0.8 ms, a level-4 coast +1.4 / +1.0 / +1.0, the user's place +1.6 / +0.6 / +1.3, the nearest zoom at a coast +1.0 / +1.1 / +1.4 (the fourth look: +1.1 / +0.5 / +0.5, +1.2 / +0.1 / +1.0, +0.7 / +0.9 / +0.6); a star tick 0.6-1.7 ms. Still unlike the game: the file's ring is coarse (86 units between points on average), so the game's sharp V-shaped notches and long straight runs are rounded and our crinkle is made up, not the mask's own; at the nearest zoom the game's line is a little thicker and its glow wider and brighter in places; the game washes the sea between the line and the inner line slightly grey, which is not done (the brief kept the map's colours).

### 2. Our own marker dataset (the user's decision, 2026-11-30)

**Decision:** we build our own data for every marker kind (chests, oculi, Seelies, puzzles, specialties, enemies…), so every position is in game units and consistent with our tiles and points. We copy no one's markers.

Chest and collectible positions are not in the client data, so the dataset grows from three sources:
1. **The game's own points** (phase 1): waypoints, Statues, domains, and anything else the client data places.
2. **Capture sightings** (option B below, now the chosen source):
   - Each opted-in Capture reports the collectible gadgets it saw: scene, group, config, gadget id, exact position.
   - A marker enters the public set only once k ≥ 3 distinct accounts agree on the exact position.
   - Privacy design from the sightings lane:
     - opt-in;
     - only gadgets not yet public;
     - one batch a day with no times;
     - own world only, never as a co-op guest;
     - unlinkable per-marker tokens, deleted once the marker is promoted.
   - Defences against fake reports (Capture is open source):
     - k-agreement;
     - group-neighbour and map-bounds checks;
     - caps per user;
     - a review queue for conflicts.
   - Published as a static file through the daily game-data release (about $0 at the baseline).
   - The 7.2 shape is known: entity-appear command 4469, list on field 2. A gadget allow-list per kind goes in game data (chests: 136 ids).
3. **Community submissions** (phase 4): signed-in users place missing markers with a note, screenshot or video. A marker is checked against Capture sightings where they exist, else by votes and staff review.

What this means for launch:
- It fills slowly. New patch areas take about 50 opted-in users; the old map takes 300–1,000 over months.
- So the map launches with the game's points, the account's own chests and the HoYoLAB link, and the markers grow from there.
- Show per region how complete our data is, never a false "all found".

**Seed and score (the user, 2026-11-30, second answer):**
- **No integrations for now.** We build ours first; asking appsample or anyone else waits.
- **Seed from existing data: HoYoLAB's official positions.**
  - We use HoYoLAB rather than appsample because appsample's chest counts equal HoYoLAB's exactly, so it is a copy of the same data, and its own additions carry no licence.
  - Only id, kind/tier, position, floor and difficulty are taken: no contributor text, screenshots, videos or names.
  - Converted to game units with our own fit.
  - The user's call (2026-11-30, revised): copy the positions once, convert them to our format and scale, and host them as our own data. appsample is acceptable as the source too, since it is reformatted the same way.
  - The user accepts the terms risk (COGNOSPHERE §7(c)) and overrides the Enka-style rule for this source.
  - Recorded so it isn't forgotten: a coordinate transform is reversible, so the copied positions stay recognisable as theirs. Rescaling or reformatting does not change that; only Capture-confirmed positions replacing them over time does.
  - Recommended still: keep this set out of the public MIT `teyvat.me-game-data` copy, so we don't relicense someone else's data as MIT.
- **Every marker has a score** = the number of distinct accounts whose Capture saw it at that position.
  - Seed markers show from the start, marked as unconfirmed.
  - A Capture sighting that matches a seed marker raises its score and moves it to the exact game position, so the dataset becomes ours over time.
  - Packet-only markers (no seed) show once the score reaches k = 3.
  - The point card shows the score ("seen by N players").
  - A seed marker never confirmed after its area is well covered is flagged for review, not deleted.

Line kept: markers appear on the website only after the daily batch, never live. A known risk the user should weigh: publishing positions learned from packets is more exposed than what a hand-placed community map shows.

**Built 2026-11-30 (tracker 1.21.0): the seed markers on /map.**
- **Data:** 93,029 markers in 564 kinds over the 7 maps (13 groups: chests, puzzles, oculi, collectibles, enemies, animals, specialties, ores, materials, wood, fishing, landmarks, other), built in the private gi-cdn repo (`pnpm run markers`, README "Markers") from the seed and served as static files at `<gi-cdn>/markers/`: a 5-minute pointer `index.json` names the live revision, everything else is immutable per revision (`kinds.json`, `names-<lang>.json` in all 15 languages, `<map>/<group>.json`). The contract is in gi-cdn's README. Marker ids are 1,000,000,000 + n, stable forever, so comments and links work on them. Left out: pure guide labels (World Quests, Interactive Text and two more) and labels under 40 points.
- **Tracker:** `src/data/map-markers.ts` (reader, grid index), `map-marker-data.ts` (loader; `MARKER_HOST`), `map-pins.ts` + `components/map/map-pin-paint.ts` (design E's pins from one atlas; at most 4,000 a frame; shown up to the waypoints' zoom level), `map-marker-view.ts` (menus, defaults, `?p=` lookup), marker groups in the rail and flyout, the chest tier line, kinds in search, the marker card (comments, Share, Open on HoYoLAB), the region filter on markers, the service worker's `gdt-markers-v1` cache (a new revision is taken only once its `kinds.json` is cached).
- **Saved view:** marker kinds are saved as `m<id>` in `mapView.kinds` (cap 1024). The default kinds (teleports, chests, oculi) are added once; that is remembered in the user setting `mapMarkersSeen` (signed out: `map:markers-seen`), which old builds never write.
- **Hide found per category (2026-12-09, the user's ask: hide found chests without hiding the teleports):** a flyout's Hide found hides that category's found points only. Saved as `mapView.hideFoundIn` (category ids = the rail's group ids, `teleports` plus kinds.json's group names, so they survive marker revisions; at most 64, unknown ids kept) beside the old `hideFound`, now written as "any category hidden" for older cached builds; a view without the list reads `hideFound: true` as every category (`MAP_CATEGORIES`, `hideFoundCategories` in `map-model.ts`). The own chests count as `chests`. Since 1.21.40 (2026-12-20, the user's call) it also leaves out pins from other players' sightings that the account's own Capture never saw (`settledMarks` in `MapPage.vue`).
- **Track left, and the selected and hovered pins (2026-12-09, T18; the user's picks edge A and ring 2 on https://claude.ai/artifact/LEgSj456gzsaxLHdq5yhyZ):** each category's flyout has Track left beside Hide found (`mapView.trackIn`, same ids and rules as `hideFoundIn`, absent = none). What is left of the kinds on there (not in the shown found marks; teleports: locked) shows at every zoom past the pin cap, 1.15x with a red ring inside a white one; what is outside the free map (the canvas less the panels marked `data-map-obstacle`, one rectangle: `freeRect`) is pinned to its edge in its true direction, the nearest 24 as round pins with an arrow and the rest in one "+N" chip per corner (`src/data/map-track.ts`; the canvas draws them, a click flies there, selects it and switches floor). The selected pin is 1.3x and never faded; the hovered one grows to 1.3x over 110 ms.
- **Held back:** the dashed "?" look and "Seen by N players" (until sightings exist); found marks, the account's Capture chests and bulk mark are built on `map-p2` (phase 3 below); the HoYoLAB marks import is the next package.

#### Options considered before the decision

- **A-link (decided, phase 1):** the "Open on HoYoLAB" link above. $0, low risk.
- **A-snap: a positions-only copy** of HoYoLAB's chests, oculi and puzzles. That is `[id, tier, x, y, floor, difficulty]`, 74 KB gzipped, refreshed daily.
  - About $0 at the baseline.
  - It needs the user to **override the Enka-style rule** (if a third party's API can't be called from the browser, drop it rather than relay it) and to accept a **medium terms risk** (COGNOSPHERE terms §7(c)).
  - If chosen, it must:
    - stay out of `@gdt/game-data`, out of the public `teyvat.me-game-data` copy and out of teyvat.me's assets;
    - live on its own host (not gi-cdn, so a notice can't take the game art down with it);
    - load only in the browser and never be indexed;
    - never copy contributor text, screenshots, videos or names.
  - Removing it later removes only the live file; copies already served stay.
- **B: crowd sightings from Capture.** Not now.
  - Privacy: it is new location data.
  - Poisoning: Capture is open source, so anyone can send fake reports.
  - Slow: a well-explored account sees 0–7 real chests an hour; the old map needs 300–1,000 opted-in users over months.
  - It also publishes chests seen only through packets.
  - Revisit only if A-snap is refused and Capture is large.
- **C: no copied markers:** the map shows the game's own points, the account's Capture chests (phase 3) where Capture saw them, and A-link.

### 3. The account's own chests from Capture (the user: yes, 2026-11-30)

The server never sends opened chests. In 92k entity-appear messages over ~69 h of 7.2 logs, no state 102 appeared; opened chests are simply absent. So:
- chests opened before Capture ran can't be seen (only hand marks reach them);
- Capture can report the chests it saw still closed, and the ones opened while it ran.

- **New optional key `gi_chests`** (additive), per scene:
  - `seen`: chests Capture saw still closed (`group:config`, tier, exact position);
  - `opened`: chests opened while Capture ran.
- What `seen` answers: "where are the chests I walked past and left", from the account's own evidence, with no third-party data and no crowd.
- Opened chests drop out of `seen`.
- **Times (the user: keep them, 2026-11-30):**
  - The server sends no opening time: 7.1's `WorldChestOpenNotify` holds only scene, group and config. So Capture stamps the opening with its own clock when it sees it.
  - Stored with the account's own data only: it is cheap, and it never goes into the shared marker set, whose batches carry no times.
  - `gi_chests` gets its own gi_off switch and an entry on the privacy page (it is a timed record of where the player was).
- **Delivery:** in snapshots only, never in live batches; shown after the session.
- **Before building:**
  - one real recording near chests to prove the 7.2 opening and appear shapes (Capture finds them by shape);
  - the chest allow-list built into game data.
- **Matching to A-snap ids** (if it exists): same tier, mutual nearest within 12 units, the second-nearest at least 2× as far, same floor underground. The rate is unknown until real sightings are tested.
- **Never:**
  - "probably opened", the absence guess: 19–47% of chests spawn only on a trigger, and send ranges are 20–80 m;
  - any live "unopened chests near you" view, or sorting by the player's live position. That is the map-hack line, and it would put Capture users' accounts at risk.
- **Hand marks:**
  - On our own markers (they have stable ids).
  - Stored as one blob per account and scene, never one row per chest (that is ~10× the cost and over D1's 10 GB cap).
  - Synced lazily (page hide, or once a minute): about $20/month at the baseline.
  - Includes "mark all in this area".

**Built (map-p2, not shipped yet):**
- **Found marks (T4):** the marker card's Mark opened / Mark found (a second press undoes it), one blob per account and scene in `map_marks` (gdt-map database, `GET/PATCH /api/accounts/:id/map-marks`), saved lazily by a queue (a press within 2 s, else within a minute, at once with `keepalive` when the page is hidden), in this browser when signed out (`map:marks:<scene>`), found pins (30%, a check, the open chest) and Hide found on markers, found/total on the flyout's tiles.
- **The chest store (T5):** each upload's `gi_chests` (contract v1 + addition 1: gadget id, drops) merged after the answer into one store per account and scene (`map_chests` in the gdt-map database, latest wins per chest by the upload's capture time), `GET/PATCH /api/accounts/:id/map-chests` (a hand opening or its undoing for one stored chest), the 17th gi_off name, `chests` as a removable part, the privacy row (README "Map marks and chests").
- **The chests on the map (T6):** `src/data/map-chests.ts` matches the account's stored chests of the scene to the chests' and puzzles' markers by position only, once per scene over every floor (the floor picked only dims pins), in the decode worker for a big store (`chest-match.ts`: mutual nearest, at most 12 units in x/z, the next-nearest marker on the nearest's floor at least twice as far; markers stacked on other floors never stop a match, an equal distance takes the surface one). A matched marker takes the store's state (opened = found; seen = not found, whatever its hand mark: Capture saw it closed after), other markers keep their hand marks, and a chest no marker took is drawn as a pin of its own at its exact spot (its tier's look, 5 = Luxurious; no public id: no link, no comments, no Share). The card of a stored chest says "Your Capture saw it" (the newest upload that saw it closed; never a hand "not opened", which the store flags as a hand change), "Opened" with the opening's own time and "You got" (the drops as small item icons, Mora and Primogems first; an id game data does not know is a plain count), and its Mark opened writes the store. Stores decode in the decode worker (a full scene of 12,000 records is ~36 ms of work).
- **Bulk mark (T6, design M-A):** "Mark all shown…" in a marker group's flyout foot opens a confirm inside the flyout: the markers of the kinds switched on, on this map, inside the region filter, not found yet; chests Capture last saw closed are left out and counted. Saved in requests of 5,000 with the progress in the button; Undo for that batch until the flyout closes. Signed out it marks this browser's marks; hidden for viewers.
- **The players' chest figures (T10, design S-B, tracker 1.21.3):** a chest's card shows "From players" (saw it here, opened it, and what the openers got: icon, name, one amount or least–most, a thin bar with "N of M") once at least 3 players' Capture saw it (items once 3 opened it). Every account counts unless its owner turns off Settings › Map (`mapShare`); hand marks never count; weapons and artifacts count as one item each. Kept exact by applying each store row's difference in the same batch as the row (README "Map marks and chests"); read through two public cached routes, `/api/map/pool/:scene[/:chest]`. No "unconfirmed" pins and no hide chip (not in the design).
- **Capture 1.18.8 (released 2026-12-01) sends `gi_chests`.** The `/developers` row (Uploads only) and Capture's `docs/leyline.d.ts` at v1.18.8 went out as tracker 1.21.2.

### 4. Community layer (in the plan: the user, 2026-11-30)

It also feeds the marker dataset (phase 2, source 3).

Ideas from community maps (we take no data from them; their markers, comments and screenshots carry no licence):
- **Comments on a point:** screenshots, a YouTube link played in place, votes, ordered by votes plus the reader's language. Moderation goes through staff tools; reports; a sign-in is needed to post.
- **User pins and routes:**
  - private by default;
  - routes snap to real points;
  - "show related kinds" in one tap;
  - publishing one is a one-way lock, so it can't be edited into bait later;
  - the share quota grows with likes.

**Built 2026-11-30 (tracker 1.20.2), the user's layout pick "A's header, B's comment section" on https://claude.ai/artifact/QgxotRFbby8yGXwfVDzvUb:**
- Tables `map_comments`, `map_comment_votes`, `map_comment_reports` and `users.comments_blocked_at` (migration 0044); routes `/api/map/…` in `worker/routes/map-comments.ts`; rules, limits and the order in `packages/shared/src/map-comments.ts` (500 characters, 10 new comments a day, 3 reports hide, a new comment's head start of 3 points fading over weeks).
- The card: `components/map/MapComments.vue` under `MapDetail`; links, YouTube and pictures read by `src/data/comment-links.ts` (pictures load by themselves only from `PICTURE_HOSTS`, any other host on a click: the user's pick). The card's Copy link became Share (the share sheet where the browser has one, else the link copied).
- Staff node `map.comments`: Delete and Restore show on each comment in the card, and Staff > Comments (`views/staff/StaffCommentsView.vue`, `GET /api/map/staff/comments`) lists the comments hidden by reports, the reported ones or all, with Restore, Delete and Bar user (`PUT /api/map/comment-bans/:user`). Staff actions need a live session and are audited. The privacy page has a Map comments row (shown to everyone, with the username). Not built: comment counts on the map's marks, live updates, screenshots as uploads.

**Comments on every point (decided by the user, 2026-11-30):**
- Every point of every kind can be commented on. Everyone can read.
- A comment is plain text. Links in it are highlighted. A YouTube link is embedded in place, and a link to a picture is shown as a picture, both by the reader's browser. No uploads for now (screenshots are a later step).
- Posting needs a signed-in user who is a real player (a Genshin account here with at least one capture or import) and whose account is at least 7 days old.
- Votes up and down. The order mixes votes with newest first (a popularity sort). A comment voted below zero is collapsed, as on Reddit.
- Rate limits per user (figures to set: comments a day and a minute, one comment per user per point, a length cap).
- Reports: a comment reported by several different real players is hidden until staff look. Staff get a queue, delete, and a comment ban per user.
- Open: a picture link makes every reader's browser fetch a host we do not control (it sees their IP, and the picture is unmoderated). Options for the design step: any host at once, a list of known picture hosts only, or a click to load.

Its detailed plan still needs research and costing:
- moderation load;
- storage of user images (R2);
- abuse;
- cost at the baseline;
- legal handling of user content.

Out of scope on the website:
- an overlay over the game window;
- reading the screen or minimap;
- anything that drives the game.

## Back burner (the user, 2026-12-09: planned, not started)

- **Investigation spots ("mora boxes").** The small search spots the Treasure Compass also finds (crates, barrels and the like that give Mora or items). A Discord user asked for them on the map and in Capture's sightings. Open: whether the marker data has them, and whether the game announces them to Capture the way it does chests.
- **Farming routes for resources.** Link a resource (a specialty, an ore, an enemy drop) to a farming route from Qiqi's Notebook, a public community resource; one of its maintainers said on their Discord (2026-12-09) that linking it is fine. Open: how a route is shown (a link out, or drawn on our map), which resources have routes, and credit on the page.
- **Pictures for the Collectibles kinds.** They have no icons of their own yet.

## Rules that apply

- Colour-blind safe point states.
- Layouts survive real data.
- The map chunk and data load only on the map page.
- No unreleased content.
- Phase 1 is a y bump of the tracker; one push per phase.

## Open questions for the user

Decided 2026-11-30:
- own marker data for every kind (phase 2), seeded from HoYoLAB's positions, with a score from Capture sightings;
- no integrations for now;
- `gi_chests` yes, with Capture's own opening times;
- the community layer in the plan.

Still open: where the map lives (decided in the design phase).
