"""Plan commercial bays and street entrances on the city compiler's whole footprints.

Run prepare_city.py with the Sofia extract to generate both tile sets. The compatibility
entry point here does the same. All layout coordinates are in the same Mercator grid
as the compiled city, scaled to local metres with north positive for street searches.
"""
import base64, gzip, json, math, re, struct, sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import osmium
import shapely
import supermarkets
from shapely import wkb
from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

SITE = Path(__file__).resolve().parent.parent
OUT = SITE / "src/features/view3d/shop-tiles.js"
MANIFEST = SITE / "models/shops/manifest.json"
Z = 14
CENTER = (23.3219, 42.6977)
GRID = 4096 * (1 << Z)
UNIT = math.tau * 6371008.8 * math.cos(math.radians(CENTER[1])) / GRID
X0 = (CENTER[0]+180)/360 * GRID
Y0 = (1-math.asinh(math.tan(math.radians(CENTER[1])))/math.pi)*GRID/2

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
GAP = 0.38              # between two fronts on one wall
SKIP_STYLES = {"garage", "church", "house"}   # sheds, churches and houses (house models replace their walls)


def local(lon, lat):
    return (((lon+180)/360*GRID-X0)*UNIT,
            (Y0-(1-math.asinh(math.tan(math.radians(lat)))/math.pi)*GRID/2)*UNIT)


def local_array(coords):
    x = ((coords[:,0]+180)/360*GRID-X0)*UNIT
    y = (Y0-(1-np.arcsinh(np.tan(np.radians(coords[:,1])))/math.pi)*GRID/2)*UNIT
    return np.column_stack([x,y])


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


def free_intervals(wall):
    """Corner returns, piers, apartment doors and service openings are hard limits."""
    left = wall["m0"]
    for start,end,*_ in sorted(wall["used"]):
        if start-GAP > left:
            yield left, start-GAP
        left = max(left,end+GAP)
    if left < wall["L"]-wall["m1"]:
        yield left,wall["L"]-wall["m1"]


def fit(wall, target, width):
    best = None
    for lo,hi in free_intervals(wall):
        size = min(width,hi-lo)
        if size < width*.8:
            continue
        center = min(max(target,lo+size/2),hi-size/2)
        score = abs(target-center)+(width-size)*.8
        if best is None or score<best[0]:
            best = score,center,size
    return best and best[1:]


def reserve(wall, center, width, use):
    left,right = center-width/2,center+width/2
    if any(left>=lo-1e-6 and right<=hi+1e-6 for lo,hi in free_intervals(wall)):
        wall["used"].append((left,right,use,0))
        return True
    return False


def read_osm(path):
    places, roads, entries = [], [], []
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
        if o.is_node() and o.location.valid():
            garage = t.get('amenity')=='parking_entrance' or t.get('entrance')=='garage'
            if garage or t.get('entrance') in ('main','staircase','home'):
                entries.append((Point(local(o.location.lon,o.location.lat)), 'garage' if garage else 'lobby'))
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
            g = shapely.transform(g, local_array)
            pt, area, is_building = g.representative_point(), g, t.get("building") not in (None, "no")
        places.append(dict(pt=pt, area=area, model=model, level=level_of(t), building=is_building,
                           name=t.get("name", ""), brand=t.get("brand", ""), oid=oid, kind="n" if o.is_node() else "a"))
    return places, roads, entries


MANIFEST_DATA = {m["id"]: m for m in json.loads(MANIFEST.read_text(encoding="utf-8"))}


def storefront_run(slots, length):
    """Share short leftovers between neighbouring storefronts, leaving regular piers.

    Slot endpoints are fractions along this wall. An entrance, basement light,
    corner or a long stretch of unrelated wall always breaks the run.
    """
    fixed = {'garage','lobby','placeholder_3'}
    result = list(slots)
    i = 0
    while i < len(slots):
        j = i+1
        if slots[i][2] not in fixed:
            while (j<len(slots) and slots[j][2] not in fixed
                   and (slots[j][0]-slots[j-1][1])*length<4.6):
                j += 1
        if j-i>1:
            group=slots[i:j]
            span=(group[-1][1]-group[0][0])*length
            widths=[(hi-lo)*length for lo,hi,_,_ in group]
            factor=min(1.28,(span-.68*(len(group)-1))/sum(widths))
            if factor>1:
                pier=(span-sum(widths)*factor)/(len(group)-1)
                cursor=group[0][0]
                adjusted=[]
                for (lo,hi,model,flags),width in zip(group,widths):
                    end=cursor+width*factor/length
                    if abs(cursor+end-lo-hi)*length>4.8:
                        break
                    adjusted.append((cursor,end,model,flags))
                    cursor=end+pier/length
                if len(adjusted)==len(group):
                    result[i:j]=adjusted
        i=j
    return result


