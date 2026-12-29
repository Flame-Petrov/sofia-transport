const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, site } = require('./app.cjs');

test('the assembled page creates one map and loads no second mapping engine', () => {
  const page = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
  assert.equal(page.match(/new maplibregl\.Map\(/g)?.length, 1);
  assert.doesNotMatch(page, /\bL\.map\(|\bL\.maplibreGL\(|(?:src|href)="https:[^"]*leaflet/i);
});

test('screen coordinates round trip between the tile, route and marker references', () => {
  const { L } = app(['shared/map/coordinates']);
  for (const z of [9, 13.25, 16, 19]) {
    const ll = L.latLng(42.698, 23.322);
    const p = L.project(ll, z);
    assert.ok(ll.distanceTo(L.unproject(p, z)) < 0.00001);
    const box = L.latLngBounds(L.unproject(p.subtract([150, 100]), z), L.unproject(p.add([150, 100]), z));
    assert.ok(box.contains(ll));
    const near = L.unproject(p.add([160, 0]), z);
    assert.ok(!box.contains(near) && box.pad(.1).contains(near));
  }
});

function budgetFor(phone) {
  const { renderBudget: budget } = app(['shared/map/render-budget'], { mapPixelRatio: () => 2, isPhone: () => phone });
  const map = { ratio: 2 }, gl = { getExtension: () => null };
  let t = 0;
  budget.attach({ getCanvas: () => ({ getContext: () => gl }), getPixelRatio: () => map.ratio,
    setPixelRatio: value => { map.ratio = value; }, isMoving: () => false });
  // `frames` frames of `dt` ms each; a window is 1.8 s
  map.tick = (dt, frames) => { for (let i = 0; i < frames; ++i) budget.sample(t += dt); };
  return { budget, map };
}

test('a desktop drops to pixel ratio 1 only after two slow windows and never below it', () => {
  const { budget, map } = budgetFor(false);
  map.tick(40, 45);                 // one slow window
  assert.equal(map.ratio, 2);
  map.tick(40, 45);                 // the second in a row
  assert.equal(map.ratio, 1);
  map.tick(80, 23 * 8);             // far slower, for a long time: a desktop GPU keeps ratio 1
  assert.equal(map.ratio, 1);
  map.tick(40, 45); map.tick(15, 120); map.tick(40, 45);   // slow windows that are not in a row
  assert.equal(map.ratio, 1);
  assert.equal(budget.level, 1);
});

test('the resolution recovers after three fast windows, and waits longer after a quick relapse', () => {
  const { budget, map } = budgetFor(false);
  map.tick(40, 90);
  assert.equal(map.ratio, 1);
  map.tick(15, 120 * 2);            // two windows at 60 frames a second, camera still
  assert.equal(map.ratio, 1);
  map.tick(15, 120);                // the third
  assert.equal(map.ratio, 2);
  map.tick(40, 90);                 // slow again within 20 s
  assert.equal(map.ratio, 1);
  assert.equal(budget.recover, 6);
  map.tick(15, 120 * 5);
  assert.equal(map.ratio, 1);
  map.tick(15, 120);
  assert.equal(map.ratio, 2);
});

test('a phone goes below ratio 1 only in an emergency, and software WebGL starts at 1', () => {
  const { map } = budgetFor(true);
  map.ratio = 1.5;
  map.tick(40, 90);
  assert.equal(map.ratio, 1);
  map.tick(40, 45 * 4);             // slow, but above 20 frames a second
  assert.equal(map.ratio, 1);
  map.tick(60, 30 * 2);             // under 20 frames a second for two windows
  assert.equal(map.ratio, .75);
  const soft = budgetFor(false);
  soft.budget.attach(null);
  soft.map.tick(15, 500);
  assert.ok(soft.budget.software && soft.budget.slow);
});

test('unchanged reports bypass marker updates while trip and position changes are distinguished', () => {
  const d = { key: 'bus', lat: 42.697, lon: 23.321, tripRef: 'a', ts: 100 };
  const vehicles = { bus: { d } };
  let updates = 0;
  const a = app(['shared/transit/live-feed'], {
    vehicles, trips: {}, describe: ent => ent.d, upsert: next => { vehicles.bus.d = next; updates++; }
  });
  const ingest = next => a.applyPositions({ entity: [{ vehicle: { position: {} }, d: next }] }, 100000);
  assert.equal(ingest({ ...d }).changed.length, 0);
  assert.equal(updates, 0);
  const position = ingest({ ...d, lon: 23.33 });
  assert.equal(position.membership, false);
  assert.equal(position.changed[0], vehicles.bus);
  assert.ok(ingest({ ...d, tripRef: 'b' }).membership);
  assert.equal(updates, 2);
});

test('3D style strips basemap symbol labels while keeping 2D basemap labels intact', () => {
  const source = fs.readFileSync(path.join(site, 'src/features/view3d/view.js'), 'utf8');
  const from = source.indexOf('    function style3d() {');
  const to = source.indexOf('\n    // ---- open / close ----', from);
  assert.ok(from > 0 && to > from);
  const vm = require('node:vm');
  const builtStyle = {
    version: 8,
    layers: [
      { id: 'background', type: 'background' },
      { id: 'road_primary', type: 'line', 'source-layer': 'transportation' },
      { id: 'building', type: 'fill', 'source-layer': 'building', maxzoom: 14 },
      { id: 'building-3d', type: 'fill-extrusion', 'source-layer': 'building', minzoom: 16 },
      { id: 'highway-name-major', type: 'symbol', layout: { 'text-field': '{name}' } },
      { id: 'poi_r1', type: 'symbol', layout: { 'text-field': '{name}' } },
      { id: 'place_city', type: 'symbol', layout: { 'text-field': '{name}' } }
    ]
  };
  const ctx = vm.createContext({ builtStyle, VIEW3D_BUILDING_ZOOM: 15, VIEW3D_BUILDING_OPACITY: 0.75 });
  vm.runInContext(source.slice(from, to), ctx);
  const s3 = ctx.style3d();
  assert.deepEqual(Array.from(s3.layers, l => l.id), ['background', 'road_primary', 'building', 'building-3d']);
  assert.equal(builtStyle.layers.filter(l => l.type === 'symbol').length, 3);
});
