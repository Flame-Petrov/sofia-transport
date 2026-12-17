const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');
const facadeFiles = ['features/view3d/building-view','features/view3d/bulgarian-houses','features/view3d/facade-styles',
  'features/view3d/balconies','features/view3d/solid-facades'];

test('300 settled vehicles leave the frame loop, then a new fix wakes one vehicle', () => {
  let now = 100000, visits = 0, poses = 0, writes = 0;
  const bounds = { south: 42, north: 43, west: 23, east: 24 };
  const fleet = new Proxy({}, { get(target, key) { visits++; return target[key]; } });
  const a = app(['features/vehicles/motion'], {
    vehicles: fleet, Date: { now: () => now }, performance: { now: () => now - 100000 }, selected: null, hoverV: null, zooming: false,
    followFrame: noop, locFrame: noop, camSettle: noop, routeVeh: {}, updateFlatVehicle: noop, flatMarkerView: () => bounds,
    toRad: d => d*Math.PI/180, distM: () => 0, shapes: null, trips: {}, MOTION_MAX_AHEAD: 300
  });
  a.getMotionBounds = () => a.viewBounds01;
  a.viewBounds01 = { minLat: 42, maxLat: 43, minLon: 23, maxLon: 24 };
  const first = [];
  for (let n = 0; n < 300; n++) {
    const ll = { lat: 42.7, lng: 23.3 };
    const v = fleet[n] = { d: { key: String(n), lat: ll.lat, lon: ll.lng }, filterMatch: true,
      dotInMap: true, dot: { getLatLng: () => ll, setLatLng(p) { writes++; [ll.lat,ll.lng] = p; } } };
    a.planMotion(v, true);
    first.push(v);
  }
  const posAt = a.posAt;
  a.posAt = (...args) => { poses++; return posAt(...args); };
  for (let i = 0; i < 240; i++) { now += 1000/60; a.motionFrame(i*1000/60); }
  assert.deepEqual({ visits, poses, writes }, { visits: 0, poses: 0, writes: 0 });
  const v = first[0];
  v.d.lon += 0.002;
  a.planMotion(v, false);
  now += 5000; a.motionFrame(9100);
  assert.ok(v.pos[1] > 23.3 && v.pos[1] < v.d.lon);
  now += 6000; a.motionFrame(15100);
  assert.equal(v.dot.getLatLng().lng, v.d.lon);
  assert.equal(a.movingVehicles.size, 0);
});

test('culling detaches an offscreen dot, reattaches it at its new pose, and keeps a routed vehicle', () => {
  const a = app(['features/search/render'], { selected: null, routeVeh: {}, keepTop: noop });
  const attached = new Set(), layer = { addLayer: m => attached.add(m), removeLayer: m => attached.delete(m) };
  a.dotLayer = a.pillLayer = layer;
  a.syncMarkerPosition = (m, pos) => { m.pos = pos.slice(); };
  const v = { d: { key: 'bus' }, pos: [42.7,23.3], dot: { isPopupOpen: () => false } };
  a.ensurePill = () => v.pill || (v.pill = { isPopupOpen: () => false });
  const view = { south: 42, north: 43, west: 23, east: 24, labels: false };
  a.updateFlatVehicle(v,view);
  assert.ok(attached.has(v.dot));
  v.pos[0] = 44;
  a.updateFlatVehicle(v,view);
  assert.equal(attached.size,0);
  v.pos = [42.5,23.4];
  a.updateFlatVehicle(v,view);
  assert.deepEqual(v.dot.pos,v.pos);
  a.routeVeh.bus = { tag: 'Board' };
  v.pos[0] = 44;
  a.updateFlatVehicle(v,view);
  assert.ok(attached.has(v.pill));
});

