# Refactor, November 2026 (release 111)

A behaviour-preserving clean-up of the app's source, done in small steps on the `refactor-2026-11` branch, one commit per step. Release 110 (`110_public-transport.html` in the workspace) is kept untouched as the baseline for side-by-side checks; the refactor builds release 111.

Rules that shaped it:

- The build joins every script into one private function (`src/page.html`), so the app keeps its standalone single-file release. No modules, bundler or new dependencies.
- Constants that look alike are different on purpose and keep their own names: 111320 (metres per degree of latitude, rounded) is not 6371000 · π / 180 (111194.9), MapLibre's 6371008.8 m is not 6371000 m, 156543.03 is not 156543.03392.
- Code that tests reach by exact text (browser scripts that patch the built page, regex extraction in `tests/vehicle-turns.test.cjs`) is moved together with those tests.
- Clocks keep the device's time zone. A failed vector map is remembered for 1 day.

## Step 0: tests first

| Change | Files |
| --- | --- |
| The two daylight preview tests run on a fixed moonless day. `preview()` keeps today's date, so around a full moon the moon's shadows passed the 0.12 "dark" limit at midnight and the test failed for reasons unrelated to the code. | `tests/daylight.test.cjs` |
| New scope checks: a top-level name may be declared in only one source file (the later include would silently replace the first), and each worker job (`runArchiveJob`) must ship every app helper it uses. A worker serialises its helpers with `toString()`, so a helper that reaches for another top-level name fails inside the worker and the app falls back to the slower main-thread build without a word. | `tests/scope.test.cjs` |
| Characterization of the geo helpers (`toRad`, `distM`, `bearingDeg`, `angleDiff`): exact outputs as of release 110. | `tests/geo.test.cjs` |
| Release 111 cut (`LOCAL_RELEASE` in `build.py`); before any source change it was byte-identical to 110. | `build.py` |

Verify: `node --test tests/*.test.cjs` (92 tests) and `python build.py --check` from `site/`. To see the worker check work, remove `toRad` from the helper list in `buildTimetable()` (`src/shared/transit/timetable.js`): `tests/scope.test.cjs` names it.

## Step A1: dead code removed

| Removed | Why it was dead |
| --- | --- |
| `instTime()` (`features/journeys/planner.js`) | No caller. |
| `vpRow()`, `VP_SIGNAL`, `VP_TARGET`, `VP_LIST` (`features/vehicles/popup.js`) and the CSS only they used (`.vp-lbl.mine`, `.vp-small`) | No caller since the release 100 card. |
| `openVehSheet()`, `leaveVehSheet()`, `sheetVeh` and `#sheet.vsheet` (`shared/ui/sheet.js`, `sheet.css`) | Nothing opened a vehicle card in the bottom sheet any more (phones use the release 100 card), so `sheetVeh` was always `null` and every `if (sheetVeh …)` branch in `card.js`, `places.js`, `direction-arrows.js`, `vehicles/focus.js`, `follow.js`, `popup.js`, `view3d/view.js` and `shared/map/focus.js` could not run. The stop and route sheets are unchanged. |
| `.path-arrow div` (`features/vehicles/markers.css`) | Direction arrows are drawn on a canvas. |
| `switching` (`route-line.js`, written in `search/render.js`) and `searchLoading` (`stops/line-stops.js`) | Written, never read. |
| `view3d.routeTest`, `view3d.terrain`, `view3d.daylight`, `view3d.map` (`features/view3d/view.js`) | `view3d` is private to the page and no test or caller used them. |

`tests/stops-over-models-browser.py` injected helpers that read `sheetVeh`; they no longer do.

Verify: 92 Node tests and the build check. `tests/stops-over-models-browser.py` on release 111 (live feed) passed 2 of 2 desktop and 1 of 1 phone cases with no page errors; shots in the workspace under `debug images/2026-11-20-refactor-A1-dead-code/`.

## Step A2: shared geo helpers

`toRad`, `distM`, `bearingDeg` and `angleDiff` moved from `features/vehicles/route-line.js` (a vehicle file that 12 others reached into) to the new `src/shared/map/geo.js`, included right after `config.js`. The same file names the three Earth figures that were typed inline in eight files:

