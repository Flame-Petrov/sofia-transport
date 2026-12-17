"""Compile immutable, indexed Sofia architecture from the same z14 grid as the shop fronts.
Run with the mapping venv and the Sofia.osm.pbf used for prepare_buildings.py. No network.
"""
import base64
from collections import Counter, defaultdict
import gzip
import json
import math
from pathlib import Path
import struct
import sys
import zlib

import shop_data
import supermarkets
import transport_sites as transport

import mapbox_vector_tile
import numpy as np
import osmium
import shapely
from shapely.geometry import Polygon

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'src/features/view3d'
GRID = 16384
WORLD = 2 * math.pi * 6371008.8  # MapLibre metres, matching MERCATOR_EARTH_RADIUS_M
# Six designs per family. The style number also indexes city-materials.js.
FAMILIES = [
    ('panel', 3.2, 3, 'cdc8ba cccac3 d5cdc2 cabcae b3bfbd d0cbb8'),
    ('renovated', 3.4, 3, 'f0e2bc dbe3df e7cdb5 d8e1e9 f2e7d9 e0dcc6'),
    ('brick flats', 3.3, 3.2, 'c99072 d9aa87 d49878 c98767 cfa28d e2b190'),
    ('contemporary', 3.8, 3.1, 'f1ece1 e8e4de dfd6c7 d8d6cc e5dbd1 d3d9d9'),
    ('city residence', 3.2, 3.6, 'edd2a6 d9bcab f0dfbd e4c69f c5cec6 e5d6c6'),
    ('tower', 3.2, 3, 'c4c6c2 dfdbcd e2d7c6 b3c1ca cdc1b0 c5ccce'),
    ('garden house', 3.25, 3.1, 'efd4a7 e9dbbc f7e2ca eac297 e4c5ab d7ddcf'),
    ('villa', 4, 3.2, 'eeeae0 e4e0d9 f6e5d0 d7deda decab5 ece4d9'),
    ('glass office', 3.2, 3.8, '738c99 698693 848f99 65858b 566d7c 929fa9'),
    ('office', 3.6, 3.6, 'cac5bb b5c1c7 d9d5c9 b8babb d4c5b2 c1ced3'),
    ('hotel', 3.4, 3.2, 'e2dac7 dfc6a9 e4d9d0 d2c3ad c8d4d7 c3c9c6'),
    ('market hall', 6, 6, 'dedbcf e5e2dc c3c8c9 e0d7c9 d4d8d5 c1c5cb'),
    ('corner market', 4.5, 4.5, 'f2e7ce e1d7c6 dccab8 e3dcc9 e8ddd6 d0d4ce'),
    ('school', 3.5, 3.6, 'e8ce9a ddc6a5 d6b8a0 ebd5ae d1ddd9 dec5a9'),
    ('kindergarten', 3, 3.2, 'ffe1a3 ffdaa9 eedaa9 e3e6ba c7dedf f3dcc0'),
    ('hospital', 3.5, 3.5, 'e4e6df dbe7e5 e9e4d7 c8d3da e2e7e9 e1e0ce'),
    ('civic', 3.6, 4, 'ddceb2 d5cabb d3cbbb cbc5bb e4d8bc d2c7af'),
    ('works', 6, 6, 'b1b8b8 c5c1b6 c8cec9 a8afae c7baaa bbb4ac'),
    ('service', 3.8, 4, 'b6b1a6 b9b9ae b5bcba c2b7ae cfc4ac c9cbc4'),
    ('worship', 3.3, 6, 'ebdec6 e5ceb1 f1dfc4 e3c69d e3d5bb d6cfb7'),
]
OLD = ('люлин', 'надежда', 'дружба', 'обеля', 'красна поляна', 'младост', 'изток', 'свобода', 'овча купел 1')
NEW = ('манастирски ливади', 'кръстова вада', 'витоша', 'малинова долина', 'студентски град', 'хладилника', 'бояна', 'драгалевци')
TERRA = ('ad6048','b86b51','965443','b15d44','a64e37','ba7959')
SLATE = ('778083','85888a','90908a','787d80','9b9990','8c8f89')
ACCENTS = ('b65c42','477d80','cc8731','42688a','917155','708457')


def rgb(s):
    return tuple(bytes.fromhex(s.lstrip('#')))


