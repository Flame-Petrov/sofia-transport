# Live weather soft shaders (3D view)

The **Live weather** switch in the 3D menu (`#v3Weather`) shapes the tilted map's atmosphere around current conditions in Sofia. It is off by default and saved as `sofia_3d_weather` (`1` = on). When switched off, or when offline without a cached reading, the 3D view renders its clear preset with zero added draw calls or repaints.

## What it changes

| Part | Behavior | Owner |
| --- | --- | --- |
| Sofia weather feed | Polls Open-Meteo (`gfs_seamless`) for central Sofia (`42.6977° N, 23.3219° E`) every 12 minutes while enabled and visible (`fetchWithin`, 15 s timeout). Sanitizes and clamps every numeric field (`weather_code`, `cloud_cover`, `precipitation`, `rain`, `snowfall`, `visibility`, `wind_speed_10m`, `wind_direction_10m`, `temperature_2m`, `relative_humidity_2m`), guards against false WMO 45/48 fog when visibility is ≥ 3.5 km, caches the last valid reading in `localStorage` (`sofia_weather_cache_v2`, 10 min fresh window, 30 min TTL) and backs off exponentially from 2 to 12 minutes on failure. | [src/shared/map/weather.js](../src/shared/map/weather.js) |
| Normalized vector | Maps WMO codes and physical readings into continuous `0..1` parameters (`cloud`, `haze`, `wet`, `snow`, `rain`, `flurry`, `headlights`) plus Mercator wind velocity `[wx, wy]`. Transitions ease over 2.5 s (instant when `prefers-reduced-motion: reduce` is active or when previewing). | `weather.js` |
| Atmosphere, sky and shadows | Works standalone on the fixed afternoon look or composed with **Day and night cycle**. Attenuates direct sun/moon light under cloud and fog (automatically softening and fading ground shadows in [shadows.js](../src/features/view3d/shadows.js)), lifts shaded facades with cool sky bounce or snow bounce, cools and desaturates the basemap `grade` in rain and fog, shifts `sky-color`/`horizon-color`/`fog-color` and tightens `fog-ground-blend`, and turns on early vehicle lamps and warm window glow in gloomy daytime storms, rain, snow and fog. | [src/shared/map/daylight.js](../src/shared/map/daylight.js) |
| Sky overlay | Fades stars behind cloud and haze, widens and diffuses the sun and moon halos while fading their sharp cores under overcast sky, and paints a soft upper-sky cloud/mist veil when `cloud > 0.22` or `haze` rises. | [src/features/view3d/daylight-map.js](../src/features/view3d/daylight-map.js) |
| Shared shader uniforms | `glApplyWeather()` converts metric `fogDensity` (`1/m`) to clip-space `gl_Position.w` scale (`1/worldPx`) and uploads `uFogColor` (`vec3`) and `uWeather` (`vec4(wrap, fogScale, wet, snow)`) from pre-allocated `Float32Array` buffers with zero per-frame allocations. Vertex-shader mist evaluation avoids fragment `exp()` cost and `mediump` depth precision issues on mobile GPUs. | [src/features/view3d/gl-util.js](../src/features/view3d/gl-util.js) |
| City architecture | Wrapped diffuse and hemisphere bounce on walls and fittings; damp darkening and soft sky sheen on flat roofs, canopies and parking decks; noise-modulated patchy snow dusting on upward-facing roofs (`n.z` up, skipping underground stairs); exponential aerial mist into `uFogColor`. | [src/features/view3d/city-renderer.js](../src/features/view3d/city-renderer.js) |
| 3D roads and tracks | Wet darkened tarmac with sky sheen and warm night lamp sheen on carriageways and markings; snow dusting on sidewalks, pedestrian paving, tram beds and ballast while keeping traffic lanes and rails legible; distance mist into `uFogColor`. | [src/features/view3d/road-layer.js](../src/features/view3d/road-layer.js) |
| Trees, shops, landmarks and vehicles | Wider wrap lighting under cloud cover; snow frosting on upward-facing tree crowns and landmark roofs/domes; subtle crown wind sway (disabled under `prefers-reduced-motion` or `renderBudget.slow`, static lean when dry so dry wind never triggers continuous repaints); damp sky sheen on shop glazing and vehicle roofs; half-strength aerial mist on vehicles (`0.45×`) and zero mist on zoomed-out lifted landmarks (`drawMoving()`) so transit vehicles and lifted landmarks stay crisp. | [trees.js](../src/features/view3d/trees.js), [shops.js](../src/features/view3d/shops.js), [fixed-models.js](../src/features/view3d/fixed-models.js), [vehicle-models.js](../src/features/view3d/vehicle-models.js) |
| Soft precipitation | Single instanced draw call (`v3-weather`, up to 360 particles on desktop, 180 on mobile or `renderBudget.slow`, throttled to ~30 Hz under `renderBudget.slow`) drawing wind-slanted feathered rain streaks or fluttering Gaussian snowflakes with camera parallax. Mounted after `v3-models` and strictly before `v3-stops` and `.v3-vehicle-numbers` so transit stop icons, vehicle badges and popups are never obscured. Completely dormant (0 draws, 0 repaints) when `rain < 0.02 && flurry < 0.02` or `prefers-reduced-motion: reduce`. | [src/features/view3d/weather-particles.js](../src/features/view3d/weather-particles.js), [view.js](../src/features/view3d/view.js) |
| Menu, translations and HUD | **Live weather** switch, live status readout (`Sofia · 3°C · Clear`, or `Rain · Preview` when testing), **Weather test** preset dropdown and **3D debug window** toggle in `#v3MapGroup`, diagnostics row in `view3d.diagRows()`, and `weather` GPU pass (index 9) plus synced **Weather preset** selector and close button in the 3D debug HUD. | [menu.html](../src/features/view3d/menu.html), [strings-bg.js](../src/features/view3d/strings-bg.js), [debug-hud.js](../src/features/view3d/debug-hud.js), [view.js](../src/features/view3d/view.js) |

## Preview URL parameters

Pin any of the eight presets directly from the address bar (alone or combined with `?daytime=HH:MM` and `?debug3d=1`):

- `?weather=clear`
- `?weather=partly`
- `?weather=overcast`
- `?weather=fog`
- `?weather=drizzle`
- `?weather=rain`
- `?weather=storm`
- `?weather=snow`

For example, `?weather=rain&daytime=21:00` previews a rainy Sofia evening with wet street sheen, lit windows and vehicle headlights.

## Verify

- `python build.py && python build.py --check`
- `node --test tests/*.test.cjs` — [tests/weather.test.cjs](../tests/weather.test.cjs) tests WMO classification and sensor upgrades across all eight presets, hostile/out-of-range JSON sanitization, cache freshness/TTL and offline backoff, standalone and combined `daylight` + `weather` shadow/lamp composition, `prefers-reduced-motion: reduce`, and WebGL 1 non-instanced fallback.
- `python tests/weather-browser.py OUTPUT_DIR` — verifies the menu switch and `sofia_3d_weather` persistence, `v3-models < v3-weather < v3-stops` layer ordering, HUD draw counts and visual output across `clear`, `overcast`, `fog`, `rain`, `snow`, and `rain` + `21:00`, plus repeated `3D -> 2D -> 3D` teardown without leaked layers or listeners.
