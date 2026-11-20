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