def profile(name):
    name = name.lower().replace('-', ' ')
    if any(v in name for v in NEW):
        return 'new'
    if any(v in name for v in OLD):
        return 'estate'
    if any(v in name for v in ('средец','център','оборище','възраждане','докторски')):
        return 'centre'
    return ''


def read_tags(path, ids):
    tags, zones, points = {}, [], []
    factory = osmium.geom.WKBFactory()
    for obj in osmium.FileProcessor(path).with_areas():
        t = obj.tags
        if obj.is_node():
            if t.get('shop') in ('supermarket','convenience') or t.get('amenity') in ('school','kindergarten','hospital'):
                points.append((obj.location.lon, obj.location.lat, t.get('shop') or t.get('amenity')))
        elif obj.is_area():
            fid = obj.orig_id()*10+(2 if obj.from_way() else 3)
            if fid in ids:
                tags[fid] = {k:t[k] for k in ('building','amenity','office','shop','tourism','start_date','roof:shape','building:material') if k in t}
            if t.get('boundary')=='administrative' and t.get('admin_level') in ('6','8','9'):
                style = profile(t.get('name',''))
                if style:
                    zone = shapely.from_wkb(factory.create_multipolygon(obj))
                    zones.append((zone.area,style,zone))
    return tags, sorted(zones,key=lambda z:z[0]), points


def footprints():
    # Keep tile coordinates on the original integer grid. Reunite clipped pieces before
    # measuring bays, triangulating courtyards or deciding which tile owns the shape.
    table = json.loads((OUT/'building-tiles.js').read_text('utf8').split('var sofiaBuildingTiles = ')[1].strip().rstrip(';'))
    hidden = set()
    for site in json.loads((OUT/'landmark-data.js').read_text('utf8').split('var landmarkSites = ')[1].strip().rstrip(';')):
        hidden.update(site['ids'])
    groups = {}
    for key,packed in table.items():
        x,y = map(int,key.split('/'))
        decoded = mapbox_vector_tile.decode(gzip.decompress(base64.b64decode(packed)))
        for f in decoded.get('building',{}).get('features',[]):
            fid,p = f['id'],f['properties']
            if fid in hidden or p['render_height']<=p['render_min_height']:
                continue
            g=f['geometry']
            for rings in ([g['coordinates']] if g['type']=='Polygon' else g['coordinates']):
                coords=[[(x*4096+a,(y+1)*4096-b) for a,b in ring] for ring in rings]
                poly=Polygon(coords[0],coords[1:])
                if not poly.is_valid:
                    poly=poly.buffer(0)
                if not poly.is_empty:
                    groups.setdefault(fid,(p,[]))[1].append(poly)
    return groups


def family(t,p,zone,area,span,seed,poi):
    kind=t.get('building','yes')
    style=p['style']
    amenity=t.get('amenity','')
    h=p['render_height']
    if kind in ('school','college','university') or amenity in ('school','university','college'): return 13
    if kind=='kindergarten' or amenity=='kindergarten': return 14
    if kind in ('hospital','clinic') or amenity in ('hospital','clinic'): return 15
    if kind in ('hotel','hostel') or t.get('tourism')=='hotel': return 10
    if style in ('church','stone'): return 19 if style=='church' else 16
    if style=='industrial': return 17
    if style=='garage': return 18
    if style=='retail' or kind in ('retail','supermarket') or t.get('shop') in ('supermarket','convenience'):
        return 11 if area>=450 or kind=='supermarket' or t.get('shop')=='supermarket' else 12
    if kind in ('office','commercial') or (style in ('glass','office') or t.get('office')) and kind not in ('residential','apartments'):
        return 8 if style=='glass' or h>=25 else 9
    if style=='public': return 16
    if kind=='yes' and h<=12 and poi:
        if poi in ('school','kindergarten','hospital') and area>=180: return {'school':13,'kindergarten':14,'hospital':15}[poi]
        if poi=='supermarket' and area>=350: return 11
        if poi=='convenience' and area<300 and h<=6: return 12
    if style=='house' or kind in ('house','detached','semidetached_house','villa'):
        return 7 if zone=='new' or kind=='villa' or seed%5==1 else 6
    year=t.get('start_date','')[:4]
    if year.isdigit():
        if int(year)>=2000: return 3
        if int(year)<1945: return 4
    if t.get('building:material')=='brick': return 2
    if zone=='centre' and h<25: return 4 if seed%4 else 2
    if zone=='new' and h<46: return 3 if seed%5 else 2
    if h>=28 and span<44: return 5
    if style=='panel' or (zone=='estate' and h>=12 and span>21):
        return 1 if seed%4==0 else 0
    if style=='modern': return 3
    if h<9 and area<200: return 6
    return 2 if seed%3 or style=='brick' else 4


