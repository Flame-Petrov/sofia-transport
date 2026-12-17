# Sofia Live Transport agent roadmap

Read the standing rules and the current handoff before editing. Paths in this guide are relative to the directory containing this file.

## Standing navigation rules

Always end task reports with three bullets: **Completed** for what was accomplished, **Repository** for the branch, commit and push status relative to main (or why the status is unknown or inapplicable), and **Warning** for blockers, risks or unverified work. Use “None” when there is no warning.

1. Start from a rider action and an entry point. Reproduce the symptom on the local launcher or the hosted page and record the viewport, map mode, and live or timetable data involved when relevant.
2. Edit the owning feature under `src/features/`. Keep its interactions, feature-specific markup, and styling together. Put behavior used by multiple features under `src/shared/`. A feature decides when to follow a vehicle. The shared camera moves the map.
3. Trace both directions before changing a cross-feature operation. Search the source for its definition and callers, including open popups, phone sheets, live refresh, and the 3D view where applicable. For example, run `rg -n "arrivalsAt|guessArrival|stopPopupHtml" src` from this directory.
4. Use `src/page.html` to see the exact markup, stylesheet cascade, and script initialization order. An include occupies a whole line, for example `{{include features/places/places.js}}`. Add each HTML, CSS, or JS source file once. JS is assembled inside one private application function to preserve the standalone phone release. Keep new feature state private and expose a small API to consumers. The saved places implementation is a working example.
5. Edit the source, then regenerate the outputs. `python build.py` builds the hosted page and, when the workspace launcher is present, the numbered local page. `python build.py --check` verifies both without writing. In a standalone checkout of this directory the command verifies the hosted page. Historical numbered releases are reference snapshots. To cut a new one, advance `LOCAL_RELEASE` in the builder.
6. Before handing off, verify the interaction through its normal entry point. Record changes to paths, behavior, and checks in the editable section below. Update standing rules only when the user asks for a policy or workflow change.

7. Every change that adds, modifies, or removes an implementation must update its documentation in the same change. Update the relevant guide, or create one under `docs/` if none exists. Describe the resulting behavior, identify the source files that own it, and explain how to verify it. Before handoff, check the guide against the code and link it from the dated handoff entry.

### Adding a feature

Define one observable success case. Extend the existing owner when the action belongs to it. For a new capability, create a folder named for the rider action, give it one entry point, and register its files in the page template. Keep listener and timer registration with its owner. Exercise opening, closing, and reopening the feature and test persistence after reload if it stores data.

### Changing a feature

Find the action handler and its rendering paths. For a vehicle card, follow initial rendering and the in-place live update. Check both desktop popup and phone sheet when they display the same data. For visual work, consult the applicable files in the workspace's `design/specs/` and `design/images/` directories.

### Debugging a feature

Follow one vehicle ID, stop ID, or saved place from input to stored state to displayed result. Fix the first incorrect value. For a wrong stop ETA, compare the result of `arrivalsAt` with the time rendered in the popup before changing the calculation. If the fix is shared, exercise a second consumer. Preserve stored keys and the ability to load existing records.

## Current roadmap and handoff

