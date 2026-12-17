const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { join } = require('node:path');
const { app, noop, site } = require('./app.cjs');
const files = ['city-materials','city-tiles-store','city-renderer'].map(f=>'features/view3d/'+f);
const data = (file, name) => JSON.parse(readFileSync(join(site,'src/features/view3d',file+'.js'),'utf8')
  .split('var '+name+' = ')[1].trim().replace(/;$/, ''));
const tiles = data('city-tiles','sofiaCityTiles');
const unpack = key => Uint8Array.from(gunzipSync(Buffer.from(tiles[key],'base64'))).buffer;
const sample = '9253/6039';

test('Musagenitsa platforms leave the central track corridor clear and respect roof visibility',()=>{
  const maplibregl={MercatorCoordinate:{fromLngLat:([lon,lat],z)=>({
    x:(lon-23.3644)*81870,y:(42.65855-lat)*111320,z
  })}};
  const {metroCanopyVertices,metroRoofSections}=app(['features/view3d/metro-canopies'],{maplibregl});
  const render=key=>metroCanopyVertices({getTerrain:()=>false},{unit:1,x:0,y:0},new Set([key]));
  assert.equal(render('outside').length,0);
  const [a,b]=metroRoofSections[3].map(([x,y,u,v])=>maplibregl.MercatorCoordinate.fromLngLat([(x+u)/2,(y+v)/2],0));
  const dx=b.x-a.x,dy=b.y-a.y, vertices=render('3/1');
  let edges=0;
  for(let i=0;i<vertices.length;i+=10) {
    if(vertices[i+3]!==1 || vertices[i+5]>.2)continue;
    const gap=Math.abs((vertices[i]-a.x)*dy-(vertices[i+1]-a.y)*dx)/Math.hypot(dx,dy);
    assert.ok(gap>=5);
    edges++;
  }
  assert.equal(edges,12);
});

test('every fitted model belongs to one tile, uses complete meshes and excludes fixed landmarks', () => {
  const {decodeCityTile} = app(files);
  const seen = new Set(data('landmark-data','landmarkSites').flatMap(s=>s.ids)), styles = new Set(), roofs = new Set();
  const markets = new Map();
  let total=0, parts=0, cells=0, lots=0, garages=0, halls=0, access=0, ramps=0, cars=0;
  for (const key of Object.keys(tiles)) {
    const t=decodeCityTile(unpack(key),key);
    const indices = t.width===2 ? new Uint16Array(t.indices.buffer) : new Uint32Array(t.indices.buffer);
    const vertices = new Int16Array(t.vertices.buffer);
    const count = vertices.length/8;
    for (const i of indices) if (i>=count) assert.fail(key+' invalid vertex index '+i);
    let buildings=0;
    for(let i=0;i<t.count;i++) {
      const o=i*20, id=t.spans.getFloat64(o,true), start=t.spans.getUint32(o+12,true);
      assert.ok(Number.isSafeInteger(id) && !seen.has(id), 'duplicate or invalid id '+id);
      seen.add(id);
      const end=i===t.count-1?count:t.spans.getUint32(o+32,true);
      const first=t.spans.getUint32(o+16,true), last=i===t.count-1?t.details.length/20:t.spans.getUint32(o+36,true);
      assert.ok(start<end && end<=count && first<=last && last<=t.details.length/20);
      const style=vertices[start*8+3];
      assert.ok(style>=0 && style<120);
      styles.add(style);
      let roof=false,transport=0;
      for(let j=start;j<end;j++){
        const code=vertices[j*8+3];
        const role=t.vertices[j*16+15];
        if(role>=218 && role<=222)transport|=1<<(role-218);
        if(code<120 && role>=232 && role<=237) {
          if(!markets.has(id))markets.set(id,[]);
          markets.get(id).push(role);
        }
        if(code===120||code===121) { roofs.add(code); roof=true; }
        else if(code!==style) assert.fail('multiple facades for '+id);
      }
      if(id<0){
        assert.ok(!roof && (transport&28),'missing site symbol '+id);
        if(transport&16)lots++;
        else if(transport&4)access++;
        else ramps++;
      } else {
        assert.ok(roof,'no roof for '+id);
        if(transport&1)garages++;
        if(transport&2)halls++;
        buildings++;
      }
      for(let j=first;j<last;j++) {
        if(t.details[j*20+14]!==5)continue;
        assert.ok((transport&16) && j+1<last && t.details[(j+1)*20+14]===6,'incomplete parked car');
        cars++;
      }
    }
    assert.equal(t.buildingCount,buildings);
    for(let j=0;j<t.hosts.length;j+=2)assert.ok(t.hosts[j]>=0);
    for(const c of t.cells) {
      const [x0,y0,x1,y1,top]=c.box;
      assert.ok(x0<x1 && y0<y1 && top>0);
      for(let j=c.first;j<c.first+c.count;j++) {
        const a=indices[j]*8, x=vertices[a]/16,y=vertices[a+1]/16,z=vertices[a+2]/16;
        if(x<x0 || x>x1 || y<y0 || y>y1 || z>top) assert.fail('cell clips a model in '+key);
      }
    }
    total+=t.buildingCount; parts+=t.details.length/20; cells+=t.cells.length;
  }
  assert.ok(lots>=1900 && garages>=9 && halls>=7 && access>=270 && ramps>=280 && cars>20000);
  assert.equal(styles.size,120);
  assert.ok(markets.size>=150);
  for(const [id,faces] of markets) {
    assert.equal(faces.length,4,'one sign per supermarket '+id);
    assert.ok(faces.every(flag=>flag===faces[0]));
  }
  for(const [index,id] of [1662158482,7673230162,2562965792,10599013722,651343452,266664912].entries())
    assert.equal(markets.get(id)?.[0],232+index,'supermarket '+id);
  assert.equal(markets.has(4146155142),false,'Lyulin mixed-use block');
  assert.deepEqual([...roofs].sort(),[120,121]);
  assert.ok(total>130000 && parts>1000000 && cells>5000);
});

