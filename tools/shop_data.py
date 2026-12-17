"""Write src/features/view3d/shop-tiles.js: where the 3D view puts a shop front, per zoom-14 tile.

Usage (Python with osmium, shapely, numpy and mapbox_vector_tile, e.g. the venv in old/osm-work):
    python tools/shop_data.py PATH/TO/Sofia.osm.pbf

Every shop, café, pharmacy, office and service in the extract that stands on a ground floor is matched to the
building the 3D view draws round it (decoded from src/features/view3d/building-tiles.js, so the front sits on the
very wall the map draws) and given a module from models/shops: one of 29 type models, or one of five
placeholder fronts for the other types. A front goes on the building's wall nearest the place that faces a street,
never on a wall shared with a neighbour, and two fronts on one wall never overlap. Kiosks, fuel stations and chapels
mapped as points away from buildings get a standalone model on the ground, facing the nearest street.

A tile is binary, gzipped and base64-encoded: a little-endian uint32 count, then per front 10 bytes:
uint16 x and uint16 y within the tile (0..65535 west to east, north to south), uint16 heading (the outward normal
of the wall, or the street side of a standalone model: 0..65535 for 0..2 pi, counterclockwise from east in the
east/south Mercator plane), uint8 model (index into MODELS below and in shops.js), uint8 width scale
(0.75 + n / 400) and uint8 flags (1: room for the pavement terrace), and one byte of padding.
"""
import base64, gzip, json, math, re, struct, sys, zlib
from collections import defaultdict
from pathlib import Path

import mapbox_vector_tile
import numpy as np
import osmium
import shapely
from shapely import wkb
from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

SITE = Path(__file__).resolve().parent.parent
OUT = SITE / "src/features/view3d/shop-tiles.js"
BUILDING_TILES = SITE / "src/features/view3d/building-tiles.js"
LANDMARKS = SITE / "src/features/view3d/landmark-data.js"
MANIFEST = SITE / "models/shops/manifest.json"
Z = 14
WORLD = math.pi * 6378137
TILE = 2 * WORLD / 2 ** Z
BUFFER = TILE * 8 / 4096
CENTRE = (23.3219, 42.6977)
KX, KY = 111320 * math.cos(math.radians(CENTRE[1])), 110574

# The module order is part of the tile format: shops.js reads the same list.
MODELS = ["clothing", "restaurant", "beauty_salon", "fast_food", "convenience", "company_office", "cafe", "hairdresser",
          "pharmacy", "dentist", "supermarket", "car_repair", "post_office", "bank", "greengrocer", "kindergarten",
          "florist", "school", "bakery", "insurance", "kiosk", "car_parts", "liquor_store", "bar", "clinic",
          "fuel_station", "place_of_worship", "place_of_worship_front", "jewellery", "hotel",
          "placeholder_1", "placeholder_2", "placeholder_3", "placeholder_4", "placeholder_5"]
M = {name: i for i, name in enumerate(MODELS)}
# OSM tag -> type model. The first listed key that a place has decides (amenity before shop before the rest).
TYPE = {
    ("shop", "clothes"): "clothing", ("amenity", "restaurant"): "restaurant", ("shop", "beauty"): "beauty_salon",
    ("amenity", "fast_food"): "fast_food", ("shop", "convenience"): "convenience", ("office", "company"): "company_office",
    ("amenity", "cafe"): "cafe", ("shop", "hairdresser"): "hairdresser", ("amenity", "pharmacy"): "pharmacy",
    ("healthcare", "pharmacy"): "pharmacy", ("amenity", "dentist"): "dentist", ("healthcare", "dentist"): "dentist",
    ("shop", "supermarket"): "supermarket", ("shop", "car_repair"): "car_repair", ("amenity", "post_office"): "post_office",
    ("amenity", "bank"): "bank", ("shop", "greengrocer"): "greengrocer", ("amenity", "kindergarten"): "kindergarten",
    ("shop", "florist"): "florist", ("amenity", "school"): "school", ("shop", "bakery"): "bakery",
    ("office", "insurance"): "insurance", ("shop", "insurance"): "insurance", ("shop", "kiosk"): "kiosk",
    ("shop", "car_parts"): "car_parts", ("shop", "alcohol"): "liquor_store", ("amenity", "bar"): "bar",
    ("amenity", "pub"): "bar", ("amenity", "clinic"): "clinic", ("healthcare", "clinic"): "clinic",
    ("amenity", "doctors"): "clinic", ("amenity", "fuel"): "fuel_station", ("amenity", "place_of_worship"): "place_of_worship",
    ("shop", "jewelry"): "jewellery", ("tourism", "hotel"): "hotel",
}
KEYS = ["amenity", "shop", "healthcare", "office", "craft", "tourism"]
# Places that have no model of their own and take a placeholder front: every other shop, office and craft, and
# these services with a street door.
SERVICE_AMENITIES = {"ice_cream", "bureau_de_change", "money_transfer", "payment_centre", "veterinary", "language_school",
                     "driving_school", "car_rental", "internet_cafe", "nightclub", "studio", "dojo", "post_depot",
                     "music_school", "dancing_school", "prep_school", "childcare", "library", "arts_centre", "casino",
                     "gambling", "hookah_lounge", "food_court", "biergarten", "coworking_space"}
