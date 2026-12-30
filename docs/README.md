# Repository map

Start with the [rider action table](../AGENTS.md#current-roadmap-and-handoff) to find the code for a change. All paths below start in the Git repository.

| Task | Where to work |
| --- | --- |
| Add a feature | [src/features/](../src/features/) holds UI, behavior, styles and translations by action. Register each file once in [src/page.html](../src/page.html). |
| Profile or change map rendering | [Single map and Follow](single-map.md) covers the shared viewport, graphics fallback, performance results and replay. |
| Investigate a missing vehicle path or slow Follow | [Follow and performance](follow-performance.md) covers data flow, measurements and priorities. |
| Change common behavior | [src/shared/](../src/shared/) contains map, storage, transit and UI helpers. Check callers across features. |
| Trace startup | [src/config.js](../src/config.js) and [src/main.js](../src/main.js) run in the order set by the template. |
| Change geometry or map data | [tools/](../tools/) contains generators and input data. [models/](../models/) holds meshes and previews. Check the relevant rendering guide before regenerating assets. |
| Verify a change | [tests/](../tests/) contains Node suites, browser scripts and their shared helpers. See [feature tests](feature-tests.md). |
| Build for hosting | [build.py](../build.py) writes `index.html` and `tiles/`. Keep both in Git. Edit the sources and generators to change them. |

## Build and compare releases

From the repository run `python build.py`, then `python build.py --check` and `node --test tests/*.test.cjs`. A standalone checkout builds the hosted files. The full workspace also has a parent `serve.py`, so the builder writes the numbered single-file page selected by `LOCAL_RELEASE` alongside it.

From the workspace run `python serve.py --no-open`. Open [the current page](http://localhost:8080/) and check [the version list](http://localhost:8080/__sofia). The launcher lists only root releases and defaults to the highest number. A numbered URL such as [release 110](http://localhost:8080/110_public-transport.html) also checks `archive/releases/` when the root file is absent.

[Browser helpers](../tests/browser_support.py) use the same root-first lookup for explicit releases. Set `SOFIA_RELEASE=110` for scripts using `newest_release()`. The metro, live feed, rendering, texture and search comparisons use `workspace_page()` for historical files, as do the local showcase scripts. To verify a comparison, check that the numbered URL matches the archived file and that the default still opens the current build.

When cutting a release, advance `LOCAL_RELEASE`, build and verify it before moving the previous numbered file into `archive/releases/`. Keep the current release beside the launcher for phone use.

## Guides

### Getting started

- [Feature tests](feature-tests.md)
- [Startup transit data and frame timing](startup-transit-data.md)
- [Live feed checks](live-feed-polling.md)
- [Security and failure handling](security.md)
- [Language: Bulgarian and English](language.md)
- [UX review changes (release 109)](ux-review-109.md)
- [Desktop dot pointer](desktop-pointer.md)

### Stops, vehicles and map actions

- [Marker clicks and camera arrival](marker-camera.md)
- [Metro trains stop at stations](metro-station-stops.md)
- [A stop's card stays inside the map](stop-card-fit.md)
- [Saved place markers](saved-place-markers.md)
- [Recenter map on Sofia](recenter-map.md)
- [Surface vehicle models](vehicle-models.md)

### 3D interactions

- [3D map controls](3d-controls.md)
- [What the 3D view draws: vehicles, buildings, landmarks, trees, shop fronts](3d-show-switches.md)
- [When the 3D button is shown](3d-button-availability.md)
- [3D map popups](3d-popups.md)
- [Hover in 3D: vehicles and stops grow under the mouse](3d-hover.md)
- [Landmarks lift off when zoomed out (3D view)](3d-landmark-lift.md)

### City rendering and performance

- [Sofia’s prebuilt 3D city and materials](3d-building-textures.md)
- [Landmark, monument and mall models (3D view)](3d-landmarks.md)
- [3D roads and tracks in the tilted view](3d-roads.md)
- [Trees (3D view)](3d-trees.md)
- [Shop fronts (3D view)](3d-shops.md)
- [Day and night cycle (3D view)](3d-daylight.md)
- [Live weather soft shaders (3D view)](3d-weather.md)
- [Frustum culling in the 3D view](frustum-culling.md)
- [Rendering performance and failure tests](rendering-performance.md)
- [3D debug HUD and 3D lifecycle](3d-debug-hud.md)

### History

- [Refactor, November 2026 (release 111)](refactor-2026-11.md)
- [Earlier handoffs through December 9, 2026](handoff-history.md)
