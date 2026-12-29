# What the 3D view draws: vehicles, buildings, landmarks, trees, shop fronts

The menu's **3D view settings** row (closed by default since release 109) chooses what stands on the tilted map. Each switch is on by default and saved on its own. Since release 109 the buildings switch is part of a three-way choice, **Buildings: Off / Simple / Detailed**: Off is the switch below turned off, Simple turns it on with textures and house designs off, Detailed uses [the fitted city](3d-building-textures.md) and is the first-run default with decompression support (see [UX review changes](ux-review-109.md#menu)).

| Switch | Off hides | Saved as (on unless `0`) |
|---|---|---|
| **3D vehicle models** | The tram, bus, trolleybus and metro meshes at close zoom. Vehicles stay on the map as their usual markers with line numbers | `sofia_3d_vehicle_models` |
| **Buildings** (Off = this off) | Every ordinary building: extrusions, city models, metro roofs and mall models. Shown as the Off / Simple / Detailed choice, which keeps the texture and house settings while it is Off | `sofia_3d_buildings` |
| **Landmarks and monuments** | The landmark buildings, stadiums and universities, and every monument, statue, bust and memorial ([landmarks](3d-landmarks.md)). With buildings on, each landmark returns as its plain mapped building | `sofia_3d_landmarks` |
| **Trees** | Mapped trees, tree rows, and the trees filling parks and woods ([trees](3d-trees.md)) | `sofia_3d_trees` |
| **Shop fronts** | The fronts of shops, cafés, offices and services on the ground floors, and standalone kiosks, fuel stations and chapels ([shop fronts](3d-shops.md)). Buildings off hides them too | `sofia_3d_shops` |

Combinations: buildings off with landmarks on leaves the landmarks, monuments and vehicles on an open map. Both off leaves only the vehicles. Basemap `symbol` layers (POI icons, shop names, street and city labels) are omitted from `style3d()` in `src/features/view3d/view.js` so only the app's own transit stops, vehicle line badges and saved places appear over the 3D scene, while the flat 2D map keeps its street and place names. The landmarks, trees and shop fronts switches are hidden in browsers without `DecompressionStream`, where those models are not drawn at all.

## How it works

- `src/features/view3d/menu.html` holds the Buildings choice and the landmarks switch in `#v3ShowRow`, the vehicle switch in `#v3VehGroup` and trees, roads and shop fronts in `#v3MapGroup`; the buildings, texture and house checkboxes stay as hidden inputs that `setBuildLevel()` sets. `view.js` restores them, saves changes and calls `applyBuildingTextures()` or `view3d.vehicleSceneChanged()`.
- Vehicles: the fleet pass in `view.js` gives a vehicle a model only when the switch is on (`close`), so markers, line numbers, taps and follow fall back to the same paths used below model zoom.
- Buildings: `buildingMaterials.apply(map, textures, houses, show, prepared)` sets the visibility of the style's building extrusion and of its `-material` copy. The city layer (`city-renderer.js`) and metro roofs sleep while the material layer is hidden. Where the prepared tiles cannot be read, only the style's own extrusion is toggled. A layer the style itself hides is left alone.
- Trees: `trees.setShown(on)` puts the tree layer to sleep; nothing else changes.
- Shop fronts: `applyShops()` in `view.js` calls `shops.setShown(shops switch && buildings switch)`, on either switch's change.
- Landmarks: `landmarks.setShown(landmarks, malls)` decides which sites `visible()` returns and which building ids `filter()` removes. Malls follow the buildings switch. The landmark layer decides for itself whether to draw through `awake()`, so it stays up while the building layer is hidden. `apply` updates the material layer's filter only when it changes, because that reloads the tiles.

## Verify

- `node --test tests/*.test.cjs`: `tests/landmarks.test.cjs` checks the sites and filter for each combination.
- `tests/show-switches-browser.py OUTPUT_DIR` (the Python 3.12 venv in `old/osm-work`) flips the buildings and landmarks switches at NDK, checks layer visibility, drawn features, the filter and that the Buildings choice reads Off, screenshots each state and confirms all three switches survive a reload.
- The fixture has no live fleet. Check the vehicle switch on a live map: at zoom 17 or closer the meshes give way to markers, and Follow still works.
