# Sofia's prebuilt 3D city

Open **3D → 3D view settings → Buildings → Detailed**. This is the initial setting on new installations with decompression support. The renderer uses WebGL 2. Saved Off and Simple choices are respected, and either of the two older detail switches selects the combined city. Simple draws the prepared extrusions. Off hides ordinary buildings, shops and metro roofs. Landmarks have a separate switch.

## Architecture

[prepare_city.py](../tools/prepare_city.py) fits individual meshes to the prepared building polygons. It reunites pieces across tile boundaries before measuring, preserves courtyards, reads mapped heights and base heights, uses wall and roof colours where available and excludes IDs reserved for [fixed landmarks and malls](3d-landmarks.md). Each building or building part belongs to one tile and one spatial cell. Sloping roofs use actual ridge vertices on suitable four-sided footprints. Complex outlines have triangulated flat roofs. Roof fittings, fins, canopies, piers, projecting balconies and enclosed balconies are preplaced instances. The [ground-floor layout](3d-shops.md) reserves lobbies and vehicle entrances, cuts storefront recesses into the shell and fits business models to those openings. A fallback glazed panel remains if shop details are hidden.

| Families | Visual cues |
| --- | --- |
| Panel, renovated, brick flats, contemporary, city residence, tower | Panel joints, accent bays, brick courses, cornices, balcony groups, stair bays |
| Garden house, villa | Shutters, clay tiles, ridges and chimneys, larger modern windows |
| Glass office, office, hotel | Curtain wall, fins, ribbon windows, lobby glazing |
| Market hall, corner market | Different frontage widths, coloured fascia, glazed entrance, canopy |
| School, kindergarten, hospital, civic | Classroom windows, sunshades, entrance piers, coloured panels and trim |
| Works, service, worship | Corrugation, rolling doors, high windows or arched openings |

There are six variations per family. The compiled Sofia dataset contains 133,583 building and part IDs in 249 tiles and uses all 120 variants. These are stylised reconstructions. The source often lacks an age or a specific use. The compiler combines mapped use, selected amenities, height, area, shape and material clues. Among residences it can use a mapped start year. Otherwise named administrative areas bias the choice, for example Lyulin towards panel estates, Manastirski Livadi towards newer blocks, and Oborishte towards central residences. A deterministic seed controls variation and colours. A part uses its parent's seed when supplied by the prepared data. The camera has no role in assigning architecture.

## Drawing and loading

- [building-materials.js](../src/features/view3d/building-materials.js) installs the prepared extrusion and a single city layer for each active building source. [fixed-models.js](../src/features/view3d/fixed-models.js) handles metro roofs and landmarks including picking and lifting.
- [city-tiles-store.js](../src/features/view3d/city-tiles-store.js) prioritises tile centres within 5.7 km, using a 35% wider camera fence and 480 m of extra padding. Up to three requests or queued tiles can be outstanding. It unpacks precompiled data and uploads at most one tile per frame. A tile claims its feature IDs only after the buffers are present. Failed requests leave the ordinary extrusion available and can retry after 15 seconds. Eviction restores the extrusion. A view beyond the prepared area, or a distant tile outside the budget, can show simpler buildings.
- The GPU geometry budget is 36 MiB on phones and 64 MiB elsewhere. Residents can be reused on return. Recently decoded tile sizes guide admission, so a full view has a stable closest set. This budget excludes the texture array, CPU copies for terrain adjustments, staging memory and other layers. Terrain changes adjust heights using one sample per building. Moving the camera over already loaded buildings does not regenerate their meshes or façades.
- [city-renderer.js](../src/features/view3d/city-renderer.js) tests cell bounds each frame, including shadow reach, and merges adjacent index ranges. One indexed mesh stream draws walls and roofs. One instanced box draws fittings. Their projection fades between 3.6 and 6.4 CSS pixels per metre. The same building stays in place. MapLibre still renders frames during camera movement, vehicle animation and daylight changes.
- [city-materials.js](../src/features/view3d/city-materials.js) creates one 240-layer mipmapped texture array with two 128 × 64 sheets per design, a ground floor and an upper floor. Layer numbers never change during movement. Alpha encodes masonry, trim and glass. The shader lights the glass using the Sofia clock and a stable window seed. The array takes about 10 MiB on the GPU. Closing 3D deletes it, the buffers and the map listeners.

## Regenerating the data

Run from the workspace with the mapping environment containing NumPy, Shapely 2.1 or later, osmium and mapbox-vector-tile. Use the same OSM extract as the prepared buildings. Regenerate after changes to those buildings, reserved landmark IDs, family order or the binary layout. The existing offline sample catalog under `tools/catalog-*.cjs` serves the historical GLB preview tools only.

```powershell
old/osm-work/venv/Scripts/python.exe -B site/tools/prepare_city.py old/osm-work/Sofia.osm.pbf
python site/build.py
python site/build.py --check
```

[build.py](../build.py) places a path manifest in the hosted page and writes the gzip chunks to `tiles/city/14/X/Y.bin.gz`. The numbered HTML embeds the full base64 table from `src/features/view3d/city-tiles.js`. It needs no separate architecture downloads. Regenerate shops and architecture together with the command above. The hosted page uses content hashes on both tile URLs. Data © OpenStreetMap contributors, ODbL.

Each uncompressed SCA1 tile starts with the magic and five little-endian uint32 counts for cells, buildings, vertices, indices and instances. The 28-byte cell records give conservative bounds and contiguous index and instance ranges. The remaining arrays use delta-coded byte planes. A 20-byte building record has the numeric feature ID, sample point and first vertex and instance. Vertices use 16 bytes, indices 2 or 4 bytes, instances 20 bytes. Horizontal coordinates are local to the tile centre, in sixteenths of a metre, using the map's 6,371,008.8 m Earth radius.

## Verify

```powershell
node --test site/tests/*.test.cjs
old/osm-work/venv/Scripts/python.exe -B site/tests/city-compiler.py
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/day"
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/buildings" --gallery
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/phone" --quick --phone --night --page 114_public-transport.html
python serve.py --no-open
```

Use [Shift+D](3d-debug-hud.md) to watch pending tiles reach zero. Orbit one block, change zoom slightly, then return. The upload count should stay fixed inside the loaded area. A larger move should fetch more tiles. Check both lighting modes, Simple, Off and Detailed, then close and reopen 3D. A new area may show its extrusion briefly during initial loading. The browser replay accepts `--baseline --page OLD.html` for comparisons and `--view iztok` for one camera. It uses local fixtures and a simulated feed outage. A narrow desktop Chrome viewport does not measure phone hardware.
