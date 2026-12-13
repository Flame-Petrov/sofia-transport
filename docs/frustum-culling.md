# Frustum culling in the 3D view

The tilted 3D view draws only what can reach the screen. Before, the custom layers (textured walls, house designs, landmarks and monuments, metro roofs, trees and vehicle models) handed the GPU everything in a margin around the view or in the axis-aligned box around it, and the GPU threw away whatever fell outside the screen only after running the vertex shader on it. Now each layer tests its buildings, sites, trees and vehicles against the six planes of the camera's view volume (the *frustum*) and leaves out whatever lies wholly outside. The picture is the same; the GPU does less. Roads already did this per tile ([3D roads](3d-roads.md#how-it-stays-fast)).

Measured on 2026-11-27 (desktop Chrome on an Intel UHD GPU, 1280 × 800, fixture basemap, Buildings: Detailed, trees, roads and landmarks on): see [Measured](#measured).

## How it works

`src/features/view3d/frustum.js` (included after `gl-util.js`) owns the maths and the drawing of ranges:

- `frustum.planes(matrix, grow)` takes MapLibre's custom-layer matrix (Mercator x, y, z to clip space) and returns the six planes (left, right, bottom, top, near, far) as unit normals with distances in Mercator units. `grow` above 1 makes a **fence**: the left, right and bottom planes move out by that share of the half screen; the top plane and the far plane by a quarter of it, because in a tilted view a small angle at the top of the screen reaches far toward the horizon. A matrix without a view volume (a test's zero matrix) gives `null`, and nothing is culled.
- `frustum.box()`, `frustum.classify()` (outside, partly, wholly inside) and `frustum.sphere()` test bounds against the planes. `frustum.local()` moves the planes into a layer's own frame (metres from its origin).
- `frustum.covers(fence, view, z0, z1)` tells whether everything the screen shows between two heights still lies inside a fence. It works out the corners of the view volume cut to that slab (`frustum.polytope()`: where three of the eight planes meet inside the other five) and tests them against the fence. `frustum.footprint()` gives the ground area a fence takes in.
- `frustum.pieces(grow)` is the culler for a layer that keeps many pieces (buildings, sites) in one vertex buffer. The layer lists each piece's vertex range and box when the buffer changes; `ranges()` returns the ranges to draw. The answer is worked out for a fence a little larger than the screen and kept until the screen leaves it (`covers()`), so a follow drift costs one test a frame. Pieces are grouped in 160 m cells: a cell wholly in or out settles all its pieces at once.
- `frustum.draw()` draws the ranges in one `WEBGL_multi_draw` call where the browser has the extension, else one `drawArrays` per range.

### What each layer does

| Layer | Source | What is tested | When |
| --- | --- | --- | --- |
| Textured walls | `solid-facades.js` | each building's box | every frame, against a fence 15 % wider than the screen; worked out again when the screen leaves it or the buildings change |
| House designs | `bulgarian-houses.js` | each house's box | as the walls |
| Landmarks and monuments | `bulgarian-houses.js` (fixed models from `landmarks.js`) | each site's box (from its uploaded vertices) | as the walls; a lifted model (`landmark-lift.js`) is cut out of the ranges and drawn on its own as before |
| Metro roofs | `bulgarian-houses.js` (`metro-canopies.js`) | the whole upload as one box | as the walls |
| Trees | `trees.js` | each tree (0.7 of its height to each side, 1.1 of it up), whole 450 m cells first | when the instance rows are built, against a fence 20 % wider than the screen; the rows are built again when the screen leaves the fence (as well as when the camera moves on, as before) |
| Vehicle models | `vehicle-models.js` | a sphere round each vehicle: the farthest vertex of its mesh, plus both bellows of an articulated tram, plus the shadow | every frame, against the screen itself |
| Roads and tracks | `road-layer.js` | each tile's corners | every frame (since 2026-11-12, unchanged) |

**Trees get the budget for what can be seen.** The 12,000-tree budget (6,000 on iPhone) is now shared among the trees inside the fence. Before, the trees in the box around the view counted too, most of them off screen when the camera is turned. A wood larger than the budget is therefore thinned less: with the same number of trees drawn, more of them are on screen. The cells come from the fence's footprint (`frustum.footprint()`), widened by the largest crown and, while shadows are cast, by the longest shadow toward the sun. `trees.stats().view` gains `culled`, and its `cells` now counts only cells with a tree inside the fence, so "no cell in view is left empty" still holds.

**Shadows.** With the day and night cycle and the Shadows switch on, a building or tree just off screen can throw its ground shadow on screen. While shadows are cast, each box is stretched along its shadow (`frustum.stretch()`: a point at height z falls at x − rx·z, y − ry·z on the ground, `shadows.reach()`), so those pieces stay. The vehicle sphere grows by the shadow's reach from the roof.

