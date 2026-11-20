const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { app, noop, site } = require('./app.cjs');

test('IndexedDB request success followed by a transaction abort never counts as saved', async () => {
  const txs = [];
  const db = { transaction() {
    const request = {result: 'tile'};
    const tx = {request, objectStore: () => ({put: () => request})};
    txs.push(tx);
    return tx;
  }};
  const a = app(['shared/storage/cache'], { setTimeout: noop, indexedDB: {open() {
    const request = {result: db};
    queueMicrotask(() => request.onsuccess());
    return request;
  }}});
  for (const commit of [false, true]) {
    let settled = false;
    const result = a.idb.put('tiles', null, {url: 'tile'}).then(key => { settled = true; return key; });
    await new Promise(resolve => setImmediate(resolve));
    const tx = txs.at(-1);
    tx.request.onsuccess?.();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    if (commit) tx.oncomplete();
    else tx.onabort();
    assert.equal(await result, commit ? 'tile' : null);
  }
});

test('a slow trip response cannot overwrite a later successful response or replay vehicle positions', async () => {
  const a = app(['shared/transit/live-feed'], { TU_URL: 'trips', TU_TIMEOUT_MS: 8000,
    decode: msg => msg, ovCache: {}, console: { warn: noop } });
  const pending = [], refreshes = [];
  a.fetchFeed = () => new Promise(resolve => pending.push(resolve));
  a.enrichPositions = () => false;
  a.refreshFeedViews = changed => refreshes.push(changed);
  a.applyPositions = () => assert.fail('Trip response replayed GPS');
  const msg = id => ({entity: [{trip_update: {trip: {trip_id: id}, vehicle: {id: 'bus'},
    stop_time_update: [{stop_id: 'A', arrival: {time: 200}}]}}]});
  const slow = a.refreshTripUpdates(1), fast = a.refreshTripUpdates(2);
  pending[1](msg('new'));
  await fast;
  pending[0](msg('old'));
  await slow;
  assert.equal(a.tuByVehicle.bus.trip_id, 'new');
  assert.equal(a.stopIndex.A[0].tripId, 'new');
  assert.deepEqual(refreshes, [false]);
  const broken = msg('partial');
  broken.entity.push({trip_update: {trip: {trip_id: 'bad'},stop_time_update: [null]}});
  const bad = a.refreshTripUpdates(3);
  pending[2](broken);
  await bad;
  assert.equal(a.lastTripSequence, 2);
  assert.deepEqual(Object.keys(a.tuByTrip), ['new']);
  assert.equal(a.stopIndex.A[0].tripId, 'new');
});

test('positions render while trip updates are pending and repeated GPS timestamps skip fleet rendering', async () => {
  const a = app(['shared/transit/live-feed'], { FEED_URL: 'positions', TU_URL: 'updates',
    FEED_TIMEOUT_MS: 8000, TU_TIMEOUT_MS: 8000, TU_REFRESH_MS: 15000, lastNewDataAt: 0, feedInterval: 9000,
    STALE_FEED_MS: 90000, decode: msg => msg, showReload: noop, setProgress: noop });
  let positions = 0, views = 0, statuses = 0;
  a.fetchFeed = url => url === 'positions' ? Promise.resolve({header: {timestamp: 100}}) : new Promise(noop);
  a.applyPositions = () => positions++;
  a.refreshFeedViews = () => views++;
  a.renderFeedStatus = () => statuses++;
  await a.update(false);
  assert.equal(a.busy, false);
  assert.deepEqual([positions, views], [1, 1]);
  await a.update(false);
  assert.deepEqual([positions, views, statuses], [1, 1, 1]);
});