// A flat stand-in for the 3D map: `shift` pans the picture in screen pixels.
function buildingMap(features) {
  const events = {}, shift = { x: 0, y: 0 }, state = { queries: 0, dem: null, zoom: 16, houses: false, marks: new Map() };
  const map = { events, shift, state,
    // feature-state as the material extrusion reads it: id -> { walled, modelled }
    getSource: id => ({ id }), setFeatureState: (target, values) => state.marks.set(target.id, { ...state.marks.get(target.id), ...values }),
    getCenter: () => Object.assign([0,0], { lng: 0, lat: 0 }), getZoom: () => state.zoom,
    getPitch: () => 0, getBearing: () => 0, getCanvas: () => ({ clientWidth: 390, clientHeight: 844 }),
    project: ([x,y]) => ({ x: 195 + x*1e5 - shift.x, y: 422 - y*1e5 - shift.y }),
    getLayoutProperty: () => 'visible',
    getLayer: id => id.endsWith('-houses') && !state.houses ? undefined : { minzoom: 14 },
    on: (name, cb) => { (events[name] ||= []).push(cb); }, off: noop,
    fire: (name, event) => (events[name] || []).forEach(cb => cb(event)),
    getTerrain: () => state.dem, queryTerrainElevation: () => 4,
    queryRenderedFeatures: () => { state.queries++; return features; }, triggerRepaint: noop };
  return map;
}
function buildingGl(uploads) {
  return new Proxy({ getShaderParameter: () => true, getProgramParameter: () => true,
    // Houses upload a whole batch; walls size their buffer, then write the changed buildings into it.
    bufferData: (_, data) => { if (typeof data !== 'number') uploads.push(data.byteLength); },
    bufferSubData: (_, at, data) => uploads.push(data.byteLength) }, { get: (o,k) => k in o ? o[k] : noop });
}
const buildingOrigin = { x: .012345, y: .023456, unit: 1e-7 };
const buildingLibrary = { MercatorCoordinate: { fromLngLat: ([x,y]) => ({
  x: buildingOrigin.x + x*buildingOrigin.unit, y: buildingOrigin.y + y*buildingOrigin.unit,
  meterInMercatorCoordinateUnits: () => buildingOrigin.unit }) } };
class FakeImageData { constructor(w,h) { this.width=w; this.height=h; this.data=new Uint8ClampedArray(w*h*4); } }
function footprints(count) {
  return Array.from({length:count},(_,i) => ({ id:i+1,
    properties:{render_height:16,render_min_height:0,material:'green'},
    geometry:{type:'Polygon',coordinates:[[[0,0],[32,0],[32,16],[0,16],[0,0]]]} }));
}

// The batches' tests pin every building's band (building-view.js) and leave the block detail out, so their byte
// counts stay those of plain walls; the bands themselves have their own test.
function pinBands(a, map, band) {
  const view = a.buildingView(map, 'material');
  view.bandOf = () => band;
  a.debug3d.detail = false;
  return view;
}

test('house batches survive camera movement and refresh after geometry, source or terrain changes', () => {
  const a = app(['features/view3d/building-view','features/view3d/bulgarian-houses'], { maplibregl: buildingLibrary });
  const features = footprints(50), uploads = [], map = buildingMap(features), gl = buildingGl(uploads);
  let ms = 1000;
  a.performance = { now: () => ms };
  pinBands(a, map, 0);
  const layer = a.bulgarianHouseLayer('material','tiles',false);
  // The query, the wall batch and the house batch each take their own frame.
  const render = () => { for (let i=0;i<3;i++) { layer.render(gl,new Float32Array(16)); ms+=40; } };
  layer.onAdd(map,gl);
  render();
  assert.equal(uploads[0],6298560);   // ten floats a corner: position, colour, normal and window light
  // A pan inside the padded margin neither queries the map nor uploads.
  for (let i=1;i<=60;i++) { map.shift.x=i*2; map.fire('move'); render(); }
  assert.deepEqual([uploads.length,map.state.queries],[1,1]);
  features.reverse(); ms+=300; map.fire('sourcedata',{sourceId:'tiles'}); render();
  assert.deepEqual([uploads.length,map.state.queries],[1,2]);
  // A changed house is blanked and written again; the other 49 stay in the buffer.
  features[0].properties.render_height=7; ms+=300; map.fire('sourcedata',{sourceId:'tiles'}); render();
  assert.equal(uploads.length,3);
  assert.ok(uploads[1]+uploads[2]<uploads[0]/10);
  map.state.dem={source:'dem'}; ms+=300; map.fire('terrain'); render();
  ms+=300; map.fire('sourcedata',{sourceId:'dem'}); render();
  assert.equal(uploads.length,5);
  assert.ok(uploads[3]>uploads[0]/2 && uploads[4]>uploads[0]/2);   // terrain moves every house
  // Leaving the margin asks the map again.
  const before=map.state.queries;
  features.length=0; ms+=300; map.shift.x=400; map.fire('move'); render();
  assert.equal(map.state.queries,before+1);
  assert.equal(uploads.at(-1),0);
});

