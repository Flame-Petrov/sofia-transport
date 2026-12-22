# Feature tests

From the app repository (`site/`), run the suite with Node.js 22.19 or later. It uses the built-in test runner and needs no package installation or network access.

```sh
node --test tests/*.test.cjs
```

To save a run, use a new dated filename.

```sh
node --test --test-reporter=tap --test-reporter-destination=tests/YYYY-MM-DD.tap tests/*.test.cjs
```

| Suite | Rider behavior covered |
| --- | --- |
| `tests/transit.test.cjs` | Builds a timetable from interleaved service rows, applies calendar exceptions, and checks overnight and daylight-saving ETAs. Plans a bus-to-metro journey, handles missed and prohibited transfers, rebuilds an old cache, merges live arrivals with the metro station board, and checks that a metro train stands 15 to 20 s at each station while keeping its timetable times (see [metro station stops](metro-station-stops.md)). |
| `tests/rider-actions.test.cjs` | Searches by line, fleet number and plate, toggles a transport type, restores saved places and destinations after reload, accepts and releases a GPS watch, and completes walking guidance. |
| `tests/map.test.cjs` | Moves a vehicle through a bend and into its terminus, switches the 3D follow camera, decodes the shipped vehicle meshes, retries an offline download, and checks the phone performance overlay. |
| `tests/live-feed.test.cjs` | Checks positions every second while trip updates follow every 15 s without overlapping, learns the glide length from each vehicle's own reports, and slows checks for Data Saver, a failing feed and a hidden page. See [live feed checks](live-feed-polling.md). |
| `tests/hardening.test.cjs` | Drops feed IDs that match built-in object names, refuses an empty feed answer, starts without protobuf.js, checks the schedule worker's library, shares tile downloads, releases a late screen lock, keeps location off and checks the page's security policy. See [security](security.md). |
| `tests/scope.test.cjs` | Guards the page's single shared scope: no top-level name is declared in two source files, and every worker job ships the app helpers it uses. See [the November 2026 refactor](refactor-2026-11.md). |
| `tests/geo.test.cjs` | Pins the exact outputs of the shared distance, bearing and angle helpers. |
| `tests/format.test.cjs` | Pins the device-time clock, the "now" / "{n} min" text and distance formatting. |
| `tests/daylight.test.cjs` | Sun and moon positions, light levels and shadow lengths. The preview tests run on a fixed moonless day so a full moon cannot fail them. |

`tests/app.cjs` loads whole production scripts into a fresh Node VM for each fixture. The tests supply the clock, decoded feed messages, storage and device interfaces. Map geometry, timetable compilation, routing, arrivals and persistence decisions run from the application source. The mesh test reads the three GLBs in `models/`.

The [rendering and asynchronous regression guide](rendering-performance.md) covers the additional stress tests and optional Chrome replay.

## November 9, 2026 run

The initial eight transit tests produced three failures. On a UTC device the tracked night bus lost its remaining stop, and an explicit spring transition date placed its service-day base three hours late. Both failures came from the tracked-stop calculation using the device's time zone. The third failure produced a two-ride journey through a transfer explicitly prohibited by the feed.

`src/features/stops/stops.js` now uses the feed's Sofia service date or the indexed service-day offset. `src/shared/transit/timetable.js` generates nearby walking links only when the transfers file is absent. The timetable cache version was advanced so existing riders receive the corrected transfer rules. The suite checks both the rebuild and the following cache read.

The [saved TAP log](../tests/2026-11-09.tap) records each test and its result. Both build artifacts passed the build check. The local launcher served release 102 byte-for-byte at both `/` and `/102_public-transport.html`. Live feed availability, physical GPS sensors and visual WebGL output require separate device checks.

## Chrome checks

The `tests/*-browser.py` scripts drive the installed Chrome through Playwright. Run them with the Python 3.12 venv in the workspace (`../old/osm-work/venv/Scripts/python tests/NAME-browser.py OUTPUT_DIR`, see each script's docstring); set `PYTHONIOENCODING=utf-8` on Windows so Bulgarian names print. Their shared set-up lives in `tests/browser_support.py`: `serve()` (the local web server), `newest_release()` (set `SOFIA_RELEASE=110` to run against release 110), `launch()` (headless Chrome with software WebGL) and `route_fixture_tiles()` (the fixture basemap from the bundled building tiles, the live feed answered with 503).