test('rejects truncated tile data and broken draw ranges before uploading', () => {
  const {decodeCityTile}=app(files), data=unpack(sample);
  assert.throws(()=>decodeCityTile(data.slice(0,12),sample),/signature/);
  assert.throws(()=>decodeCityTile(data.slice(0,-1),sample),/length/);
  new DataView(data).setUint32(24+12,1,true);
  assert.throws(()=>decodeCityTile(data,sample),/cell/);
});

test('ground and upper material layers are deterministic and cached across frames', () => {
  const {cityMaterials}=app(files);
  const sheets=cityMaterials.sheets();
  assert.equal(sheets.length,(120*2+6)*128*64*4);
  assert.equal(cityMaterials.sheets(),sheets);
  assert.ok(Buffer.from(app(files).cityMaterials.sheets()).equals(Buffer.from(sheets)));
  for(let i=0;i<240;i++){
    const layer=sheets.subarray(i*32768,(i+1)*32768);
    // Garage doors are opaque on the ground floor.
    const garage=i>=216 && i<228 && i%2===0;
    assert.equal(layer.some((v,j)=>j%4===3 && v===112),!garage,'glass mask layer '+i);
    assert.ok(layer.some((v,j)=>j%4===3 && v!==112));
  }
  const signs=new Set();
  for(let i=240;i<246;i++){
    const mask=sheets.subarray(i*32768,(i+1)*32768).filter((v,j)=>j%4===3);
    assert.ok(mask.some(v=>v===255) && mask.some(v=>v===0));
    signs.add(Buffer.from(mask).toString('base64'));
  }
  assert.equal(signs.size,6);
});

test('terrain shifts the entire mesh and its fittings once and reverses exactly', () => {
  const {cityElevation,decodeCityTile}=app(files), t=decodeCityTile(unpack(sample),sample);
  const old=[t.vertices.slice(),t.details.slice()];
  let height=538.25;
  const map={getTerrain:()=>height!=null, queryTerrainElevation:()=>height};
  assert.equal(cityElevation(t,map),true);
  for(const [index,stride] of [[0,8],[1,10]]) {
    const before=new Int16Array(old[index].buffer), after=new Int16Array([t.vertices,t.details][index].buffer);
    for(let i=2;i<after.length;i+=stride) if(after[i]-before[i]!==height*16) assert.fail('split model');
  }
  assert.equal(cityElevation(t,map),false);
  height=null;
  assert.equal(cityElevation(t,map),true);
  assert.deepEqual([t.vertices,t.details],old);
});

const settle = () => new Promise(resolve=>setImmediate(resolve));
function fixture(fetch,keys=[sample]) {
  const world=app(files,{sofiaCityTiles:Object.fromEntries(keys.map(k=>[k,k])),isPhone:()=>true,console:{warn:noop}});
  world.fetchPreparedTile=fetch;
  const marks=new Set(), listeners={}, uploads=[], matrix=new Float64Array(16);
  let disposed=0;
  const map={
    on:(e,f)=>listeners[e]=f, off:e=>delete listeners[e],
    getSource:()=>true, getTerrain:()=>null, triggerRepaint:noop, isMoving:()=>false,
    getCenter:()=>({lng:23.32,lat:42.696}),
    setFeatureState({id},{modelled}) {
      assert.ok(id>=0,'a freestanding site cannot suppress a building');
      if(modelled) {assert.ok(uploads.length && uploads.length%3===0); marks.add(id);}
      else marks.delete(id);
    }
  };
  const gl={createBuffer:()=>({}),bindBuffer:noop,bufferData:(_,data)=>uploads.push(data.length),deleteBuffer:()=>disposed++};
  const store=world.cityStore(map,gl,'source');
  return {world,gl,map,store,marks,uploads,listeners,disposed:()=>disposed,tick:now=>store.tick(matrix,now)};
}