test('wall and house batches share one building query, and only a pan beyond the margin repeats it', () => {
  const a = app(facadeFiles, { maplibregl: buildingLibrary, ImageData: FakeImageData });
  const features = footprints(20), wallBytes = [], houseBytes = [], map = buildingMap(features);
  let ms = 1000;
  a.performance = { now: () => ms };
  pinBands(a, map, 0);
  const walls = a.solidFacadeLayer('material','tiles',true), houses = a.bulgarianHouseLayer('material','tiles',false);
  const wallGl = buildingGl(wallBytes), houseGl = buildingGl(houseBytes);
  const render = () => { for (let i=0;i<3;i++) { walls.render(wallGl,new Float32Array(16)); houses.render(houseGl,new Float32Array(16)); ms+=40; } };
  walls.onAdd(map,wallGl); houses.onAdd(map,houseGl);
  render();
  // Four wall edges per footprint, two triangles each, eight floats per corner.
  assert.deepEqual([wallBytes[0],houseBytes.length,map.state.queries],[20*4*48*4,1,1]);
  // 240 frames of follow-style drift, about 160 px in total.
  for (let i=1;i<=240;i++) { map.shift.x=i*150/240; map.shift.y=-i*60/240; map.fire('move'); render(); }
  assert.deepEqual([wallBytes.length,houseBytes.length,map.state.queries],[1,1,1]);
  // Changing the material mode rebuilds the walls from the features already held.
  walls.setClassified(false); ms+=300; render();
  assert.deepEqual([wallBytes.length,map.state.queries],[2,1]);
  // A new block scrolls in after the camera leaves the margin.
  features.push({ id:99, properties:{render_height:9,render_min_height:0,material:'blue'},
    geometry:{type:'Polygon',coordinates:[[[40,0],[60,0],[60,10],[40,0]]]} });
  ms+=300; map.shift.x=260; map.fire('move'); render();
  assert.equal(map.state.queries,2);
  // Only the new block's three walls are uploaded; the buildings already in the buffer stay put.
  assert.equal(wallBytes.at(-1),3*48*4);
  assert.equal(houseBytes.length,1);
  // A zoom jump or a resize also repeats the query; an unchanged result uploads nothing.
  map.state.zoom=17; ms+=300; map.fire('move'); render();
  ms+=300; map.fire('resize'); render();
  assert.deepEqual([map.state.queries,wallBytes.length],[4,3]);
});

test('a footprint the house layer models gets no textured walls while the houses are drawn', () => {
  const a = app(facadeFiles, { maplibregl: buildingLibrary, ImageData: FakeImageData });
  // Twenty rectangles that take a house design, and one triangle that cannot.
  const features = footprints(20);
  features.push({ id:99, properties:{render_height:9,render_min_height:0,material:'green'},
    geometry:{type:'Polygon',coordinates:[[[40,0],[60,0],[60,10],[40,0]]]} });
  assert.deepEqual([a.takesHouseModel(features[0]),a.takesHouseModel(features[20])],[true,false]);
  const map = buildingMap(features), wallBytes = [], gl = buildingGl(wallBytes);
  let ms = 1000;
  a.performance = { now: () => ms };
  pinBands(a, map, 0);
  const walls = a.solidFacadeLayer('material','tiles',true);
  const render = () => { for (let i=0;i<3;i++) { walls.render(gl,new Float32Array(16)); ms+=300; } };
  walls.onAdd(map,gl);
  render();
  assert.equal(wallBytes.at(-1),(20*4+3)*48*4);   // no house layer: every footprint has walls
  // With the house layer installed, at its zoom, only the triangle keeps walls (the houses are blanked).
  map.state.houses=true; render();
  const full=wallBytes.length;
  map.state.zoom=15.5; map.fire('move'); render();
  assert.equal(wallBytes.length,full);   // still house zoom: nothing changes
  // Below the house layer's zoom the walls come back, since the houses are no longer drawn.
  map.state.zoom=14.6; map.fire('move'); render();
  assert.ok(wallBytes.length>full);
  assert.ok(wallBytes.slice(full).reduce((s,b)=>s+b,0)>=20*4*48*4);
});

