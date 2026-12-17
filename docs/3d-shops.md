# Shop fronts (3D view)

From MapLibre zoom 15 (16 on the flat map) the tilted map puts a shop front on the ground floor of every mapped shop, café, restaurant, pharmacy, bank, office and service: 20,659 fronts across Sofia. Each stands on the wall of the building it is in, facing the street. The **Shop fronts** switch in the 3D menu turns them off (`sofia_3d_shops`, on unless `0`). They show only while buildings are on, because they stand on the buildings' walls (see [what the 3D view draws](3d-show-switches.md)).

## What is drawn

29 type models cover the 30 most common business types in Sofia (pubs share the bar front, doctors the clinic front). Every other shop, office, craft or service takes one of five placeholder fronts, chosen from its OpenStreetMap id so a street does not repeat one front. The type list and counts per district are in the workspace's `reference/poi-catalog`.

| Model | Front |
|---|---|
| clothing, restaurant, beauty_salon, fast_food, convenience, company_office, cafe, hairdresser, pharmacy, dentist, supermarket, car_repair, post_office, bank, greengrocer, kindergarten, florist, school, bakery, insurance, car_parts, liquor_store, bar, clinic, jewellery, hotel | A ground-floor front 3 to 12 m wide: glazing, door, fascia sign with a pictogram, and the type's own details (awnings, crates, shutters, a green cross) |
| place_of_worship_front | A chapel portal for a church inside another building |
| kiosk, fuel_station, place_of_worship | Standalone: a kiosk, a fuel station with canopy and pumps, a small chapel, standing where they are mapped away from any building |
| placeholder_1 … placeholder_5 | Plain fronts: glass, neutral fascia, roller shutter, glass box, café-style with a terrace |

Each model has a near version (at most 500 triangles, 1,500 for standalone ones) and a far version (at most 60, 150 standalone). Restaurant, café, supermarket, greengrocer, florist, bar and the fifth placeholder have a pavement terrace (tables, crates or buckets), drawn only with the near version and only where the street leaves at least 4.2 m of pavement.

After dark (day and night cycle on) glass glows warm and lit signs keep their colour. Fronts take the sun and ambient light like the walls ([daylight](3d-daylight.md)). They do not cast shadows.

The map's own POI icons and names draw over the fronts, as they draw over the buildings.

## Data

- **Models:** `models/shops/*.glb` (77 files, glTF 2.0, metres, Y up, +Z out of the wall, origin at the bottom centre of the wall line) and `models/shops/manifest.json` (size, placement, triangles and files of each). They come from `reference/poi-catalog/build_shop_models.py` in the workspace, checked by `check_shop_models.py` there (Khronos validator, sizes, budgets, no coplanar faces closer than 4 mm). Colours are flat `baseColorFactor` materials; the names `glass`, `reflection` and `sign_light` mark what lights up.
- **Placement:** `tools/shop_data.py PATH/Sofia.osm.pbf` (the Python 3.12 venv in `old/osm-work`) writes `src/features/view3d/shop-tiles.js`: one gzipped, base64 entry per zoom-14 tile (168 tiles, 225 KB). A record is 10 bytes: position in the tile (2 × uint16), outward heading (uint16 for 0…2π, east/south plane), model index, width scale (0.75 + n/400) and flags (bit 0: terrace). The model order in the script and in `shops.js` must match; `tests/shops.test.cjs` checks it.
- How a front is placed:
  - A place on an upper floor (`level` ≥ 1) is skipped. A placeholder below ground takes the shuttered front.
  - It goes on the smallest building drawn in 3D that holds it, or the nearest within 8 m. Landmarks, churches, garages, houses, buildings under 5 m and raised parts are left out.
  - A usable wall is an outer edge at least 3.2 m long that is not a tile clip edge and not shared with another building. The wall nearest the place wins, with a penalty when no street lies within 40 m in front of it.
  - Fronts on one wall keep 0.3 m apart and clear of the corners, narrowing to 0.8 of their width on short walls. A place with no free wall gets no front.
  - Kiosks, fuel stations and chapels away from buildings stand on their own, facing the nearest road.
- 2026-12-15 extract: 20,659 fronts. Skipped: 3,816 inside buildings with no free wall left, 1,301 with no building, 807 on upper floors, 591 with no usable wall, 171 in church buildings.
- `build.py` embeds every tile and every model (base64) in the numbered release, which grows by about 1 MB. For the hosted page it writes `tiles/shops/14/X/Y.bin.gz`, and the page fetches each model file from `models/shops/` when it is first needed.

## How it is drawn

`src/features/view3d/shops.js` owns the tile store, the GLB decoder and the layer. `view.js` adds `shops.layer({ id: 'v3-shops', budget })` before the first label layer, and the debug HUD tags it as `shops`.

- **Rows.** All decoded tiles stay in memory (20,659 fronts in all). A rebuild takes the fronts in the tiles under the frustum fence, leaves out those wholly outside it ([frustum culling](frustum-culling.md)) and sorts the rest by distance from the camera (`trees.eye()`). Nearest first, each takes:
  - its near version while a 4.5 m front is at least 36 CSS pixels tall (about 150 m on an 800-pixel-high window), with its terrace where allowed;
  - its far version while the front is at least 5 pixels tall (about 1 km);
  - nothing beyond that, or once the triangle budget is spent: 180,000, or 90,000 on iPhone. A near front that no longer fits takes its far version.
- A row is 6 floats: position in metres from a local origin, height (the terrain at the front when terrain is on), the outward direction and the width scale. Each model and version is one instanced draw.
- Rows are built again when the set of tiles, the camera position, the window height or the terrain changes, or when the screen leaves the fence, at most every 150 ms. A model or tile that arrives later triggers a rebuild.
- The vertex shader turns the model to the wall: model +X runs along the wall, +Z out of it, and only the width is scaled.
- Depth: fronts start 4 cm out from the wall line, so they never share a plane with the walls. Detailed buildings have a plinth 0.7 m high and 10 cm out (`solid-facades.js`); every front's faces below 0.7 m stand in front of it, none within 6 mm of its plane (checked 2026-12-15).
- `shops.stats()` reports the tiles held, loads in flight, failures and the last rows built (`fronts`, `culled`, `near`, `far`, `terraces`, `triangles`).

## Tests

- `node --test tests/shops.test.cjs`: the model order matches the tool and manifest, every tile decodes inside its tile, every model decodes to finite triangles within its budget and on the ground, and `rows()` keeps the budget and fills nearest first.
- `python tests/shops-browser.py OUTPUT_DIR [--standalone] [--phone]` (the `old/osm-work` venv): screenshots of dense streets (Vitosha Blvd, Graf Ignatiev, Pirotska), a kiosk and wider views by day, two at night, the switch off and buildings off. It checks the switch is saved and survives a reload, that buildings off hides the fronts, and that the close views draw near fronts. It also times frames while the camera turns, with fronts on and off twice.
