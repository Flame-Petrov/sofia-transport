# Follow and performance review

Release 114, 13 December 2026. Paths below start in `src/`. This review covers the live feed, route selection, motion, stop lookup, camera, map drawing and startup.

## What happened on the map

All 148 buses in the first Chrome sample had a usable shape. A7187 on line 21 was marked finished with 238 m left. The old test accepted either 150 m of travel remaining or a straight-line distance under 200 m. That could hide a loop near its start. `features/vehicles/runs.js` now uses progress along the route when available. It treats the last 30 m as arrival. The 600 m threshold for keeping a vehicle that leaves the feed is separate.

For A7143 on line 20 all five road matching requests returned HTTP 400. The original trip line survived that failure, but the callback rebuilt the path and motion anyway. Successful matches could replace bus or tram paths with driving geometry. Vehicle selection, trip changes and journey rides now use the same published GTFS shape. Sparse or outdated shapes can still cut corners or miss diversions. Old cached matches are ignored. Walking and 3D tram placement are separate.

The open desktop menu partly covered the followed bus on line 120 at 1280 by 800. The initial pan and ongoing 2D camera now share `followTarget` in `features/vehicles/follow.js`. It uses the panel inset measured in `shared/ui/sheet.js`. Both cameras use `predictedPosition` in `features/vehicles/motion.js` to preview a landing without advancing the live marker and route.

## Ownership and costs

| Area | Behavior |
| --- | --- |
| Trip identity | `features/vehicles/lines.js` and `shared/transit/live-feed.js` retry incomplete positions when trip updates arrive. A matching vehicle update can fill in a missing trip on the same line. A known trip takes priority. A line alone cannot establish direction. |
| Shape loading | `shared/transit/shapes.js` reads rows incrementally, sorts by sequence and transfers two doubles per point instead of three. That cuts the coordinate buffer from 24 to 16 bytes per point. Expansion is lazy and metadata reuses those points. Only the main-thread fallback yields to the UI. |
| Stop placement | `shared/map/geo.js` owns interpolation and indexed segment projection. `features/stops/stops.js` reuses a stop's nearest position per shape, searching again if trip order calls for a later visit. Stops still require a match within 80 m. |
| Route display | `features/vehicles/route-line.js` owns the 2D layers and route slicing. `runs.js` updates the moving head and shares the tail with `features/view3d/view.js`. `direction-arrows.js` draws about 30 times per second at most and clears only the previous glyph rectangles. The marker and camera still run at frame cadence. |
| Other consumers | `features/journeys/route-map.js` reads the same trip path. `features/diagnostics/report.js` no longer advertises road matching. `shared/map/preload.js` owns the concurrency helper used by offline and viewport downloads. |

## Measurements and checks

* The stop microbenchmark used Node with the original stop function from 3fedf5b and the current function. Use 600 points starting at [42.7, 23.3], adding 0.0001 to both coordinates per point. Place 30 stops every 20 vertices starting at zero. Repeat 500 passes, starting each at -60 m and setting the next minimum to the last result minus 30 m. After one warmup, median elapsed time over five samples was 195.35 ms before and 1.80 ms after. The summed distances rounded to the same metre. This isolates repeated lookup on an uncomplicated route. It cannot predict whole-app FPS.
* In a five-second Chrome sample with 4x CPU throttling, line 11 used 2,332,800 square CSS pixels of arrow clears across 191 animation callbacks. The previous full-canvas strategy at 1280 by 800 would request 195,584,000 at the same callback count. These figures measure requested area, not GPU time.
* Run `node --test site/tests/*.test.cjs` from the workspace. The regression cases in `vehicle-route.test.cjs` cover loop departure, camera prediction, partial positions, repeated stops and packed geometry. Build and verify with `python site/build.py` and `python site/build.py --check`. Start `python serve.py --no-open` and select a moving bus, then Follow. Confirm the arrows point along the remaining trip, the bus clears the menu, and no driving match requests appear. Resize to 412 by 915, switch to 3D and back, then stop tracking. On A1608, line 11, the active path retained 288 tail points across these view changes. The screenshot is in the workspace under `debug images/follow-114-bus-11.png`.

## Remaining work in priority order

1. Measure startup separately from panning. Cold shape preparation still took 6.4 seconds in one run. Record archive decompression, parsing, timetable work and tile downloads separately. Consider caching packed shapes by archive version if parsing dominates. The standalone page embeds map data and models (8.94 MB total HTML versus 1.38 MB hosted). The hosted build already fetches prepared tiles on demand.
2. Record an identical fleet replay on integrated graphics. Compare 2D idle, moving Follow, city zoom and tilted street view. Collect median and 95th-percentile frame times, long tasks and memory. Compare shadows, trees, vehicle models and pixel ratio one at a time before choosing a reduced-detail preset.
3. Decouple feed changes from full view refresh. New position snapshots still run fleet filtering, marker reconciliation, stop rendering and open card updates. Track which IDs, filters and viewport bounds changed and verify that open popups, phone sheets and journey transfers remain current.
4. Separate the 3D camera, vehicle scene and layer lifecycle behind small interfaces. Shared script scope and direct reads of selection state make changes harder to test. Moving code between files alone will not reduce frame costs. Preserve the single-file build and measure each change against the replay.
