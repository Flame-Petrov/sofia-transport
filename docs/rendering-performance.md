# Rendering performance and failure tests

For release 114, see [Single map and Follow](single-map.md) and the balcony comparison below. Historical measurements describe the renderer at the time of each check.

## Instanced balconies (2026-12-17)

[solid-facades.js](../src/features/view3d/solid-facades.js) keeps the existing band-0 block placement rules. Each balcony has a 48-byte row with a starting point, metre scale, span, projection, colours and facing angles. The previous five quads took 960 bytes of wall vertices. The 95% saving applies to raw placement data only. There is also one shared 480-byte model per layer, a level byte per placement, a packing buffer and GPU buffers. Detailed house models are unchanged.

[building-view.js](../src/features/view3d/building-view.js) passes the building key in buffer order. The wall layer expands each affected box by the balcony depth. [balconies.js](../src/features/view3d/balconies.js) uses the selected wall ranges, including shadow casters, to group instances for at most three draws per pass. The shadows share the wall stencil. The existing building distance bands and budget estimates remain unchanged. The HUD counts ten triangles per placement in its full-detail totals.

The larger of projected width and depth at balcony height determines detail in CSS pixels. At 40 px the model has all ten triangles, at 15 px it has the floor and rail (four), at 5 px just the rail (two), and below that the existing wall texture remains. Thresholds have 10% hysteresis. During motion the renderer checks at 100 ms intervals and immediately on a new wall selection. It checks again after movement. A change to the set of wall slots, visible groups or levels can repack the visible rows. Stationary frames reuse the upload.

### Verification

Run the Node rendering tests, build, then from the workspace run the following with the project's Playwright environment.

```powershell
old/osm-work/venv/Scripts/python.exe site/tests/building-lod-browser.py "debug images/balcony-compare" --balconies compare
old/osm-work/venv/Scripts/python.exe site/tests/building-lod-browser.py "debug images/balcony-phone" --balconies compare --phone
old/osm-work/venv/Scripts/python.exe site/tests/building-lod-browser.py "debug images/balcony-pan" --balconies adaptive
```

Comparison mode opens 3D with the map button, holds the building governor at step zero in the test page, and switches the [debug HUD](3d-debug-hud.md) between baked, full instancing and adaptive instancing at three Lyulin views with daytime shadows. It closes and reopens 3D. The pan run retains the normal governor. The phone flag changes the viewport only.

## Measured results

The baseline is the hosted page at `dce706d`. The final hosted HTML is 700,268 bytes, down from 4,949,208 bytes (85.9%). These are file sizes before HTTP compression. Release 102 is 4,960,658 bytes and continues to carry the vehicle models and prepared Sofia buildings in the HTML. To deploy the hosted build, serve `index.html`, `tiles/buildings/14/` and `models/` at their generated relative paths. Across all 255 tiles the uncompressed hosted files total 5,109,895 bytes. Each matched its decompressed standalone counterpart byte-for-byte. The startup saving shifts bandwidth to the areas a rider visits in 3D. Actual transfer size depends on the host’s HTTP compression.

| Workload | Before | After |
| --- | ---: | ---: |
| 200 vehicles on the flat map with ten in the viewport, attached Leaflet markers | 200 | 10 |
| 20 subpixel camera changes over the same Sofia buildings, bytes submitted by the house and canopy upload call | 99,669,600 to 104,653,080 across runs | 0 in each rebuilt version |
| 50 generated houses, 60 camera frames covering the same features, repeated uploads after the first 3,779,136-byte upload | 4 uploads, 15,116,544 bytes | 0 uploads |
| 300 settled vehicles, 240 animation ticks, vehicle registry visits | 72,000 | 0 |
| Same 240 ticks, vehicle pose evaluations | 25,500 | 0 |
| 1,002-point route shape, candidate segments for the sampled fix | 1,001 | Fewer than 80 |
| Both building switches on, 240-frame follow-style drift (about 8 m), building queries and buffer uploads | 42 to 53 queries, 36 to 45 uploads, 77 to 94 MB | 0 queries, 0 uploads |
| Same view, 240-frame drag across about 240 m with a 24° turn | 43 to 47 queries, 107 to 117 MB uploaded | 3 queries, 6 uploads, about 49 MB |

