# Shop fronts (3D view)

From MapLibre zoom 15 (16 on the flat map), the tilted map shows 20,692 fitted fronts and 71 standalone structures across Sofia. These include shops, cafés, restaurants, pharmacies, banks, offices and services. Detailed buildings have recessed storefronts, shared lintels, entrance doors and structural piers. The **Shop fronts** switch in the 3D menu turns them off (`sofia_3d_shops`, on unless `0`). They show only while buildings are on, because they stand on the buildings' walls (see [what the 3D view draws](3d-show-switches.md)).

## What is drawn

29 type models cover the 30 most common business types in Sofia (pubs share the bar front, doctors the clinic front). Every other shop, office, craft or service takes one of five placeholder fronts, chosen using level information and its OpenStreetMap id so a street does not repeat one front. Short basement models are reserved for businesses mapped below ground. The type list and counts per district are in the workspace's `reference/poi-catalog`.

| Model | Front |
|---|---|
| clothing, restaurant, beauty_salon, fast_food, convenience, company_office, cafe, hairdresser, pharmacy, dentist, supermarket, car_repair, post_office, bank, greengrocer, kindergarten, florist, school, bakery, insurance, car_parts, liquor_store, bar, clinic, jewellery, hotel | A ground-floor front 3 to 12 m wide: glazing, door, fascia sign with a pictogram, and the type's own details (awnings, crates, shutters, a green cross) |
| place_of_worship_front | A chapel portal for a church inside another building |
| kiosk, fuel_station, place_of_worship | Standalone: a kiosk, a fuel station with canopy and pumps, a small chapel, standing where they are mapped away from any building |
| placeholder_1 … placeholder_5 | Plain fronts: glass, neutral fascia, roller shutter, glass box, café-style with a terrace |

Each model has a near version (at most 500 triangles, 1,500 for standalone ones) and a far version (at most 60, 150 standalone). Restaurant, café, supermarket, greengrocer, florist, bar and the fifth placeholder have a pavement terrace (tables, crates or buckets), drawn only with the near version and only where the street leaves at least 4.2 m of pavement.

After dark (day and night cycle on) glass glows warm and lit signs keep their colour. Fronts take the sun and ambient light like the walls ([daylight](3d-daylight.md)). They do not cast shadows. Basemap `symbol` layers (POI icons, shop names, street and place labels) are stripped in 3D (`style3d()` in `view.js`) so floating basemap text never clutters the 3D facades and roofs; the flat 2D map keeps its street and place labels.

## Data

- **Models:** `models/shops/*.glb` (77 files, glTF 2.0, metres, Y up, +Z out of the wall, origin at the bottom centre of the wall line) and `models/shops/manifest.json` (size, placement, triangles and files of each). They come from `reference/poi-catalog/build_shop_models.py` in the workspace, checked by `check_shop_models.py` there (Khronos validator, sizes, budgets, no coplanar faces closer than 4 mm). Colours are flat `baseColorFactor` materials; the names `glass`, `reflection` and `sign_light` mark what lights up.

## One layout for walls and shops

Run `old/osm-work/venv/Scripts/python.exe -B site/tools/prepare_city.py old/osm-work/Sofia.osm.pbf` from the workspace. The compatibility entry point in `tools/shop_data.py` runs the same compiler. Regenerate and build both datasets together whenever building outlines, placement rules or shop dimensions change.

1. `prepare_city.py` rejoins pieces across tile borders, excludes fixed sites, classifies buildings and gives `shop_data.plan()` the same ordered exterior rings it triangulates. A layout is indexed by building ID, polygon and edge. The endpoints of each slot are fractions along that edge.
2. A ground-floor business uses the smallest eligible polygon containing it, or a nearby building within 8 m. The planner skips raised parts, buildings under 5 m, detached house styles, churches and garages. It rejects shared walls and favours streets within 40 m. Standalone kiosks, fuel stations and chapels retain their independent placement.
3. Before placing shops the planner reserves eligible mapped main, staircase, home and parking entrances within 1.25 m of a usable wall. If an apartment block lacks a marked entry it tries to reserve a 2.4 m lobby on the longest eligible main edge. Commercial models can narrow to 80% of nominal width. A run of adjoining shops can widen by up to 28% to share short gaps while keeping the intervening piers. Corners, doors, garages and basement lights break the run. The current compilation has 12,629 planned ground floors, 15,962 lobby openings and 193 vehicle entrances. Those figures include inferred lobbies. Parking openings are visual only.
4. Mixed-use blocks usually reserve 4.25 m for the ground floor with a 3.875 m clear opening. Roof height stays fixed. If needed, the compiler reduces the upper floor count to leave 2.45 m per storey. Balconies, fins and shades start above the commercial floor. The compiler cuts a 50 cm recess with side returns, threshold, lintel and a permanent backing. Its stone, metal and concrete surrounds follow the building family. Upper walls, doors and shops use disjoint geometry. Wide unused wall sections can still have windows.
5. The same operation writes the shop position, orientation and width and height scales for each opening. `src/features/view3d/shop-tiles.js` contains 169 compressed z14 tiles. Each little-endian record is 18 bytes after the tile's uint32 count. It stores three uint16 values for tile x, y and outward heading, four bytes for model, width scale (0.75 + byte/400), terrace flags and height scale (byte/200), and a float64 owner ID. Zero identifies standalone models. Model order matches `shops.js`.
6. `build.py` embeds both tile tables and every model in the numbered page. The hosted page requests `tiles/shops/14/X/Y.bin.gz` and `tiles/city/14/X/Y.bin.gz` with content hashes to invalidate stale browser caches. It fetches each GLB on demand.