| Name | Value | Used for |
| --- | --- | --- |
| `EARTH_RADIUS_M` | 6371000 | Projections along routes (`stops.js`, `motion.js`) and the 3D location circle (`view.js`) |
| `M_PER_DEG` | 111320 | Metres per degree of latitude: walking guidance, 3D rails, headings, clipping and road drift |
| `MERCATOR_EARTH_RADIUS_M` | 6371008.8 | Metres in MapLibre's Mercator units (`road-layer.js`, `solid-facades.js`) |

`distM` keeps its literal 6371000, because the timetable worker receives `toRad` and `distM` as source text with nothing else of the page. `tests/scope.test.cjs` fails if a shipped helper uses a page name.

The Node harness (`tests/app.cjs`) loads `geo.js` for every fixture; `tests/vehicle-turns.test.cjs` takes `toRad` and `bearingDeg` from it.

Verify: 92 Node tests, including the exact values in `tests/geo.test.cjs`, and the build check.

## Step A3: builder tile tables

`build.py` had three near-identical branches for the prepared building, road and tree tiles. They now share `split_tile_table()` (splits the source file and checks every `x/y` key), `hosted_tile()` (records a tile's own file for the hosted page) and `tile_table_js()` (writes the `{key: path}` table back; the building table keeps json's default spacing, roads and trees the compact form). What each page embeds is unchanged: the standalone page keeps building and tree tiles inline and leaves out road tiles marked with a leading `-`.

Verify: `python build.py --check` passed against the outputs built before the change, so all 1,442 files are byte-identical.

## Step A4: one set-up for the Chrome checks

21 of the `tests/*-browser.py` scripts each carried a copy of the same set-up. It now lives in `tests/browser_support.py`:

| Helper | Replaces |
| --- | --- |
| `serve(directory)` | The quiet local web server (21 copies). Every script now gets the larger request queue and the silenced dropped-connection errors that only some had. |
| `newest_release()` | The newest numbered release lookup (11 copies). |
| `launch(pw)` | Headless Chrome with software WebGL (20 copies). `search-results-hide-browser.py` keeps its own launch without software WebGL. |
| `route_fixture_tiles(page_or_context)` | The fixture basemap's tile handler and the 503 answer for the live feed (14 copies). |

`newest_release()` honours `SOFIA_RELEASE=NNN` in the environment, so a script can run against an older release for side-by-side shots (for example release 110). `facade-shots-browser.py --standalone` used to load a hard-coded release 102 that is no longer in the workspace; it now loads the newest release.

Page-error collection stays in each script, because some share one error list across several pages. The untracked `tests/location-browser.py` was left alone. `.gitignore` now ignores the `__pycache__/` that importing the helper creates.

Verify: every migrated script compiles and the 18 argparse scripts answer `--help`; `3d-hover`, `floating-parts` and `house-walls` (positional arguments) ran on the new set-up and wrote their shots (workspace `debug images/2026-11-20-refactor-A4-browser-support/3d-hover-partial-run/`). The full browser runs are part of the group A check.

## Step A5: one clock and one "minutes" text

`shared/ui/format.js` gains two helpers:

- `deviceClock(t)`: a 24-hour HH:MM in the device's own time zone and language. It replaces four identical copies: `chipClock` (stops/popup.js), `clockOf` (vehicles/runs.js), `clockHM` (diagnostics/report.js, also used by the 3D pause note in view3d/view.js) and the inline clock in `etaPhrase` (stops/stops.js). Clocks keep the device's time zone on purpose: a rider travelling across zones sees their own clock. The metro station board and the timetable keep their Sofia-time formatters.
- `minsText(min)`: "now" once due, else "{n} min". It replaces the same expression in the vehicle card (`vpMins`), the stop card's chip text, the progress widget's ETA (direction-arrows.js) and the search results' next stop. The stop card's wait column (`mins > 0 ? … : now`) keeps its own form, because it reads "now" for a missing value where the shared one would not.

New `tests/format.test.cjs` pins `deviceClock`, `minsText` and `fmtM` (including the existing "1000 m" for 999 m).

Verify: 95 Node tests and the build check.

## Step A6: named numbers

Numbers that recur, each named where its owner lives and kept at its exact value:

| Name | Value | Where it is used |
| --- | --- | --- |
| `CRASH_WINDOW_MS`, `BACKGROUND_CLOSE_MS` | 10 min each | 3D crash guard at start-up; closing 3D after 10 min in the background (`view3d/view.js`). Two names: the same number, two rules. |
| `FRAME_DT_MAX_MS`, `FRAME_DT_FIRST_MS` | 250, 16 ms | One frame's easing step in the keyboard turn and both follow cameras (`view.js`). |
| `LABEL_LIFT_PX` | 30 | A line number's height above its 3D model, in the label layer, the number canvas and tap testing (`view.js`). |
| `VEH_DIM`, `PARKED_OPACITY` | 0.35, 0.45 | Other vehicles while one is followed; parked vehicles' dots (`view.js`). |
| `VEH_DOT_LAYERS` | `['v3-veh-dot', 'v3-veh-far']` | The two 3D dot layers (`view.js`). |
| `MPP_Z0` | 156543.03 | Metres per pixel at zoom 0 as `view.js` was tuned (kept apart from the full figure below). |
| `vehicleModelPivotUnits`, `vehicleModelEndUnits` | 3.6, 10.8 | Articulated models' bellows and ends in mesh units, shared by the tram and metro headings (`view.js`) and the model shader (`vehicle-models.js`, which builds the same GLSL text from it). |
| `GPS_HEADING_FRESH_MS` | 10000 | How long a GPS direction turns the location beam (`location/location.js`, `view.js`). |
| `MERCATOR_M_PER_PX_Z0` | 156543.03392 | Web Mercator metres per pixel at zoom 0 (`shared/map/geo.js`; `walking.js`, `direction-arrows.js`). |
| `CITY_SPEED_M_S`, `STOP_SEARCH_BACK_M` | 5.5, 30 | Guessed arrivals: average city speed and how far behind a vehicle a stop still counts (`shared/transit/arrivals.js`). |

Verify: 95 Node tests and the build check.

## Step B1: one shader program helper

New `src/features/view3d/gl-util.js` (included before `shadows.js`; the Node harness loads it for every fixture):