test('repeated camera moves reuse all resident buffers and mark each building only after upload',async () => {
  let requests=0;
  const f=fixture(async()=>{requests++;return unpack(sample);});
  f.tick(0);
  assert.equal(f.marks.size,0);
  await settle();
  assert.equal(f.marks.size,0);
  f.tick(100);
  assert.ok(f.marks.size>100);
  assert.equal(f.marks.size,f.store.stats.buildings);
  for(let i=0;i<120;i++){f.listeners.move();f.tick(110+i*16);}
  f.store.pause(true);
  assert.equal(f.marks.size,0);
  f.store.pause(false);
  assert.equal(f.marks.size,f.store.stats.buildings);
  assert.equal(requests,1);
  assert.equal(f.uploads.length,3);
  assert.equal(f.store.stats.uploads,1);
  f.store.destroy();
  assert.equal(f.marks.size,0);
  assert.equal(f.disposed(),3);
  assert.deepEqual(f.listeners,{});
});

test('failed downloads leave the extrusion visible, back off and recover',async () => {
  let attempts=0;
  const f=fixture(async()=>{if(!attempts++) throw Error('offline');return unpack(sample);});
  f.tick(0); await settle(); f.tick(100);
  assert.equal(f.store.stats.failures,1);
  assert.equal(f.marks.size,0);
  assert.equal(attempts,1);
  f.tick(performance.now()+16000); await settle(); f.tick(performance.now()+16100);
  assert.ok(f.marks.size>0);
  f.store.destroy();
});

test('a failed instance buffer leaves fallback buildings visible and releases partial allocations',async () => {
  const f=fixture(async()=>unpack(sample));
  f.gl.createBuffer=()=>f.uploads.length===2?null:{};
  f.tick(0);await settle();f.tick(100);
  assert.equal(f.store.stats.failures,1);
  assert.equal(f.store.stats.uploads,0);
  assert.equal(f.disposed(),2);
  assert.equal(f.marks.size,0);
  f.store.destroy();
});

test('phone cache reserves space for the closest tiles without reloading the same distant tile',async () => {
  const keys=['9252/6039','9253/6039','9254/6039'];
  let requests=0;
  const f=fixture(async key=>{requests++;return key;},keys);
  // Exaggerate the sizes so only one of these neighbours fits.
  f.world.decodeCityTile=key=>{
    const spans=new DataView(new ArrayBuffer(20));
    spans.setFloat64(0,keys.indexOf(key),true);
    return {key,spans,count:1,buildingCount:1,bytes:20*1048576,vertices:[],indices:[],details:[]};
  };
  async function orbit(key) {
    f.map.getCenter=()=>({lng:(+key.split('/')[0]+.5)*360/16384-180,lat:42.696});
    for(let i=0;i<20;i++) {f.listeners.move();f.tick(performance.now());await settle();}
    assert.deepEqual([...f.store.tiles.keys()],[key]);
    assert.deepEqual([...f.marks],[keys.indexOf(key)]);
  }
  await orbit(keys[1]);
  assert.equal(requests,3);
  await orbit(keys[2]);
  assert.equal(requests,4);
  assert.equal(f.store.stats.evictions,1);
  f.store.destroy();
});

test('an old map cannot claim new buildings after its download completes',async () => {
  let finish;
  const f=fixture(()=>new Promise(resolve=>finish=resolve));
  f.tick(0);
  f.store.destroy();
  finish(unpack(sample));await settle();
  assert.equal(f.uploads.length,0);
  assert.equal(f.marks.size,0);
});

test('shader failure leaves a removable layer without any building claims', () => {
  const a=app(files), uploads=[];
  const gl=new Proxy({getShaderParameter:()=>false,getShaderInfoLog:()=>'syntax error',bufferData:(_,data)=>uploads.push(data)},
    {get:(o,k)=>k in o?o[k]:noop});
  const layer=a.cityLayer('material','tiles');
  assert.throws(()=>layer.onAdd({},gl),/syntax error/);
  layer.render(gl,new Float32Array(16));
  assert.equal(layer.modelled(),0);
  assert.equal(uploads.length,0);
  layer.onRemove();
});