SKIP_SHOPS = {"vacant", "no", "disused", "mall"}
STANDALONE = {"kiosk", "fuel_station", "place_of_worship"}
ROAD_WIDTH = {"motorway": 14, "trunk": 13, "primary": 12, "secondary": 11, "tertiary": 9, "unclassified": 7,
              "residential": 7, "service": 5, "living_street": 6, "pedestrian": 6, "footway": 3}
STREET_REACH = 40      # metres: a wall faces a street when one is this close in front of it
NEAR_BUILDING = 8      # metres: a place mapped beside a building (on the pavement) belongs to it
MIN_HEIGHT = 5         # metres: lower buildings (garages, sheds) take no front
CORNER_OUT, CORNER_IN = 0.2, 1.4   # clearance from a convex and a concave corner (a front sticks out 1.2 m)
GAP = 0.3              # between two fronts on one wall
SKIP_STYLES = {"garage", "church", "house"}   # sheds, churches and houses (house models replace their walls)


def local(lon, lat):
    return (lon - CENTRE[0]) * KX, (lat - CENTRE[1]) * KY


def lonlat(x, y):
    return CENTRE[0] + x / KX, CENTRE[1] + y / KY


def from_3857(mx, my):
    lon = mx / WORLD * 180
    lat = math.degrees(2 * math.atan(math.exp(my / 6378137)) - math.pi / 2)
    return lon, lat


