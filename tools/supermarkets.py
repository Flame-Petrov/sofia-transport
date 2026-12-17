"""Fit low-rise grocery halls to mapped footprints in the offline city compiler."""
from collections import Counter
from dataclasses import dataclass
import math
import re

from shapely import Polygon, STRtree, difference


# The sign order matches the six additional sheets in city-materials.js.
# Cladding, fascia, secondary trim, canopy depth, maximum portal width.
DESIGNS = (
    ('eeeade', '247664', 'daa05b', 2.6, 15),   # market
    ('ebeae3', '164c92', 'ffcb28', 3.2, 17),   # Lidl
    ('f6edda', 'ffca24', 'cb2833', 3.0, 16),   # Billa
    ('f1f0eb', 'cf2537', 'ffffff', 4.1, 25),   # Kaufland
    ('48515a', 'b92037', 'eed9ab', 3.6, 20),   # Fantastico
    ('ebe8df', '177253', 'f09936', 2.5, 14),   # T Market
)
CHAINS = (('lidl','лидл'), ('billa','билла','била'), ('kaufland','кауфланд'),
          ('fantastico','фантастико'), ('tmarket','тмаркет'))


def design_for(place):
    for label in (place.get('brand',''), place['name']):
        key = re.sub(r'[\W_]+', '', label.casefold())
        for i, aliases in enumerate(CHAINS, 1):
            if key in aliases:
                return i
    return 0


def eligible(tags, props, area, place):
    # A POI near a shopping centre or on a residential ground floor is a tenant.
    # Only a low, dedicated commercial footprint can become an entire food store.
    if tags.get('building','yes') not in ('retail','supermarket','commercial','yes'):
        return False
    if tags.get('shop') not in (None,'supermarket') or tags.get('amenity') or tags.get('office'):
        return False
    if props['render_min_height'] or not 4 <= props['render_height'] <= 12 or area < 600:
        return False
    if place['level'] not in (None,0) or place['model'] != 'supermarket':
        return False
    explicit = tags.get('shop')=='supermarket' or tags.get('building')=='supermarket'
    if not explicit and (area > 8500 or props['render_height'] > 9 or tags.get('building')=='commercial'):
        return False
    if not explicit and not design_for(place) and area > 3000:
        return False
    return not any(word in place['name'].casefold() for word in ('mall','търговски център','китайски магазин'))


@dataclass(frozen=True)
class Store:
    design: int
    edge: int
    center: float
    width: float
    depth: float
    new_door: bool


def assign(ground, tree, layout, places, entries, tags, street_ahead):
    """Find an entrance on a clear wall. Never move an existing shop or lobby."""
    doors = STRtree([pt for pt,kind in entries if kind=='lobby'])
    for place in places:
        if place['model'] != 'supermarket':
            continue
        hits = tree.query(place['pt'], predicate='within')
        if not len(hits):
            continue
        i = min(hits, key=lambda k: (ground[k][1].area,ground[k][0]))
        fid,poly,p,part,typ = ground[i]
        if typ not in (11,17,9) or not eligible(tags.get(fid,{}),p,poly.area,place):
            continue
        if part in p.get('stores',{}):
            continue
        slots = layout.get((fid,part),{})
        design = design_for(place)
        depth, max_width = DESIGNS[design][-2:]
        candidates = []
        # Coordinates have north positive here. The exterior is clockwise after
        # the shop planner's Y flip. Edge indices are shared with the city mesh.
        points = list(poly.exterior.coords)
        for j,(a,b) in enumerate(zip(points,points[1:])):
            length = math.dist(a,b)
            if length < 7:
                continue
            dx,dy = (b[0]-a[0])/length,(b[1]-a[1])/length
            nx,ny = -dy,dx
            def at(x,d):
                return a[0]+x*dx+d*nx, a[1]+x*dy+d*ny

            existing = slots.get(j,())
            uses = [(4 if kind=='supermarket' else 3,(lo+hi)*length/2)
                    for lo,hi,kind,_ in existing if kind in ('supermarket','lobby')]
            if not existing:
                uses.append((1,length/2))
                for k in sorted(doors.query(Polygon([at(0,-1),at(length,-1),at(length,1),at(0,1)]),predicate='intersects')):
                    point = doors.geometries[k]
                    uses.append((3,(point.x-a[0])*dx+(point.y-a[1])*dy))
            for priority,x in uses:
                x = min(length-3.5,max(3.5,x))
                width = min(max_width,2*min(x,length-x)-.45)
                street = street_ahead(*at(x,.05),nx,ny)
                reach = min(depth,max(.9,street[0]-street[1]-.25)) if street else depth
                # Avoid a wing of the same hall or an adjacent building.
                for scale in (1.,.68,.4):
                    r = width*.5*scale
                    footprint = Polygon([at(x-r,.1),at(x+r,.1),at(x+r,reach),at(x-r,reach)])
                    if not len(tree.query(footprint,predicate='intersects')):
                        break
                else:
                    continue
                if r < 3:
                    continue
                rank = (priority, bool(street), r, length, -j)
                candidates.append((rank,Store(design,j,x/length,2*r,reach,not existing)))
        if candidates:
            store = max(candidates,key=lambda item:item[0])[1]
            p.setdefault('stores',{})[part] = store