test('walls and houses mark the buildings they draw, so the extrusion keeps only roofs and leaves house footprints out', () => {
  const a = app(facadeFiles, { maplibregl: buildingLibrary, ImageData: FakeImageData });
  const features = footprints(4);
  features.push({ id:99, properties:{render_height:9,render_min_height:0,material:'blue'},
    geometry:{type:'Polygon',coordinates:[[[40,0],[60,0],[60,10],[40,0]]]} });
  const map = buildingMap(features), gl = buildingGl([]);
  let ms = 1000;
  a.performance = { now: () => ms };
  pinBands(a, map, 0);
  const walls = a.solidFacadeLayer('material','tiles',true), houses = a.bulgarianHouseLayer('material','tiles',false);
  const marked = flag => [...map.state.marks].filter(([, s]) => s[flag]).map(([id]) => id).sort((x, y) => x - y);
  const render = () => { for (let i=0;i<3;i++) { walls.render(gl,new Float32Array(16)); if (map.state.houses) houses.render(gl,new Float32Array(16)); ms+=300; } };
  walls.onAdd(map,gl); houses.onAdd(map,gl);
  render();
  assert.deepEqual([marked('walled'),marked('modelled')],[[1,2,3,4,99],[]]);   // no house layer yet: every building has walls
  map.state.houses=true; render();
  assert.deepEqual([marked('walled'),marked('modelled')],[[99],[1,2,3,4]]);   // the house models replace four boxes
  map.state.zoom=14.6; map.fire('move'); render();   // below house zoom: walls again, boxes back
  assert.deepEqual([marked('walled'),marked('modelled')],[[1,2,3,4,99],[]]);
  map.state.zoom=16; map.fire('move'); render();   // back at house zoom the models mark their footprints again
  assert.deepEqual(marked('modelled'),[1,2,3,4]);
  walls.onRemove(map,gl); houses.onRemove(map,gl);   // removed layers release every mark
  assert.deepEqual([marked('walled'),marked('modelled')],[[],[]]);
});

test('buildings take a band by ground distance, hold it near a boundary, and drop one past the triangle budget', () => {
  const a = app(['features/view3d/building-view']);
  const m = 1/111320, square = (east, north, id, h = 16) => ({ id, properties:{render_height:h,render_min_height:0},
    geometry:{type:'Polygon',coordinates:[[[east*m,north*m],[(east+20)*m,north*m],[(east+20)*m,(north+20)*m],[east*m,(north+20)*m],[east*m,north*m]]]} });
  const features = [square(100,0,1), square(530,0,2), square(1000,0,3), square(2000,0,4), square(3000,0,5)];
  const map = buildingMap(features);
  let west = 0;
  map.getCenter = () => Object.assign([west*m, 0], { lng: west*m, lat: 0 });
  const view = a.buildingView(map, 'material'), bands = () => features.map(f => view.bandOf(f));
  view.refresh(1000);
  assert.deepEqual([...bands()], [0,0,1,2,3]);   // near < 550 m, middle < 1500 m, far < 2400 m, then past the radius
  assert.deepEqual([...view.lod.counts], [2,1,1,1]);
  west = -60; view.refresh(1100);           // building 2 is now 600 m away: within 75 m of the edge, it stays near
  assert.equal(view.bandOf(features[1]), 0);
  west = -100; view.refresh(1200);          // 640 m: middle
  assert.equal(view.bandOf(features[1]), 1);
  map.state.zoom = 15; view.refresh(1300);  // under zoom 15.5 nothing is near
  assert.deepEqual(bands().slice(0, 3), [1,1,1]);
  // 300 tall blocks within 500 m: the nearest stay near until the estimate reaches the budget, the rest drop to middle.
  const crowd = [];
  for (let i = 0; i < 300; i++) crowd.push(square((i % 20) * 25, Math.floor(i / 20) * 25, 1000 + i, 60));
  const map2 = buildingMap(crowd), view2 = a.buildingView(map2, 'material');
  view2.refresh(1000);
  const near = crowd.filter(f => view2.bandOf(f) === 0), middle = crowd.filter(f => view2.bandOf(f) === 1);
  assert.ok(near.length > 50 && near.length < 200 && near.length + middle.length === 300, near.length + ' near');
  assert.ok(view2.lod.estimate[0] + view2.lod.estimate[1] <= a.BUILDING_TRIANGLE_BUDGET);
  assert.ok(Math.max(...near.map(f => f.lod.distance)) <= Math.min(...middle.map(f => f.lod.distance)) + 1e-9);
});

