# Security and failure handling

What the app trusts, and what it does when a service fails or returns something unexpected. Added 2026-12-22 after an audit of the source and the public page.

## What may run in the page

- **Content-Security-Policy.** A `<meta>` tag at the top of [page.html](../src/page.html) lists what the page may load and run. Scripts are limited to the app's own inline script, named by its SHA-256 hash, and the exact library files. Injected scripts and inline handlers such as `onerror="…"` do not run.
- **The hash** is filled in by [build.py](../build.py) in place of `{{app-script-hash}}`. Editing the script inside a built page stops it from running, so change the source and rebuild. Browser checks that patch the page use `launch()` in [browser_support.py](../tests/browser_support.py), which ignores the policy.
- **`'unsafe-eval'`** stays because protobuf.js writes its decoders as code. **`connect-src`** allows any https address because the rider can set a CORS proxy, and `http://localhost` for the local launcher check.
- **A new library, font or worker source** must be added to the policy. The browser console names whatever was refused.
- **Library hashes.** Every CDN file carries an `integrity` hash. The schedule worker receives JSZip's text from `zipLibrary()` in [static-feed.js](../src/shared/transit/static-feed.js), fetched with the hash of the page's own script tag. It used `importScripts()`, which cannot check one.

A meta tag cannot stop other sites from embedding the page (`frame-ancestors` needs a response header, and GitHub Pages does not allow custom ones). Every Pages site under `flame-petrov.github.io` shares one origin, so their scripts can read this app's saved places. A custom domain would separate them.

## Data from outside

- **Reserved names.** `reservedKey()` in [preferences.js](../src/shared/storage/preferences.js) recognises IDs such as `constructor` and `__proto__`. `dropReservedIds()` in [realtime-decoder.js](../src/shared/transit/realtime-decoder.js) leaves such vehicles, trips and stops out of a feed file, and [places.js](../src/features/places/places.js) skips a stored place with such an ID.
- **An empty feed answer** (no header) counts as a failed check, so the vehicles stay and the status says there is no live data. A header with no vehicles is accepted.
- **Live weather.** When the rider enables **Live weather** in 3D ([3d-weather.md](3d-weather.md)), [weather.js](../src/shared/map/weather.js) requests fixed central Sofia coordinates (`42.6977, 23.3219`) from `https://api.open-meteo.com/v1/forecast` (never sending rider GPS coordinates). Every numeric field is checked with `Number.isFinite` and clamped to physical bounds; malformed answers or network timeouts fall back to the clear preset with exponential backoff (2 to 12 minutes).

## Services that fail

- **protobuf.js.** The feed reader is built at the first check. If the jsDelivr copy did not load, `protobufReady()` asks unpkg for the same file with the same hash, again at each check until it arrives. The map opens either way.
- **Graphics reset.** See [single map](single-map.md). The map's style is loaded again when the context returns.
- **Shared tile downloads.** `fetchTile()` in [base-map.js](../src/shared/map/base-map.js) counts who is waiting. The download stops when nobody is, so a tile the map drops still reaches an offline area.

## Location and the screen lock

[guidance.js](../src/features/journeys/guidance.js) and [location.js](../src/features/location/location.js): switching location off during a guided route lets the screen go dark, and location stays off after the phone is unlocked. Switching it on again resumes both. A screen lock granted after the route has ended is released at once.

## The local launcher

`serve.py` in the workspace serves the numbered pages, `/` and `/__sofia`. Anything else in its folder gets a 404, because on a phone that folder is Downloads. Only `/__sofia` can be read from another page, and only from a page opened as a file.

## Checks

- `node --test tests/hardening.test.cjs` covers the reader, reserved IDs, worker library, tile sharing, screen lock, location and the built page's policy.
- `python tests/resilience-browser.py OUTPUT_DIR` breaks the built page with the policy on. It refuses injected scripts, takes protobuf.js away, changes JSZip on its CDN and resets the graphics context in 2D and 3D. Add `--page ../114_public-transport.html` for the numbered page.

On 2026-12-22 both passed. The hosted page ran against the real services in Chrome and in Playwright's WebKit at phone size, and the numbered page as a `file://` page in Chrome, with nothing refused. Physical phones are unverified.