def resolve_overlaps(tiles, layout):
    """Keep the original IDs, but never draw a parent wall over a supermarket part."""
    refs = [(items,i) for items in tiles.values() for i,item in enumerate(items)
            if not item[3]['render_min_height']]
    tree = STRtree([items[i][2] for items,i in refs])
    occupied = {fid for fid,part in layout}
    counts = Counter()
    for items,i in refs:
        _,fid,poly,p,*_ = items[i]
        if not p.get('stores'):
            continue
        cuts = []
        for k in tree.query(poly,predicate='intersects'):
            others,j = refs[k]
            _,other,parent,q,*_ = others[j]
            if other==fid or poly.intersection(parent).area < .01*poly.area:
                continue
            # Some OSM buildings have a complete outline AND a ground-level part
            # covering the sales floor. Only trim unoccupied, low parent shells.
            if (other in occupied or q.get('stores') or q['render_height']>p['render_height']
                    or not parent.covers(poly) or not .7*parent.area < poly.area < parent.area):
                break
            rest = difference(parent,poly,grid_size=1)
            if rest.is_empty or not rest.area:
                break
            cuts.append((others,j,rest))
        else:
            for others,j,rest in cuts:
                old=others[j]
                others[j]=(*old[:2],rest,*old[3:])
            counts.update(store.design for store in p['stores'].values())
            continue
        # A shop under a tower, or inside a second occupied shell, stays a tenant.
        del p['stores']
    print('Supermarket halls',sum(counts.values()),dict(sorted(counts.items())),flush=True)


# Permanent faces use the same indexed city mesh as the roof. Only small
# fittings such as vents and bollards use the distance-scaled box instances.
PANEL, SOLAR, GLASS, DOORS, SHUTTER, LOUVRE, SOLID = range(238,245)
STEEL = (54,66,76)
ALUMINIUM = (181,190,192)
LIGHT = (247,245,232)


def palette(store):
    return tuple(tuple(bytes.fromhex(c)) for c in DESIGNS[store.design][:3])