test('near blocks get plinth, cornice, parapet and balconies; middle ones plain walls; far ones none', () => {
  const a = app(facadeFiles, { maplibregl: buildingLibrary, ImageData: FakeImageData });
  const block = id => ({ id, properties:{render_height:18,render_min_height:0,material:'blue',style:'panel'},
    geometry:{type:'Polygon',coordinates:[[[0,0],[32,0],[32,16],[0,16],[0,0]]]} });
  const features = [block(1), block(2), block(3)], map = buildingMap(features), gl = buildingGl([]);
  let ms = 1000;
  a.performance = { now: () => ms };
  a.buildingView(map, 'material').bandOf = f => f.id - 1;   // 1 near, 2 middle, 3 far
  const walls = a.solidFacadeLayer('material','tiles',true);
  walls.onAdd(map,gl);
  for (let i=0;i<3;i++) { walls.render(gl,new Float32Array(16)); ms+=300; }
  const marked = [...map.state.marks].filter(([, s]) => s.walled).map(([id]) => id).sort();
  assert.deepEqual(marked, [1,2]);                     // the far block keeps MapLibre's whole extrusion
  const t = a.buildingView(map, 'material').lod.triangles.walls;
  assert.equal(t[1], 8);                               // four walls of two triangles
  assert.ok(t[0] > 8 + 4*16, t[0]);                    // plus the detail
  a.debug3d.detail = false; walls.redraw();
  for (let i=0;i<3;i++) { walls.render(gl,new Float32Array(16)); ms+=300; }
  assert.equal(t[0], 8);                               // the HUD switch leaves the detail out
  a.debug3d.detail = true;
});

test('full balcony instances reproduce the baked face corners, tints and orientation on terrain', () => {
  const lib={MercatorCoordinate:{fromLngLat:()=>({x:.5,y:.5,meterInMercatorCoordinateUnits:()=>1/40030174})}};
  const a = app(facadeFiles, { maplibregl: lib, ImageData: FakeImageData });
  const m=1/111195, ring=[[0,0],[24*m,18*m],[15*m,30*m],[-9*m,12*m],[0,0]];
  const map=buildingMap([{id:12, properties:{render_height:18,style:'panel'},
    geometry:{type:'Polygon',coordinates:[ring]}}]);
  map.state.dem={source:'terrain'};
  let ms=1000, mesh, rows;
  const gl=buildingGl([]), calls=[];
  gl.bufferSubData=(_,at,data)=>{if(data.length)mesh=data;};
  gl.bufferData=(_,data)=>{if(typeof data!=='number' && data.length!==120)rows=data;};
  gl.drawArraysInstanced=(_,first,n,count)=>calls.push([n,count]);
  a.performance={now:()=>ms};
  a.buildingView(map,'material').bandOf=()=>0;
  const walls=a.solidFacadeLayer('material','tiles',true);
  walls.onAdd(map,gl);
  function render(instance) {
    a.debug3d.balconyInstances=instance; a.debug3d.balconyLod=false; walls.redraw();
    for(let i=0;i<3;i++){walls.render(gl,new Float32Array(16));ms+=300;}
    return mesh;
  }
  const baked=render(false), basic=render(true), model=a.balconyModel();
  const n=walls.balconyStats().cached;
  assert.ok(n>0);
  assert.equal(baked.byteLength-basic.byteLength,n*960);
  assert.equal(rows.byteLength,n*48);
  assert.ok(calls.some(([vertices,count])=>vertices===30 && count===n));
  // Compare each quad's four corners, independent of winding and diagonal.
  let at=4*6*8, row=0;
  for(let edge=0;edge<4;edge++){
    at+=8*6*8; // trim
    const bays=Math.round((edge%2 ? 15 : 30)/a.facadeStyles.styles.find(s=>s.name==='panel').bay);
    for(let b=0;b<2*bays;b++,row+=12){
      for(const face of [1,2,3,0,4]){
        for(const v of [0,1,2,5]){
          const i=face*24+v*4, x=model[i], y=model[i+1], z=model[i+2], paint=model[i+3];
          const pos=[rows[row]+rows[row+4]*x+rows[row+6]*y,rows[row+1]+rows[row+5]*x+rows[row+7]*y,rows[row+2]+rows[row+3]*z];
          assert.ok([0,1,2,5].some(j=>pos.every((p,k)=>Math.abs(p-baked[at+j*8+k])<1e-4)));
          assert.equal(baked[at+6],rows[row+(paint ? 9 : 8)]);
          assert.equal(baked[at+7],rows[row+(paint===2 ? 11 : 10)]);
        }
        at+=48;
      }
    }
  }
  assert.equal(row,rows.length);
  assert.equal(at,baked.length);
  assert.equal(walls.balconyStats().uploaded,rows.byteLength);
  render(false);
  assert.equal(walls.balconyStats().triangles,0);
});