def level_of(tags):
    """The floor the place is on (0 ground, None when unknown), from level or addr:floor."""
    for key in ("level", "addr:floor"):
        v = tags.get(key)
        if v:
            nums = [float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", v)]
            if nums:
                return min(nums, key=abs) if 0 not in nums else 0
    return None


def model_of(tags, oid):
    for key in KEYS:
        v = (tags.get(key) or "").split(";")[0].strip()
        if not v:
            continue
        if (key, v) in TYPE:
            return TYPE[(key, v)]
        if key == "amenity" and v not in SERVICE_AMENITIES:
            return None
        if key == "shop" and v in SKIP_SHOPS:
            return None
        if key == "tourism":
            return None
        if key == "healthcare" and v not in ("doctor", "laboratory", "physiotherapist", "alternative", "optometrist"):
            return None
        return "placeholder_%d" % (1 + oid % 5)
    return None


def read_buildings():
    """The footprints the 3D view draws: per feature id its rings (local metres), height, style and tiles."""
    text = BUILDING_TILES.read_text(encoding="utf-8")
    table = json.loads(text.split("var sofiaBuildingTiles = ", 1)[1].strip().rstrip(";"))
    parts = []   # (feature id, Polygon in local metres, properties, clip box in local metres)
    for key, b64 in table.items():
        tx, ty = map(int, key.split("/"))
        left, top = tx * TILE - WORLD, WORLD - ty * TILE
        data = gzip.decompress(base64.b64decode(b64))
        layer = mapbox_vector_tile.decode(data).get("building")
        if not layer:
            continue
        extent = layer.get("extent", 4096)
        def to_local(pt):
            mx, my = left + pt[0] / extent * TILE, top - TILE + pt[1] / extent * TILE
            return local(*from_3857(mx, my))
        clip = [to_local((-8, -8)), to_local((extent + 8, extent + 8))]
        for f in layer["features"]:
            g = f["geometry"]
            polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"] if g["type"] == "MultiPolygon" else []
            for rings in polys:
                outer = [to_local(p) for p in rings[0]]
                if len(outer) < 4:
                    continue
                poly = Polygon(outer, [[to_local(p) for p in r] for r in rings[1:]])
                if not poly.is_valid or poly.area < 4:
                    continue
                parts.append((f["id"], poly, f["properties"], clip, key))
    return parts


def landmark_ids():
    text = LANDMARKS.read_text(encoding="utf-8")
    ids = set()
    for m in re.finditer(r'"ids"\s*:\s*\[([^\]]*)\]', text):
        ids.update(int(v) for v in re.findall(r"\d+", m[1]))
    return ids


def read_osm(path):
    places, roads = [], []
    factory = osmium.geom.WKBFactory()
    for o in osmium.FileProcessor(path).with_areas().with_locations():
        t = o.tags
        if o.is_way():
            h = t.get("highway")
            if h in ROAD_WIDTH and t.get("tunnel") != "yes" and t.get("layer", "0") in ("0", ""):
                try:
                    roads.append((LineString([local(n.lon, n.lat) for n in o.nodes]), ROAD_WIDTH[h]))
                except Exception:
                    pass
            continue
        if not (o.is_node() or o.is_area()):
            continue
        if not any(k in t for k in KEYS):
            continue
        oid = o.id if o.is_node() else o.orig_id()
        model = model_of(t, oid)
        if not model:
            continue
        if o.is_node():
            if not o.location.valid():
                continue
            pt, area, is_building = Point(local(o.location.lon, o.location.lat)), None, False
        else:
            try:
                g = wkb.loads(factory.create_multipolygon(o), hex=True)
            except Exception:
                continue
            g = shapely.transform(g, lambda p: np.column_stack([(p[:, 0] - CENTRE[0]) * KX, (p[:, 1] - CENTRE[1]) * KY]))
            pt, area, is_building = g.representative_point(), g, t.get("building") not in (None, "no")
        places.append(dict(pt=pt, area=area, model=model, level=level_of(t), building=is_building,
                           name=t.get("name", ""), oid=oid, kind="n" if o.is_node() else "a"))
    return places, roads


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    manifest = {m["id"]: m for m in json.loads(MANIFEST.read_text(encoding="utf-8"))}
    width = {k: manifest[k]["width"] for k in MODELS}
    parts = read_buildings()
    skip_ids = landmark_ids()
    ground = [p for p in parts if not float(p[2].get("render_min_height") or 0)]
    capable = [p for p in ground if p[0] not in skip_ids and float(p[2].get("render_height") or 0) >= MIN_HEIGHT
               and p[2].get("style") not in SKIP_STYLES]
    print(len(parts), "building pieces,", len(capable), "can take a front", flush=True)
    places, roads = read_osm(sys.argv[1])
    print(len(places), "places,", len(roads), "street ways", flush=True)

    all_tree = STRtree([p[1] for p in ground])
    cap_tree = STRtree([p[1] for p in capable])
    road_tree = STRtree([r[0] for r in roads])

    def street_ahead(x, y, nx, ny):
        """Distance to the first street centreline in front of (x, y) along (nx, ny), and its half width."""
        ray = LineString([(x, y), (x + nx * STREET_REACH, y + ny * STREET_REACH)])
        best = None
        for i in road_tree.query(ray, predicate="intersects"):
            d = Point(x, y).distance(ray.intersection(roads[i][0]))
            if best is None or d < best[0]:
                best = (d, roads[i][1] / 2)
        return best

    def inside_other(x, y, own):
        for i in all_tree.query(Point(x, y), predicate="within"):
            if ground[i][0] != own:   # another building (a piece of the same one across a tile edge does not count)
                return True
        return False

    # A building's usable walls, worked out once: each edge of a piece's outer ring that faces out to a street-side
    # gap (not into a neighbour), is not the tile clip and is long enough for the narrowest front.
    walls = {}

    def edges_of(ci):
        if ci in walls:
            return walls[ci]
        fid, poly, props, clip, key = capable[ci]
        ring = list(poly.exterior.coords)[:-1]
        ccw = poly.exterior.is_ccw
        n = len(ring)
        out = []
        for j in range(n):
            a, b = ring[j], ring[(j + 1) % n]
            L = math.dist(a, b)
            if L < 3.2:
                continue
            ex, ey = (b[0] - a[0]) / L, (b[1] - a[1]) / L
            nx, ny = (ey, -ex) if ccw else (-ey, ex)   # outward
            # the tile's clip edge is not a real wall
            if (abs(a[0] - b[0]) < .3 and min(abs(a[0] - clip[0][0]), abs(a[0] - clip[1][0])) < .8) or \
               (abs(a[1] - b[1]) < .3 and min(abs(a[1] - clip[0][1]), abs(a[1] - clip[1][1])) < .8):
                continue
            # shared with a neighbour: just outside the wall is another building
            if any(inside_other(a[0] + ex * L * f + nx * .6, a[1] + ey * L * f + ny * .6, fid) for f in (.25, .5, .75)):
                continue
            # turning at each end: convex corners need little clearance, concave ones room for the front's depth
            def turn(p, q, r):
                cross = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0])
                return cross > 0 if ccw else cross < 0   # True: convex
            m0 = CORNER_OUT if turn(ring[j - 1], a, b) else CORNER_IN
            m1 = CORNER_OUT if turn(a, b, ring[(j + 2) % n]) else CORNER_IN
            mid = (a[0] + ex * L / 2 + nx * .05, a[1] + ey * L / 2 + ny * .05)
            street = street_ahead(mid[0], mid[1], nx, ny)
            out.append(dict(a=a, e=(ex, ey), n=(nx, ny), L=L, m0=m0, m1=m1, street=street, used=[]))
        walls[ci] = out
        return out

    def place_on(ci, p, w0):
        """Put a front of width w0 on building ci, as near the place as a free street-facing stretch allows."""
        best = None
        for wall in edges_of(ci):
            span = wall["L"] - wall["m0"] - wall["m1"]
            scale = 1.0 if span >= w0 else span / w0
            if scale < 0.8:
                continue
            w = w0 * scale
            ax, ay = wall["a"]; ex, ey = wall["e"]
            t = (p.x - ax) * ex + (p.y - ay) * ey
            lo, hi = wall["m0"] + w / 2, wall["L"] - wall["m1"] - w / 2
            # the free position nearest t
            cands = [min(max(t, lo), hi)] + [s for u0, u1 in wall["used"] for s in (u0 - GAP - w / 2, u1 + GAP + w / 2)]
            free = [c for c in cands if lo - 1e-6 <= c <= hi + 1e-6 and all(c + w / 2 + GAP <= u0 or c - w / 2 - GAP >= u1 for u0, u1 in wall["used"])]
            if not free:
                continue
            c = min(free, key=lambda c: abs(c - t))
            x, y = ax + ex * c, ay + ey * c
            score = math.hypot(p.x - x, p.y - y) + (0 if wall["street"] else 30)
            if best is None or score < best[0]:
                best = (score, wall, c, w, scale)
        return best

    fronts = []   # (x, y, heading, model, scale, flags)
    counts = defaultdict(int)
    # Type models first, so a placeholder never takes the wall a named type needs; then by name, then id.
    places.sort(key=lambda p: (p["model"].startswith("placeholder"), not p["name"], p["oid"]))
    for p in places:
        model = p["model"]
        if p["level"] is not None and p["level"] >= 1:
            counts["upper floor"] += 1
            continue
        if p["level"] is not None and p["level"] < 0 and model.startswith("placeholder"):
            model = "placeholder_3"   # a basement shop: the window at pavement level
        pt = p["pt"]
        hits = [i for i in all_tree.query(pt, predicate="within")]
        if model in STANDALONE and not hits:
            near = all_tree.query(pt.buffer(5 if model == "kiosk" else 12), predicate="intersects")
            if len(near):
                counts["standalone: buildings in the way"] += 1
                continue
            # face the nearest street, and keep the footprint off it
            ri = road_tree.nearest(pt)
            road, half = roads[ri]
            q = road.interpolate(road.project(pt))
            d = pt.distance(q)
            if d < .5 or d > 60:
                counts["standalone: no street"] += 1
                continue
            nx, ny = (q.x - pt.x) / d, (q.y - pt.y) / d
            depth = {"kiosk": 1.6, "fuel_station": 8.5, "place_of_worship": 3}[model]
            need = half + 1 + depth
            x, y = (pt.x, pt.y) if d >= need else (q.x - nx * need, q.y - ny * need)
            foot = Polygon([(x + nx * u + ny * v, y + ny * u - nx * v) for u, v in
                            [(-depth, -depth * 1.4), (depth, -depth * 1.4), (depth, depth * 1.4), (-depth, depth * 1.4)]])
            if len(all_tree.query(foot, predicate="intersects")) or any(roads[i][0].distance(Point(x, y)) < roads[i][1] / 2 + depth * .9
                                                                       for i in road_tree.query(foot.buffer(8))):
                counts["standalone: no room"] += 1
                continue
            fronts.append((x, y, (nx, ny), M[model], 1.0, 0))
            counts["standalone " + model] += 1
            continue
        if model == "place_of_worship":
            if p["building"]:
                counts["church building"] += 1
                continue
            model = "place_of_worship_front"
        if model in ("kiosk", "fuel_station"):
            model = "placeholder_%d" % (1 + p["oid"] % 5)
        # the building: the one round the place, else the nearest within NEAR_BUILDING
        ci = None
        inside_capable = [i for i in cap_tree.query(pt, predicate="within")]
        if inside_capable:
            ci = min(inside_capable, key=lambda i: capable[i][1].area)
        elif hits:
            counts["inside a building without fronts"] += 1
            continue
        else:
            near = cap_tree.query(pt.buffer(NEAR_BUILDING), predicate="intersects")
            if len(near):
                ci = min(near, key=lambda i: capable[i][1].distance(pt))
        if ci is None:
            counts["no building"] += 1
            continue
        got = place_on(ci, pt, width[model])
        if not got:
            counts["no free wall"] += 1
            continue
        score, wall, c, w, scale = got
        wall["used"].append((c - w / 2, c + w / 2)); wall["used"].sort()
        x, y = wall["a"][0] + wall["e"][0] * c, wall["a"][1] + wall["e"][1] * c
        flags = 0
        st = wall["street"]
        if st and st[0] - st[1] >= 4.2:
            flags |= 1   # pavement deep enough for tables, crates or trolleys
        fronts.append((x, y, wall["n"], M[model], scale, flags))
        counts["front " + model] += 1

    # pack per zoom-14 tile
    tiles = defaultdict(list)
    for x, y, (nx, ny), m, scale, flags in fronts:
        lon, lat = lonlat(x, y)
        fx = (lon + 180) / 360 * 2 ** Z
        fy = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * 2 ** Z
        tx, ty = int(fx), int(fy)
        heading = math.atan2(-ny, nx) % (2 * math.pi)   # east/south plane
        tiles[f"{tx}/{ty}"].append(struct.pack("<HHHBBBx", min(65535, int((fx - tx) * 65536)), min(65535, int((fy - ty) * 65536)),
                                               int(round(heading / (2 * math.pi) * 65536)) % 65536, m,
                                               max(0, min(255, round((scale - .75) * 400))), flags))
    table = {}
    for key in sorted(tiles, key=lambda k: tuple(map(int, k.split("/")))):
        raw = struct.pack("<I", len(tiles[key])) + b"".join(tiles[key])
        table[key] = base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode("ascii")
    OUT.write_text("  // Shop fronts for the 3D view, per zoom-14 tile. Generated by tools/shop_data.py from OpenStreetMap (ODbL)"
                   " and the building tiles; do not edit by hand.\n"
                   "  // Models: " + ", ".join(f"{i} {m}" for i, m in enumerate(MODELS)) + ".\n"
                   "  var sofiaShopTiles = " + json.dumps(table, separators=(",", ":")) + ";\n", encoding="utf-8")
    for k in sorted(counts, key=lambda k: -counts[k]):
        print(f"{counts[k]:6d}  {k}")
    print(len(fronts), "fronts in", len(table), "tiles,", OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
