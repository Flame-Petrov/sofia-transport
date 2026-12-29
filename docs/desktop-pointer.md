# Desktop dot pointer

On desktop devices (`(hover: hover) and (pointer: fine)`), the application replaces the browser's default arrow and hand cursors with a custom dot pointer that smoothly enlarges whenever something under it can be clicked.

## What the rider sees

| State | Appearance |
|---|---|
| Resting over empty map or non-interactive background | A compact 10 px dark dot (`rgba(29,29,31,.88)`) with a crisp white rim and subtle shadow so it remains legible over pale streets, frosted glass, dark active buttons and the 3D night sky |
| Hovering anything clickable | Smoothly expands over 0.22 s (`cubic-bezier(.22, 1, .36, 1)`) to a 28 px translucent dot (`rgba(29,29,31,.26)`) with white and dark rims, keeping line numbers, stop icons and button labels readable underneath |
| Pressing (`pointerdown`) | Gives brief tactile press feedback (0.1 s slight shrink) |
| Dragging empty map | Stays compact for the duration of the drag, even while passing over vehicles or floating controls |
| Leaving the window or touching a hybrid screen | Fades out on window leave or touch input; returns immediately when the mouse moves again |
| Modal `<dialog>` open (`#v3Help`, `#v3Issue`) | Uses the HTML Top Layer (`popover="manual"`) and re-promotes when a `<dialog>` opens so the dot renders above modal dialogs and their backdrop |

Phones and tablets (`(hover: none)` or `(pointer: coarse)`) do not activate the custom pointer and keep native touch behavior. Users with `prefers-reduced-motion: reduce` get instant state changes without size transitions.

## Clickable targets

The dot enlarges over:

- Interactive controls (`button`, `a[href]`, `input`, `select`, `textarea`, `summary`, `label`, ARIA buttons/switches/radios/tabs, `#cityCard`, `#stopProg`, `.sbox`, `.vp-pick`, arrival rows and saved-place ticket actions), excluding `:disabled`, `aria-disabled="true"`, `.leaflet-disabled` and `[inert]` folded sections.
- HTML map markers for vehicles, stops, clusters and saved places (`.leaflet-marker-icon` except `.me-mk` and `.rt-mk`; `.v3-mk.veh`, `.v3-mk.stop-mk`, `.v3-mk.pin-mk`).
- 2D fleet canvas vehicles (`flatFleet` in `src/features/vehicles/dot-canvas.js`, including moving vehicles passing under a stationary pointer).
- 3D vehicles, stops and zoomed-out landmarks (`src/features/view3d/view.js` and `src/features/view3d/landmark-lift.js`).
- The map surface while placing or moving a saved place pin (`#map.placing` in `src/features/places/places.js`).

## Source

| File | Owns |
|---|---|
| `src/shared/ui/pointer.html` | `#appPointer` Top-Layer manual popover element and `.ap-dot` |
| `src/shared/ui/pointer.css` | Desktop media query (`(hover: hover) and (pointer: fine)`), native cursor suppression (`html.custom-pointer`), dot styling, scale/press transitions and reduced-motion override |
| `src/shared/ui/pointer.js` | `appPointer` (`canClick()`, `sync()`, `state()`), pointer/mouse tracking, touch-hybrid suppression and `<dialog>` Top-Layer promotion |
| `src/features/vehicles/dot-canvas.js`, `src/features/view3d/view.js`, `src/features/view3d/landmark-lift.js`, `src/features/places/places.js` | Call `appPointer.sync()` when canvas hover targets or pin-placement state change under the pointer |

## Verify

- `node --test tests/pointer.test.cjs` checks fine-pointer activation, touch-only exclusion, hybrid touch hiding, clickable/disabled/inert target matching, canvas hover states and map-drag suppression.
- On desktop, open the app and move across the map, panel controls, search box, 2D vehicles/stops, 3D vehicles/stops and the 3D controls dialog (`#v3Help`): verify the dot tracks with zero lag, smoothly enlarges over clickable items and stays visible above modal dialogs.
