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

test('quality only drops after sustained pressure and recovers gradually during motion', () => {
  const { renderBudget: budget } = app(['shared/map/render-budget'], { mapPixelRatio: () => 2, following: true });
  let ratio = 2, t = 0;
  const gl = { getExtension: () => null };
  budget.attach({ getCanvas: () => ({ getContext: () => gl }), getPixelRatio: () => ratio,
    setPixelRatio: value => { ratio = value; }, isMoving: () => false });
  function tick(dt, frames) { for (let i=0; i<frames; ++i) budget.sample(t += dt); }
  tick(40, 44);
  assert.equal(ratio, 2);
  tick(40, 1);
  assert.equal(ratio, 1);
  tick(40, 45);
  assert.equal(ratio, .75);
  tick(15, 479);
  assert.equal(ratio, .75);
  tick(15, 1);
  assert.equal(ratio, 1);
  budget.attach(null);
  tick(15, 500);
  assert.ok(budget.software && budget.slow);
  assert.equal(ratio, 1);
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
