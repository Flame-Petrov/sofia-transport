# Map rendering and Follow in release 114

## Findings

In a desktop replay with 120 simulated buses, a fixed camera left most frame time free. Following one bus made the map renderer draw the streets repeatedly. Tilting added building, vehicle and label work while retaining a second map canvas. The aggregate size of the source tree did not predict these costs.

A sample from Chrome at 1280 x 800, DPR 1, with controlled building tiles and a 55 degree tilt is below. The baseline uses commit 054d15d. Each window lasts about 3.2 seconds. FPS counts animation callbacks and p95 is the 95th percentile of the interval between callbacks. Busy time is the change in Chrome's main-thread TaskDuration over the whole window.

| Scenario | Earlier FPS | Current FPS | Earlier p95 | Current p95 | Earlier busy | Current busy |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Idle | 120 | 120 | 8 ms | 8 ms | 111 ms | 115 ms |
| Moving buses | 120 | 120 | 8 ms | 8 ms | 203 ms | 139 ms |
| Follow | 109 | 120 | 16 ms | 9 ms | 1350 ms | 570 ms |
| Tilted Follow | 30 | 52 | 43 ms | 33 ms | 2158 ms | 3074 ms |
| Flat again | 107 | 120 | 17 ms | 9 ms | 1235 ms | 562 ms |

The tilted view produced more frames and used more total main-thread time. It remains the heaviest view. WebGL-disabled Chrome reached 91 callbacks/s in flat Follow using a fixture image. These figures vary by run. They measure scheduling on the test machine. They do not measure displayed frames or guarantee a particular rate on an older PC. With the normal launcher settings Chrome may use hardware or software WebGL. Use a representative low-end laptop to evaluate cold tile loading, memory use, sustained heat and actual display smoothness.

## Owners and behavior

- [base-map.js](../src/shared/map/base-map.js) owns the only MapLibre constructor. [view.js](../src/features/view3d/view.js) changes style, pitch, interaction settings and scene layers on that same instance. Leaving tilt unregisters temporary listeners, removes scene markers and restores the flat style. Switching styles may briefly reload visible tiles. The old Leaflet dependency and its bridge are gone.
- [viewport.js](../src/shared/map/viewport.js), [coordinates.js](../src/shared/map/coordinates.js), [overlays.js](../src/shared/map/overlays.js) and [viewport.css](../src/shared/map/viewport.css) share one viewport, projected coordinates, input and overlays. Existing class names and the private L namespace keep app controls, stops and cards compatible. UI zoom counts 256 px tiles. MapLibre zoom is one level lower. [follow-camera.js](../src/shared/map/follow-camera.js) moves the projected view smoothly. Flat Follow shifts a buffered image up to six CSS pixels before asking the map to draw again. Gestures and a settled camera flush that offset.
- [dot-canvas.js](../src/features/vehicles/dot-canvas.js) groups ordinary visible markers and handles selection and hover. [fleet-gpu.js](../src/features/vehicles/fleet-gpu.js) draws cached sprites in batches on a transparent WebGL2 canvas. This overlay has its own graphics context but no camera, basemap or tiles. The selected bus and boarding labels retain interactive HTML. [motion.js](../src/features/vehicles/motion.js) schedules dirty batches separately from the selected bus.
- [live-feed.js](../src/shared/transit/live-feed.js) skips repeated records and sends changed vehicles to [render.js](../src/features/search/render.js). A changed lineup, search, cluster view, stale data or forced refresh still triggers the full pass.
- [render-budget.js](../src/shared/map/render-budget.js) samples frames in 1.8 s windows. Two windows in a row averaging above 34 ms lower the map resolution one step, to a pixel ratio of 1. A desktop GPU stops there. A ratio of 0.75 is only for software WebGL, or a phone averaging above 50 ms (about 20 frames a second). Three windows below 20 ms restore a step, moving or not. A step down within 20 s of a step up doubles that wait, up to 24 windows, and it resets after a minute without one. Overlays drawn at the map's resolution (the sky canvas in `daylight-map.js`) follow the ratio through `renderBudget.onChange`. Since 2026-12-14. This leaves saved settings and control sizes alone. Reduced quality also limits ordinary vehicle updates to about 15 per second.
- A PC with integrated graphics can use the normal view. Detected software WebGL starts at reduced quality and uses Canvas 2D for the fleet. If WebGL or the vector service is unavailable the viewport shows cached street images with flat pan, zoom, cards, routes and Follow. The tilt button is hidden. A lost fleet context switches to Canvas 2D. If the map context stays lost for ten seconds and the page is visible, the app switches to street images.

## Verification

Run the build and Node suite as described in [the roadmap](../AGENTS.md). Use the Playwright Python environment from [feature tests](feature-tests.md) in the repository directory.

```text
python tests/frame-profile-browser.py --baseline
python tests/frame-profile-browser.py
python tests/frame-profile-browser.py --cpu
python tests/rendering-browser.py
python tests/view3d-close-failure-browser.py "../debug images/one-map-close"
python tests/location-browser.py "../debug images/one-map-location"
python tests/stop-card-fit-browser.py "../debug images/single-stop"
python tests/cdn-integrity-browser.py "../debug images/single-cdn"
```

The profile clicks a moving bus and Follow. It checks the original map canvas survives a round trip, waits for actual tilt and tests image tiles with WebGL disabled. The rendering check exercises hosted and numbered pages at phone size. The close check injects a teardown failure. On a live feed, select a moving bus with a published shape. Verify that the remaining line starts at the bus, arrows point forward and tracking survives resize and a 3D round trip. Line 120 passed this check during development. During a separate run, losing the active WebGL context at 55 degrees on line 84 returned to street images. Follow, zoom and the 67-point route remained active.