test('balcony projections use CSS pixels, hysteresis, visible wall ranges and stable uploads', () => {
  const a=app(['features/view3d/balconies']);
  const gl=buildingGl([]), batch=a.balconyRenderer(gl), map=buildingMap([]);
  const m=new Float32Array(16), anchor=[0,0,0,1];
  m[0]=2/390; m[5]=2/844;
  const rows=new Float32Array([3,8,18,42].flatMap(width=>[0,0,0,1,width,0,0,1,0,0,0,0]));
  batch.add(30,{rows,levels:new Uint8Array(4)});
  function check(first,serial) {
    batch.move();
    batch.prepare(map,{n:1,firsts:[first],counts:[30]},serial,1000,anchor,m);
  }
  check(30,1);
  assert.deepEqual([...batch.stats.counts],[0,1,1,1,1]);
  assert.equal(batch.stats.triangles,16);
  m[0]*=.9; check(30,1);
  assert.equal(batch.stats.uploaded,3*48);
  m[0]*=.8; check(30,1);
  assert.equal(batch.stats.triangles,8);
  check(0,2);
  assert.equal(batch.stats.triangles,0);
  a.debug3d.balconyLod=false; check(30,3);
  assert.equal(batch.stats.triangles,40);
  batch.reset(); check(30,4);
  assert.equal(batch.stats.triangles,0);
});

test('every wall carries whole window bays and floors in one colour per building', () => {
  const a = app(facadeFiles, { maplibregl: buildingLibrary, ImageData: FakeImageData });
  // A 35 m by 9 m block with a one-metre notch, in degrees near the equator.
  const m = 1/111195, ring = [[0,0],[35*m,0],[35*m,9*m],[18*m,9*m],[18*m,8*m],[0,8*m],[0,0]];
  const features = [{ id:120, properties:{render_height:17,render_min_height:0,material:'green',style:'panel'},
    geometry:{type:'Polygon',coordinates:[ring]} }];
  const map = buildingMap(features), uploads = [];
  const gl = new Proxy({ getShaderParameter: () => true, getProgramParameter: () => true,
    bufferSubData: (_, at, data) => uploads.push(Array.from(data)) }, { get: (o,k) => k in o ? o[k] : noop });
  let ms = 1000;
  a.performance = { now: () => ms };
  pinBands(a, map, 1);
  const walls = a.solidFacadeLayer('material','tiles',true);
  walls.onAdd(map,gl);
  for (let i=0;i<3;i++) { walls.render(gl,new Float32Array(16)); ms+=40; }
  const corners = [];
  for (let i=0;i<uploads[0].length;i+=8) corners.push(uploads[0].slice(i,i+8));
  assert.equal(corners.length,6*6);
  // 17 m of panel block at 3.1 m a floor is five floors.
  assert.ok(corners.every(c => Number.isInteger(c[3]) && (c[4]===0 || c[4]===5)));
  assert.equal(new Set(corners.map(c => c[6])).size,1);
  // The 35 m front fits ten 3.6 m bays; the one-metre return has no windows.
  const spans = [];
  for (let i=0;i<corners.length;i+=6) spans.push([corners[i+1][3]-corners[i][3],corners[i][5]]);
  // The third number also carries the style: 1000 for panel, the second style.
  assert.deepEqual(spans[0],[10,1105]);
  assert.deepEqual(spans[3],[1,1205]);
});

test('a footprint keeps its look, parts follow their building and mapped colours win', () => {
  const a = app(['features/view3d/facade-styles'], { ImageData: FakeImageData });
  const { look, names, styles, images } = a.facadeStyles;
  const block = { material:'green', style:'brick' };
  assert.deepEqual(look(block,1234562,true),look({...block},1234562,true));
  assert.equal(names[look(block,1234562,true).style],'brick');
  // A part stores its building's seed, so the tower matches the podium.
  assert.deepEqual(look({...block,seed:456},99992,true),look(block,1234562,true));
  assert.equal(look({...block,wall:'#bc9375'},1234562,true).color,0xbc9375);
  // With only house designs on, every wall is plaster.
  assert.equal(names[look(block,1234562,false).style],'plaster');
  // Street tiles name no style: the broad class and the spot on the map decide.
  assert.equal(names[look({material:'gold'},7,true,[23.32,42.69]).style],'stone');
  assert.notEqual(look({},7,true,[23.32,42.69]).seed,look({},7,true,[23.33,42.69]).seed);
  const tints = new Set();
  for (let id=10;id<4000;id+=10) tints.add(look(block,id,true).color);
  assert.ok(tints.size>=styles[names.indexOf('brick')].tints.length*5);
  names.forEach((_,i) => {
    const set = images(i);
    assert.deepEqual([set.ground.width,set.ground.height,set.middle.height,set.crown.height],[256,128,256,128]);
  });
});