def frontage(store, ring, height, face, box):
    """Build the projecting entrance, lintel and sign in the chosen wall's frame."""
    a,b = ring[store.edge],ring[(store.edge+1)%len(ring)]
    length = math.dist(a,b)
    dx,dy = (b[0]-a[0])/length,(b[1]-a[1])/length
    angle = math.atan2(-dx,dy)
    design,depth = store.design,store.depth
    _,accent,trim = palette(store)
    half = store.width/2
    top = min(5.35,max(4.05,height*.8))
    sill = top+.46

    def pt(x,d):
        x += length*store.center
        return a[0]+x*dx+d*dy,a[1]+x*dy-d*dx

    def block(l,r,back,front,z,h,c,flag=SOLID):
        # Back meets the shell. Side returns and horizontal caps stay closed
        # when seen across the street, from underneath, or from the roof.
        p,q,u,v = pt(l,front),pt(r,front),pt(r,back),pt(l,back)
        face(p,q,z,z+h,angle,c,flag)
        face(q,u,z,z+h,angle+math.pi/2,c,SOLID)
        face(v,p,z,z+h,angle-math.pi/2,c,SOLID)
        if back>0 or z+h>height:
            face(u,v,max(z,height) if back<=0 else z,z+h,angle+math.pi,c,SOLID)
        for level,normal in ((z,247),(z+h,246)):
            face(p,q,level,level,angle,c,normal,(v,u))

    # Broad cantilever with pale soffit and a contrasting edge. The sign
    # bridges the porch on deep halls and sits against the wall on compact ones.
    block(-half,half,0,depth,top,.32,STEEL if design in (1,4) else accent)
    block(-half,half,0,depth+.08,top+.32,.14,trim)
    if depth>1.55:
        for side in (-1,1):
            x = side*(half-.37)
            wide = .44 if design in (2,3,5) else .23
            block(x-wide/2,x+wide/2,depth-.53,depth-.18,0,top,accent if design in (2,3) else STEEL)
    if store.new_door:
        # Tall glazing already forms the rest of the front. Frame the automatic doors.
        w = min(2.85,half-.8)
        block(-w,w,0,.32,0,top,STEEL,DOORS)
        block(-w-.2,w+.2,0,.48,top-.24,.24,accent)
    # Five chain-specific silhouettes and a timber-trimmed neighbourhood hall.
    sign_w = min(half-.48,(4.9,3.55,4.0,6.65,7.3,5.1)[design])
    sign_h = min(2.75,sign_w*(.62 if design in (1,2) else .43))
    front = .68 if design in (0,1,4) else depth-.08
    if design==1:
        # Pitched aluminium pediment over a blue recessed sign.
        ridge = sill+sign_h+1.05
        for side in (-1,1):
            l,r = (-half,0) if side<0 else (0,half)
            h0,h1 = (sill+.45,ridge) if side<0 else (ridge,sill+.45)
            face(pt(l,.45),pt(r,.45),sill,(h0,h1),angle,STEEL,SOLID)
            face(pt(r,0),pt(l,0),sill,(h1,h0),angle+math.pi,STEEL,SOLID)
            face(pt(l,.55),pt(r,.55),(h0,h1),(h0,h1),angle,ALUMINIUM,246,(pt(l,0),pt(r,0)))
        block(-sign_w,sign_w,.45,front,sill,sign_h,accent,232+design)
    else:
        if design in (3,4):
            # Red tower on the hypermarket, fluted screen on the dark hall.
            span = min(half,sign_w+1.05)
            block(-span,span,0,front-.24,sill,sign_h+.44,accent if design==3 else STEEL,
                  SOLID if design==3 else LOUVRE)
        elif design==2:
            block(-half+.28,half-.28,.08,front-.27,sill,sign_h*.72,accent)
        else:
            for side in (-1,1):
                for j in range(4):
                    x = side*(sign_w+.32+j*.32)
                    if x+.11<half and x-.11>-half:
                        block(x-.085,x+.085,0,.55,sill,sign_h*.84,trim)
        block(-sign_w,sign_w,front-.21,front,sill,sign_h,accent,232+design)
    if depth>2.2:
        for i in (-2,-1,1,2):
            box(*pt(i*half*.33,depth-.14),0,angle,.17,.17,.83,0,trim)


def roof(store, ring, holes, height, face, box):
    """Fit service equipment, rooflights and solar rows entirely inside the roof."""
    poly = Polygon(ring,holes)
    a,b = max(zip(ring,ring[1:]+ring[:1]),key=lambda e:math.dist(*e))
    length = math.dist(a,b)
    dx,dy = (b[0]-a[0])/length,(b[1]-a[1])/length
    angle = math.atan2(-dx,dy)
    # Walk a grid aligned to the long wall, including on L-shaped footprints.
    xs = [(x-a[0])*dx+(y-a[1])*dy for x,y in ring]
    ys = [(x-a[0])*(-dy)+(y-a[1])*dx for x,y in ring]
    def at(x,y):
        return a[0]+dx*x-dy*y,a[1]+dy*x+dx*y
    for row in range(int((max(ys)-min(ys))/6)):
        y=min(ys)+3.6+row*6
        for col in range(int((max(xs)-min(xs))/10)):
            x=min(xs)+5.5+col*10
            p,q,r,s=at(x-4,y-1.6),at(x+4,y-1.6),at(x+4,y+1.6),at(x-4,y+1.6)
            if not poly.contains(Polygon((p,q,r,s))):
                continue
            if row%4==0:
                if col%3==0:
                    for offset in (-1.9,1.9):
                        box(*at(x+offset,y),height,angle,3.1,2.1,1.02,3,ALUMINIUM)
                else:
                    box(*at(x,y),height,angle,6.4,1.28,.39,3,LIGHT)
            elif store.design in (1,3,4) or row%3==1:
                # The solar table rises towards the rear. Leave open service aisles.
                face(p,q,height+.12,height+.55,angle,(43,65,84),SOLAR,(s,r))
                face(r,s,height,height+.55,angle+math.pi,STEEL,SOLID)
                face(q,r,height,(height+.12,height+.55),angle+math.pi/2,STEEL,SOLID)
                face(s,p,height,(height+.55,height+.12),angle-math.pi/2,STEEL,SOLID)