def surfaces(geom):
    if geom.geom_type=='Polygon':
        if geom.area>0: yield geom
    elif hasattr(geom,'geoms'):
        for g in geom.geoms: yield from surfaces(g)


def prepare(path):
    groups=footprints()
    print('Preparing',len(groups),'building IDs',flush=True)
    tags,zones,points=read_tags(path,groups)
    zone_tree=shapely.STRtree([z[2] for z in zones])
    pts=[shapely.Point((lon+180)/360*GRID*4096,(1-math.asinh(math.tan(math.radians(lat)))/math.pi)*.5*GRID*4096) for lon,lat,k in points]
    point_tree=shapely.STRtree(pts)
    tiles=defaultdict(list)
    counts=Counter()
    profiles=Counter()
    for fid,(p,parts) in groups.items():
        g=parts[0] if len(parts)==1 else shapely.union_all(parts,grid_size=1)
        if g.is_empty: continue
        x,y=g.centroid.coords[0]
        tx,ty=int(x//4096),int(y//4096)
        lat=math.atan(math.sinh(math.pi*(1-2*y/4096/GRID)))
        lon=x/4096/GRID*360-180
        u=WORLD*math.cos(lat)/GRID/4096
        spot=shapely.Point(lon,math.degrees(lat))
        local=zone_tree.query(spot,predicate='within')
        zone=zones[min(local)][1] if len(local) else ''
        profiles[zone]+=1
        props=tags.get(fid,{})
        places=sorted(point_tree.query(g,predicate='contains')) if props.get('building','yes')=='yes' else []
        poi=points[places[0]][2] if places else ''
        seed=zlib.crc32(str(p.get('seed',fid//10%1000)).encode())
        left,top,right,bottom=g.bounds
        typ=family(props,p,zone,g.area*u*u,max(right-left,bottom-top)*u,seed,poi)
        variant=(seed>>8)%6
        counts[typ*6+variant]+=1
        cell=int(y%4096//512)*8+int(x%4096//512)
        tiles[tx,ty].append((cell,fid,g,p,typ,variant,seed,props.get('roof:shape','')))
    print('Zones',profiles,'families',[(f[0],sum(counts[i*6+j] for j in range(6))) for i,f in enumerate(FAMILIES)],flush=True)
    print('Designs used',len(counts),'of',len(FAMILIES)*6,flush=True)
    del groups,zone_tree,point_tree
    layout,fronts=shop_data.plan(path,tiles,surfaces,tags)
    supermarkets.resolve_overlaps(tiles,layout)
    del tags
    transport.plan(transport.read(path),tiles,layout)
    return tiles,layout,fronts


def emit(tiles,layout,fronts):
    output={}
    fronts=list(fronts)
    for key,items in sorted(tiles.items()):
        blob=compile_tile(*key,items,layout,fronts)
        output['%d/%d'%key]=base64.b64encode(gzip.compress(blob,compresslevel=9,mtime=0)).decode()
    text='  // Static architecture, OpenStreetMap contributors (ODbL). Generated by tools/prepare_city.py.\n  var sofiaCityTiles = '+json.dumps(output,separators=(',',':'))+';\n'
    (OUT/'city-tiles.js').write_text(text,encoding='utf8')
    shop_data.write_tiles(fronts)
    print(len(output),'tiles',len(text),'bytes',flush=True)


def build(path):
    emit(*prepare(path))


def stripes(data, stride):
    # Repeated attributes and consecutive indices compress well in separate byte planes.
    col=np.frombuffer(data,dtype=np.uint8).reshape((-1,stride)).T.copy()
    col[:,1:]-=col[:,:-1]
    return col.tobytes()


def compile_tile(tx,ty,items,layout=None,fronts=None):
    centre=((tx+.5)*4096,(ty+.5)*4096)
    u=WORLD/math.cosh(math.pi*(1-2*(ty+.5)/GRID))/GRID/4096
    verts,indices,boxes,spans,cells=bytearray(),[],bytearray(),bytearray(),bytearray()
    last=None
    def xy(pt):
        return ((pt[0]-centre[0])*u,(pt[1]-centre[1])*u)
    def finish_cell():
        cells.extend(struct.pack('<6h4I',*bounds,0,i0,len(indices)-i0,b0,len(boxes)//20-b0))

    def vertex(pt,z,code,s,t,angle,c,flags=0):
        idx=len(verts)//16
        verts.extend(struct.pack('<4h8B',round(pt[0]*16),round(pt[1]*16),round(z*16),code,s,t,seed%256,
                                 round(angle*128/math.pi)%256,*c,flags))
        return idx

    def box(x,y,z,angle,width,depth,height,kind,c):
        if min(width,depth,height)<.02: return
        boxes.extend(struct.pack('<4h4H4B',round(x*16),round(y*16),round(z*16),round(angle*10000),
                                 round(width*100),round(depth*100),round(height*100),kind,*c,seed%256))

    def store_face(a,b,bottom,top,angle,c,flag,back=None,cols=1,rows=1):
        # A sloping or horizontal panel can also have independent heights on its two ends.
        l,r=bottom if isinstance(bottom,tuple) else (bottom,bottom)
        tl,tr=top if isinstance(top,tuple) else (top,top)
        u,v=back or (a,b)
        first=vertex(a,l,design,0,0,angle,c,flag)
        vertex(b,r,design,cols,0,angle,c,flag)
        vertex(v,tr,design,cols,rows,angle,c,flag)
        vertex(u,tl,design,0,rows,angle,c,flag)
        indices.extend((first,first+1,first+2,first,first+2,first+3))

    def wall(a,b,main,outer,slots=(),display=False,delivery=False):
        dx,dy=b[0]-a[0],b[1]-a[1]
        length=math.hypot(dx,dy)
        if length<.05:return
        nx,ny=dy/length,-dx/length
        angle=math.atan2(ny,nx)
        bays=max(1,min(250,round(length/bay)))
        narrow=length<1.85

        def piece(t,z,w,d,h,kind,tint):
            box(a[0]+dx*t+nx*(d*.5-.035),a[1]+dy*t+ny*(d*.5-.035),z,angle,w,d,h,kind,tint)

        # The upper and lower portions share the same quantized corners. Flags
        # 247..253 describe the reveals, doors and piers in city-renderer.js.
        def face(left,right,bottom,top,flag,c,cols=1,rows=1,normal=angle):
            first=vertex(left,bottom,design,0,0,normal,c,flag)
            vertex(right,bottom,design,cols,0,normal,c,flag)
            vertex(right,top,design,cols,rows,normal,c,flag)
            vertex(left,top,design,0,rows,normal,c,flag)
            indices.extend((first,first+1,first+2,first,first+2,first+3))

        # 254 marks an upper storey and 255 a blank wall. A one-based bay
        # number puts the regular entrance directly below its canopy.
        flags=255 if narrow else 254 if base else bays//2+1 if main else 0
        if transport_kind and not slots:
            gate=outer and length>=15 and (main or transport_kind=='metro')
            if gate:
                # Partition the face at the doors so the front cannot fight a wall.
                garage=transport_kind=='garage'
                lintel=ground or eave/floors
                half=(3.9 if garage else 3.25)/length
                l,r=[(a[0]+dx*t,a[1]+dy*t) for t in (.5-half,.5+half)]
                for lo,hi in ((a,l),(r,b)):
                    face(lo,hi,0,lintel,cladding,color,max(1,round(bays*(.5-half))))
                face(l,r,0,lintel,transport.GATE if garage else transport.PORTAL,transport.STEEL,2)
                if floors>1:face(a,b,lintel,eave,cladding,color,bays,floors-1)
            else:
                face(a,b,base,eave,cladding,color,bays,floors)
        elif store and not slots:
            glazed=display and length>=2.4
            start=min(eave-.65,4.35) if glazed else 0
            if glazed:
                face(a,b,0,start,supermarkets.GLASS,supermarkets.STEEL,min(250,max(2,round(length/1.82))))
            face(a,b,start,eave-.52,supermarkets.PANEL,color,min(250,max(1,round(length/2.5))))
            face(a,b,eave-.52,eave,supermarkets.SOLID,accent)
            if delivery:
                # Flush receiving shutters on the service side, clear of mapped shop bays.
                for shift in (-2.45,2.45):
                    def jamb(x):
                        t=.5+(shift+x)/length
                        return a[0]+t*dx+.15*nx,a[1]+t*dy+.15*ny
                    face(jamb(-1.9),jamb(1.9),0,min(4.1,eave-.6),supermarkets.SHUTTER,supermarkets.STEEL)
        elif not ground:
            face(a,b,base,eave,flags,color,bays,floors)
        else:
            if floors>1:
                upper=cladding if transport_kind else supermarkets.PANEL if store else 255 if narrow else 254
                face(a,b,ground,eave,upper,color,bays,floors-1)
            if not slots:
                face(a,b,0,ground,flags,color,bays)
            else:
                def pt(t,depth=0):
                    return a[0]+dx*t-nx*depth,a[1]+dy*t-ny*depth

                def pier(lo,hi):
                    span=(hi-lo)*length
                    if transport_kind and span>2:
                        face(pt(lo),pt(hi),0,head,cladding,color,min(250,max(1,round(span/bay))))
                    elif store and span>2:
                        face(pt(lo),pt(hi),0,head,supermarkets.GLASS,supermarkets.STEEL,min(250,max(1,round(span/1.8))))
                    elif span>3.1:
                        # Keep complete window bays on long unoccupied sections.
                        face(pt(lo),pt(hi),0,head,0,color,min(250,max(1,round(span/bay))))
                    elif span>.04:
                        face(pt(lo),pt(hi),0,head,253,stone)

                head=min(3.875,ground-.375)
                # A continuous spandrel sits between storefronts and flats.
                lintel=min(head+.55,ground)
                face(a,b,head,lintel,249,course)
                if lintel<ground:
                    face(a,b,lintel,ground,253,stone)
                piece(.5,head+.04,length,.21 if typ!=4 else .33,.15,0,stone)
                end=0.
                for lo,hi,use,terrace in shop_data.storefront_run(slots,length):
                    center=(lo+hi)/2
                    w=(hi-lo)*length
                    # Give the front room for both jambs and position quantization.
                    margin=.065/length
                    lo-=margin
                    hi+=margin
                    assert end<=lo<hi<=1,(fid,slots)
                    pier(end,lo)
                    end=hi
                    opening=head
                    is_shop=use not in ('garage','lobby')
                    if is_shop:
                        spec=shop_data.MANIFEST_DATA[use]
                        if use=='placeholder_3':
                            opening=min(head,2.0)
                        x,y=pt(center)
                        fronts.append((tx+.5+x/(u*4096),ty+.5+y/(u*4096),angle,use,
                                       w/spec['width'],(opening-.035)/spec['height'],terrace,fid))
                    elif use=='lobby':
                        opening=min(3.125,head)
                        if not store or not display:
                            piece(center,opening-.08,w+.24,1.08,.16,0,accent if typ in (0,1,5) else course)
                    else:
                        opening=min(3.25,head)
                    if opening<head:
                        face(pt(lo),pt(hi),opening,head,253,stone)
                    # Cut a real recess. Its permanent back closes the shell even
                    # before a GLB arrives, when it is culled or shops are off.
                    l,r=pt(lo,.5),pt(hi,.5)
                    role=252 if is_shop else 251 if use=='lobby' else 250
                    face(l,r,0,opening,role,course)
                    face(pt(lo),l,0,opening,248,stone,normal=angle+math.pi/2)
                    face(r,pt(hi),0,opening,248,stone,normal=angle-math.pi/2)
                    for z,flag in ((opening,247),(0,246)):
                        first=vertex(pt(lo),z,design,0,0,angle,stone,flag)
                        vertex(pt(hi),z,design,1,0,angle,stone,flag)
                        vertex(r,z,design,1,1,angle,stone,flag)
                        vertex(l,z,design,0,1,angle,stone,flag)
                        indices.extend((first,first+1,first+2,first,first+2,first+3))
                pier(end,1.)
        if transport_kind:
            if outer and length>=1:
                garage=transport_kind=='garage'
                piece(.5,eave-.29,length,.31,.89 if garage else .58,0,transport.SILVER if garage else transport.BLUE)
                if garage:
                    for level in range(1,floors):
                        z=ground+(eave-ground)*(level-1)/(floors-1) if ground else eave*level/floors
                        piece(.5,z-.13,length,.26,.27,0,transport.SILVER)
                elif not slots and length>12:
                    piece(.5,min(eave-.59,3.55),min(14,length*.72),1.72,.23,0,transport.SILVER)
                if not slots:
                    for j in range(1,bays,2 if garage else 3):
                        if gate and abs(j/bays-.5)<half+.16/length:continue
                        piece(j/bays,base,.31,.32,eave-base,0,transport.SILVER)
            return
        if store:
            if outer and length>=2:
                piece(.5,eave-.09,length,.27,.39,0,supermarkets.STEEL)
                if not slots and not display and length>12:
                    piece(.5,.05,length,.16,.51,0,supermarkets.ALUMINIUM)
            return
        if narrow or not outer or length<3.8 or eave-base<2.8:return
        unit=(eave-ground)/(floors-1) if ground and floors>1 else (eave-base)/floors
        def slab(level):
            return ground+unit*(level-1) if ground else base+unit*level
        if typ in (0,1,2,3,4,5,7,10) and bays>=2:
            # Alternating recessed and solid rail faces. Skip stair bays and keep shop heights clear.
            period=(2,3,2,4,3,2)[variant]
            for j in range((seed>>4)%period,bays,period):
                if j%6==0 and typ in (0,1,5):continue
                for level in range(1,min(floors,36)):
                    z=slab(level)+.08
                    if z<3.25:continue
                    kind=2 if typ in (0,1,5) and (level+j+seed)%4==0 else 1
                    width=length/bays*(.72,.88,.94,.81,.76,.9)[variant]
                    piece((j+.5)/bays,z,width,.78+.12*(variant%4),unit*.85 if kind==2 else 1.08,kind,trim)
        if typ in (8,9,13,14,15,16) and bays>=3:
            # Vertical fins on the public frontage and sunshades over classroom windows.
            step=2+variant%3
            if variant%2 or typ==8:
                for j in range(1,bays,step):
                    start=ground or base+.25
                    if start<eave:
                        piece(j/bays,start,.19+.04*variant,.34,eave-start,0,trim)
            else:
                for level in range(1,min(20,floors)):
                    piece(.5,slab(level)-.16,length,.46,.15,0,trim)
        if typ in (11,12,17) and length>6 and (not slots or eave>ground+.65):
            piece(.5,eave-.61,length,.27,.54,0,accent)
        if main and not base and length>5 and typ not in (17,18):
            # Canopy over the central bay. Keep existing shop fronts clear.
            width=min(length*.72, (7+variant if typ in (11,12,13,14,15,16) else 2.4+.35*variant))
            if eave>4.5 or typ in (6,7):
                center=(bays//2+.5)/bays
                canopy=min(eave-.35,4.1 if typ not in (6,7) else 2.6)
                width=min(width,length*(1-center)*1.95)
                piece(center,canopy,width,1.1+.2*(variant%3),.19,0,accent)
                if width>=5 and typ in (11,12,13,14,15,16):
                    # Pair of square piers, inset dark soffit and a coloured fascia.
                    for side in (-1,1):
                        t=center+side*(width*.5-.34)/length
                        box(a[0]+dx*t+nx*.91,a[1]+dy*t+ny*.91,0,angle,.24,.24,canopy,0,trim)
                    piece(center,canopy-.16,width-.3,1.0,.16,0,rgb('424953'))
                    if eave>canopy+1.5 and typ in (11,12):
                        piece(center,canopy+.19,width*.8,.43,1.1,4,accent)
        if typ in (0,1,2,3,5,8,9,11,12,13,14,15,16,17):
            piece(.5,eave-.15,length,.21,.31,0,trim)

    def mesh(g,edges):
        nonlocal eave,floors,ground
        g=shapely.orient_polygons(g)
        ring=[xy(p) for p in list(g.exterior.coords)[:-1]]
        if len(ring)<3:return
        lengths=[math.dist(a,b) for a,b in zip(ring,ring[1:]+ring[:1])]
        longest=lengths.index(max(lengths))
        # Two ridge vertices also give non-square detached houses a hip roof without clipping the footprint.
        pitched=(not store and not transport_kind and len(ring)==4 and not g.interiors and g.equals(g.convex_hull) and min(lengths)>3.2 and
                 roof_shape!='flat' and (roof_shape in ('gabled','hipped','pyramidal') or typ in (6,19) or
                 typ in (4,7,12,13,17) and variant in (0,2,5)))
        rise=min(3.8,min(lengths)*(.19+.024*variant),.31*(height-base)) if pitched else 0
        if edges:rise=min(rise,height-4.25)
        eave=height-rise
        floors=max(1,min(250,round((eave-base)/floor)))
        if transport_kind=='metro':floors=1
        ground=0
        if edges:
            # Keep the mapped roof height. Only drop a storey if keeping it
            # would squeeze upstairs windows into less than 2.45 metres.
            floors=min(floors,1+int((eave-4.25)/2.45))
            ground=4.25 if floors>1 else eave
        rear=None
        if store:
            a,b=ring[store.edge],ring[(store.edge+1)%len(ring)]
            rear=max((j for j,(l,r) in enumerate(zip(ring,ring[1:]+ring[:1]))
                      if j not in edges and lengths[j]>18 and
                      (b[0]-a[0])*(r[0]-l[0])+(b[1]-a[1])*(r[1]-l[1]) < -.85*lengths[j]*lengths[store.edge]),
                     key=lengths.__getitem__,default=None)
        for j,(a,b) in enumerate(zip(ring,ring[1:]+ring[:1])):
            wall(a,b,j==longest and not edges,True,edges.get(j,()),store and store.edge==j,j==rear)
        for hole in g.interiors:
            pts=[xy(p) for p in hole.coords]
            for a,b in zip(pts,pts[1:]):wall(a,b,False,False)
        roof=tag_roof or rgb((TERRA if pitched or typ in (4,6,19) else SLATE)[seed%6])
        if transport_kind:roof=transport.SILVER if transport_kind=='metro' else transport.PAVING
        code=121 if pitched else 120
        if pitched:
            r=ring[longest:]+ring[:longest]
            mid=lambda a,b: ((a[0]+b[0])*.5,(a[1]+b[1])*.5)
            l,h=mid(r[0],r[3]),mid(r[1],r[2])
            inset=.03 if roof_shape=='gabled' or variant%3==0 else .19
            for a,b in ((l,h),(h,l)):
                r.append((a[0]+(b[0]-a[0])*inset,a[1]+(b[1]-a[1])*inset))
            for j,face in enumerate(((0,1,5,4),(1,2,5),(2,3,4,5),(3,0,4))):
                a,b=r[j],r[(j+1)%4]
                ang=math.atan2(a[0]-b[0],b[1]-a[1])
                ix=[vertex(r[k],eave if k<4 else height,code,0,0,ang,roof) for k in face]
                indices.extend(ix[:3])
                if len(ix)==4:indices.extend((ix[0],ix[2],ix[3]))
            if typ in (4,6,7):
                box(*mid(r[4],r[5]),height-.6,0,.68,.56,1.62,0,rgb('945c4a'))
        else:
            if len(ring)==4 and not g.interiors and g.equals(g.convex_hull):
                ix=[vertex(pt,height,code,0,0,0,roof) for pt in ring]
                indices.extend((ix[0],ix[1],ix[2],ix[0],ix[2],ix[3]))
            else:
                shared={}
                for tri in shapely.constrained_delaunay_triangles(g).geoms:
                    for p in list(tri.exterior.coords)[:3]:
                        if p not in shared:shared[p]=vertex(xy(p),height,code,0,0,0,roof)
                        indices.append(shared[p])
            if transport_kind:
                holes=[[xy(p) for p in h.coords] for h in g.interiors]
                transport.hall(transport_kind,ring,holes,height,store_face,box,seed)
            elif store:
                supermarkets.frontage(store,ring,height,store_face,box)
                holes=[[xy(p) for p in h.coords] for h in g.interiors]
                supermarkets.roof(store,ring,holes,height,store_face,box)
            elif typ not in (6,18,19) and g.area*u*u>115 and not base and (height>15 or typ==11 or seed%3):
                # A lift room or screened ventilation bank, placed inside concave outlines too.
                p=g.representative_point()
                clear=min(2.6+.38*variant,p.distance(g.boundary)*u*.65)
                if clear>1:
                    a,b=ring[longest],ring[(longest+1)%len(ring)]
                    angle=math.atan2(a[0]-b[0],b[1]-a[1])
                    box(*xy(p.coords[0]),height,angle,clear*1.6,clear,1.7 if typ<11 else .85,3,trim)

    for cell,fid,g,p,typ,variant,seed,roof_shape in sorted(items,key=lambda i:(i[0],i[1])):
        if cell!=last:
            if last is not None:finish_cell()
            last=cell
            i0,b0=len(indices),len(boxes)//20
            bounds=[32767,32767,-32768,-32768,0]
        design=typ*6+variant
        name,bay,floor,palette=FAMILIES[typ]
        bay*= (.91,1.04,.98,1.15,.94,1.08)[variant]
        base,height=p['render_min_height'],p['render_height']
        color=rgb(p['wall']) if p.get('wall') else rgb(palette.split()[seed%6])
        accent=rgb(ACCENTS[variant])
        trim=tuple(round(215*.58+c*.42) for c in color) if variant%3 else rgb('56626a')
        tag_roof=rgb(p['roof']) if p.get('roof') else None
        x,y=xy(g.centroid.coords[0])
        spans.extend(struct.pack('<dhhII',fid,round(x*16),round(y*16),len(verts)//16,len(boxes)//20))
        x0,y0=xy(g.bounds[:2]); x1,y1=xy(g.bounds[2:])
        bounds=[min(bounds[0],math.floor((x0-6)*16)),min(bounds[1],math.floor((y0-6)*16)),
                max(bounds[2],math.ceil((x1+6)*16)),max(bounds[3],math.ceil((y1+6)*16)),max(bounds[4],(height+4)*16)]
        if p.get('site'):
            if p['site']=='lot':
                shared={}
                for pad in surfaces(p['paving']):
                    for tri in shapely.constrained_delaunay_triangles(pad).geoms:
                        for pt in list(tri.exterior.coords)[:3]:
                            if pt not in shared:
                                shared[pt]=vertex(xy(pt),.0625,design,0,0,0,transport.PAVING,transport.ASPHALT)
                            indices.append(shared[pt])
                scale=u/transport.UNIT
                runs=[(*xy((transport.X0+rx/transport.UNIT,transport.Y0+ry/transport.UNIT)),
                       a,n,w*scale,d*scale) for rx,ry,a,n,w,d in p['rows']]
                transport.parking_rows(runs,seed,store_face,box)
            else:
                transport.entrance(p['site'],x,y,p['angle'],store_face,box)
            continue
        transport_kind=p.get('transport')
        if transport_kind:
            garage=transport_kind=='garage'
            cladding=transport.DECK if garage else transport.HALL
            bay,floor=(5.4,3.5) if garage else (2.6,height)
            color=transport.SILVER if garage else transport.TURQUOISE
        eave=floors=ground=0
        # Shop surrounds follow their building, independently of shop branding.
        stone=tuple(round(c*.72+62) for c in color)
        course=rgb('777d7a')
        if typ in (3,7,8,9,10):
            stone=rgb('47545b')
            course=rgb('303d45')
        elif typ in (4,16):
            stone=rgb('d8c8ae')
            course=rgb('bba88c')
        elif typ in (11,12):
            course=accent
        for part_id,part in enumerate(surfaces(g)):
            store=p.get('stores',{}).get(part_id)
            if store:
                original=color,course,accent
                color,accent,_=supermarkets.palette(store)
                course=accent
            mesh(part,layout.get((fid,part_id),{}) if layout else {})
            if store:
                color,course,accent=original
    finish_cell()
    width=2 if len(verts)//16<65536 else 4
    idx=np.array(indices,dtype='<u'+str(width)).tobytes()
    head=struct.pack('<4s5I',b'SCA1',len(cells)//28,len(spans)//20,len(verts)//16,len(indices),len(boxes)//20)
    return head+cells+stripes(spans,20)+stripes(verts,16)+stripes(idx,width)+stripes(boxes,20)


if __name__=='__main__':
    build(sys.argv[1])