The Chrome replay uses Leaflet 1.9.4, MapLibre GL JS 4.7.1, a 390 × 844 viewport at DPR 2 with SwiftShader enabled. It enters 3D through the map control, enables house designs and places a bus near 23.322 E, 42.698 N at MapLibre zoom 16.3 and pitch 55°. The street style and feed are controlled. Buildings come from the shipped Sofia tiles. Each camera step alternates longitude by 0.00000001° and waits 150 ms. The counter measures bytes passed to the building-layer WebGL upload call after warm-up. Initial uploads vary with tile arrival order. The original renderer throttled rebuilds, so small timing differences changed how many fell inside each run. Moving 0.006° east subsequently causes a fresh upload in each rebuilt version.

The hosted replay requested two prepared tiles and only the bus GLB. It requested no local 3D assets before entering 3D. Release 102 requested neither a building file nor a model file. Both versions showed a modeled bus, opened a stop sheet from a 3D map tap, accepted their first simulated GPS fix in 3D, and restored the stop and location markers on return to 2D.

The last two rows come from `tests/texture-pan-browser.py` on 2026-11-10, with `7988541` as the baseline, in the same Chrome setup as below. Ranges cover the runs made that day. Frames over 34 ms fell from 12 to 47 before to 0 during the drift, and from 15 to 38 before to 4 to 6 during the drag. The slowest drag frame varied between runs, 48 to 84 ms before and 47 to 134 ms after, because a query after leaving the margin covers a larger area. SwiftShader frame times are a relative comparison only.

## Changes and failure cases

| Area | Change and verification |
| --- | --- |
| 2D vehicles | `features/vehicles/motion.js` tracks active plans and retires them at their endpoint. `features/search/render.js` limits ordinary markers to a padded viewport. Routed and selected vehicles stay available. The tests wake a settled bus, move an offscreen bus back on screen and check its actual endpoint. |
| [Vehicle and stop projection](follow-performance.md) | `shared/map/geo.js` indexes segments of long shapes on first use. It includes unusually long segments separately and keeps the original segment order for ties. The indexed result matched the exhaustive result for 150 combinations of position, heading and prior distance. |
| 3D buildings | `bulgarian-houses.js`, `solid-facades.js` and `metro-canopies.js` reuse visible geometry. Reordered features can reuse an upload. Geometry, height, material class on façades, terrain and a coordinate-origin change can invalidate the applicable cache. Tests cover changed heights, terrain source updates and an empty viewport. |
| Building queries | `building-view.js` holds one padded viewport query per building layer for the wall and house batches. The query repeats after a tile, resize or large zoom change, or when ground points under the screen corners have shifted by more than 70% of the padding. The padding is 30% of the longer screen edge, less at the top so it stays below the horizon. The batches rebuild on the frames after the query. Footprint cache keys use a point count and rolling hash. `building-materials.js` keeps the 16 most recently decoded prepared tiles. Tests cover a drift inside the margin, a pan beyond it, zoom, resize, shared use by both layers and key collisions between similar outlines. |
| 3D vehicles and labels | `view.js` skips settled fleet rebuilds, limits distant refreshes, and omits ordinary modeled vehicles from redundant GeoJSON. It caches up to 256 line badge images per map. Rail matching runs when a visible tram needs it. `vehicle-models.js` requests eligible model types, shares in-flight requests, retains decoded vertices and creates GPU buffers per context. A failed request leaves the symbol available. A regression test verifies retry and decoding after recovery. |
| Stops and GPS | `your-stop.js` supplies ordinary stop records to both maps. A newly visible ordinary 3D stop allocates its Leaflet marker on tap. Route and focused stops retain their special markers. `location.js` and `follow-camera.js` skip hidden Leaflet location updates. Chrome checked the stop sheet, simulated GPS and marker restoration across a mode switch. |
| Feed updates | `shared/transit/live-feed.js` applies vehicle positions without waiting for trip predictions. Repeated position timestamps update freshness. Late trip responses can enrich the latest records, and an older response cannot replace a newer successful one. The malformed-payload test checks that all previous trip indexes remain usable. |
| Journey planning | `features/journeys/planner.js` binary-searches unchanged scheduled trips and scans predicted trips independently. The boarding window uses effective time. In a reproduced case the first departure arrived at 7,500 seconds, while a later one arrived at 6,900. Tests cover overtaking, skipped stops, early and late trips, banned vehicles and the inclusive 90-minute boundary. A further 180 generated one-ride cases match exhaustive boarding. |
| Offline areas | `shared/storage/cache.js`, `shared/map/base-map.js` and `features/offline/areas.js` distinguish having network bytes from successfully committing the retained tile. An aborted transaction and a failed promotion leave the area incomplete. A later successful sync recovers it. |