### Few, long draw ranges

Every range is one draw for the driver. On Windows, ANGLE on Direct3D 11 replays a multi-draw one range at a time, and at the zoomed-out camera the walls first came to 2,866 ranges, which made the frame slower than drawing everything. Two rules keep the ranges few:

- `buildingBuffer` (`building-view.js`) writes buildings in Z order of their first corner on a 32 m grid (`zOrder()`, `nearbyFirst()`), so neighbours sit next to each other in the buffer and the buildings in view form a few long runs. Each building keeps its box for the culler, and the buffer has a `version()` that changes whenever a building is written, blanked or the buffer rewritten.
- `pieces()` merges ranges across their smallest gaps down to 48 with multi-draw (`MAX_RANGES`) and 24 without (`MAX_DRAWS`). A few hidden buildings cost less than more draws. Two shown pieces with only blanked gaps between them always share a range.

### Switching it off

`?cull=0` in the address switches culling off, to compare. In code, `frustum.setEnabled(false)` does the same at run time: the building layers draw their whole buffers again from the next frame and the trees rebuild their rows. Nothing is saved.

## Measured

![GPU time and vertices per frame, before and with frustum culling](frustum-culling.svg)

`tests/frustum-culling-browser.py` on 2026-11-27: desktop Chrome on an Intel UHD integrated GPU (ANGLE, Direct3D 11), 1280 × 800, Buildings: Detailed, trees, roads and landmarks on, no daylight cycle. Before is `refactor-2026-11-c` (the build this branch starts from). GPU time is the whole frame on the GPU, median of three bursts of 90 frames drawn back to back. Vertices are the vertex shader runs of the app's own 3D layers in a frame (MapLibre's own layers left out).

| Camera | GPU before | GPU with culling | Change | Vertices before | Vertices with culling |
| --- | ---: | ---: | ---: | ---: | ---: |
| Centre, north (zoom 16.6, pitch 60°) | 12.9 ms | 11.0 ms | −15 % | 2.41 M | 1.22 M |
| Centre, turned 45° (16.8, 62°) | 11.4 ms | 9.1 ms | −20 % | 2.18 M | 0.74 M |
| Park, Doctors' Garden toward Borisova (16.2, 60°) | 12.5 ms | 9.2 ms | −27 % | 5.86 M | 3.50 M |
| Whole wood of Borisova Gradina (15.6, 50°) | 11.6 ms | 8.7 ms | −25 % | 5.10 M | 3.11 M |
| Street level (18.4, 68°) | 4.2 ms | 3.5 ms | −18 % | 0.95 M | 0.32 M |
| Zoomed out, landmarks only (14.3, 55°) | 18.3 ms | 17.8 ms | −3 % | 1.28 M | 0.92 M |

Phone-sized window (390 × 844 at device pixel ratio 3, Android user agent, same GPU, two bursts of 60 frames): GPU time −17 % (centre, 6.5 → 5.4 ms), −26 % (turned), −36 % (park, 6.3 → 4.0 ms), −38 % (whole wood, 6.0 → 3.7 ms), −26 % (street), 0 % (zoomed out, 9.9 ms); vertices −49 % to −77 %. No pixel changed between culling off and on at any of the six cameras.