test('footprint keys separate different outlines and match equal ones', () => {
  const a = app(['features/view3d/building-view']);
  const ring = [[23.3219,42.6977],[23.3221,42.6977],[23.3221,42.6979],[23.3219,42.6977]];
  const moved = ring.map(p => [p[0]+1e-6,p[1]]);
  assert.equal(a.footprintKey([ring]),a.footprintKey([ring.map(p => p.slice())]));
  assert.notEqual(a.footprintKey([ring]),a.footprintKey([moved]));
  assert.notEqual(a.footprintKey([ring]),a.footprintKey([ring,moved]));
  assert.notEqual(a.footprintKey([ring]),a.footprintKey([ring.slice().reverse()]));
});

test('indexed projection agrees with the full scan at intersections, long segments and distant fixes', () => {
  const a=app(['features/vehicles/route-line','features/vehicles/direction-arrows','features/vehicles/motion'],{window:{}});
  const pts=Array.from({length:1000},(_,i)=>[42.6+0.02*Math.sin(i/70),23.2+i*0.0004]);
  pts.push([43.3,24.8],[42.6,23.2]);
  const track=a.pathMeta(pts), indexed=a.nearbySegments;
  for (let i=0;i<150;i++) {
    const p=pts[i*7%pts.length], args=[track,p[0]+.0002,p[1]-.0001,(i*37)%360,i*80];
    a.nearbySegments=indexed;
    const hit=a.projectAlong(...args);
    a.nearbySegments=()=>null;
    assert.deepEqual(hit,a.projectAlong(...args));
  }
  a.nearbySegments=indexed;
  assert.equal(a.projectAlong(track,40,20,null,null),null);
  assert.ok(indexed(track,pts[500][0],pts[500][1],.735).length<80);
});

test('RAPTOR boards delayed and early trips inside the effective horizon and honors bans', () => {
  const tt={stopIds:['A','B'],patRoute:['R'],stopPatOff:[0,1,2],stopPatP:[0,0],stopPatI:[0,1],
    patStopOff:[0,2],patStops:[0,1],patInstOff:[0,1],patTimeOff:[0],footOff:[0,0,0],footTo:[],footSec:[],times:[3600,4200]};
  const a=app(['features/journeys/planner'],{tt,ttInstPat:[0]});
  function plan(time,ban) {
    return a.raptor([{s:0,sec:0}],[{s:1,sec:0}],6000,{0:{t:[time,time+600]}},ban,1).results;
  }
  assert.equal(plan(6300)[0].arr,6900);
  assert.equal(plan(6300,{0:true}).length,0);
  assert.equal(plan(11400)[0].arr,12000);
  assert.equal(plan(11401).length,0);
  tt.times=[14000,14600];
  assert.equal(plan(6150)[0].arr,6750);
});

test('a later departure can overtake a live trip, and a rider can stay aboard through a skipped stop', () => {
  const tt = {stopIds: ['A','B','C'], patRoute: ['R'], stopPatOff: [0,1,2,3], stopPatP: [0,0,0],
    stopPatI: [0,1,2], patStopOff: [0,3], patStops: [0,1,2], patInstOff: [0,2], patTimeOff: [0],
    footOff: [0,0,0,0], footTo: [], footSec: [], times: [6000,6400,6800,6100,6500,6900]};
  const a = app(['features/journeys/planner'], {tt, ttInstPat: [0,0]});
  function plan(from, to, predictions, bans) {
    return a.raptor([{s:from,sec:0}], [{s:to,sec:0}], 5900, predictions, bans, 1);
  }
  const congestion = {0: {t: [6000,7000,7500]}};
  assert.equal(plan(0,2,congestion).results[0].arr,6900);
  const skipped = {0: {t: [6000,a.R_SKIP,6300]}};
  assert.equal(plan(0,1,skipped).results[0].arr,6500);
  assert.equal(plan(0,2,skipped).results[0].arr,6300);
  assert.equal(plan(1,2,skipped,{1:true}).results.length,0);
});

