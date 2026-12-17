# 3D debug HUD and 3D lifecycle

The 3D debug HUD reports frame times, resolution, the WebGL context, CPU time for vehicle and building work, draw calls per custom layer and cache sizes. Its switches isolate layers and compare balcony rendering modes.

## Open it

- Add `?debug3d=1` to the page URL. The HUD appears whenever the 3D view opens, for example at `http://localhost:8080/?debug3d=1`.
- Or press **Shift+D** while the 3D view is open. Press it again to close the HUD. Closing resets every switch to its default.
- Closing the 3D view hides the HUD. With the HUD still wanted, the switches keep their state for the next open. **Lock DPR at max** is released while the flat map is on screen because it is the only switch that affects the flat map.

## Readouts

The text is written into one `<pre>` element every 250 ms. Measuring never allocates per frame. Counters live in typed arrays and are swapped at each map frame.

| Line | Meaning |
| --- | --- |
| FPS, avg, p95, max | Frame interval from `requestAnimationFrame` over a rolling 120-frame `Float32Array`. This is the display cadence, including main-thread stalls. |
| map frames/s | MapLibre `render` events per second. An idle map shows a high FPS with few map frames. |
| DPR | `window.devicePixelRatio`, `map.getPixelRatio()`, the `renderBudget` level and its cap (2×, 1× or 0.75×), and whether the lock is on. |
| canvas | Drawing buffer size in device pixels and in CSS pixels. |
| WebGL | Version, `getContextAttributes().antialias`, `WEBGL_multi_draw`, and the façade anisotropy in use against the device maximum. |
| CPU | Average ms per call, calls per second and ms per second over the last window for `advanceVehicles`, `buildVeh` with its GeoJSON `setData`, the line-number canvas, the building feature query (`building-view.js`) and the wall and house rebuilds. |
| GPU (last frame) | Draw calls, triangles and instances for facades, houses, landmarks, metro roofs, roads, trees, shop fronts, vehicles, shadows and everything else MapLibre draws. A `WEBGL_multi_draw` call counts as one draw with the triangles of all its ranges. Shadow draws count under shadows rather than under the layer that casts them. |
| Caches | Building slots held by the wall and house buffers, `landmarkLayers` for this map, custom layers in the style, tree tiles and road tiles. Across 2D↔3D round trips with the same settings, landmark layers stay at 1 and the custom layer count stays constant (8 with Detailed buildings). |
| Marks and bands | `extrusion left out`: buildings marked `walled` and `modelled`, whose extrusion keeps only a roof band or nothing. `LOD`: buildings per distance band (near, middle, far, past the radius), the near and middle radii, the governor step, the triangles built per band and the estimate against the 300,000 budget ([levels of detail](rendering-performance.md#building-levels-of-detail-2026-12-14)). |

The **Balconies** line splits the selected instances into full, slab and railing, railing alone and wall texture alone. Its triangle count covers the colour pass. The GPU table includes the extra draws under facades and shadows. The LOD band totals continue to count balconies at full detail to keep building selection stable.

**Balcony rows** shows cached placements, their raw bytes (48 each), cumulative instance bytes uploaded since layer creation and CPU time for the last visibility and detail update while measuring. This excludes the shared model, staging memory and driver overhead. See [the comparison procedure](rendering-performance.md#instanced-balconies-2026-12-17).

## Isolation switches

| Switch | How it works |
| --- | --- |
| Base building extrusions | `buildingMaterials.setExtrusionsShown(false)` sets `fill-extrusion-opacity` 0 on the style's extrusion and its `-material` copy. MapLibre skips the draw, but the walls, houses and their feature queries keep working. Roofs disappear with it. |
| Textured walls, House models, Landmarks & metro roofs, Trees, Shop fronts, 3D vehicle models | The tagged layer's `render` returns at once. Hiding houses leaves the gaps in the walls where house models stand. |
| Custom roads | `roads.setShown(false)`. The layer sleeps and shows the flat street lines again. |
| 15 Hz vehicle setData | `buildVeh` still builds the features but skips `setData` on `v3-veh` and `v3-veh-far`. Vehicles drawn as 3D models never use `v3-veh`. Turn the menu's vehicle models off to measure the label path. |
| Line-number overlay | The canvas is cleared once and not drawn. |
| Block detail (near) | Band-0 blocks are built again without plinth, cornice, parapet and balconies. |
| Instanced balconies | Clear to rebuild the original five faces in the wall buffer. The layer also uses this fallback if the balcony program fails to compile. |
| Adaptive balconies | Clear with instancing enabled to draw every selected balcony at full detail. Both switches default to on. |
| Lock DPR at max | `renderBudget.lock(true)` keeps the level-0 pixel ratio. `renderBudget.slow` still reports the real level, so the 10 Hz vehicle rate under pressure is unchanged. |
| Façade anisotropy | `Default`, `1x`, `4x` or `Max` sets `debug3d.anisotropy` (`Default` sets 0, which leaves the layer's own value). Each façade layer applies it with `texParameterf` on its `TEXTURE_2D_ARRAY` the next time it draws. The layer's default is `Math.min(16, max)` on a desktop and 4 on a phone (since Phase 3). |

## Source files

- [src/features/view3d/debug-hud.js](../src/features/view3d/debug-hud.js) owns the HUD, the counters, the switches and Shift+D. [debug-hud.css](../src/features/view3d/debug-hud.css) styles it.
- `debug3d.tag(layer, pass)` wraps a custom layer's `render`, `onAdd` and `onRemove`. The tags are applied where layers are created, in [building-materials.js](../src/features/view3d/building-materials.js) and [view.js](../src/features/view3d/view.js).
- While the HUD is on, it wraps `drawArrays`, `drawElements`, the instanced draws and `multiDrawArraysWEBGL` on the map's context and restores them when it closes. With the HUD off, a hook costs one flag read.
- CPU hooks call `debug3d.clock()` and `debug3d.cpu()` in [view.js](../src/features/view3d/view.js), [building-view.js](../src/features/view3d/building-view.js), [solid-facades.js](../src/features/view3d/solid-facades.js) and [bulgarian-houses.js](../src/features/view3d/bulgarian-houses.js). [shadows.js](../src/features/view3d/shadows.js) switches the pass in `begin()` and `end()`.
- The DPR lock is in [render-budget.js](../src/shared/map/render-budget.js).

## 3D lifecycle fixes

- Since release 114 the flat and 3D views share one MapLibre map. MapLibre 4.7's `setStyle()` drops custom layers without calling their `onRemove`. Every close therefore left each layer's map listeners, GL buffers, programs and the façade texture array behind. The old build gained 19 map listeners per round trip (44 to 120 after five round trips). `releaseTilt()` now calls `removeCustomLayers()` before restoring the flat style, so each `onRemove` runs. `buildingMaterials.release()` then drops the map's `landmarkLayers`, façade and visibility entries.
- The obsolete "2D map while open" diagnostics row read an undeclared `freed`. With Diagnostics open it threw on every 3D open and inside the live feed handler. The row is removed.

## Verify

```
../old/osm-work/venv/Scripts/python tests/debug-hud-browser.py OUTPUT_DIR
```

The check uses the fixture basemap. It makes five 2D↔3D round trips and asserts that listeners, custom layers and landmark layers stay constant and that the diagnostics rows load. It then checks that each switch zeroes its pass or call count, that anisotropy follows the selector, and that Shift+D and closing 3D hide the HUD. `--baseline --page OLD.html` runs only the lifecycle part against an older build.

The HUD reported the following at Alexander Nevsky Cathedral with Detailed buildings, daylight at 10:30 and 40 fixture buses. The run used headless Chrome at 1280×800 with DPR 1 on WebGL 2 with multi-draw, no antialiasing and a maximum anisotropy of 16. Treat these as a smoke-test reference, not as hardware results.

| Pass | Draws | Triangles |
| --- | --- | --- |
| facades | 1 | 14k |
| houses | 1 | 54k |
| landmarks | 1 | 33k |
| roads | 4–6 | 16k–29k |
| trees | 7 | 79k (2,663 instances) |
| vehicles | 1 | 70k (40 instances) |
| shadows | 11 | 249k |
| maplibre | 483 | 199k |

Per second, the line-number canvas cost 15–37 ms, `advanceVehicles` 6–12 ms and `buildVeh` with `setData` 2–4 ms.