**2026-12-17 — [Stable shop detail on mobile](docs/3d-shops.md#tests).** GitHub Pages release from `release-shop-stability-114` on top of `a2825aa`.

- In Detailed 3D with Shop fronts on, a half-pixel pan at hospital 1576901142 used to switch both blue clinics repeatedly. `shops.js` now measures continuous camera distance and remembers each front's detail level across small reversals. It can keep drawing an available model while the other downloads. Tree behaviour and triangle budgets are unchanged.
- In the 390 × 844 phone simulation with local vector tiles and the live feed disabled, four alternating camera positions kept the detailed models and ten stationary redraws matched. Compare the workspace screenshots in `debug images/static-city/flicker-before` and `flicker-after`. Check for residual flicker on physical phones, including idle views and Follow.
- All 159 Node tests passed, including four added cases in `tests/shops.test.cjs`. Build, output check, launcher byte comparison and the hosted Chrome shop fixture passed. The desktop rotation test on Vitosha Boulevard recorded 16.7 ms median frame intervals with shops on and off.

**2026-12-17 — [Integrated street-level shops](docs/3d-shops.md).** GitHub Pages release from `release-static-city-114` on top of 3659481. Open Detailed 3D at Lyulin (23.260928, 42.715286) with Shop fronts on. The bank, middle shop and pharmacy now share a lintel. See `debug images/static-city/shop-comparison.html` in the workspace.

- Always generate both sets of tiles together with `tools/prepare_city.py` and the same OSM extract. `shop_data.py` reserves entrances first. The [city compiler](docs/3d-building-textures.md) cuts 20,692 commercial openings into walls. 71 standalone objects remain independent. Storefronts share their host's elevation and use neutral glazed backs when hidden. The hosted manifests include cache versions. The numbered page is now 38.5 MB.
- The build, output check, launcher byte comparison, 155 Node tests and seven offline compiler tests passed. Chrome tests covered Lyulin, Vitosha Boulevard, Graf Ignatiev and a phone-width night view of the numbered release. The shop fixture also passed the visibility, saved preference and kiosk checks, with a 16.7 ms median frame interval during rotation on Vitosha Boulevard. The new `--retail` camera set in `tests/building-lod-browser.py` includes the shop switch and a view along the wall. [Earlier timing measurements](docs/rendering-performance.md) predate the extra geometry. Recheck on phone hardware and real terrain.

**2026-12-17 — [Prebuilt Sofia architecture](docs/3d-building-textures.md).** Included with the integrated shops in release 114. This supersedes the separate wall, house and balcony renderers described below.

- Open 3D and select Detailed. New profiles start there when supported. Simple and Off remain available. `tools/prepare_city.py` built 133,583 building and part meshes with 120 design variants across 249 tiles. `city-tiles-store.js`, `city-materials.js` and `city-renderer.js` own loaded geometry, fixed material layers and drawing. `fixed-models.js` preserves landmarks and metro roofs. [The HUD](docs/3d-debug-hud.md) shows uploads, visible cells and fittings. `--gallery` in `tests/building-lod-browser.py` checks representative designs.
- Both builds and the launcher byte comparison passed, along with 154 Node tests, four offline compiler checks and Chrome tests covering the [six camera routes](docs/rendering-performance.md#camera-replay), phone-width night rendering, mode changes, repeated 3D open/close and subpixel pans. Open `debug images/static-city/compare.html` in the workspace to compare six matched camera views and six close-ups.
- The standalone page is 34.8 MB. Hosted tiles load on demand. Check memory on physical phones, including terrain and long Follow sessions. Age and use can be inferred. Monitor tree and shadow load at the wide Iztok camera. The [show switches](docs/3d-show-switches.md) retain older saved settings.

**2026-12-17 — [Instanced balconies](docs/rendering-performance.md#instanced-balconies-2026-12-17).** GitHub Pages release based on 591ea80. The existing distance bands remain in place. The separate local façade band changes are outside this release.

- Open 3D with Detailed buildings and zoom into a panel block. The [debug HUD](docs/3d-debug-hud.md) compares baked faces, full instances and adaptive instances. The new `balconies.js` shares a model, wall visibility ranges and the shadow stencil. `solid-facades.js` supplies 48-byte instance rows. `building-view.js` exposes slot keys.
- Verify with the Node rendering tests and `tests/building-lod-browser.py OUTPUT --balconies compare`. Next check transitions on physical phones.

**2026-12-14 — [Flat Follow in one frame](docs/single-map.md#flat-follow-in-one-frame-2026-12-14).** Rebuilt 114. Fixes whole-map jitter and periodic frame drops in 2D vehicle Follow.

- `viewport.js`: vehicle Follow pans live. `drawNow()` runs `jumpTo` plus a synchronous `redraw()` in the `motionFrame` callback, so the canvas, its CSS offset and the overlays change in one frame. `sync(true)` uses the same path. `map.handsOn()` pauses the cameras while the map is touched or wheel-zoomed, because `jumpTo` stops MapLibre's gestures.
- `follow-camera.js`: no synthetic `moveend` during Follow. `followrefresh` every 300 px or 5 s (`renderInView()` in `render.js`, `map.rebase()`), with the cull pad widened by `trackedViewPad()`. `camSettle()` fires the full `moveend` 600 ms after the last step. `followJog()` folds path replans and target or inset changes into an offset with τ 200 ms. `follow.js` reads the layout every 250 ms.
- `motion.js`: `motionClock()`, a monotonic wall clock driven by the frame time. `render-budget.js`: no `setPixelRatio` in 2D while `cameraBusy()`, and a redraw in the same task when applied.
- Both builds and 154 Node tests passed (new `tests/follow-camera.test.cjs`). `tests/follow-smooth-browser.py` passed: 0 stale frames, 0 CSS offset frames, 0 mid-Follow `moveend`, 7.4 px and 17.9 px largest steps after a replan and a panel fold (last commit: 91.8 px and 218.5 px), drag ends Follow, switching, wheel zoom and a 3D round trip keep Follow. `tests/location-browser.py` passed. Flat Follow main-thread time rose from about 250 to 520 ms per 3.2 s window (`frame-profile-browser.py --baseline --rev=HEAD`). Screenshots are in the workspace's `debug images/2026-12-14-follow-smooth/`.
- `tests/rendering-browser.py` fails its 3D house-upload assertion with or without this change. It fails on 030345a as well (sub-pixel camera steps re-upload house geometry). `tests/stop-card-fit-browser.py` found no cards without the live feed, also on release 113.
- Next: Follow on a physical phone and a low-end PC with the full map style, for the per-frame redraw cost.

<!-- AGENT-HANDOFF:START -->

**2026-12-17 — [Vehicle icons on pan and zoom](docs/single-map.md#vehicle-icons-on-pan-and-zoom-2026-12-17).** Rebuilt 114, pushed to main. In 2D, vehicle icons and numbers no longer jump to another place for one frame when a drag ends, on wheel zoom or on Follow's rebase.

- `viewport.js`: `layout(true)` fires `originreset` in the same task. `dot-canvas.js`: `flatFleet` remembers the origin and zoom of its last draw. It moves the canvas by the origin difference, or draws at once after a zoom change.
- New `tests/fleet-pan-browser.py` measures the canvas's real on-screen offset per displayed frame. Before: 409–461 px stale frames after drags, 24 old-zoom frames during a wheel zoom, and 279 px on a Follow rebase. After: 0. Both builds and 154 Node tests passed. Screenshots: `debug images/2026-12-17-fleet-pan-flicker/`.
- `tests/follow-smooth-browser.py` passed in 2 of the 4 runs that finished. In the first two runs the panel-fold step was 34.5 px against a 30 px limit. Later runs and four probes gave 17.6–19.7 px, and without the fix it was 18 px. Next: repeat it, then drag and zoom on a physical phone.

**2026-12-15 — [Shop fronts in 3D](docs/3d-shops.md).** Rebuilt 114, pushed to main. 20,659 shop, café, office and service fronts on the ground-floor walls, from the 35 Astra models (77 GLBs in `models/shops/`, four coplanar defects fixed in the workspace's `reference/poi-catalog/build_shop_models.py` first).

- New `tools/shop_data.py` → `shop-tiles.js` (168 tiles, 225 KB), `shops.js` (instanced layer, near/far versions, terraces, 180k/90k triangle budget, frustum fence), switch **Shop fronts** (`sofia_3d_shops`, shown only with buildings on). The layer goes before the first label layer, so POI icons and names stay on top. `build.py` embeds models and tiles in the numbered release (+1 MB) and writes `tiles/shops/14/` for the hosted page. HUD pass `shops` (index 8; `MAPLIBRE` is now 9).
- Both builds and 154 Node tests passed (`tests/shops.test.cjs` new). `tests/shops-browser.py` on the hosted page: day views of Vitosha Blvd, Graf Ignatiev, Pirotska, a kiosk and the centre render fronts on the right walls, no z-fighting, no page errors; the switch saves, survives a reload and follows buildings off. Screenshots: `debug images/2026-12-15-shop-fronts/`.
- Not finished: the second run's on/off frame A/B and night shots were stopped by low system memory. The first run's single pair showed no median change (50 ms both, headless) but a worse p95 (117 vs 83 ms) and worst frame (233 vs 117 ms). The numbered release, `--phone` and a physical phone are untested.
- Next: rerun `tests/shops-browser.py` (night, A/B frames), then `--standalone --phone`, then a real phone.

**2026-12-14 — [3D performance Phases 2–4](docs/rendering-performance.md#less-overdraw-and-per-frame-work-2026-12-14).** Rebuilt 114.

- Phase 2: feature-state `walled`/`modelled` marks trim the extrusion under walls (a 0.6 m roof band stays) and houses. New `rail-snap.js`. The vehicle, overlay, tree (48-tile cap), landmark and house frame paths no longer allocate per frame (app allocations about 35 → 14 KB a frame). The marks save 6.8 % GPU time at Nevsky.
- Phase 3: MSAA via `mapAntialias()` in `base-map.js`, off for software WebGL, low-memory devices and pixel ratio 2 (+2.3 ms GPU on the Intel UHD). `shadows.end()` now hands the stencil back to MapLibre. Release 114's shadow pass wiped the tile clipping of a line drawn after the trees (`tests/stencil-shadows-browser.py`). New render-budget policy. Façade sheets are 256 × 128 with soft edges, painted in idle time, with 16× anisotropy on desktop.
- Phase 4: distance bands in `building-view.js`: near detail and houses, middle walls, far extrusion, 2.4 km query radius, 75 m hysteresis, a 300k triangle budget and a governor. The HUD shows them. `tests/building-lod-browser.py` pans Center, Lozenets, Lyulin and Mladost with the worst frame at 67 ms (release 114: 283–499 ms).
- Both builds and 145 Node tests passed. Browser checks passed one at a time: vehicle-frame (WebGL 2 and 1), debug-hud, stencil-shadows, facade-shots and building-lod. Not run since Phase 2: trees, tree-switch, frustum-culling, 3d-hover, stops-over-models, house-walls, landmarks and rendering.
- Next: run those checks, and test MSAA, the budget and the bands on a physical phone and a low-end PC. The road governor's 14 ms recovery mark is unreachable at 60 Hz.

**2026-12-14 — [3D debug HUD and 3D lifecycle](docs/3d-debug-hud.md).** Rebuilt 114. `?debug3d=1` or Shift+D in 3D shows `src/features/view3d/debug-hud.js`: frame times, DPR and WebGL context, CPU timings, draws and triangles per custom layer, cache sizes and isolation switches. No rendering, shader, DPR rule or MSAA change. Fixed the `freed` ReferenceError in `view3d.diagRows`. Fixed the 3D close path: `releaseTilt()` now removes custom layers so their `onRemove` runs, and `buildingMaterials.release()` clears `landmarkLayers`. The old build gained 19 map listeners per round trip. Both builds and 138 Node tests passed, and `tests/debug-hud-browser.py` passed on the fixture map. `tests/roads-browser.py` times out intermittently on its first settle, on the previous build as well. Next, record HUD baselines on a physical low-end PC and a phone before Phase 2.

**2026-12-13 - [Single map and Follow](docs/single-map.md).** Release 114 uses one MapLibre instance, buffered flat Follow, batched markers, incremental feed updates and adaptive resolution. Without WebGL, the same viewport uses street images and Canvas 2D. See `src/shared/map/viewport.js`, `src/features/vehicles/dot-canvas.js` and `tests/frame-profile-browser.py`. The builds and 138 Node tests passed. Live bus 120 kept its path across a tilted round trip. Line 84 retained Follow after forced graphics loss. Check sustained 3D load on an older physical PC next.

**2026-12-13 — [LinkedIn trailer v3](../video-recordings/README.md).** The 36-second highlights reel, cover and renderer live in the workspace's `video-recordings/` folder outside this repository. The trailer uses existing release 112 and 113 captures. Check the recorded line numbers and arrival time before reusing its captions with a fresh recording.

**2026-12-13 - [Follow and performance review](docs/follow-performance.md).** Rebuilt 114. Trip shapes moved to `src/shared/transit/shapes.js`, projection and sampling to `src/shared/map/geo.js`. Vehicles and rides share the published path. Both builds, launcher and 134 tests passed. Live bus 11 retained its route on resize and through a 3D round trip. Next measure cold start and frame times on a low-end PC with a fixed fleet replay.

**2026-12-13 — [Workspace organization and release lookup](docs/README.md).** The primary checkout now builds release 114. Its source came from the local frustum-culling worktree, including zoom, card positioning and 3D changes. The separate location browser test is in `tests/location-browser.py`. Work here in `site/`. The two sibling worktrees hold earlier work. Release 114 is packaged for main. Check the linked worktrees separately before switching branches.

Both builds verified, 129 Node tests passed and the launcher served 114 and archived versions by number. Live browser interactions and hardware performance were not retested. For the earlier refactor and remaining device checks see [previous handoffs](docs/handoff-history.md).

Update this section after changes. Keep the current state and open work here and move superseded notes into history. When touching state shared across vehicles, stops and journeys, check its owner and verify live refresh.

| Work area | Start here in src/ | Follow into |
|---|---|---|
| App startup and refresh | `page.html`, `config.js`, `main.js` | `shared/transit/live-feed.js` (check pace: [live feed checks](docs/live-feed-polling.md)), `shared/ui/loading.js` |
| Vehicle markers, cards, selection, movement | `features/vehicles/` | Distances and bearings: `shared/map/geo.js`. `popup.js` for rendering and refresh, `tracking.js` for `select()`/`deselect()` and the tracking bar, `focus.js` for framing a selection, `follow.js` for follow mode, `shared/map/follow-camera.js` for movement |
| Stops and ETAs | `features/stops/popup.js`, `features/stops/your-stop.js`, `features/stops/progress.js` (progress to your stop) | `shared/transit/arrivals.js`, `shared/transit/timetable.js`, `shared/ui/sheet.js` |
| Places, pin menus, and saved destination | `features/places/places.js` | The `savedPlaces` API, `shared/ui/name-dialog.js`, `shared/storage/preferences.js` |
| Device location and compass | `features/location/location.js` | `shared/map/follow-camera.js` |
| Journey planning and active guidance | `features/journeys/planner.js`, `features/journeys/guidance.js` | `walking.js` for street paths, `route-map.js` and `card.js` for presentation |
| Downloaded map areas and tiles | `features/offline/areas.js` | `shared/map/` for base map and viewport preloading, `shared/storage/cache.js` for IndexedDB |
| Tilted map, terrain, and 3D markers | `features/view3d/view.js` | Same feature's CSS and menu, plus the owning 2D feature for underlying data. Building batches read visible footprints from `building-view.js`. Façade styles and per-building colours live in `facade-styles.js`. Modelled roads and tracks: `road-store.js` (tiles, memory) and `road-layer.js` (drawing). Trees: `trees.js`. Tram tracks, snapping and articulation: `rail-snap.js`. Monuments: `monument-models.js` with `landmarks.js`. Zoomed-out lift-off and its card: `landmark-lift.js`, texts in `landmark-info.js`. What is left out of view: `frustum.js` ([frustum culling](docs/frustum-culling.md)) |
| Search, filters, and panel behavior | `features/search/`, `features/panel/` | `shared/ui/theme.css` for common styling; `render.js` also owns the results list, status line, dot shapes and clusters |
| Language and texts | `shared/ui/i18n.js`, `features/language/` | each feature's `strings-bg.js`; [language guide](docs/language.md) |
| Diagnostics and performance | `features/diagnostics/report.js`, `features/diagnostics/performance.js`, `features/view3d/debug-hud.js` (3D) | The feature producing the reported value |

<!-- AGENT-HANDOFF:END -->
