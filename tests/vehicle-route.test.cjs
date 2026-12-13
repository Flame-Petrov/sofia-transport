const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./app.cjs');

function fixture() {
  const a = app(['shared/transit/shapes', 'features/vehicles/motion', 'features/vehicles/runs',
    'features/vehicles/route-line', 'features/stops/stops', 'features/vehicles/lines'], {
    trips: { T: { route_id: 'R', shape_id: 'S' }, U: { route_id: 'X' } },
    routes: { R: { type: 3, short: '21' } }, TYPES: { 3: {} }, typeInfo: () => ({ color: 'red' })
  });
  a.shapes = { S: [[42.7, 23.3], [42.71, 23.3], [42.71, 23.31], [42.7, 23.3001]] };
  return a;
}

test('loop departure stays visible near the terminus and the actual arrival ends the run', () => {
  const a = fixture(), m = a.metaFor('S');
  const v = { d: { tripRef: 'T' }, pos: m.pts[0] };
  assert.equal(a.atEndOfRun(v), false);
  assert.equal(a.nearEndOfRun(v), false);
  v.mo = { kind: 'route', m };
  v.along = m.total - 110;
  assert.equal(a.atEndOfRun(v), false);
  assert.equal(a.nearEndOfRun(v), true);
  v.along = m.total - 10;
  assert.equal(a.atEndOfRun(v), true);
});

test('both cameras can predict a landing without shortening the live path', () => {
  const a = fixture(), m = a.metaFor('S');
  const v = { pos: m.pts[0].slice(), along: 0, mo: { kind: 'route', m, s0: 0, s1: 100, t0: 0, dur: 1000 } };
  assert.ok(a.predictedPosition(v, 900)[0] > v.pos[0]);
  assert.equal(v.along, 0);
  assert.deepEqual(v.pos, m.pts[0]);
});

test('a later trip update fills in a route-only position without switching lines or overriding known trips', () => {
  const a = fixture();
  const vehicle = { vehicle: { id: 'B' }, trip: { route_id: 'R' }, position: {} };
  a.tuByVehicle.B = { trip_id: 'U' };
  assert.equal(a.describe({vehicle}).tripRef, '');
  a.tuByVehicle.B = { trip_id: 'T' };
  assert.equal(a.describe({vehicle}).tripRef, 'T');
  vehicle.trip.trip_id = 'T';
  a.tuByVehicle.B = { trip_id: 'U' };
  assert.equal(a.describe({vehicle}).via, 'position');
});

test('cached stops still find the second visit along a repeated street', () => {
  const a = fixture(), stop = {id: 'A', lat: 42.705, lon: 23.3};
  const m = a.pathMeta([[42.7,23.3],[42.71,23.3],[42.7,23.3]]);
  const first = a.stopAlong(m, stop, 0);
  assert.ok(first > 500 && first < 600);
  assert.ok(a.stopAlong(m, stop, 1100) > 1600);
  assert.equal(a.stopAlong(m, stop, 10), first);
});

test('shape packing sorts quoted coordinates and discards sequence after sorting', async () => {
  const a = fixture();
  a.zipFile = async () => 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nS,42.71,23.3,2\nS,"42.7","23.3","1"';
  const data = await a.packShapes({});
  assert.equal(data.points.byteLength, 32);
  assert.deepEqual(Array.from(a.unpackShapes(data).S[0]), [42.7,23.3]);
});