Source paths in the table are under `src/`. The 3D rendering modules are under `src/features/view3d/`.

## Research behind the changes

- Leaflet’s Canvas renderer walks its registered draw order and checks bounds during redraw and hit testing. Detaching ordinary offscreen layers reduces that work even when several hundred dots share one canvas. [Leaflet 1.9.4 Canvas implementation](https://github.com/Leaflet/Leaflet/blob/v1.9.4/src/layer/vector/Canvas.js)
- MapLibre recommends partitioning large data geographically and separating content with different update rates. In the pinned renderer, a GeoJSON source update can also send work to a worker. This supports geographic building tile delivery, separate distant vehicles and avoiding redundant source submissions. [MapLibre large-data guide](https://maplibre.org/maplibre-gl-js/docs/guides/large-data/) · [MapLibre 4.7.1 GeoJSON source](https://github.com/maplibre/maplibre-gl-js/blob/v4.7.1/src/source/geojson_source.ts)
- WebGL batching reduces draw-call overhead. The existing building batches were already shareable across camera matrices. Reusing the uploaded vertex data addressed the measured bottleneck. Repeated line numbers fit the canvas technique of pre-rendering repeated content to a small offscreen surface. [WebGL best practices](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices) · [Canvas optimization](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas)
- RAPTOR scans transit routes round by round. Sofia’s timetable compiler separates scheduled trips that overtake into distinct patterns. Live updates can break that ordering after compilation, which requires independent evaluation of updated trips. [Original RAPTOR paper](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/)
- IndexedDB’s transaction can abort after an individual write request succeeds. The transaction completion event signals that its changes have committed. That is the event the offline readiness counter now uses. [IndexedDB transaction commit](https://www.w3.org/TR/IndexedDB-3/#commit-transaction)

## Reproduction

From the workspace root, run the build, consistency check and Node regression suite.

```sh
python site/build.py
python site/build.py --check
node --test site/tests/*.test.cjs
```

The verification run passed all 32 Node tests, the JavaScript syntax check on both artifacts, and the byte-for-byte build check for 257 outputs. The launcher served release 102 at both `/` and `/102_public-transport.html` with SHA-256 `c3a8abf66a4f8c62c433b65313d2fcd7392aac08961621c3f94a622ff8e74dcb`.

The optional browser comparison requires Python Playwright, an installed Chrome, and access to the app's pinned library CDNs. It uses a temporary loopback server, fresh browser contexts and in-memory instrumentation. Run it in the full workspace so the numbered page is present.

```sh
python site/tests/rendering-browser.py --baseline dce706d
python site/tests/texture-pan-browser.py --baseline 7988541
python serve.py --no-open
```

## Cheaper 3D drawing (2026-11-13)

Release 106 changes how four things are drawn. The picture is meant to stay the same.

| Change | Where | Measured |
| --- | --- | --- |
| One texture lookup per wall pixel. All 13 façade styles sit in one texture array, four layers each (ground floor, two repeating floors, top floor), and share one draw call. | `solid-facades.js` | Time to fill a 780 × 1688 screen once with wall on an Intel UHD GPU: near 0.33 → 0.35 ms, mid 0.46 → 0.35 ms, far 0.77 → 0.36 ms. SwiftShader: about half the previous time at every distance. |
| Walls and houses upload only the buildings that changed. Each building keeps its place in the GPU buffer; one that leaves is blanked, a new one is appended, and the buffer is rewritten when full or more than half blank. | `buildingBuffer` in `building-view.js`, used by `solid-facades.js` and `bulgarian-houses.js` | The 240-frame drag in `tests/texture-pan-browser.py`: 82 MB → 10.2 MB uploaded, with the same three queries. |
| The style's own building layer is hidden while its copy draws, so the tile worker builds each building once. | `building-materials.js` | Not measured. |
| All vehicles of one mesh type are drawn in one instanced call (three calls at most, six with shadows) instead of one or two per vehicle. | `vehicle-models.js` | Not measured. |

The wall shaders are GLSL ES 3.00 and need WebGL 2. MapLibre uses WebGL 2 wherever the browser has it; without it the walls keep the plain extrusion colour. Shaders written in GLSL ES 1.00 cannot use screen-space derivatives (`fwidth`) in MapLibre's WebGL 2 context.

Façade screenshots at seven cameras and vehicle screenshots with and without shadows were compared with the previous build. The scenes that are stable between runs match pixel for pixel. Vehicle shadows of the same mesh type no longer darken twice where they overlap. A real phone has not been tested.

## Frustum culling (2026-11-27)

The custom 3D layers now leave out buildings, sites, trees and vehicles that lie wholly outside the camera's view volume, and draw what is left in a few long ranges. The picture is unchanged. Design, measurements and checks: [frustum culling](frustum-culling.md).

## Vehicle dots and the route while zooming (release 113)

During a flight or a pinch Leaflet only stretches each canvas and SVG picture, so `features/vehicles/route-line.js` redraws the vehicle dots (`canvas._reset()`) and the route line at the real zoom. It used to do that in a `requestAnimationFrame` and to skip the zoom events until then, so the redraw landed one frame late and only on every other frame: the frames in between showed the stretched picture, and the dots and the route grew and snapped back all through a flight (visible as flicker). It now redraws in the `zoom` event itself; flights and pinches move the map once per frame, so this is still once per frame. Measured in headless Chrome on a phone-sized page, a 1.5 s flight from zoom 12.6 to 15.6: release 112 redrew the dot canvas on 42 of 84 frames, release 113 on 78 of 78. CSS zooms (buttons, double tap, wheel) are unchanged: they still fade the route out and redraw at the end.

## Less overdraw and per-frame work (2026-12-14)

Release 114, after the [3D debug HUD](3d-debug-hud.md). The picture is meant to stay the same.

| Change | Where |
| --- | --- |
| The textured walls and house models mark the buildings they draw with feature-state. The extrusion copy then fills only the roof cap of a walled building and draws no box for a modelled house ([details](3d-building-textures.md#walls-and-houses-hide-the-extrusion-beneath-them)). | `buildingMarks()` in `building-view.js`, `markedExtrusion()` in `building-materials.js` |
| Vehicle models: inline Mercator maths into kept typed arrays, one upload per frame into a kept `DYNAMIC_DRAW` buffer (`bufferSubData`, regrown with headroom), one draw per mesh type from an offset. No per-vehicle objects, no `MercatorCoordinate`. | `vehicle-models.js` |
| Tram tracks: integer node ids and result objects the caller keeps. Each pose keeps its rail, its nearby node pairs and its eased headings. Fleet updates refill one pose object per vehicle and swap two maps. | `rail-snap.js`, `advanceVehicles` and `buildVeh` in `view.js` |
| Line numbers: projected through the pixel matrix, the canvas cleared and redrawn only when a number moved by half a pixel or more, each vehicle keeps its badge. | `addNumberOverlay` in `view.js` |
| Trees: cells picked into a kept array and compared by a numeric signature, the eye in a kept object, the date read every 10 s, each group's mesh looked up once per season. At most 48 decoded tiles stay in memory. | `trees.js` |
| Landmarks keep one camera matrix (`Float64Array.set`). Houses and walls make no closures per frame and return a shared empty list when nothing moves. | `landmarks.js`, `bulgarian-houses.js`, `solid-facades.js` |

**Measured** with `tests/vehicle-frame-browser.py --profile` (CDP sampling heap profiler, 6 s, 24 buses and 6 trams moving on the fixture map at Vitosha Boulevard, zoom 17.4, pitch 55°, desktop Chrome on the Intel UHD GPU). Two runs each:

| Still camera, vehicles moving | Release 114 before | After |
| --- | --- | --- |
| Whole page | 582–593 KB a frame | 534–544 KB a frame |
| The app's own code | 34.2–35.8 KB a frame | 13.4–16.2 KB a frame |

The largest remaining allocations are MapLibre's own (about 520 KB a frame). What remains in the app is mostly short-lived number boxing in `rail-snap.js` before V8 optimises it. While the camera turns, both builds allocate 3–5 MB a frame, mostly in the house mesh builder (`tri` in `bulgarian-houses.js`) rebuilding the batch after each building query. That cost belongs to the level-of-detail work. The CPU time per frame (HUD, same scene) is 0.02–0.07 ms in `advanceVehicles` and 0.02–0.05 ms in the number overlay.

The marks save GPU time by drawing fewer wall fragments behind the textured walls and inside house models. Measured by switching the extrusion paint between the marked and the original expressions in one page, 12 alternating bursts of 40 redraws timed with `EXT_disjoint_timer_query_webgl2` (MSAA on, 1100 × 760, DPR 1): Nevsky 6.12 → 5.71 ms a frame (−6.8 %, spreads 5.95–6.25 and 5.50–5.92), Lozenets houses 5.90 → 5.75 ms (−2.5 %). The triangle counts in the HUD do not change, because a marked building's walls are still submitted, as a 0.6 m band.

`tests/vehicle-frame-browser.py` checks that trams sit on the drawn rails (within 0.05 m), that the pixel-matrix projection equals `map.project`, that 40 unchanged frames clear the number canvas 0 times and a 1 px pan clears it once, and that hovering and tapping a bus label selects it. `--webgl1` runs the same checks with WebGL 2 hidden. `tests/rail-snap.test.cjs` compares the rail module with the release 114 code.

## Anti-aliasing, stencil, resolution and façades (2026-12-14)

| Change | Where | Measured or checked |
| --- | --- | --- |
| 4× MSAA on the map's WebGL context. Off for software WebGL, under 4 GB of memory or 4 cores, and at pixel ratio 2. `?msaa=0/1` forces it. | `mapAntialias()` in `base-map.js` | GPU time a frame, Intel UHD, 1100 × 760, DPR 1, two page loads each: Nevsky 3.25 → 5.56–5.71 ms, Lozenets 3.49–3.86 → 5.51–5.76 ms. The HUD shows `antialias on`. |
| The shadow pass clears the stencil after itself and resets `painter.currentStencilSource`, so MapLibre draws fresh tile clipping masks for the next fill or line layer. | `shadows.end()` | `tests/stencil-shadows-browser.py`: a line layer drawn over the tree layer kept 145 of 13,369 pixels with shadows on in release 114, and keeps 13,405 of 13,381 now. |
| The render budget steps down only after two slow windows in a row. A desktop GPU never goes below pixel ratio 1. 0.75 is for software WebGL or a phone under about 20 frames a second. It recovers after three fast windows, moving or not, with a doubling wait after a quick relapse. The sky overlay follows the ratio. In 2D a change waits until the camera rests and is redrawn in the same task ([flat Follow](single-map.md#flat-follow-in-one-frame-2026-12-14)). | `render-budget.js`, `daylight-map.js` | `tests/single-map.test.cjs`, `tests/follow-camera.test.cjs` |
| Façade sheets at 256 × 128 per layer with soft edges and a faint shade variation, painted ahead in idle time. Anisotropic filtering up to 16× on a desktop. | `facade-styles.js`, `solid-facades.js` | `tests/facade-shots-browser.py`: one 256 × 128 × 52 array of 9.1 MB with mipmaps, deleted on close. Release 114 kept its 2.3 MB array after every close. |

The stencil fault came from the shadow pass clearing the whole stencil buffer, which also holds MapLibre's tile masks. MapLibre reuses those masks for consecutive layers of one source, so a fill or line layer of that source drawn after a shadowing custom layer tested against cleared masks and was mostly discarded. With the test fixture style no shipped layer sits in that position (the check prints an audit of the layer order). The full OpenFreeMap style was not audited. Any fill or line layer placed above the trees, houses, walls or vehicles with the source of the clipped layer below them would have been affected.

MSAA does not smooth shading inside a triangle, such as the per-window brightness choice on the façades. The façade shader fades that choice out by distance instead.

## Building levels of detail (2026-12-14)

`building-view.js` gives every queried building a band by its ground distance from the camera's foot:

| Band | Distance | Drawn | Where |
| --- | --- | --- | --- |
| 0, near | under 550 m, from MapLibre zoom 15.5 | House models. Blocks get textured walls plus a plinth, a cornice, a parapet on blocks of 9 m or more, and balconies under alternate windows of the plaster, panel, modern and brick styles (at most 160 a building). | `bulgarian-houses.js`, `wallMesh(…, detailed)` in `solid-facades.js` |
| 1, middle | 550–1,500 m | Textured walls on the extrusion's flat roof. Houses get walls. | `solid-facades.js` |
| 2, far | 1,500–2,400 m | MapLibre's untextured extrusion. Nothing is built. | |
| 3, past the radius | over 2,400 m | Not queried: the query's top edge stops at the screen row 2,400 m away, and above 45° pitch nothing above the screen is queried. | `query()` in `building-view.js` |

- A building keeps its band until it is 75 m past the boundary.
- Bands are worked out again after the camera moves 60 m.
- Walking outward from the camera, a building whose estimated triangles would pass 300,000 drops a band.
- A frame-time governor shrinks the near and middle radii to 85, 70, 55 and 45 %. It steps down after two seconds whose frame p95 is over 20 ms, and back after three seconds under 18 ms.
- The 3D debug HUD shows the band counts, the radii, the governor step and the triangles built per band. Its **Block detail (near)** switch leaves the band-0 detail out.

Small far footprints are not hidden. Band 2 is MapLibre's extrusion, which also draws every building past the query, so hiding small footprints by feature-state between 1.5 and 2.4 km would leave a ring of missing houses at the radius.

**Measured** with `tests/building-lod-browser.py`: four districts at 55°, a 6 s pan of 700 m each, 1280 × 800, DPR 1, MSAA on, Detailed buildings and house designs on, fixture tiles, headless Chrome on the Intel UHD GPU. One run each. The PC was short of memory, so treat single numbers as rough:

| District | Release 114: p50 / p95 / max frame, frames over 50 ms | Now | Now: near / middle / far buildings, step |
| --- | --- | --- | --- |
| Center | 35.7 / 248 / 499 ms, 34 | 16.7 / 49.9 / 66.8 ms, 10 | 478 / 2,010 / 689, step 0 |
| Lozenets | 35.5 / 215 / 481 ms, 18 | 16.7 / 33.3 / 66.6 ms, 1 | 49 / 280 / 1,416, step 3 |
| Lyulin | 16.7 / 16.8 / 283 ms, 4 | 16.7 / 33.3 / 66.2 ms, 1 | 4 / 152 / 2,010, step 4 |
| Mladost | not measured (run stopped) | 16.7 / 16.9 / 33.3 ms, 0 | 3 / 144 / 710, step 4 |

GPU time a frame at the start of each pan: 4.2–6.8 ms. The governor stepped down during the Center pan and had not fully recovered in the following districts, so their near bands were smaller. Before the change from 25 m to 60 m re-banding, a slower governor and a scratch buffer for the detail, Lyulin had 30 frames over 50 ms. Before the governor could recover at 60 Hz (its first threshold was 14 ms, which a 60 Hz display never reaches), it stayed at step 4. The road governor in `road-store.js` still uses 14 ms.

## Remaining costs

Leaving the padded margin repeats the visible-feature query, and a changed result rebuilds the wall and house batches and uploads the buildings that changed. Buildings just outside the queried area show plain wall colour until the next query. Multisample anti-aliasing and the second wall pass add GPU cost that this software-rendered replay cannot measure. Label placement projects every visible number on each MapLibre render and redraws the canvas only when one moved. A physical-phone trace during a long pan or a crowded moving-fleet follow would distinguish these costs and establish frame-time percentiles and memory pressure. The byte and operation counters above measure the work removed under the stated workloads.

