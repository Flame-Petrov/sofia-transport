const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { app } = require('./app.cjs');

const site = path.resolve(__dirname, '..');
const context = app(['features/view3d/shop-tiles', 'features/view3d/shops'], { Intl, TextDecoder, atob, fetch: () => Promise.reject(new Error('no network')) });
const shops = vm.runInContext('shops', context);
const table = vm.runInContext('sofiaShopTiles', context);
const unpack = key => { const b = zlib.gunzipSync(Buffer.from(table[key], 'base64')); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const manifest = JSON.parse(readFileSync(path.join(site, 'models/shops/manifest.json'), 'utf8'));
const meshOf = name => shops.meshOf(new Uint8Array(readFileSync(path.join(site, 'models/shops', name + '.glb'))));

function clinics(count) {
  const tile = shops.decode(unpack('9252/6039'), 9252, 6039);
  const start = tile.owner.indexOf(1576901142);
  assert.ok(start >= 0);
  const t = Object.fromEntries(Object.entries(tile).map(([k, v]) => [k, v.slice(start, start + count)]));
  assert.ok(t.owner.every(id => id === 1576901142) && t.model.every(m => shops.models[m] === 'clinic'));
  return t;
}

function clinicFiles() {
  const files = {};
  for (const name of ['clinic.lod0.glb', 'clinic.lod1.glb']) {
    files[name] = readFileSync(path.join(site, 'models/shops', name)).toString('base64');
  }
  return files;
}

test('phone clinic corner: half-pixel pans keep both detailed fronts and move the eye by centimetres', () => {
  shops.useFiles(clinicFiles());
  const tile = clinics(2);
  const map = {getPitch: () => 60, getBearing: () => -152.6660057300922, getZoom: () => 18.8};
  const focal = 844 * 1.5, x = context.mercatorX(23.307661414146423);
  let prev;
  for (const step of [0, 1, 0, 1]) {
    const lat = 42.68550936305977 + step * .06296 / 111195;
    const y = context.mercatorY(lat), unit = 1 / (2 * Math.PI * 6371008.8 * Math.cos(lat * Math.PI / 180));
    const eye = shops.cameraEye(map, x, y, unit, focal, {});
    if (prev) {
      const metres = Math.hypot((eye.x - prev.x) / unit, (eye.y - prev.y) / unit, eye.height - prev.height);
      assert.ok(metres > .062 && metres < .064, String(metres));
    }
    const rows = shops.rows([tile], {x, y, unit}, eye, focal, 90000);
    assert.equal(rows.view.near, 2);
    assert.equal(rows.groups[0].name, 'clinic.lod0');
    prev = eye;
  }
});

test('detail survives zoom jitter and budget fallback separately for two shops in the same building', () => {
  shops.useFiles(clinicFiles());
  const t = clinics(2), origin = {x: 0, y: 0, unit: 1};
  t.y.fill(0);
  function draw(a, b, budget = 90000) {
    // At focal length 1000 a 4.5 m reference front projects to a or b CSS pixels.
    t.x.set([4500 / a, 4500 / b]);
    return shops.rows([t], origin, {...origin, height: 0}, 1000, budget);
  }
  assert.equal(draw(33, 29).view.near, 1);
  const reversed = draw(27, 31);
  assert.equal(reversed.view.near, 1);
  assert.equal(reversed.groups[0].name, 'clinic.lod1');
  assert.equal(draw(29, 30, 120).view.far, 2);
  assert.equal(draw(29, 30).view.near, 1);
  assert.equal(draw(25, 30).view.near, 0);
  assert.equal(draw(31, 31).view.near, 0);
  assert.equal(draw(33, 33).view.near, 2);
  assert.equal(draw(4.7, 4.4).view.far, 1);
  assert.equal(draw(4.7, 4.7).view.far, 1);
  assert.equal(draw(5.1, 5.1).view.far, 2);
});

test('a newly decoded fallback mesh must fit the remaining triangle budget', () => {
  shops.useFiles(clinicFiles());
  const t = clinics(1), origin = {x: t.x[0], y: t.y[0], unit: 1};
  assert.equal(shops.rows([t], origin, {...origin, height: 90}, 1000, 10).view.triangles, 0);
});

test('zooming out keeps an already loaded near mesh visible while its far GLB downloads', () => {
  const pending = app(['features/view3d/shops'], {TextDecoder, atob, fetch: () => new Promise(() => {})}).shops;
  pending.useFiles({...clinicFiles(), 'clinic.lod1.glb': 'models/shops/clinic.lod1.glb'});
  const t = clinics(1), origin = {x: t.x[0], y: t.y[0], unit: 1};
  const draw = (height, budget) => pending.rows([t], origin, {...origin, height}, 1000, budget).view;
  assert.equal(draw(90, 90000).near, 1);
  const waiting = draw(220, 90000);
  assert.equal(waiting.waiting, 1);
  assert.equal(waiting.near, 1);
  assert.equal(draw(220, 100).triangles, 0);
});

test('the model list matches tools/shop_data.py and the manifest', () => {
  const tool = readFileSync(path.join(site, 'tools/shop_data.py'), 'utf8');
  const listed = JSON.parse(tool.match(/MODELS = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  assert.deepEqual([...shops.models], listed);
  assert.deepEqual([...shops.models].sort(), manifest.map(m => m.id).sort());
});

test('every shop tile decodes inside its tile with a known model, a heading and a width scale', () => {
  let total = 0;
  const per = new Array(shops.models.length).fill(0);
  for (const key of Object.keys(table)) {
    const [tx, ty] = key.split('/').map(Number), t = shops.decode(unpack(key), tx, ty), s = 1 / 16384;
    for (let i = 0; i < t.x.length; i++) {
      assert.ok(t.x[i] >= tx * s && t.x[i] < (tx + 1) * s && t.y[i] >= ty * s && t.y[i] < (ty + 1) * s, key);
      assert.ok(t.model[i] < shops.models.length, key);
      assert.ok(t.heading[i] >= 0 && t.heading[i] < 2 * Math.PI + 1e-6);
      assert.ok(t.scale[i] >= 0.75 && t.scale[i] <= 1.30, 'scale ' + t.scale[i]);
      assert.ok(t.vertical[i]>.65 && t.vertical[i]<1.25);
      assert.ok(Number.isSafeInteger(t.owner[i]));
      const kind=manifest.find(m=>m.id===shops.models[t.model[i]]);
      assert.equal(t.owner[i]===0,kind.placement==='standalone');
      per[t.model[i]]++;
    }
    total += t.x.length;
  }
  assert.ok(total > 15000, 'fronts ' + total);
  shops.models.forEach((m, i) => assert.ok(per[i] > 0, 'no front uses ' + m));
});

test('every model file decodes into finite triangles within its budget, standing on the ground', () => {
  for (const m of manifest) {
    for (const [lod, file] of Object.entries(m.files)) {
      const mesh = meshOf(file.replace(/\.glb$/, '')), tris = mesh.length / 30;
      assert.ok(mesh.length % 30 === 0 && tris > 0, file);
      assert.equal(tris, m.triangles[lod], file);
      const limit = { lod0: m.placement === 'standalone' ? 1500 : 500, lod1: m.placement === 'standalone' ? 150 : 60, terrace: 300 }[lod];
      assert.ok(tris <= limit, file + ' ' + tris);
      let low = Infinity, back = Infinity, roles = new Set();
      for (let i = 0; i < mesh.length; i += 10) {
        for (let j = 0; j < 10; j++) assert.ok(Number.isFinite(mesh[i + j]), file);
        low = Math.min(low, mesh[i + 1]); back = Math.min(back, mesh[i + 2]); roles.add(mesh[i + 9]);
        assert.ok(mesh[i + 6] >= 0 && mesh[i + 6] <= 1 && mesh[i + 8] <= 1, file + ' colour');
      }
      assert.ok(Math.abs(low) < 0.01, file + ' low ' + low);
      if (m.placement === 'frontage') assert.ok(back >= 0.04 - 1e-6, file + ' behind the wall ' + back);
      if (lod === 'lod0' && !/^placeholder_[125]$|^place_of_worship$/.test(m.id)) assert.ok(roles.has(2), file + ' has no lit sign');
    }
  }
});

test('every attached business fits a distinct recessed opening of its own building', () => {
  const {decodeCityTile}=app(['features/view3d/city-tiles-store']);
  const city=JSON.parse(readFileSync(path.join(site,'src/features/view3d/city-tiles.js'),'utf8')
    .split('var sofiaCityTiles = ')[1].trim().slice(0,-1));
  const hosts=new Map();
  for(const [key,packed] of Object.entries(city)){
    const b=gunzip(packed), t=decodeCityTile(b,key), verts=new Int16Array(t.vertices.buffer);
    for(let i=0;i<t.hosts.length;i+=2){
      const id=t.hosts[i], k=t.hosts[i+1], bays=[];
      const start=t.spans.getUint32(k*20+12,true);
      const end=k+1<t.count?t.spans.getUint32(k*20+32,true):verts.length/8;
      for(let j=start;j<end;j++){
        if(t.vertices[j*16+15]!==252) continue;
        const o=j*8, dx=(verts[o+8]-verts[o])/16, dy=(verts[o+9]-verts[o+1])/16;
        const w=Math.hypot(dx,dy), u=t.origin.unit;
        const x=t.origin.x+((verts[o]+verts[o+8])/32+.5*dy/w)*u;
        const y=t.origin.y+((verts[o+1]+verts[o+9])/32-.5*dx/w)*u;
        bays.push({x,y,w,u,height:verts[o+18]/16});
        j+=3;
      }
      assert.ok(bays.length>0);
      hosts.set(id,bays);
    }
  }
  const lyulin=[];
  for(const key of Object.keys(table)){
    const t=shops.decode(unpack(key), ...key.split('/').map(Number));
    for(let i=0;i<t.model.length;i++){
      const id=t.owner[i];
      if(!id)continue;
      const bays=hosts.get(id), model=shops.models[t.model[i]];
      assert.ok(bays,'no host '+id);
      const j=bays.findIndex(b=>Math.hypot(t.x[i]-b.x,t.y[i]-b.y)<.105*b.u);
      assert.ok(j>=0,'unmatched '+id+' '+model);
      const [b]=bays.splice(j,1), spec=manifest.find(m=>m.id===model);
      assert.ok(spec.width*t.scale[i]<=b.w+.01,model+' width '+id);
      assert.ok(spec.height*t.vertical[i]<=b.height,model+' head '+id);
      if(id===4146155142)lyulin.push([model,b.height]);
    }
  }
  assert.ok([...hosts.values()].every(b=>!b.length));
  assert.deepEqual(lyulin.filter(([m])=>['bank','pharmacy','placeholder_1'].includes(m)).sort(),
    [['bank',3.875],['pharmacy',3.875],['placeholder_1',3.875]]);

  function gunzip(packed){return Uint8Array.from(zlib.gunzipSync(Buffer.from(packed,'base64'))).buffer;}
});

test('rows: nearest fronts first, near versions close, far ones beyond, the budget kept', () => {
  const embedded = {};
  for (const f of readdirSync(path.join(site, 'models/shops')).filter(f => f.endsWith('.glb'))) {
    embedded[f] = readFileSync(path.join(site, 'models/shops', f)).toString('base64');
  }
  shops.useFiles(embedded);
  const key = Object.keys(table).sort((a, b) => unpack(b).byteLength - unpack(a).byteLength)[0];
  const [tx, ty] = key.split('/').map(Number), t = shops.decode(unpack(key), tx, ty);
  const unit = 1 / (2 * Math.PI * 6378137 * Math.cos(42.7 * Math.PI / 180));
  const eye = { x: t.x[0], y: t.y[0], height: 40, unit };
  const origin = { x: t.x[0], y: t.y[0], unit };
  const rows = shops.rows([t], origin, eye, 1300, 60000, null, null);
  const v = rows.view;
  assert.ok(v.near > 0 && v.far > 0, JSON.stringify(v));
  assert.ok(v.triangles <= 60000, 'budget ' + v.triangles);
  const total = rows.groups.reduce((s, g) => s + g.count, 0);
  assert.equal(rows.data.length, total * 7);
  for (let i = 0; i < rows.data.length; i += 7) assert.ok(Math.abs(Math.hypot(rows.data[i + 3], rows.data[i + 4]) - 1) < 1e-5);
  assert.ok(rows.groups.every(g => /\.(lod0|lod1|terrace)$/.test(g.name)));
  // a tighter budget draws fewer fronts and never more triangles than it allows
  const small = shops.rows([t], origin, eye, 1300, 5000, null, null).view;
  assert.ok(small.triangles <= 5000 && small.near + small.far < v.near + v.far);

  const single={};
  const j=t.owner.findIndex(id=>id>0);
  for(const key of Object.keys(t))single[key]=t[key].slice(j,j+1);
  const center={...origin,x:t.x[j],y:t.y[j]};
  const draw=()=>shops.rows([single],center,{...center,height:30},1300,5000,null,()=>620).data;
  assert.equal(draw()[2],620);
  shops.setHosts([t.owner[j],0],[615*16],true);
  const fitted=draw();
  assert.equal(fitted[2],615);
  assert.ok(Math.abs(Math.hypot(fitted[0],fitted[1])-.30)<1e-5);
  assert.equal(fitted[6],t.vertical[j]);
  shops.setHosts([t.owner[j],0],null,false);
  assert.equal(draw()[2],620);
});
