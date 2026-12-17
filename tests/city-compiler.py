"""Small offline compiler checks. Run with the OSM tools venv, without a PBF or network."""
from pathlib import Path
import struct
import sys
import unittest

import numpy as np
from shapely.geometry import Polygon

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from prepare_city import compile_tile, family, profile, WORLD, GRID
from shop_data import fit, reserve, storefront_run, GAP


class Architecture(unittest.TestCase):
    def test_reserved_lobby_and_parking_are_never_assigned_to_shops(self):
        wall={'L':26.35,'m0':.2,'m1':.2,'used':[]}
        self.assertTrue(reserve(wall,13.175,2.4,'lobby'))
        self.assertTrue(reserve(wall,24,3.45,'garage'))
        self.assertFalse(reserve(wall,13,3,'garage'))
        for width in (8,6):
            c,w=fit(wall,13,width)
            self.assertTrue(reserve(wall,c,w,'shop'))
        used=sorted(wall['used'])
        for a,b in zip(used,used[1:]):
            self.assertGreaterEqual(b[0]-a[1],GAP-1e-6)
        self.assertIsNone(fit(wall,13,8))

    def test_redistribution_preserves_entrances_and_leaves_columns(self):
        slots=[(.01,.21,'bank',0),(.31,.44,'pharmacy',0),(.53,.61,'lobby',0),(.71,.91,'cafe',1)]
        fitted=storefront_run(slots,32)
        self.assertEqual(fitted[2:],slots[2:])
        self.assertGreater(fitted[0][1],slots[0][1])
        self.assertGreaterEqual((fitted[1][0]-fitted[0][1])*32,.679)

    def test_mixed_use_wall_has_a_recess_and_balconies_only_above_it(self):
        x,y=9253,6039
        poly=Polygon([((x+.5)*4096+a,(y+.5)*4096+b) for a,b in
                      [(-40,-20),(40,-20),(40,20),(-40,20)]])
        tags={'render_min_height':0,'render_height':22}
        layout={(123,0):{0:[(.08,.27,'pharmacy',0),(.42,.49,'lobby',0),(.65,.88,'bank',0)]}}
        fronts=[]
        packed=compile_tile(x,y,[(0,123,poly,tags,0,1,43,'')],layout,fronts)
        self.assertEqual([f[3] for f in fronts],['pharmacy','bank'])
        self.assertTrue(all(f[-1]==123 for f in fronts))
        _,_,_,nv,ni,nb=struct.unpack_from('<4s5I',packed)
        def unpack(at,n,stride):
            return np.frombuffer(packed,dtype=np.uint8,count=n*stride,offset=at).reshape(stride,n).cumsum(1,dtype=np.uint8).T.copy()
        verts=unpack(72,nv,16)
        parts=unpack(72+nv*16+ni*2,nb,20)
        flags=verts[:,15]
        self.assertEqual(sum(flags==252),8)
        self.assertEqual(sum(flags==251),4)
        self.assertEqual(sum(flags==248),24)
        self.assertEqual(set(verts[flags==252].view('<i2')[:,2]),{0,62})
        self.assertEqual(min(verts[flags==254].view('<i2')[:,2]),68)
        balconies=parts[np.isin(parts[:,14],[1,2])]
        self.assertGreater(len(balconies),0)
        self.assertGreaterEqual(min(balconies.view('<i2')[:,2]),68)

    def test_building_use(self):
        def model(tags, area=240, poi='', style='brick'):
            return family(tags,{'render_height':6,'style':style},'estate',area,20,7,poi)
        for tag, number in [('office',9), ('school',13), ('kindergarten',14), ('hospital',15),
                            ('hotel',10), ('supermarket',11), ('retail',12), ('villa',7)]:
            self.assertEqual(model({'building':tag}),number)
        self.assertEqual(model({'building':'retail'},820),11)
        self.assertEqual(model({},600,'supermarket'),11)
        self.assertEqual(model({'building':'apartments'},600,'supermarket'),2)
        self.assertEqual(model({'building':'commercial','shop':'supermarket'}),11)

    def test_residential_context(self):
        def residence(district, **tags):
            return family({'building':'apartments', **tags},{'render_height':23,'style':'panel'},
                          profile(district),500,50,7,'')
        self.assertEqual(residence('Люлин 6'),0)
        self.assertEqual(residence('Манастирски ливади'),3)
        self.assertEqual(residence('Оборище'),4)
        self.assertEqual(residence('Люлин',start_date='2020'),3)
        self.assertEqual(residence('Люлин',start_date='1934'),4)
        self.assertEqual(residence('Витоша',**{'building:material':'brick'}),2)

    def mesh(self, family_id, court=False, shape=''):
        x,y=9253,6039
        def square(size):
            return [((x+.5)*4096+a*size,(y+.5)*4096+b*size) for a,b in [(-1,-1),(1,-1),(1,1),(-1,1)]]
        poly=Polygon(square(40),[square(18)] if court else [])
        tags={'render_min_height':0,'render_height':12,'wall':'#eec092','roof':'#aabbcc'}
        packed=compile_tile(x,y,[(0,123,poly,tags,family_id,2,43,shape)])
        self.assertEqual(packed,compile_tile(x,y,[(0,123,poly,tags,family_id,2,43,shape)]))
        magic,cells,models,nv,ni,nb=struct.unpack_from('<4s5I',packed)
        self.assertEqual((magic,cells,models),(b'SCA1',1,1))
        def restore(at,n,stride):
            return np.frombuffer(packed,dtype=np.uint8,count=n*stride,offset=at).reshape(stride,n).cumsum(1,dtype=np.uint8).T.copy()
        verts=restore(72,nv,16)
        ix=restore(72+nv*16,ni,2).view('<u2').reshape(-1,3)
        parts=restore(72+nv*16+ni*2,nb,20)
        normal=verts.view('<i2')[:,:4].astype(float)
        for row,code in zip(verts,normal[:,3]):
            self.assertEqual(bytes(row[12:15]).hex(),'eec092' if code<120 else 'aabbcc')
        return normal,ix,parts

    def test_courtyard_roof_has_a_hole(self):
        verts,ix,_=self.mesh(13,True)
        top=verts[ix[verts[ix[:,0],3]==120],:2]/16
        a,b,c=top.transpose((1,0,2))
        area=abs(np.linalg.det(np.stack([b-a,c-a],axis=1))).sum()/2
        scale=WORLD/np.cosh(np.pi*(1-2*6039.5/GRID))/GRID/4096
        self.assertAlmostEqual(area,(80**2-36**2)*scale**2,delta=6)

    def test_ridges_and_shop_entrances(self):
        vertices,_,_=self.mesh(6)
        self.assertEqual(len(set(vertices[vertices[:,3]==121,2])),2)
        flat,_,_=self.mesh(6,shape='flat')
        self.assertNotIn(121,flat[:,3])
        _,_,parts=self.mesh(11)
        self.assertIn(4,parts[:,14])


if __name__=='__main__':
    unittest.main()
