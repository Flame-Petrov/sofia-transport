"""Fit metro access buildings, parking garages and surface bays to the city tile grid."""
from collections import Counter
from dataclasses import dataclass, field
import math

import numpy as np
import osmium
import shapely as sh

import prepare_roads as roads
from shop_data import X0, Y0, UNIT, local, local_array


@dataclass
class Survey:
    halls: dict = field(default_factory=dict)
    stations: dict = field(default_factory=dict)
    entrances: dict = field(default_factory=dict)
    stairs: dict = field(default_factory=dict)
    lots: list = field(default_factory=list)
    spaces: list = field(default_factory=list)
    obstacles: list = field(default_factory=list)
    paths: list = field(default_factory=list)
    garages: set = field(default_factory=set)
    ramps: dict = field(default_factory=dict)


def point(lon,lat):
    x,y=local(lon,lat)
    return x,-y


def read(path):
    """Local metres, east/south positive like the city renderer."""
    data=Survey()
    factory=osmium.geom.WKBFactory()
    for obj in osmium.FileProcessor(path).with_areas().with_locations():
        t=obj.tags
        rail=t.get('railway')
        amenity=t.get('amenity')
        if obj.is_node():
            if not obj.location.valid():
                continue
            if rail=='subway_entrance':
                data.entrances[obj.id]=(point(obj.location.lon,obj.location.lat),t.get('highway')=='elevator')
            elif t.get('station')=='subway' or rail=='station' and t.get('subway')=='yes':
                data.stations[obj.id]=point(obj.location.lon,obj.location.lat)
            elif amenity=='parking_entrance' and t.get('parking')=='underground' and t.get('access') not in ('private','no'):
                data.ramps[obj.id]=point(obj.location.lon,obj.location.lat)
            elif t.get('natural')=='tree':
                data.paths.append(sh.Point(point(obj.location.lon,obj.location.lat)).buffer(1.05,quad_segs=2))
        elif obj.is_way():
            road=t.get('highway')
            path_only=road in ('steps','cycleway','footway','path')
            if not (path_only or road in roads.WIDTH or rail in ('rail','subway','light_rail','tram')):
                continue
            if len(obj.nodes)<2 or any(not n.location.valid() for n in obj.nodes):
                continue
            if road=='steps':
                for a,b in ((obj.nodes[0],obj.nodes[1]),(obj.nodes[-1],obj.nodes[-2])):
                    x,y=point(a.lon,a.lat)
                    u,v=point(b.lon,b.lat)
                    data.stairs[a.ref]=math.atan2(y-v,x-u)
            if t.get('tunnel') not in (None,'no') or t.get('layer','0').startswith('-') or t.get('indoor')=='yes':
                continue
            line=sh.LineString([point(n.lon,n.lat) for n in obj.nodes])
            if path_only or road=='pedestrian':
                data.paths.append(line.buffer(1.1,quad_segs=2))
                continue
            if road in roads.WIDTH:
                one=t.get('oneway') in ('yes','1','-1','true') or t.get('junction')=='roundabout'
                width=roads.number(t.get('width')) or (roads.number(t.get('lanes')) or 0)*roads.LANE or roads.WIDTH[road][int(one)]
            else:
                width=5.5
            data.obstacles.append(line.buffer(min(15,max(1.5,width/2))+.35,quad_segs=2))
        elif obj.is_area():
            fid=obj.orig_id()*10+(2 if obj.from_way() else 3)
            kind=t.get('building')
            if kind in ('subway_station','transportation','roof'):
                data.halls[fid]=kind
            if t.get('parking')=='underground' or t.get('location')=='underground' or (
                    t.get('layer','0').startswith('-') and t.get('location')!='surface'):
                continue
            if kind=='parking' or t.get('parking')=='multi-storey':
                data.garages.add(fid)
            elif amenity in ('parking','parking_space') and kind in (None,'no') and t.get('parking') in (None,'surface'):
                try:
                    g=sh.transform(sh.from_wkb(factory.create_multipolygon(obj)),lambda xy:local_array(xy)*[1,-1])
                except (RuntimeError,ValueError):
                    continue
                if not g.is_valid:
                    g=sh.make_valid(g)
                if amenity=='parking_space':
                    if 7<g.area<23:
                        data.spaces.append(g)
                elif g.area>=100 and t.get('access')!='no':
                    data.lots.append((fid,g))
    return data