With the day and night cycle on at 14:30 (a low late-November sun, long shadows; desktop, one burst each), where every layer draws twice: GPU time 18.1 → 15.6 ms (centre), 16.5 → 12.4 ms (turned), 24.0 → 17.4 ms (park), and no pixel changed at centre, turned, park and street, so shadows of buildings and trees just off screen still fall into view. (The road layer's frame-time governor, `roadStore.governor`, shortens the road draw distance after a second of frames over 20 ms; the script holds it at full detail so roads cost the same in every variant. Left on, it had cut the far roads in a culling-on shot taken after the slower culling-off bursts.)

Where it comes from (GPU time of each layer alone, before → with culling): house designs 3.3 → 1.9 ms (centre), 2.6 → 0.8 ms (turned), 3.6 → 1.2 ms (park), 0.6 → 0.04 ms (street); trees 4.9 → 4.1 ms (park) and 4.8 → 3.8 ms (whole wood); textured walls 3.4 → 2.7 ms (zoomed out). Walls gain less than their vertices fall, because their cost is mostly in pixels, which culling does not change. At the zoomed-out camera most of the frame is MapLibre's own building extrusions, which culling does not touch.

**The picture.** Every pair of screenshots with culling off and on at the same camera was compared pixel by pixel: no pixel changed at five cameras. At the whole wood 0.9 % changed: the budget is no longer spent on trees off screen, so the far trees are no longer thinned (28,470 trees drawn, all inside the fence and none thinned, against 39,905 before, at least 11,000 of them outside the fence, with the far ones thinned beyond 1,764 m) and the far wood is denser (5.8 % more tree pixels in the top quarter of the screen). The old build and this build with culling off differ only along road edges at the whole wood (0.5 %), where the road layer had uploaded a different set of tiles when the shot was taken; the road layer is unchanged.

**Through the launcher.** Release 112 served by `serve.py`, on the real basemap and the live feed (659 vehicles), 3D with Detailed buildings at the centre turned 45°: 9 of 15 modelled vehicles drawn (the other six off screen), 770 of 2,492 houses, 1,630 of 3,772 walled buildings, 102 of 128 landmark and monument sites, 927 trees drawn and 1,084 culled; with `?cull=0` everything drawn. No page errors either way.

**While the camera moves** (240 frames of a 90° orbit and of a 300 m pan, at the screen's pace): the GPU time of the slowest frames fell, at the turned camera from 23.6 to 12.3 ms (95th percentile, orbit) and 16.9 to 11.6 ms (pan), at the park from 25.4 to 14.7 ms and 20.0 to 14.5 ms. Frames over 34 ms went from 29 to 27 and 7 to 5 at the turned camera, 31 to 33 and 8 to 5 at the park. Those slow frames are main-thread spikes that were there before (the building query and the mesh rebuilds after leaving the margin, up to about 150 to 200 ms): culling neither causes nor removes them (95th percentile 48 → 47 ms and 45 → 47 ms while orbiting).

Every page error check passed (none on either build). Shots, logs and the raw `report.json` are in the workspace under `debug images/2026-11-27-frustum-culling/`.

## Verify

- `node --test tests/frustum.test.cjs` (13 tests) builds a camera the way MapLibre 4.7.1 builds its custom-layer matrix and checks: the planes agree with clip space for points around six cameras (top-down, tilted, turned, close, a phone at 85°); a fence takes in what lies 20 % past the sides and 5 % past the top; a box with a corner on screen is never dropped and boxes wholly off it are; `covers()` holds for the same camera and a one-degree turn and fails for a 15° turn, a 300 m pan and zooming out; `footprint()` bounds the view; `stretch()`; the culler draws every piece on screen and leaves most others out, keeps its answer inside the fence and selects again after a pan or a changed buffer, merges scattered pieces to 48 or 24 ranges, keeps a tower whose shadow falls on screen, draws everything with culling off or a matrix without a view, and cuts holes out of ranges. Against the real layers: the house layer draws only the houses in view (read back from a copy of its vertex buffer) and all 81 with culling off; the trees of the fullest tile (Borisova Gradina) lose more than a third to culling, none on screen, and a budget smaller than the wood is spent on a longer range; a bus 1.7 km behind the camera is not drawn.
- `python tests/frustum-culling-browser.py OUT_DIR --baseline REV` (Playwright venv in the workspace's `old/osm-work`, Chrome) measures six cameras (centre, the same streets turned 45°, a park, the whole wood of Borisova Gradina, a close street view and a zoomed-out view) on the fixture basemap with the bundled building, road and tree tiles. Per custom layer it records GPU time (timer queries), CPU time in `render()`, draw calls, ranges and vertex shader runs, and the whole frame's GPU time, in bursts of frames drawn back to back so the GPU keeps its clock. The old build runs in its own page; in this build culling is switched off and on in turn at each camera (off on on off off on), so both see the same page and tiles. It then orbits 90° and pans 300 m at two cameras and records the CPU and GPU time of every frame. Every off/on pair of screenshots is compared pixel by pixel (`diff-<camera>.png`, changed pixels in red). The road layer's frame-time governor is held at full detail. `--phone` runs at 390 × 844, device pixel ratio 3, with an Android user agent; `--daytime 14:30` turns on the day and night cycle with shadows at that Sofia time; `--only` picks cameras. `python tools/frustum_culling_chart.py REPORT_JSON` redraws `docs/frustum-culling.svg` from its `report.json`.
- `tests/trees-browser.py` (with `SOFIA_RELEASE=112` in a checkout without numbered releases beside it) and `tests/landmark-lift-browser.py` still pass: every cell in view has trees, and a lifted landmark is drawn by its own layer while the rest of the sites are culled.
- By hand: open 3D with **Buildings: Detailed** and turn, tilt and drag the map quickly. Walls, houses, trees and monuments must reach the screen edges at all times, with no building or tree appearing late at an edge. With the day and night cycle on in the late afternoon, shadows of buildings just off screen must still fall into view. Compare with `?cull=0`.

## Not verified

- A physical Android phone or iPhone: frame time, battery, and whether iOS Safari offers `WEBGL_multi_draw` (without it the 24-draw path is used; that path is covered by the Node tests only).
- Vehicle models on a live fleet in a browser (the fixture has no vehicles; the Node test covers the sphere test).
- Terrain on: trees then test against the height of the hills (0 to 3,000 m), which is correct but culls less; shadows are off with terrain.