test('failed model loads coalesce, respect retry time and decode a recovered asset only once', async () => {
  const bytes = readFileSync(path.join(site, 'models', 'bus.glb'));
  const requests = [], alarms = [];
  let now = 100, dirtied = 0;
  const a = app(['features/view3d/vehicle-models'], {
    TextDecoder, Date: {now: () => now}, setTimeout: (fn, ms) => alarms.push({fn, ms}),
    view3d: {vehicleSceneChanged: () => dirtied++},
    fetch: async url => {
      requests.push(url);
      return requests.length === 1 ? {ok: false, status: 503} :
        {ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)};
    }
  });
  a.vehicleMeshes[3] = 'models/bus.glb';
  assert.equal(a.availableVehicleMesh(3), undefined);
  assert.equal(a.availableVehicleMesh(3), undefined);
  await a.meshRequests[3];
  now += 29999;
  assert.equal(a.availableVehicleMesh(3), undefined);
  assert.equal(requests.length, 1);
  now += 2;
  assert.equal(alarms[0].ms, 30001);
  alarms[0].fn();
  a.availableVehicleMesh(3);
  await a.meshRequests[3];
  const mesh = a.availableVehicleMesh(3);
  assert.ok(mesh.length > 100 && mesh.every(Number.isFinite));
  assert.equal(a.availableVehicleMesh(3), mesh);
  assert.deepEqual(requests, ['models/bus.glb', 'models/bus.glb']);
  assert.equal(dirtied, 2);
});


// Refactor step C4: without instanced drawing (a WebGL 1 device without ANGLE_instanced_arrays) the vehicle model
// layer's onAdd throws. MapLibre keeps such a layer and renders it every frame: it must draw nothing and not throw.
test('vehicle models without instanced drawing stay out of the way', () => {
  const a = app(['features/view3d/vehicle-models'], { TextDecoder });
  const map = { getZoom: () => 18, triggerRepaint: () => {}, getTerrain: () => null };
  const gl = new Proxy({ drawArraysInstanced: undefined, getExtension: () => null }, { get: (o, k) => k in o ? o[k] : () => {} });
  const layer = a.vehicleModelLayer(() => [{ model: true, type: 3, c: [23.32, 42.69], bearing: 0, color: '#c4161c' }]);
  assert.throws(() => layer.onAdd(map, gl), /Instanced drawing is unavailable/);
  assert.doesNotThrow(() => layer.render(gl, new Float32Array(16)));
  assert.doesNotThrow(() => layer.onRemove(map, gl));
});

// Refactor step C8: network reads that never answer are given up.
function cacheWithClock(fetch) {
  const timers = [];
  const a = app(['shared/storage/cache'], { AbortController, fetch, indexedDB: { open: () => ({}) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; } });
  return { a, fire: ms => timers.filter(t => t.ms === ms && t.fn).forEach(t => t.fn()) };
}
const hangs = (url, options) => new Promise((_, reject) => options.signal.addEventListener('abort',
  () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))));

test('a request with no answer is given up with a clear reason; a caller\'s cancel stays a cancel', async () => {
  const { a, fire } = cacheWithClock(hangs);
  const waiting = a.fetchWithin('https://tiles.example/1/2/3.pbf', 30000, 'arrayBuffer');
  fire(30000);
  await assert.rejects(waiting, /no answer in 30 s/);
  const outer = new AbortController(), cancelled = a.fetchWithin('https://tiles.example/1/2/4.pbf', 30000, 'arrayBuffer', outer.signal);
  outer.abort();
  await assert.rejects(cancelled, e => e.name === 'AbortError');
  const ok = cacheWithClock(async () => ({ ok: false, status: 404 }));
  await assert.rejects(ok.a.fetchWithin('https://tiles.example/x.pbf', 30000, 'arrayBuffer'), e => e.status === 404 && /HTTP 404/.test(e.message));
});

test('a schedule download that stops sending data is given up instead of waiting for good', async () => {
  let reads = 0;
  const { a, fire } = cacheWithClock(async (url, options) => ({ ok: true, headers: { get: () => '1000' }, body: { getReader: () => ({
    read: () => reads++ === 0 ? Promise.resolve({ done: false, value: new Uint8Array(100) }) : hangs(url, options) }) } }));
  const progress = [];
  const download = a.fetchWithProgress('https://gtfs.example/static', (f, got) => progress.push(got));
  await new Promise(resolve => setImmediate(resolve));
  fire(30000);
  await assert.rejects(download, /stalled/);
  assert.deepEqual(progress, [100]);
});
