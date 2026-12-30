# Day and night cycle (3D view)

The **Day and night cycle** switch in the 3D menu makes the tilted map follow Sofia's real time. It is off by default and saved as `sofia_3d_daylight` (`1` = on). Off shows the fixed afternoon the 3D view always had.

## What it changes

| Part | Behavior | Owner |
|---|---|---|
| Sun and moon | Positions for Sofia (42.698° N, 23.322° E) from the standard low-precision series, recomputed every 20 s and when the tab returns. The moon also has a phase. | `src/shared/map/daylight.js` |
| Clock | Device time, replaced by the feed's clock when the two differ by more than two minutes. Lamps use Sofia's wall-clock hour. | `daylight.js` (`clockOffset` is called from `shared/transit/live-feed.js`) |
| Sky, fog and map light | `setSky` and `setLight` follow the sun by day and the moon by night; the light colour darkens the extruded buildings. | `src/features/view3d/daylight-map.js` |
| Basemap colours | Land, water, roads, borders and labels are recoloured from their original style values in steps, a few layers a frame, only when the grade changes. Labels turn light with a dark halo at night. | `daylight-map.js` |
| Sun, moon and stars | Drawn on a canvas over the sky from the camera's bearing and pitch. They appear only when the tilt shows sky. The moon's lit side faces the sun. Stars turn once a sidereal day. | `daylight-map.js` |
| City buildings | Packed wall directions and roof normals follow the sun or moon. A fixed per-window seed and the glass mask determine which windows light up with the Sofia clock. | `city-renderer.js`, `city-materials.js` |
| [Metro and parking](3d-building-textures.md#parking-and-metro-stations) | Signs, stair lights, station glazing and deck lights use the streetlight factor. Their brightness remains steady as apartment windows go dark. | `city-renderer.js` |
| Fixed landmarks and metro roofs | Vertices carry a normal and a window-light draw. Glass panels light up after dark. | `fixed-models.js`, `metro-canopies.js` |
| Vehicles | Lit from the same light. After dark the cabin glass glows, headlights are white and tail lights red. | `vehicle-models.js` |
| Dusk and dawn | `state().dusk` is 1 while the sun is between about +3° and −4°, and fades to 0 by +12° and −10°. It takes up to 16% off the ambient light and 30% off the direct light, which dims the buildings, vehicles, basemap and shadows together. | `daylight.js` (`DUSK_AMBIENT`, `DUSK_SUN`) |
| Shadows switch | **Shadows** appears under the cycle switch while the cycle is on. It turns the ground shadows off and leaves the light, sky and lamps alone. Saved as `sofia_3d_shadows` (on unless `0`). | `menu.html`, `view.js`, `shadows.setEnabled()` |
| Ground shadows | Each custom layer redraws its triangles flattened onto the ground away from the sun (a point at height h moves by h × reach). The reach is the true shadow length, 1/tan(altitude), up to 1.5 heights and eases toward a limit of 3 heights below that (`shadows.reach()`), so a low sun does not stretch shadows across the map. A stencil keeps overlaps to one layer of darkness. Strength follows the direct light: about 0.3 by day, none at twilight, faint by a bright moon. | `src/features/view3d/shadows.js`, drawn from `city-renderer.js`, `fixed-models.js` (metro roofs, [landmarks and malls](3d-landmarks.md)), `vehicle-models.js` |

Shadows fall on flat ground only: they are skipped while the terrain switch is on. Plain extruded buildings (textures off) cast none, because their geometry belongs to MapLibre. They darken through the map light and have no lit windows.

## How light reaches the custom layers

`daylight.lighting()` returns `dir` (east, south, up, the axes of Mercator coordinates), `color` (sun or moon), `ambient`, `lamp` (0 by day, 1 in the dark) and `lit` (the share of lit windows), along with the [live weather](3d-weather.md) atmosphere fields (`fogColor`, `fogDensity`, `wrap`, `wet`, `snow`, `wind`, `cloud`, `haze`). Every custom layer reads it each frame. With both the cycle and **Live weather** off, `state()` returns the fixed afternoon preset (`wrap = 0`, `fogDensity = 0`, `wet = 0`, `snow = 0`). When **Live weather** is on, `daylight.js` composes cloud attenuation, sky/fog palette shifts, basemap cool/wet grading and early lamps on top of either the live sun/moon state or the fixed afternoon preset.

## Verify

- `node --test tests/*.test.cjs` — `tests/daylight.test.cjs` checks solstice noon altitudes, sunrise and sunset on 10 November, azimuths, new and full moon, lamps, the off preset, dusk dimming, the shadow length limit, the Shadows switch and when shadows exist.
- `tests/daylight-browser.py OUTPUT_DIR` (the Python 3.12 venv in `old/osm-work`) screenshots two cameras at 12:00, 16:30, 17:30, 00:00 and 06:50 with the cycle on, and off before and after. Add `--standalone` for the numbered release and `--phone` for 390 × 844 at DPR 3.
- To pin the clock by hand, open the page with `?daytime=HH:MM` (Sofia time).
- Physical-phone frame time and appearance after dark remain open.