## How it is drawn

`src/features/view3d/shops.js` owns the tile store, the GLB decoder and the layer. `view.js` adds `shops.layer({ id: 'v3-shops', budget })` before `v3-trees` (under vehicles and transit stops), and the debug HUD tags it as `shops`.

- **Rows.** All decoded tiles stay in memory (20,763 records in all). A rebuild filters fronts with the [frustum fence](frustum-culling.md) and sorts the survivors by distance from the camera. `cameraEye()` in `shops.js` uses continuous coordinates from the map's centre, zoom, pitch, bearing and focal length. Rounding the position to the tree grid could turn a half-pixel pan into a 38 m jump for the shop renderer.
- **Detail changes.** `rows()` estimates the size of a 4.5 m reference front in CSS pixels. Each decoded front has one byte of history, independent of other shops in its building and of the order in which the fronts draw.
  - Approaching the shop, the far model appears at 5 px and the detailed model with its optional terrace takes over at 32 px.
  - Moving away, the detailed model stays until the estimate drops below 26 px. The far model stays until it drops below 4.5 px. Small changes in either direction within those ranges preserve detail.
  - While a model downloads, an available alternative can draw within the existing triangle budget of 180,000 (90,000 on iOS). Nearest fronts go first. If the detailed model exceeds the remaining budget, the renderer checks whether the far version fits, including on the first decode of an embedded model. Temporary substitutions leave the distance history intact.
- Instance rows have seven floats for position, facing and two scales. The shader fits the same GLB to the opening at both detail levels. Glass gets a darker lower half and sky reflection. Terrace furniture keeps its original height and pavement position.
- `city-tiles-store.js` indexes buildings with shop openings (flag 252) on decode. After upload, `shops.setHosts()` supplies the exact building height sample. A frontage moves 30 cm into the recess with its host and follows its elevation. Eviction, disabling city models and Simple mode restore the exterior placement. Host changes and moves to a new local coordinate origin refresh instance rows immediately. Other camera and resource changes refresh them at most every 150 ms. The prepared wall layout stays fixed.
- The Shop fronts switch removes business details and signage. Neutral glazed bays keep the building sealed when a model is unavailable, hidden or too distant to draw. Lobby and garage doors are part of the building.
- `shops.stats()` reports the tiles held, loads in flight, failures and the last rows built (`fronts`, `culled`, `near`, `far`, `terraces`, `triangles`).

## Tests

- Run `node --test site/tests/shops.test.cjs` from the workspace for the clinic regression, zoom reversals, delayed far model and triangle limits. For a visual replay use a 390 × 844 CSS pixel viewport, Detailed 3D with Shop fronts on, zoom 18.8, pitch 60° and bearing −152.666°. Hold longitude 23.307661414 and alternate latitude 42.685509363 and 42.685509929. The two blue clinic fronts on building 1576901142 should keep their glazing, doors and steps. Repeat with the camera still after the models load.

- `old/osm-work/venv/Scripts/python.exe -B site/tests/city-compiler.py` checks entry reservations, pier spacing, clear heights and balconies.
- `old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/retail" --retail` inspects Lyulin building 4146155142, Vitosha Boulevard and Graf Ignatiev. The Lyulin pharmacy, middle shop and bank should share one ceiling line, including during oblique viewing. Use `--night --phone --page 114_public-transport.html --view storefront` with `--retail` for the phone-width close-up.

- `node --test tests/shops.test.cjs`: the model order matches the tool and manifest, every tile decodes inside its tile, each attached shop has a unique opening matching its location, width and height, every model decodes to finite triangles within its budget and on the ground, and `rows()` keeps the budget and fills nearest first.
- `python tests/shops-browser.py OUTPUT_DIR [--standalone] [--phone]` (the `old/osm-work` venv): screenshots of dense streets (Vitosha Blvd, Graf Ignatiev, Pirotska), a kiosk and wider views by day, two at night, the switch off and buildings off. It checks the switch is saved and survives a reload, that buildings off hides the fronts, and that the close views draw near fronts. It also times frames while the camera turns, with fronts on and off twice.

On 2026-12-17 the local desktop Chrome fixture at 1280 × 800 recorded 180 frame intervals per three-second turn at Vitosha Boulevard. Median and p95 were 16.7 and 16.8 ms respectively in both runs with business details enabled and both runs with them hidden. The fitted shell stays visible in both cases. This isolates the cost of the shop models. Physical phone timings remain unmeasured.