def plan(path, tiles, surfaces, tags):
    """Return a layout by (feature, polygon, edge) and independent street objects."""
    ground = []
    for _,items in sorted(tiles.items()):
        for _,fid,geom,props,typ,*_ in items:
            if props['render_min_height']:
                continue
            for part,poly in enumerate(surfaces(geom)):
                # Preserve the exact edge order that compile_tile uses, including
                # edges made by reuniting pieces either side of a tile border.
                poly = shapely.orient_polygons(poly)
                local_poly = shapely.transform(poly,lambda xy:(xy-[X0,Y0])*[UNIT,-UNIT])
                ground.append((fid,local_poly,props,part,typ))
    capable = [p for p in ground if p[2]['render_height']>=MIN_HEIGHT and p[2]['style'] not in SKIP_STYLES]
    places,roads,entries = read_osm(path)
    print(len(places),"places,",len(entries),"mapped entrances",flush=True)
    layout = defaultdict(dict)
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

    # Work out usable street edges only for buildings with a nearby shop or entrance.
    walls = {}

    def edges_of(ci):
        if ci in walls:
            return walls[ci]
        fid, poly, props, part, typ = capable[ci]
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
            out.append(dict(edge=j, a=a, e=(ex, ey), n=(nx, ny), L=L, m0=m0, m1=m1, street=street, used=[]))
        # Mark the same longest edge as the mesh builder. A mapped doorway
        # takes precedence over a synthetic apartment lobby.
        if out:
            longest = max(range(n),key=lambda j:math.dist(ring[j],ring[(j+1)%n]))
            for wall in out:
                wall["main"] = wall["edge"]==longest
        walls[ci] = out
        return out

    # Reserve mapped entrances before fitting a single business. A parking
    # entrance out on a driveway is not evidence of an opening in a building.
    for pt,kind in sorted(entries,key=lambda e:e[1]):
        best = None
        for ci in cap_tree.query(pt.buffer(1.25),predicate='intersects'):
            for w in edges_of(ci):
                dx,dy=pt.x-w['a'][0],pt.y-w['a'][1]
                ex,ey=w['e']
                c=dx*ex+dy*ey
                dist=abs(dx*ey-dy*ex)
                if 0<=c<=w['L'] and dist<=1.25 and (best is None or dist<best[0]):
                    best=dist,w,c
        if best:
            _,w,c=best
            size=3.45 if kind=='garage' else 2.25
            c=min(w['L']-w['m1']-size/2,max(w['m0']+size/2,c))
            reserve(w,c,size,kind)

    prepared=set()
    def place_on(ci, p, w0):
        best = None
        candidates = edges_of(ci)
        if ci not in prepared:
            prepared.add(ci)
            typ = capable[ci][4]
            if typ in (0,1,2,3,4,5,7,8,9,10,13,14,15,16) and not any(
                    slot[2]=='lobby' for w in candidates for slot in w['used']):
                for w in candidates:
                    if w['main'] and w['L']>=5:
                        reserve(w,w['L']/2,2.4,'lobby')
        for wall in candidates:
            ax,ay=wall["a"]
            ex,ey=wall["e"]
            t=(p.x-ax)*ex+(p.y-ay)*ey
            found=fit(wall,t,w0)
            if found:
                c,w=found
                score=math.hypot(p.x-ax-ex*c,p.y-ay-ey*c)+(0 if wall["street"] else 30)+(w0-w)*.8
                if best is None or score<best[0]:
                    best=score,wall,c,w
        return best

    fronts = []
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
            fronts.append(((X0+x/UNIT)/4096,(Y0-y/UNIT)/4096,math.atan2(-ny,nx),model,1.,1.,0,0))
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
        # A low basement window is appropriate only with actual level data.
        if model=="placeholder_3" and (p["level"] is None or p["level"]>=0):
            model="placeholder_1"
        got = place_on(ci, pt, MANIFEST_DATA[model]["width"])
        if not got:
            counts["no free wall"] += 1
            continue
        score,wall,c,w = got
        flags = 0
        st = wall["street"]
        if st and st[0] - st[1] >= 4.2:
            flags |= 1   # pavement deep enough for tables, crates or trolleys
        wall['used'].append((c-w/2,c+w/2,model,flags))
        counts["fronts"] += 1

    for ci,edges in walls.items():
        fid,_,_,part,_=capable[ci]
        for wall in edges:
            slots=sorted(wall['used'])
            if not slots:
                continue
            length=wall['L']
            layout[fid,part][wall['edge']]=[(l/length,r/length,k,f) for l,r,k,f in slots]
            for l,r,k,f in slots:
                if k in ('lobby','garage'):
                    counts[k]+=1
    print("Ground floors",len(layout),dict(counts),flush=True)
    supermarkets.assign(ground, all_tree, layout, places, entries, tags, street_ahead)
    return layout,fronts


def write_tiles(fronts):
    # Position, outward direction, model, width, flags, height and building ID.
    # An owner of zero denotes an independent kiosk, fuel station or chapel.
    tiles=defaultdict(list)
    for fx,fy,angle,model,sx,sy,flags,owner in fronts:
        tx,ty=int(fx),int(fy)
        tiles[f"{tx}/{ty}"].append(struct.pack("<HHHBBBBd",int((fx-tx)*65536),int((fy-ty)*65536),
            round(angle/math.tau*65536)%65536,M[model],max(0,min(255,round((sx-.75)*400))),
            flags,round(sy*200),owner))
    table = {}
    for key in sorted(tiles, key=lambda k: tuple(map(int, k.split("/")))):
        raw = struct.pack("<I", len(tiles[key])) + b"".join(tiles[key])
        table[key] = base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode("ascii")
    OUT.write_text("  // Shop fronts for the 3D view, per zoom-14 tile. Generated by tools/shop_data.py from OpenStreetMap (ODbL)"
                   " and the building tiles; do not edit by hand.\n"
                   "  // Models: " + ", ".join(f"{i} {m}" for i, m in enumerate(MODELS)) + ".\n"
                   "  var sofiaShopTiles = " + json.dumps(table, separators=(",", ":")) + ";\n", encoding="utf-8")
    print(len(fronts), "fronts in", len(table), "tiles,", OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    from prepare_city import build
    build(sys.argv[1])
