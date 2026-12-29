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
- [viewport.js](../src/shared/map/viewport.js), [coordinates.js](../src/shared/map/coordinates.js), [overlays.js](../src/shared/map/overlays.js) and [viewport.css](../src/shared/map/viewport.css) share one viewport, projected coordinates, input and overlays. Existing class names and the private L namespace keep app controls, stops and cards compatible. UI zoom counts 256 px tiles. MapLibre zoom is one level lower. [follow-camera.js](../src/shared/map/follow-camera.js) moves the projected view smoothly. Flat vehicle Follow draws the map at the new camera in every moving frame (see [Flat Follow in one frame](#flat-follow-in-one-frame-2026-12-14)). Location Follow still shifts the last picture up to six CSS pixels, and the redraw that clears the offset happens in the same task.
- [dot-canvas.js](../src/features/vehicles/dot-canvas.js) groups ordinary visible markers and handles selection and hover. [fleet-gpu.js](../src/features/vehicles/fleet-gpu.js) draws cached sprites in batches on a transparent WebGL2 canvas. This overlay has its own graphics context but no camera, basemap or tiles. The selected bus and boarding labels retain interactive HTML. [motion.js](../src/features/vehicles/motion.js) schedules dirty batches separately from the selected bus.
- [live-feed.js](../src/shared/transit/live-feed.js) skips repeated records and sends changed vehicles to [render.js](../src/features/search/render.js). A changed lineup, search, cluster view, stale data or forced refresh still triggers the full pass.
- [render-budget.js](../src/shared/map/render-budget.js) samples frames in 1.8 s windows. Two windows in a row averaging above 34 ms lower the map resolution one step, to a pixel ratio of 1. A desktop GPU stops there. A ratio of 0.75 is only for software WebGL, or a phone averaging above 50 ms (about 20 frames a second). Three windows below 20 ms restore a step, moving or not. A step down within 20 s of a step up doubles that wait, up to 24 windows, and it resets after a minute without one. Overlays drawn at the map's resolution (the sky canvas in `daylight-map.js`) follow the ratio through `renderBudget.onChange`. Since 2026-12-14. In 2D a change waits while a camera moves the map (`cameraBusy()`), because `setPixelRatio` resizes and clears the canvas. It applies once the camera has rested 600 ms, and the map is redrawn in the same task. This leaves saved settings and control sizes alone. Reduced quality also limits ordinary vehicle updates to about 15 per second.
- A PC with integrated graphics can use the normal view. Detected software WebGL starts at reduced quality and uses Canvas 2D for the fleet. If WebGL or the vector service is unavailable the viewport shows cached street images with flat pan, zoom, cards, routes and Follow. The tilt button is hidden. A lost fleet context switches to Canvas 2D. If the map context stays lost for ten seconds and the page is visible, the app switches to street images. When it returns sooner, [base-map.js](../src/shared/map/base-map.js) loads the style again and measures the canvas again (since 2026-12-22). MapLibre 4.7 keeps the tiles and icons of the dead context, and a resize during the loss leaves it a canvas of 1 × 0 pixels, so the map stayed blank until a reload. If 3D had already reopened, `view3d.restart()` rebuilds its layers. Check it with `python tests/resilience-browser.py OUTPUT_DIR --only graphics`.

## Flat Follow in one frame (2026-12-14)

Before this change, flat vehicle Follow showed the whole map jittering and periodically dropping frames. `tests/follow-smooth-browser.py` measured these causes on the last commit and confirms the fixes:

| Per displayed frame, 1280 × 800, zoom 18, fixture bus | Last commit (`--old`) | Now |
| --- | ---: | ---: |
| Frames with a CSS offset on the map canvas, 4 s of Follow | 239 of 241 | 0 |
| Stale frames (WebGL picture not matching the overlays) | one at every redraw, 5–6.6 px off | 0 |
| Largest one-frame map move after a 40 m path replan | 91.8 px (plus an 87 px stale frame) | 7.4 px |
| Largest one-frame map move after folding the panel (219 px inset) | 218.5 px (plus a 220 px stale frame) | 17.9 px |
| `moveend` events during 4 s of Follow | 2 | 0 |

- **One camera per frame.** `camStep(step, true)` calls `map._rawPanBy(step, true)`. The viewport then runs `drawNow()`: `jumpTo` and MapLibre's synchronous `redraw()`, which also cancels MapLibre's queued frame. The canvas, its CSS offset and the overlay pane therefore change in the same `motionFrame` callback, so they are on screen together and MapLibre renders at most once a frame. Without a step (the bus stands still) nothing is drawn. `sync(true)` uses the same `drawNow()`, so location Follow, a gesture, a resize or a flush never shows a cleared offset over the old picture. MapLibre's `jumpTo` stops its gesture handlers. The cameras therefore pause while a pointer is down on the map or for 300 ms after an unfollowed wheel event (`map.handsOn()`), which keeps drag-to-end-Follow and cursor wheel zoom (when not following a vehicle) working. While following a vehicle (`followingVehicle()` in `follow.js`), cursor-centered zooming is disabled: wheel/trackpad scroll, double-click, keyboard `+`/`-`, and the `+`/`−` controls route through `followZoomBy()` (`follow-camera.js`), which eases zoom (`FOLLOW_ZOOM_TAU` = 85 ms) strictly around the followed vehicle's screen anchor in `followFrame()` (2D) and `followCam3()` (3D), and Shift-drag box zoom is disabled.
- **Settle work after the camera rests.** `camStep` no longer fires a synthetic `moveend` every 5 % of the screen or 2 s. It fires `followrefresh` every 300 px of pan or 5 s, and `viewport-cache.js` answers it with `renderInView()` (vehicle markers and stops, from `render.js`) and `map.rebase()`. While a flat camera follows, `trackedViewPad()` widens the cull pad of markers and stops to at least 300 px, so nothing pops in between refreshes. The filter pass, chips, results list, stop card fit and popup padding run on the real `moveend`, which `camSettle()` fires 600 ms after the last camera step (the bus stopped) or which `setFollow(false)` fires.
- **Jumps glide.** `followJog()` compares each frame with the last one. A followed vehicle moving faster than 40 m/s (a replanned path, under 1,500 m) or a moved target point (panel, sheet, card or inset) adds the jump to `st.jog`, which decays with τ = 200 ms. Ordinary motion never reaches it, so a moving bus still has no lag. A jump of 1,500 m or more re-centres like switching vehicles. `followTarget(v, now)` in `follow.js` reads the layout (panel, sheet, card room) at most every 250 ms instead of forcing a layout in every frame.
- **Monotonic clock.** `motionClock(t)` in `motion.js` is `Date.now()`'s epoch plus `performance.now()`, corrected 2 % per call towards the wall clock (a jump over 1 s is taken at once). `motionFrame` passes its `requestAnimationFrame` time, so vehicle positions advance by the display interval instead of by callback jitter. Plans (`makeMotionPlan`, `planMotion`) and Follow landings use the same clock.

Cost: MapLibre now draws every frame while the followed vehicle moves. In `tests/frame-profile-browser.py` (headless Chrome, 1280 × 800, fixture style, two alternating runs each) flat Follow used 241–252 ms of main-thread task time per 3.2 s window on the last commit and 507–547 ms now. Both stayed at 60 frames a second with a 17 ms p95. Check a physical phone and a low-end PC with the full OpenFreeMap style.

```text
python tests/follow-smooth-browser.py "../debug images/2026-12-14-follow-smooth/new"
python tests/follow-smooth-browser.py "../debug images/2026-12-14-follow-smooth/old" --old
python tests/frame-profile-browser.py --baseline --rev=HEAD
python tests/frame-profile-browser.py
```

The smoothness check also drags the map to end Follow, switches the followed bus, wheel-zooms while following and toggles 3D and back while following. `tests/follow-camera.test.cjs` covers the jump offset, the refresh and settle cadence, the cull pad, the clock and the render-budget hold.

## Vehicle icons on pan and zoom (2026-12-17)

In 2D, the vehicle icons and line numbers jumped for one frame at the end of a drag and appeared in another place. Every viewport pixel-origin reset caused the jump: `moveend`, each zoom step and Follow's `rebase()`. The fleet canvas in [dot-canvas.js](../src/features/vehicles/dot-canvas.js) is positioned in layer coordinates against the origin of its last draw. `layout(true)` in [viewport.js](../src/shared/map/viewport.js) moved the origin, and the redraw came only with the next `motionFrame`. In that frame every sprite was offset by the whole pan since the last reset.

- `layout(true)` fires `originreset` after the DOM items update, in the same task.
- `flatFleet` remembers the origin and zoom of its last draw. When the zoom is unchanged it moves the canvas by the origin difference, an O(1) transform change with no redraw. When the zoom has changed it draws at once.

`tests/fleet-pan-browser.py OUT [--old]` reads every displayed frame and compares the canvas's real on-screen position (`getBoundingClientRect`) with the camera's move since the last picture. It covers mouse drags with parked and moving buses, a wheel zoom and Follow through a rebase. Screenshots 02 and 03 pan with the fleet's frame loop paused. The release before the fix leaves the icons behind, and the fix keeps them on their vehicles.

| 1280 × 800, 60 fixture buses | Before (`--old`) | After |
| --- | ---: | ---: |
| Drags, parked buses: frames off / largest offset | 2 / 409 px | 0 |
| Drags, moving buses | 1 / 461 px | 0 |
| Wheel zoom: frames at the old zoom | 24 of 109 | 0 |
| Follow with a rebase | 1 / 279 px | 0 |

`tests/follow-smooth-browser.py` passed with the fix in 2 of the 4 full runs that finished (a fifth gave no result). In the first two runs the panel-fold glide took one 34.5 px step, two frames of motion in one, against a 30 px limit. In the later runs and four timing probes it stayed at 17.6–19.7 px, and without the fix it stayed at 18 px in all four. Repeat the check on a physical device before treating it as noise.

## Verification

Run the build and Node suite as described in [the roadmap](../AGENTS.md). Use the Playwright Python environment from [feature tests](feature-tests.md) in the repository directory.

```text
python tests/frame-profile-browser.py --baseline
python tests/frame-profile-browser.py
python tests/frame-profile-browser.py --cpu
python tests/rendering-browser.py
python tests/fleet-pan-browser.py "../debug images/fleet-pan"
python tests/view3d-close-failure-browser.py "../debug images/one-map-close"
python tests/location-browser.py "../debug images/one-map-location"
python tests/stop-card-fit-browser.py "../debug images/single-stop"
python tests/cdn-integrity-browser.py "../debug images/single-cdn"
```

The profile clicks a moving bus and Follow. It checks the original map canvas survives a round trip, waits for actual tilt and tests image tiles with WebGL disabled. The rendering check exercises hosted and numbered pages at phone size. The close check injects a teardown failure. On a live feed, select a moving bus with a published shape. Verify that the remaining line starts at the bus, arrows point forward and tracking survives resize and a 3D round trip. Line 120 passed this check during development. During a separate run, losing the active WebGL context at 55 degrees on line 84 returned to street images. Follow, zoom and the 67-point route remained active.
