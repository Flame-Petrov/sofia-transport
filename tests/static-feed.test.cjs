// The schedule archive (shared/transit/static-feed.js): what happens after it is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');

// A schedule zip with two stops and one route, read on the main thread (no Worker in Node).
const FILES = {
  'routes.txt': 'route_id,route_short_name,route_type,route_color\nR,94,3,FF0000',
  'trips.txt': 'trip_id,route_id,service_id,trip_headsign\nT,R,S,Mladost',
  'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\nA,One,42.7,23.31\nB,Two,42.71,23.32'
};
const zip = {
  files: Object.fromEntries(Object.keys(FILES).map(n => [n, {}])),
  file: re => Object.keys(FILES).filter(n => re.test(n)).map(n => ({ async: () => Promise.resolve(FILES[n]) }))
};

function load(extra = {}) {
  const calls = { broken: 0, update: 0 };
  const a = app(['shared/transit/static-feed'], {
    JSZip: { loadAsync: () => Promise.resolve(zip) }, Worker: function () { throw new Error('no workers here'); },
    URL: { createObjectURL: () => 'blob:', revokeObjectURL: noop }, Blob: function () {},
    setProgress: noop, afterLoad: noop, loadShapes: noop, ttEnsure: noop, renderStops: noop,
    update: () => { calls.update++; }, console: { warn: noop, error: noop }, ...extra
  });
  return { a, calls };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('schedule: a failure drawing its stops keeps the archive (no fresh 15 MB download)', async () => {
  const { a, calls } = load({ renderStops: () => { throw new Error('stop layer broke'); } });
  a.processStatic(new ArrayBuffer(8), () => { calls.broken++; });
  await settle();
  assert.equal(calls.broken, 0);
  assert.equal(a.staticState, 'ok');
  assert.equal(calls.update, 1);
  assert.equal(a.appErrors.count, 1);
  assert.match(a.appErrors.last, /stop layer broke/);
  assert.equal(a.routes.R.color, '#FF0000');
});

test('schedule: reading it again indexes each stop once', async () => {
  const { a } = load();
  a.processStatic(new ArrayBuffer(8));
  await settle();
  a.processStatic(new ArrayBuffer(8));
  await settle();
  const indexed = Object.values(a.stopGrid).reduce((n, cell) => n + cell.length, 0);
  assert.equal(indexed, 2);
});

test('schedule: a broken archive still falls back (the saved copy is replaced)', async () => {
  let broken = 0;
  const { a } = load({ JSZip: { loadAsync: () => Promise.reject(new Error('not a zip')) } });
  a.processStatic(new ArrayBuffer(8), () => { broken++; });
  await settle();
  assert.equal(broken, 1);
});

test('schedule: a route colour that is not six hex digits is dropped (it goes into style attributes)', async () => {
  const bad = { ...FILES, 'routes.txt': 'route_id,route_short_name,route_type,route_color\nR,94,3,FF0000\nX,1,7,red;background:url(x)\nY,2,7,12345' };
  const z = { files: zip.files, file: re => Object.keys(bad).filter(n => re.test(n)).map(n => ({ async: () => Promise.resolve(bad[n]) })) };
  const { a } = load({ JSZip: { loadAsync: () => Promise.resolve(z) } });
  a.processStatic(new ArrayBuffer(8));
  await settle();
  assert.deepEqual([a.routes.R.color, a.routes.X.color, a.routes.Y.color], ['#FF0000', null, null]);
});
