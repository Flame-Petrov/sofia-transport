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
