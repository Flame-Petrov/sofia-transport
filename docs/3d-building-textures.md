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

There are six variations per family. The compiled Sofia dataset contains 133,583 building and part IDs in 255 city tiles and uses all 120 variants. These are stylised reconstructions. The source often lacks an age or a specific use. The compiler combines mapped use, selected amenities, height, area, shape and material clues. Among residences it can use a mapped start year. Otherwise named administrative areas bias the choice, for example Lyulin towards panel estates, Manastirski Livadi towards newer blocks, and Oborishte towards central residences. A deterministic seed controls variation and colours. A part uses its parent's seed when supplied by the prepared data. The camera has no role in assigning architecture.

## Parking and metro stations

Select **Detailed** to see these sites. The [transport site compiler](../tools/transport_sites.py) reads the same Sofia OSM extract as the buildings. It fits the following models during generation. The [city renderer](../src/features/view3d/city-renderer.js) draws them with the existing wall and fitting buffers. Parking and metro symbols remain visible with **Shop fronts** off.

- **Surface parking** uses 1,950 mapped lots of at least 100 m². The compiler favours individually mapped stalls, then fits paired rows with driving aisles in lots without usable markings. It clips paving around obstacles and tests bays against building footprints, roads, tracks, paths, mapped trees and entrances. There are 76,335 surface bays in the current data. Parked cars use two instances each with a fixed colour, direction and position. Their placement and the inferred bays are illustrative. They cannot tell riders how many spaces are available.
- **Nine parking garages** use mapped shells with open deck fronts, slab edges, piers, blue signs and parking on suitable roof areas. Another 283 mapped underground parking entrances have roadside P markers. There is no underground parking deck under the basemap.
- **Metro access** covers 276 of 284 mapped entrance points. There are 211 vaulted stair shelters, nine smaller flat-roofed shelters, eight lifts and 48 slim signs. The compiler uses a connected stair heading where available and skips locations blocked by buildings, rails or roads. The steps are shaded recesses on the map surface. The data describes physical sites and does not indicate whether a particular entrance is open.
- **Seven station buildings** follow existing outlines, with blue fascia, glazed halls and barrel skylights. At Vasil Levski the model keeps the occupied building part and cuts the overlapping shell back to its perimeter. Musagenitsa uses the wide span in [metro-canopies.js](../src/features/view3d/metro-canopies.js). Its platforms, glass and signs share the existing roof visibility and leave the central track corridor clear.

Try the entrance at 23.3357717, 42.6915859, parking at 23.3346766, 42.689359, garage at 23.3758343, 42.6268559 and airport station at 23.4161749, 42.6879804. Zoom in, rotate and return. Cars should stay in the same bays, metro symbols should clear the canopy and shops should remain in their original openings. As with other buildings the renderer samples terrain once per site, so long lots can differ from the ground on slopes.

## Large supermarkets

[supermarkets.py](../tools/supermarkets.py) fits a grocery hall to a ground-level supermarket inside a low commercial footprint of at least 600 m². This area measures the building footprint. Actual sales floor areas are unknown. The compiler accepts heights from 4 to 12 m. A point alone needs stronger restrictions on building use, footprint size and height than an explicitly mapped supermarket building. Apartments, malls identified as such, upper floors, occupied overlapping buildings and sites without space for an entrance keep the ordinary building treatment.

- [shop_data.py](../tools/shop_data.py) finds the containing polygon. The entrance prefers an existing supermarket bay, then a mapped doorway, then a clear street-facing wall. The compiler checks the canopy against adjacent walls. When a sales floor part covers most of an unoccupied parent outline, the remaining parent mesh excludes that part so the two walls cannot flicker through each other.
- The current extract has 167 halls, including 47 four-metre buildings. Mapped names and brands select Lidl (33), Billa (32), Kaufland (17), Fantastico (26) and T Market (16). Another 43 use the general market design. The colours, projecting signs, gables, entrance frames, loading shutters, solar tables and ventilation equipment are illustrative. They are not surveys of individual sites.
- [prepare_city.py](../tools/prepare_city.py) bakes these features into the existing wall, roof and fitting buffers. Face flags 232–237 select sign masks, 238–244 select cladding, solar tables, glazing, automatic doors, shutters, louvres and plain panels. There is no separate supermarket draw pass. **Shop fronts** controls sign lettering and the existing business models. The architectural structure stays with the Detailed building.

Run the `--markets` route below and check the six designs, the unbranded Lidl and the Kaufland entrance on building 10599013722. The entrance should have a single set of doors without a second wall across them. Add `--phone --night --page 114_public-transport.html --view grocery-entrance` for the phone-width night view.

## Drawing and loading