test('single-ride routing agrees with exhaustive boarding for 180 mixed live timetables', () => {
  const rows = [[6000,6300,6600,6900], [6070,6370,6670,6970], [6140,6440,6740,7040]];
  const tt = {stopIds: ['A','B','C','D'], patRoute: ['R'], stopPatOff: [0,1,2,3,4], stopPatP: [0,0,0,0],
    stopPatI: [0,1,2,3], patStopOff: [0,4], patStops: [0,1,2,3], patInstOff: [0,3], patTimeOff: [0],
    footOff: [0,0,0,0,0], footTo: [], footSec: [], times: rows.flat()};
  const a = app(['features/journeys/planner'], {tt, ttInstPat: [0,0,0]});
  let seed = 17;
  function random(n) { seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return seed % n; }
  for (let run=0; run<180; run++) {
    const dep = 5600 + random(750), predictions = {}, bans = {};
    for (let trip=0; trip<rows.length; trip++) {
      if (random(4) === 0) bans[trip] = true;
      if (random(7) < 5) {
        const start = 5600 + random(1400), step = 100 + random(450);
        predictions[trip] = {t: rows[trip].map((_,i) => random(7) === 0 ? a.R_SKIP : start + i*step)};
      }
    }
    const access = [{s:0,sec:0}, {s:1,sec:170}];
    let fastest = Infinity;
    rows.forEach((scheduled, trip) => {
      const times = predictions[trip]?.t || scheduled;
      if (bans[trip] || times[3] === a.R_SKIP) return;
      if (access.some(entry => times[entry.s] >= dep + entry.sec)) fastest = Math.min(fastest,times[3]);
    });
    const route = a.raptor(access, [{s:3,sec:0}], dep, predictions, bans, 1);
    assert.equal(route.results[0]?.arr ?? Infinity, fastest, 'timetable ' + run);
  }
});

test('an offline area retries a retained tile when its transaction fails', async () => {
  const stored=new Map([['sofia_offline_areas',JSON.stringify([{id:'home',name:'Home',b:[23.32,42.69,23.32,42.69]}])]]);
  let fail=true,writes=0;
  const a=app(['shared/ui/format','shared/ui/place-icons','shared/storage/preferences','features/vehicles/route-line',
    'shared/map/preload','features/offline/areas'],{
    localStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)},builtStyle:{sources:{streets:{type:'vector',maxzoom:9,tiles:['ofm://test/{z}/{x}/{y}']}}},
    keepUrls:{},KEEP_T:1e13,verSwap:false,mapMode:'vector',storageOn:true,mapVer:'fixture',mapVerAt:0,renderDiag:noop,useVectorMap:noop,navigator:{},setTimeout:noop,
    idb:{keptKeys:async()=>({keys:{}}),get:async()=>({d:new Uint8Array(64)}),put:async(_,__,tile)=>{writes++;return fail ? null : tile.url;},dropTiles:async()=>{}}
  });
  await a.offline.sync();
  assert.equal(writes,2);
  assert.equal(a.offline.info().ready,0);
  assert.equal(JSON.parse(stored.get('sofia_offline_state')).home.failed,2);
  fail=false;
  await a.offline.sync();
  assert.equal(a.offline.info().ready,1);
  assert.equal(a.offline.info().bytes,128);
});

// Refactor step C3: a wall layer whose shaders fail stays in MapLibre's style (onAdd throws inside addLayer), so it
// must not draw half-made, crash every frame, or fail to be removed.
test('walls whose shaders fail to compile neither draw nor crash afterwards', () => {
  const a = app(facadeFiles, { maplibregl: buildingLibrary, ImageData: FakeImageData });
  const map = Object.assign(buildingMap(footprints(3)), { off: noop }), uploads = [];
  const gl = new Proxy({ getShaderParameter: () => false, getShaderInfoLog: () => 'ERROR: 0:1 syntax error', getProgramParameter: () => true,
    bufferData: (_, data) => uploads.push(data) }, { get: (o,k) => k in o ? o[k] : noop });
  let ms = 1000;
  a.performance = { now: () => ms };
  const walls = a.solidFacadeLayer('material','tiles',true);
  assert.throws(() => walls.onAdd(map,gl), /syntax error/);
  assert.doesNotThrow(() => { for (let i=0;i<3;i++) { walls.render(gl,new Float32Array(16)); ms+=300; } });
  assert.equal(uploads.length,0);
  assert.doesNotThrow(() => walls.onRemove(map,gl));
});