- `glProgram(gl, vertex, fragment, attributes)` compiles both shaders, binds attribute locations when given (the road layer's `pos`, `height`, `kind`, `dist`), links, and throws with the driver's log on failure. It replaces six copies in `bulgarian-houses.js`, `road-layer.js`, `shadows.js`, `solid-facades.js`, `trees.js` and `vehicle-models.js`. The shader texts are unchanged.
- `glInstancing(gl)` returns WebGL 2's instanced drawing or WebGL 1's `ANGLE_instanced_arrays`, and throws when neither exists. It replaces the identical copies in `trees.js` and `vehicle-models.js`.

One difference on the failure path only: a layer whose shader fails to compile no longer keeps a half-built program object (the throw happens before the assignment). The layer was unusable either way.

## Step B2: per-frame camera maths shared, arrays kept

`gl-util.js` gains the per-frame maths that the house, façade and tree layers each wrote out:

- `glOrigin(origin, center, limit)` keeps a layer's Mercator origin until the map's centre is more than `limit` from it (0.001 for houses and façades, 0.0004 for trees, as before) and gives a new origin its `.unit`.
- `glAnchor(matrix, origin, anchor)` and `glOffsets(matrix, unit, offsets)` fill arrays each layer now keeps (`Float32Array(4)` and `Float32Array(16)`) instead of building a new array, a mapped copy and a `Float32Array.from` every frame. The house layer also built the offsets twice a frame (once more for its shadow pass); it now passes the same array. The values the GPU receives are the same float32s: `uniform4fv` rounded the old JavaScript array the same way.

## Step B3: one loader for prepared 3D tiles

New `src/features/view3d/prepared-tiles.js`: `fetchPreparedTile(packed, label)` fetches a hosted tile under `tiles/` (or decodes the base64 one embedded in the numbered release) and unzips it with `gunzipTile()` when it is gzipped. `road-store.js` and `trees.js` had identical copies; each keeps a one-line `fetchTile()` that names its kind for the HTTP error ("Road tile HTTP 404", "Tree tile HTTP 404"), so `roadStore.setLoader()` still falls back to it.

## Step B4: one way to bind a 3D switch

The nine saved switches of the 3D menu (building textures, vehicle models, buildings, landmarks, trees, roads, house designs, day and night cycle, shadows) each repeated the same two lines in two places: read the stored `'1'`/`'0'` at start-up, then save it on change. `bindSwitch(box, key, defaultOn, onChange)` in `view3d/view.js` does both where the switch is first read, so each storage key appears once. The keys, defaults and side effects are unchanged; `onchange` stays a property, because `setBuildLevel()` (the Off / Simple / Detailed choice) switches three of them by dispatching `change`, and only clicks and keys call it.

## Step B5: 3D marker helpers

`view3d/view.js` creates screen-facing HTML markers in five places and keeps three sets of them in step with lists (route tags, stops, saved places). Three helpers next to `mkEl()` replace the copies: `screenMarker(element, lngLat, smooth)` (the tracked vehicle and your location pass `smooth` for sub-pixel gliding, as before), `markerHtml(marker, html)` (writes the HTML only when it changed) and `dropUnseen(markers, seen)`.

## Step D1: the tree season, once a minute

`season()` in `view3d/trees.js` built a new `Intl.DateTimeFormat` on every call, and a tree frame calls it about 40 times (the cache key, then each group's mesh, bare check and colours). The formatter is now made once and the answer is kept for the minute it was worked out for; Sofia's date cannot change within a minute, so the answer is the same.

Measured in Node on this PC (the frame's season calls, 16 groups): 2,678 µs a frame before, 17.5 µs after, no formatter made per frame. The old and new functions gave the same season at every quarter hour from 31 December 2025 to 2 January 2027 (35,232 times). `tests/trees.test.cjs` passes unchanged.

## Step D3: search chips rebuilt only when they change

`render()` runs on every feed update that moves the fleet (about once a second), and `renderChips()` emptied `#chips` and rebuilt up to 14 buttons each time, which also took a keyboard user's focus off a chip. It is split into `chipGroups()` (which lines match, with counts), `chipButton()` (one button) and `renderChips()`, which rebuilds only when a chip's line, type, colour or count changed. The open state (`syncChipState()`) still updates the kept buttons. When a count does change and the buttons are rebuilt, the chip of the same line gets the focus back.

New `tests/search-chips-browser.py` (live feed, desktop 1280 × 800) searches "9", focuses the first chip and watches for 30 s. Release 110: the chips were rebuilt 37 times and the focus was lost. Release 111: rebuilt once (a line's count changed), focus back on the same line's chip, no page errors. In one of four runs on 111, before the script logged focus moves, the focus was reported lost with no rebuild; it did not happen again. Shots in the workspace under `debug images/2026-11-20-refactor-D3-search-chips/`.

Not done in group D, with the reason:

- D2, 3D hover once a frame: Chromium and Firefox already deliver `mousemove` at most once an animation frame, and camera-driven rechecks are capped at 10 a second (`hoverRecheck`). A frame of throttling would add hover latency for no measured gain.
- D4, reusing journey vehicle matches per feed update: `guessVehicle()` reads the clock and each vehicle's gliding position, both of which change between updates, so a cached match could differ from a fresh one. It only runs while a route is open; measure on a phone before changing it.
- D5, layout reads mixed with writes: the toggled classes (`vp-under`, `lm-under`) change only opacity and pointer events, both loops write only on a change, and `showProgress()` reads no layout, so there is no forced layout to remove.
- D6, the tram rail lookup: moved to E3, where the rail code gets its own file and Node tests first.

## Group C: failure paths (approved behaviour changes)

These steps change what happens when something fails. The rider approved them on 2026-11-20.

### Step C1: the app's own errors are no longer the feed's

Before, one `.catch` in `update()` (`shared/transit/live-feed.js`) covered both the download and the drawing of a positions update. An exception while drawing (a marker, a stop card) therefore marked the feed as failed: the status line turned red, checks backed off to 15 s, and the Reload prompt appeared, although the data was fine. Trip updates did the same and logged "Trip updates unavailable". In `processStatic()` (`shared/transit/static-feed.js`) an exception while drawing the new schedule's stops threw away a good archive and downloaded the 15 MB again, and `stopGrid` was never reset, so a second read indexed every stop twice.

Now:

- A failure to fetch or decode is the feed's (as before). A failure while showing the data goes to the new `reportAppError(where, e)` (`shared/ui/app-errors.js`): logged with where it happened and counted; the feed stays live and nothing backs off. `staleFeed` is reset in a `finally`, and an unexpected error anywhere in a check can no longer leave the one-check-at-a-time guard (`busy`) set.
- Trip updates that arrived count as received even when showing them fails.
- The schedule's stops are drawn after the archive is accepted; a drawing failure keeps the archive. `stopGrid` is cleared before indexing.
- Report a problem shows **App errors** (count and the last one) under Live feed.

Tests: two new cases in `tests/live-feed.test.cjs` and new `tests/static-feed.test.cjs` (a drawing failure keeps the archive; a second read indexes each stop once; a broken archive still falls back). The four new failure cases fail on the code before this step.

### Step C2: a route search no longer waits forever for a failed schedule

`routeSearch()` (`features/journeys/route.js`) retried every 1.5 s while the schedule archive was missing. The archive is read once at start-up and not tried again after a failed download, so the route card kept its spinner until a reload. When the schedule has failed, the card now shows the existing error "Today's timetable isn't available (schedule not loaded)." (Bulgarian already present). While it is still loading the search waits as before.

Tests: new `tests/route-search.test.cjs` (waits while loading; says so when failed; the second case fails on the code before this step).

### Step C3: a 3D wall layer that fails to start stays harmless

MapLibre registers a custom layer before calling its `onAdd()`, so a layer whose `onAdd()` throws stays in the style and `render()` is called every frame. The textured wall layer (`view3d/solid-facades.js`) marked itself ready before compiling its shaders: a shader that failed to compile left it "ready" without its program, uniforms or buffer, and every frame then threw ("Cannot read properties of undefined (reading '0')"). It now marks itself ready at the end of `onAdd()`, and `onRemove()` frees whatever was made (also after a failure).

`view3d/building-materials.js` added the wall and house layers without a guard: a throwing `onAdd()` stopped the rest of the building set-up, and on the next pass the walls existed without their bookkeeping, which threw again. The bookkeeping now comes first and both `addLayer` calls report a failure with `reportAppError()` and carry on.

Tests: a new case in `tests/rendering.test.cjs` (shaders that fail to compile: no draw, no exception per frame, removal works); it fails on the code before this step with the error above.

### Step C4: no instanced drawing no longer breaks the rest of 3D

On a device without instanced drawing (WebGL 1 without `ANGLE_instanced_arrays`) the vehicle model layer's `onAdd()` throws. `addOverlays()` in `view3d/view.js` added it without a guard (trees and roads had one), so the exception skipped everything after it: the stops layer, the vehicle dots, the first draw, the stop markers and terrain. The layer is now added in a `try` that reports the failure with `reportAppError()` and carries on. The layer itself (`view3d/vehicle-models.js`) is ready only at the end of `onAdd()`, so the copy MapLibre keeps after a failed `onAdd()` draws nothing instead of throwing every frame ("Cannot read properties of undefined (reading 'divisor')"), and `onRemove()` frees only what exists.

Tests: a new case in `tests/rendering-async.test.cjs` (no instancing: `onAdd()` throws, `render()` and `onRemove()` do not); it fails on the code before this step with the error above.

### Step C5: closing 3D survives a failure in its own teardown

`finish()` inside `close()` (`view3d/view.js`) ran its teardown as one straight sequence. An exception anywhere in it (a detach, the camera hand-back, `back2d()`) skipped the rest: the 3D map stayed over the flat one, the flat map's drag and zoom handlers stayed off, and the "3D is open" mark (`sofia_3d_open`) stayed set, so a tab the phone later discards without `pagehide` would count as a 3D crash and hide the button for a day. The teardown now runs in a `try` (same order as before, failure reported with `reportAppError()`), and a `finally` always marks 3D closed, gives the flat map its class and handlers back if the `try` did not get that far, clears the open mark, removes the 3D map and refreshes the button.

New `tests/view3d-close-failure-browser.py` (fixture basemap, desktop 1280 × 800) breaks one teardown call once while closing 3D. Release 110: the 3D map stayed on screen, the flat map would not drag and the open mark stayed set. Release 111: 3D closed, the flat map drags, the mark is cleared, after a reload 3D is offered without a red dot and opens. Shots in the workspace under `debug images/2026-11-20-refactor-C5-close-failure/`.

### Step C6: measuring the vehicle card reports a failure

`vehPopupSize()` (`features/vehicles/focus.js`) measures the vehicle card off-screen in a probe element before the camera frames a vehicle and its stop. Its `catch (e) {}` hid any failure. A failure while rendering the card (`patchVeh`) happens before the probe is attached, so it never left the probe behind; only a failure of the measurement itself could, which is unlikely. The failure is now reported with `reportAppError()` (the room still falls back to a full card, as before) and a `finally` takes the card out of the probe and the probe off the page in every case.

Tests: new `tests/vehicle-card-size.test.cjs` (normal measurement; a card that fails to render; a measurement that fails with the probe attached). The two failure cases fail on the code before this step.

### Step C7: data from outside is checked where it comes in

| Input | Before | Now | Owner |
| --- | --- | --- | --- |
| The feed's `route_color` | Any text, put into `style="…"` attributes of markers, cards, chips and the results list for routes of an unknown type. Text with a `"` could break out of the attribute (the feed or a rider-set proxy is the source). | Six hex digits or nothing; without one the type's colour is used, as for the four known types. | `readStaticTables()`, `shared/transit/static-feed.js` |
| The CORS proxy prefix (`sofia_proxy`, Reload dialog → Still not loading?) | Any text, put in front of all three feed addresses, kept for good. | Only `https://…` or `http://localhost` / `http://127.0.0.1`. A bad saved value is ignored; a bad typed one is refused with the field's own message (this part of the dialog is English only). | `proxyOk()`, `shared/transit/proxy.js`; `shared/ui/connection.js` |
| A saved route under way (`sofia_course`) | A record without its time (`at`) never expired: `Date.now() - undefined` is `NaN`. | Restored only with a numeric time no older than `COURSE_KEEP_MS`; otherwise cleared. | `features/journeys/guidance.js` |
| Saved offline areas (`sofia_offline_areas`) | The shape was checked but not the size; the tile limit applied only when adding, so a huge saved box would make `sync()` list millions of tile addresses. | A saved area must be ordered `[west, south, east, north]` and within `AREA_MAX_TILES` (2,000 tiles); the built-in Sofia area is the app's own and always kept. | `features/offline/areas.js` |
| The local server's answer (`/__sofia`) | `versions` assumed to be an array. | Only the strings of an array are used. | `probeServer()`, `features/location/location.js` |

Tests: new `tests/boundaries.test.cjs` (proxy, saved route, offline areas) and a route-colour case in `tests/static-feed.test.cjs`. All four fail on the code before this step. The local server probe has no Node test (it needs `fetch`).

### Step C8: requests that never answer are given up

Only the live feed had a time limit (`fetchFeed`). A map tile, the map style or tile list, the tile-list refresh after a missing tile, the road-matching service or the 15 MB schedule download that never answered kept waiting for good, and everything behind it waited too (walking routes fetch their street tiles one after another; the tile-list refresh is shared by every 404).

New `fetchWithin(url, ms, read, outer)` in `shared/storage/cache.js` reads the answer (`'json'` or `'arrayBuffer'`) and gives up when the whole request has not finished in time, with "no answer in N s"; a failed answer keeps "HTTP <status>" and `.status`; a caller's own cancel (MapLibre's tile signal) stays an `AbortError`. Limits: `JSON_TIMEOUT_MS` 15 s (style, tile list, road matching), `TILE_TIMEOUT_MS` 30 s (vector and image map tiles). `fetchWithProgress()` (the schedule) has no overall limit, since a slow line may take minutes, but stops when no data arrives for `DOWNLOAD_STALL_MS` (30 s). Callers: `cachedJSON()`, `fetchTile()`, `newerBuild()` and the image map's tiles (`shared/map/base-map.js`), `matchChunk()` (`features/vehicles/route-line.js`: an answer without a match is still `null`, no answer is still `'fail'`, retried later). Browsers without `AbortController` fetch as before.

Tests: two new cases in `tests/rendering-async.test.cjs` (a request with no answer; a caller's cancel; a 404 keeps its status; a schedule download that stops sending). Both fail on the code before this step.

### Step C9: CDN libraries pinned to their exact bytes

`src/page.html` loads Leaflet (script and style), MapLibre (script and style), the MapLibre-Leaflet bridge, protobuf.js and JSZip from unpkg and jsDelivr. Each now carries an `integrity="sha384-…"` hash and `crossorigin="anonymous"`, so a changed or tampered file is refused instead of run. The hashes were taken from the versioned files; Leaflet's match the SHA-256 values published on leafletjs.com. Both CDNs answer `Access-Control-Allow-Origin: *`, which a page opened from a file (origin `null`) needs. Google Fonts' stylesheet differs per browser and is left unpinned.

New `tests/cdn-integrity-browser.py` opens the page over http and as a `file://` page: every library loaded, no integrity error; a deliberately broken hash blocks protobuf.js (control). Shots in the workspace under `debug images/2026-11-20-refactor-C9-cdn-integrity/`.

To check on a phone: with `crossorigin` a browser cannot reuse a copy of a library it cached before without CORS. The first start after this update must therefore be online; a phone that opens the saved release offline before that would not load the libraries. After one online start it works offline as before. Updating a library version means new hashes (the check above names the file that fails).

## Group E: structure (one area at a time, no behaviour change)

### Step E2a: the tracking bar and the stop progress widget get their own files

`features/vehicles/direction-arrows.js` held, after its 92 lines of sliding arrows, the "your stop" progress widget and the tracking bar with `select()` and `deselect()`. They moved, unchanged, to the files that own them, included right after it in `src/page.html` so the page runs the same statements in the same order:

| New file | What it holds |
| --- | --- |
| `features/stops/progress.js` | `#stopProg` (markup `stops/progress.html`, styles `stops/progress.css`): `distToStop()`, `stopsBetween()`, `drawStopDots()`, `showProgress()`, its tap handler and the half-second tick that ends tracking after "passed" (`PASSED_STOP_MS`). |
| `features/vehicles/tracking.js` | The bar under the search (`#tracking`, styles `vehicles/tracking.css`): `showTracking()`, `select()`, `deselect()` and `afterCamera()`. |

`setText()` (write an element's text only when it changed), used by five files, moved to `shared/ui/format.js`. `refreshPopup()` only called `refreshVehPopup()`; its five callers (`tracking.js`, `runs.js`, `live-feed.js`) call that directly. `pointAt()` stays in `direction-arrows.js`, where `tests/vehicle-turns.test.cjs` reads it.

### Step E2b: the vehicle dots leave the offline areas file

`features/offline/areas.js` ended with the flat map's vehicle dot canvas (`DotCanvas`: dot shapes per vehicle type and picking the dot closest to the pointer) and the dot and label layers (`canvas`, `dotLayer`, `pillLayer`). They moved unchanged to the new `features/vehicles/dot-canvas.js`, included right after it. The base map's start (`useVectorMap()`) stays at the end of `areas.js`, with a comment: it runs as soon as the offline areas exist, since its first tiles may come from them.

### Step E1a: "your stop" is changed only by its owner

The stop a tracked vehicle counts down to (`focusedStop`, its best-guess time `focusGuessEta`, and the pending pair set before a selection) is declared in `features/stops/your-stop.js` but was assigned in five files. The same five-statement block that retargets an already-selected vehicle was copied in `vehicles/focus.js` and `journeys/guidance.js`. `your-stop.js` now owns four functions and is the only file that assigns these variables (others still read them):

| Function | Used by |
| --- | --- |
| `aimYourStop(st, guess)` | a pick from a stop's list (`focusVehicle`), your way's vehicle (`select`, guidance) |
| `takeAimedStop()` | `select()` (`vehicles/tracking.js`) |
| `setYourStop(st, guess)` | All stops (`vpPickStop`, `vehicles/popup.js`), dropping a guess once the stop is on the bus's own run, `deselect()` |
| `trackAimed(v)` | `focusVehicle()` and guidance: selects the vehicle, or retargets it at once with the stop, route stops and path redrawn |

A missing guess is now `null` rather than `undefined`; nothing tells the two apart.

Tests: new `tests/your-stop.test.cjs` (a pick tracks to the stop; retargeting an already-tracked vehicle; clearing).

### Step E1b: three more variables written only by their owners

| Variable (owner) | Was assigned in | Now |
| --- | --- | --- |
| `expandedStop`: the stop card whose "Show N more lines" is open (`stops/popup.js`) | `vehicles/focus.js`, `journeys/card.js`, `stops/markers.js`, `view3d/view.js` (2), `shared/ui/sheet.js` (2) | `expandStopCard(id)`, `collapseStopCard()` |
| `pathSyncAt`: when the tracked route's line was last fully redrawn (`vehicles/runs.js`) | `vehicles/motion.js`, `view3d/view.js` | `invalidatePathSync()` |
| `routeVeh`: your way's vehicles (`vehicles/markers.js`) | `journeys/card.js` | `setRouteVehicles(next)` |

Reads stay as they were. `feedInterval` and `lastNewDataAt` (declared in `vehicles/motion.js`, written by `shared/transit/live-feed.js`) were left: two Node tests inject them as globals, and an owner's initial value would replace theirs.