def frame(x,y,angle):
    """Local coordinates along the facade and towards the street."""
    nx,ny=math.cos(angle),math.sin(angle)
    return lambda u,v:(x-ny*u+nx*v,y+nx*u+ny*v)


def rect(x,y,angle,w,d):
    at=frame(x,y,angle)
    return sh.Polygon([at(i*w/2,j*d/2) for i,j in ((-1,-1),(1,-1),(1,1),(-1,1))])


def axis(poly):
    """A heading perpendicular to the long side of the minimum bounding box."""
    ring=list(poly.minimum_rotated_rectangle.exterior.coords)
    a,b,c=ring[:3]
    width,depth=math.dist(a,b),math.dist(b,c)
    if depth>width:
        width,depth=depth,width
        a,b=b,c
    return math.atan2(a[0]-b[0],b[1]-a[1]),width,depth


def bay_rows(poly,spaces,blocked):
    """Respect individual mapped stalls. Otherwise fit rows in pairs around 6 m aisles."""
    marked=[]
    for k in sorted(spaces.query(poly,predicate='contains')):
        bay=spaces.geometries[k]
        a,d,w=axis(bay)
        if 2.15<=w<=3.9 and 4.3<=d<=6.5:
            x,y=bay.centroid.coords[0]
            row=(x,y,a+math.pi/2,1,w-.08,d-.08)
            footprint=rect(x,y,row[2],row[4],row[5])
            if poly.contains(footprint) and not len(blocked.query(footprint,predicate='intersects')):
                marked.append(row)
    if marked:
        return marked
    a,w,d=axis(poly)
    pitch=2.65
    n=int((w-.5)/pitch)
    if d<5.4 or n<2:
        return []
    at=frame(*poly.minimum_rotated_rectangle.centroid.coords[0],a)
    rows=[]
    # Test leading and trailing alignments. Keep the one with more clear bays.
    for flip in (1,-1):
        trial=[]
        for r in range(2*math.ceil(d/16.4)):
            y=2.8+16.4*(r//2)+11.2*(r%2)
            if y+2.55>d:
                break
            v=flip*(y-d/2)
            centers=np.arange(n)*pitch-(n-1)*pitch/2
            outlines=sh.polygons(np.stack([np.column_stack(at(centers+i*pitch/2,v+j*2.52))
                                           for i,j in ((-1,-1),(1,-1),(1,1),(-1,1))],axis=1))
            free=sh.contains(poly,outlines)
            free[blocked.query(outlines,predicate='intersects')[0]]=False
            starts,ends=np.nonzero(np.diff(np.r_[False,free,False]))[0].reshape(-1,2).T
            for start,end in zip(starts,ends):
                if end-start>=2:
                    mid=(centers[start]+centers[end-1])/2
                    trial.append((*at(mid,v),a+(math.pi if (r%2==1)==(flip==1) else 0),
                                  int(end-start),pitch,5.))
        if sum(b[3] for b in trial)>sum(b[3] for b in rows):
            rows=trial
    return rows


def access(point_xy,heading,elevator,blocked,placed,metro=True):
    """Place a shelter along the mapped stairs, or a marker on cramped pavements."""
    x,y=point_xy
    sizes=[('lift',2.45,2.7)] if elevator else [('vault',4.2,6.6),('stairs',3.2,4.7)]
    if metro:
        for kind,w,d in sizes:
            for angle in (heading,heading+math.pi):
                cx,cy=frame(x,y,angle)(0,.45-d/2)
                g=rect(cx,cy,angle,w,d)
                if not len(blocked.query(g,predicate='intersects')) and not any(g.intersects(o) for o in placed):
                    return kind,g,angle
    # Never place an object on a rail, a carriageway or inside another building.
    for radius in ((0,1.4,2.8,4.2,6.) if metro else (2.8,4.1,5.6)):
        for i in range(8):
            a=heading+i*math.pi/4
            cx,cy=x+math.cos(a)*radius,y+math.sin(a)*radius
            g=rect(cx,cy,heading,1.5,.6)
            if not len(blocked.query(g,predicate='intersects')) and not any(g.intersects(o) for o in placed):
                return ('marker' if metro else 'ramp'),g,heading
    return None


def plan(data,tiles,layout):
    """Assign halls to real shells. Standalone sites get negative, non-building IDs."""
    origin=np.array([X0,Y0])
    buildings=[]
    stations=sh.STRtree([sh.Point(xy) for xy in data.stations.values()])
    stats=Counter()
    for items in tiles.values():
        for _,fid,shape,p,*_ in items:
            if p['render_min_height']>=4:
                continue
            g=sh.transform(shape,lambda xy:(xy-origin)*UNIT)
            buildings.append(g)
            if p['render_min_height'] or p.get('stores'):
                continue
            if fid in data.garages and g.area>=200:
                p['transport']='garage'
            elif (data.halls.get(fid)=='subway_station' or
                  (data.halls.get(fid) in ('transportation','roof') and len(stations.query(g,predicate='contains')))):
                p['transport']='metro'
            if 'transport' in p:
                stats[p['transport']]+=1

    # Vasil Levski's mapped station part already occupies the centre of its
    # outline. Keep the occupied part and remove only the duplicated outer shell.
    by_id={item[1]:(items,j) for items in tiles.values() for j,item in enumerate(items)}
    if 2197384952 in by_id and 147555933 in by_id and (2197384952,0) not in layout:
        outer,j=by_id[2197384952]
        inner,k=by_id[147555933]
        old=outer[j]
        rest=sh.difference(old[2],inner[k][2],grid_size=1)
        if old[3].get('transport')=='metro' and 0<rest.area<old[2].area*.15:
            outer[j]=(*old[:2],rest,*old[3:])
            del old[3]['transport']
            inner[k][3]['transport']='metro'

    def add(fid,kind,g,angle,rows=None):
        shape=sh.transform(g,lambda xy:xy/UNIT+origin)
        x,y=shape.centroid.coords[0]
        tx,ty=int(x//4096),int(y//4096)
        cell=int(y%4096//512)*8+int(x%4096//512)
        site=dict(site=kind,angle=angle,rows=rows,render_height=5,render_min_height=0)
        suffix=1 if kind=='lot' else 2 if kind=='ramp' else 3
        tiles.setdefault((tx,ty),[]).append((cell,-(fid*10+suffix),shape,site,18,0,fid,''))
        stats[kind]+=1
        return site

    placed=[]
    served=set()
    blocked=sh.STRtree(buildings+data.obstacles)
    for fid,(xy,elevator) in sorted(data.entrances.items()):
        station=stations.nearest(sh.Point(xy))
        target=stations.geometries[station]
        a=data.stairs.get(fid,math.atan2(xy[1]-target.y,xy[0]-target.x))
        result=access(xy,a,elevator,blocked,placed)
        if result:
            kind,g,angle=result
            placed.append(g)
            served.add(station)
            add(fid,kind,g,angle)
    stats['stations with access']=len(served)
    for fid,xy in sorted(data.ramps.items()):
        result=access(xy,0,False,blocked,placed,metro=False)
        if result:
            kind,g,angle=result
            placed.append(g)
            add(fid,kind,g,angle)

    blocked=sh.STRtree(buildings+data.obstacles+placed+data.paths)
    spaces=sh.STRtree(data.spaces)
    lots=sorted(data.lots,key=lambda item:(item[1].area,item[0]))
    lot_tree=sh.STRtree([poly for _,poly in lots])
    for i,(fid,poly) in enumerate(lots):
        # Exclude duplicate or nested areas before laying out bays.
        for k in sorted(lot_tree.query(poly,predicate='intersects')):
            if k<i:
                poly=poly.difference(lot_tree.geometries[k])
        if poly.area<100:
            continue
        rows=bay_rows(poly,spaces,blocked)
        if not rows:
            continue
        stats['bays']+=sum(r[3] for r in rows)
        site=add(fid,'lot',poly,0,rows)
        # Give each aisle a paved surface. Clip the pad, not the lot's anchor,
        # around roads, paths, trees, buildings and access structures.
        obstacles=blocked.geometries[blocked.query(poly,predicate='intersects')]
        pad=poly.difference(sh.union_all(obstacles)) if len(obstacles) else poly
        site['paving']=sh.transform(pad.simplify(.09),lambda xy:xy/UNIT+origin)
    print('Transport sites',dict(stats),flush=True)
    return stats


# Special surfaces in the city wall pass. Fittings 5 and 6 form a parked car.
DECK, HALL, METRO, PARK, BAYS, ASPHALT, TREAD, GLASS, LIGHT, PORTAL, SKYLIGHT, GATE = range(218,230)
PLAIN, UP, DOWN = 244,246,247
STEEL=(45,59,72)
SILVER=(195,204,205)
BLUE=(21,76,151)
PAVING=(127,133,140)
TURQUOISE=(41,138,150)
YELLOW=(249,182,52)
PAINT=[(232,233,227),(177,184,190),(145,151,154),(46,56,63),(64,91,128),
       (149,47,44),(193,197,196),(39,50,59),(86,102,107),(235,228,214),(58,108,124)]


def solid(at,angle,face):
    """Rectangular shell with independent front/back decoration and a closed top."""
    def block(x,y,z,w,d,h,c,role=PLAIN,back=PLAIN):
        l,r=x-w/2,x+w/2
        p,q=at(l,y+d/2),at(r,y+d/2)
        u,v=at(l,y-d/2),at(r,y-d/2)
        face(p,q,z,z+h,angle,c,role)
        face(v,u,z,z+h,angle+math.pi,c,back)
        face(q,v,z,z+h,angle+math.pi/2,c,PLAIN)
        face(u,p,z,z+h,angle-math.pi/2,c,PLAIN)
        face(p,q,z+h,z+h,angle,c,UP,(u,v))
        if z>.2:
            face(p,q,z,z,angle,c,DOWN,(u,v))
    return block


def parking_rows(rows,seed,face,box,z=0):
    """Draw a continuous marked surface per run with repeatable sample occupancy."""
    total=sum(n for x,y,a,n,w,d in rows)
    cars=0
    for j,(x,y,a,count,width,depth) in enumerate(rows):
        at=frame(x,y,a)
        l,r=-count*width/2,count*width/2
        t=depth/2
        face(at(l,t),at(r,t),z+.1875,z+.1875,a,PAVING,BAYS,(at(l,-t),at(r,-t)),count)
        for i in range(count):
            # Stable per bay. Leave the first bay for the sign and light post.
            h=((seed*2654435761+j*2246822519+i*3266489917)&0xffffffff)
            h=((h^(h>>16))*0x45d9f3b)&0xffffffff
            if (not i and not j) or h%100>=43 or cars>=72:
                continue
            cx=(i+.5-count/2)*width
            cy=((h>>18)%7-3)*.035
            angle=math.remainder(a+(math.pi if h&256 else 0),math.tau)
            w=min(1.75+.09*(h%3),width-.3)
            d=min(4.05+.19*((h>>8)%4),depth-.24)
            c=PAINT[(h>>12)%len(PAINT)]
            box(*at(cx,cy),z+.2,angle,w,d,.85,5,c)
            box(*at(cx,cy+(.19 if h&256 else -.19)),z+1.,angle,w-.12,d*.65,.55+.13*(h%3),6,c)
            cars+=1
        if not j:
            x0=l+width/2
            block=solid(at,a,face)
            block(x0,-t+.49,z+.19,.14,.14,2.38,STEEL)
            block(x0,-t+.49,z+2.55,1.34,.22,1.34,BLUE,PARK,PARK)
            if not z and total>10:
                box(*at(x0,-t+.91),z+.2,math.remainder(a,math.tau),.16,.16,4.87,0,STEEL)
                box(*at(x0,-t+1.48),z+5.,math.remainder(a,math.tau),.46,1.45,.16,0,SILVER)


def entrance(kind,x,y,a,face,box):
    """Open-sided stairs, elevator kiosks, or a slim marker for a narrow footway."""
    at=frame(x,y,a)
    block=solid(at,a,face)
    if kind in ('marker','ramp'):
        symbol=METRO if kind=='marker' else PARK
        block(0,0,0,.26,.22,2.2,STEEL)
        block(0,0,2.2,1.4,.32,1.4,BLUE,symbol,symbol)
        block(0,0,1.56,1.24,.25,.49,BLUE if kind=='marker' else YELLOW)
        return
    lift=kind=='lift'
    vault=kind=='vault'
    w,d=(2.45,2.7) if lift else (4.2,6.6) if vault else (3.2,4.7)
    l,t=w/2,d/2
    block(0,0,0,w,d,.18,SILVER)
    # The stair opening is a dark inset above the basemap; the map has no terrain cuts.
    if lift:
        face(at(-l+.2,t-.11),at(l-.2,t-.11),.18,2.89,a,STEEL,PORTAL)
        face(at(l-.2,-t+.11),at(-l+.2,-t+.11),.18,2.89,a+math.pi,TURQUOISE,GLASS)
    else:
        face(at(-l+.24,t-.1),at(l-.24,t-.1),.25,.25,a,STEEL,TREAD,
             (at(-l+.24,-t+.1),at(l-.24,-t+.1)))
        block(0,-t+.16,.18,w-.46,.22,1.05,STEEL)
        box(*at(0,0),1.03,math.remainder(a,math.tau),.1,d-.44,.12,0,SILVER)
        for pos in (-t+.55,0,t-.55):
            box(*at(0,pos),.25,math.remainder(a,math.tau),.095,.095,.78,0,STEEL)
    for side in (-1,1):
        u=side*(l-.13)
        block(u,0,.18,.24,d,.61,SILVER)
        for v in (-t+.14,0,t-.14):
            block(u,v,.79,.19,.19,2.1,STEEL)
        for v in (-t/2,t/2):
            face(at(u,v-side*(t/2-.08)),at(u,v+side*(t/2-.08)),
                 .79,2.74,a+side*math.pi/2,TURQUOISE,GLASS)
        block(u,0,2.73,.26,d,.16,BLUE)
    # A segmented barrel vault with transverse steel ribs, or a slim flat cap.
    if vault:
        for i in range(10):
            u,v=-l+w*i/10,-l+w*(i+1)/10
            heights=tuple(2.89+1.1*math.sin(math.pi*k/10) for k in (i,i+1))
            face(at(u,t),at(v,t),heights,heights,a,TURQUOISE,SKYLIGHT,(at(u,-t),at(v,-t)))
            for side in (-1,1):
                face(at(u,t*side),at(v,t*side),2.86,heights,a if side>0 else a+math.pi,BLUE,PLAIN)
    else:
        block(0,0,2.89,w,d,.24,BLUE)
    block(0,t-.1,2.55,w,.22,.35,BLUE)
    block(0,t+.04,2.54,w*.85,.08,.105,SILVER,LIGHT)
    block(0,t+.09,2.73,1.32,.22,1.32,BLUE,METRO)


def hall(kind,ring,holes,height,face,box,seed):
    """Keep roof parking and glazed concourses inside the actual building."""
    poly=sh.Polygon(ring,holes)
    garage=kind=='garage'
    edges=sorted(zip(ring,ring[1:]+ring[:1]),key=lambda e:-math.dist(*e))
    for p,q in edges[:4]:
        length=math.dist(p,q)
        if length<8:
            break
        angle=math.atan2(p[0]-q[0],q[1]-p[1])
        at=frame((p[0]+q[0])/2,(p[1]+q[1])/2,angle)
        size=min(3.2,height*.63)
        bottom=height-size+.53 if garage else height-.42
        solid(at,angle,face)(0,.48,bottom,size,.28,size,BLUE,PARK if garage else METRO)
    if garage:
        deck=poly.buffer(-.85)
        if not deck.is_empty:
            empty=sh.STRtree([])
            parking_rows(bay_rows(deck,empty,empty),seed,face,box,height)
        return
    # Use the largest clear rectangular strip. L-shaped concourses can have
    # their centroid outside the roof, so also try interior points along it.
    angle,w,d=axis(poly)
    at=frame(*poly.minimum_rotated_rectangle.centroid.coords[0],angle)
    centers=[poly.representative_point().coords[0],poly.centroid.coords[0]]
    centers.extend(at(w*u,d*v) for u in (-.22,0,.22) for v in (-.22,0,.22))
    best=0
    for x,y in centers:
        for width in (.9*w,.72*w,.48*w,.3*w):
            for depth in (.85*d,.64*d,.45*d,.28*d):
                if width*depth>best and poly.contains(rect(x,y,angle,width,depth)):
                    roof=frame(x,y,angle+math.pi/2)
                    l,t=depth/2,width/2
                    best=width*depth
    if best<12:
        return
    for i in range(12):
        u,v=l*(i/6-1),l*((i+1)/6-1)
        h=tuple(height+.3+min(3.,l*.56)*math.sin(math.pi*k/12) for k in (i,i+1))
        # The long axis is the repeated texture direction, with a rib every 4 m.
        face(roof(u,t),roof(v,t),h,h,angle,TURQUOISE,SKYLIGHT,
             (roof(u,-t),roof(v,-t)),1,max(1,round(2*t/4)))
        for side in (-1,1):
            face(roof(u,side*t),roof(v,side*t),height,h,angle+side*math.pi/2,TURQUOISE,GLASS)
    for side in (-1,1):
        face(roof(l*side,t),roof(l*side,-t),height,height+.3,angle+math.pi*(side>0),STEEL,PLAIN)