- [building-materials.js](../src/features/view3d/building-materials.js) installs the prepared extrusion and a single city layer for each active building source. [fixed-models.js](../src/features/view3d/fixed-models.js) handles metro roofs and landmarks including picking and lifting.
- [city-tiles-store.js](../src/features/view3d/city-tiles-store.js) prioritises tile centres within 5.7 km, using a 35% wider camera fence and 480 m of extra padding. Up to three requests or queued tiles can be outstanding. It unpacks precompiled data and uploads at most one tile per frame. A tile claims its feature IDs only after the buffers are present. Failed requests leave the ordinary extrusion available and can retry after 15 seconds. Eviction restores the extrusion. A view beyond the prepared area, or a distant tile outside the budget, can show simpler buildings.
- The GPU geometry budget is 36 MiB on phones and 64 MiB elsewhere. Residents can be reused on return. Recently decoded tile sizes guide admission, so a full view has a stable closest set. This budget excludes the texture array, CPU copies for terrain adjustments, staging memory and other layers. Terrain changes adjust heights using one sample per building. Moving the camera over already loaded buildings does not regenerate their meshes or façades.
- [city-renderer.js](../src/features/view3d/city-renderer.js) tests cell bounds each frame, including shadow reach, and merges adjacent index ranges. One indexed mesh stream draws walls and roofs. One instanced box draws fittings. Their projection fades between 3.6 and 6.4 CSS pixels per metre. The same building stays in place. MapLibre still renders frames during camera movement, vehicle animation and daylight changes.
- [city-materials.js](../src/features/view3d/city-materials.js) creates one 246-layer mipmapped texture array with two 128 × 64 sheets per design, a ground floor and an upper floor, followed by six supermarket signs. Layer numbers never change during movement. Alpha encodes masonry, trim and glass on wall sheets and lettering on signs. The shader lights the glass using the Sofia clock and a stable window seed. The array takes about 10 MiB on the GPU. Closing 3D deletes it, the buffers and the map listeners.

## Regenerating the data

Run from the workspace with the mapping environment containing NumPy, Shapely 2.1 or later, osmium and mapbox-vector-tile. Use the same OSM extract as the prepared buildings. Regenerate after changes to those buildings, reserved landmark IDs, family order or the binary layout. The existing offline sample catalog under `tools/catalog-*.cjs` serves the historical GLB preview tools only.

```powershell
old/osm-work/venv/Scripts/python.exe -B site/tools/prepare_city.py old/osm-work/Sofia.osm.pbf
python site/build.py
python site/build.py --check
```

[build.py](../build.py) places a path manifest in the hosted page and writes the gzip chunks to `tiles/city/14/X/Y.bin.gz`. The numbered HTML embeds the full base64 table from `src/features/view3d/city-tiles.js`. It needs no separate architecture downloads. Regenerate shops and architecture together with the command above. The hosted page uses content hashes on both tile URLs. Data © OpenStreetMap contributors, ODbL.

Each uncompressed SCA1 tile starts with the magic and five little-endian uint32 counts for cells, spans, vertices, indices and instances. The 28-byte cell records give conservative bounds and contiguous index and instance ranges. The remaining arrays use delta-coded byte planes. A 20-byte span record has the numeric feature ID, sample point and first vertex and instance. Freestanding sites have negative IDs. The tile store includes them in terrain updates and excludes them from building counts, shop hosts and basemap feature state. Vertices use 16 bytes, indices 2 or 4 bytes, instances 20 bytes. Horizontal coordinates are local to the tile centre, in sixteenths of a metre, using the map's 6,371,008.8 m Earth radius.

## Verify

```powershell
node --test site/tests/*.test.cjs
old/osm-work/venv/Scripts/python.exe -B site/tests/city-compiler.py
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/day"
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/buildings" --gallery
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/supermarkets" --markets
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/transport" --transport
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/transport-phone" --transport --quick --phone --night --page 114_public-transport.html
old/osm-work/venv/Scripts/python.exe -B site/tests/building-lod-browser.py "debug images/static-city/phone" --quick --phone --night --page 114_public-transport.html
python serve.py --no-open
```

Use [Shift+D](3d-debug-hud.md) to watch pending tiles reach zero. Orbit one block, change zoom slightly, then return. The upload count should stay fixed inside the loaded area. A larger move should fetch more tiles. Check both lighting modes, Simple, Off and Detailed, then close and reopen 3D. A new area may show its extrusion briefly during initial loading. The browser replay accepts `--baseline --page OLD.html` for comparisons and `--view iztok` for one camera. It uses local fixtures and a simulated feed outage. A narrow desktop Chrome viewport does not measure phone hardware.
