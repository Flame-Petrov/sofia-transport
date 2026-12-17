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
      assert.ok(t.scale[i] >= 0.75 && t.scale[i] <= 1.01, 'scale ' + t.scale[i]);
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
  assert.equal(rows.data.length, total * 6);
  for (let i = 0; i < rows.data.length; i += 6) assert.ok(Math.abs(Math.hypot(rows.data[i + 3], rows.data[i + 4]) - 1) < 1e-5);
  assert.ok(rows.groups.every(g => /\.(lod0|lod1|terrace)$/.test(g.name)));
  // a tighter budget draws fewer fronts and never more triangles than it allows
  const small = shops.rows([t], origin, eye, 1300, 5000, null, null).view;
  assert.ok(small.triangles <= 5000 && small.near + small.far < v.near + v.far);
});
