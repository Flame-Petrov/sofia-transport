# Rendering performance and failure tests

For release 114, see [Single map and Follow](single-map.md). The earlier measurements below refer to the former rendering stack.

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

## Remaining costs

Leaving the padded margin repeats the visible-feature query, and a changed result rebuilds the wall and house batches and uploads the buildings that changed. Buildings just outside the queried area show plain wall colour until the next query. Multisample anti-aliasing and the second wall pass add GPU cost that this software-rendered replay cannot measure. Label placement still projects and draws visible badges on MapLibre renders. A physical-phone trace during a long pan or a crowded moving-fleet follow would distinguish these costs and establish frame-time percentiles and memory pressure. The byte and operation counters above measure the work removed under the stated workloads.

