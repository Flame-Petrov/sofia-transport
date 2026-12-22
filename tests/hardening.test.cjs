// What the app does with bad input, failed downloads and answers that come too late (docs/security.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { app, noop, site } = require('./app.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));

// protobuf.js itself comes from a CDN: here "decoding" hands the message straight through
function decoder(message, extra = {}) {
  const type = { decode: () => message, toObject: m => structuredClone(m) };
  return app(['shared/storage/preferences', 'shared/transit/realtime-decoder'], {
    protobuf: { parse: () => ({ root: { lookupType: () => type } }) }, ...extra
  });
}

test('feed: vehicles, trips and stops named like an object\'s own properties are left out, the rest stay', () => {
  const at = { latitude: 42.7, longitude: 23.3 };
  const a = decoder({ header: { timestamp: 5 }, entity: [
    { id: '1', vehicle: { position: at, vehicle: { id: 'constructor' } } },
    { id: '2', vehicle: { position: at, vehicle: { id: '__proto__' } } },
    { id: '3', vehicle: { position: at, vehicle: { id: 'A1', label: 'toString' } } },
    { id: '4', vehicle: { position: at, vehicle: { id: 'A2' }, trip: { trip_id: 'valueOf' } } },
    { id: '5', vehicle: { position: at, vehicle: { id: 'A3', label: '1210' }, trip: { trip_id: 'T', route_id: 'R' } } },
    { id: '6', trip_update: { trip: { trip_id: 'T' }, stop_time_update: [{ stop_id: '__proto__' }, { stop_id: 'S1' }, { stop_sequence: 3 }] } }
  ] });
  const msg = a.decode(new ArrayBuffer(0));
  assert.deepEqual(Array.from(msg.entity, e => e.id), ['5', '6']);
  assert.deepEqual(Array.from(msg.entity[1].trip_update.stop_time_update, u => u.stop_id || u.stop_sequence), ['S1', 3]);
});

test('feed: an answer without a header is a failed check; a header without vehicles is a quiet night', () => {
  assert.throws(() => decoder({}).decode(new ArrayBuffer(0)), /empty/);
  assert.equal(decoder({ header: { timestamp: 5 } }).decode(new ArrayBuffer(0)).entity.length, 0);
});

test('feed: without protobuf.js the app starts, and each check asks the second CDN for the same bytes', async () => {
  const added = [];
  const a = app(['shared/storage/preferences', 'shared/transit/realtime-decoder'], {});
  a.document.createElement = () => ({ remove: noop });
  a.document.head = { appendChild: s => added.push(s) };
  a.document.getElementById = id => id === 'protobufLibrary' ? { integrity: 'sha384-pinned' } : null;
  const first = a.protobufReady();
  assert.equal(a.protobufReady(), first);   // one request, however many checks wait for it
  added[0].onerror();
  await assert.rejects(first, /did not load/);
  const second = a.protobufReady();
  assert.equal(added.length, 2);
  assert.match(added[1].src, /^https:\/\/unpkg\.com\/protobufjs@7\.2\.6\//);
  assert.equal(added[1].integrity, 'sha384-pinned');
  assert.equal(added[1].crossOrigin, 'anonymous');
  added[1].onload();
  await second;
});

test('schedule worker: runs JSZip\'s checked text, and does not start when the hash does not match', async () => {
  const sources = [], asked = [];
  let answer = () => Promise.resolve({ text: async () => 'LIBRARY_TEXT;' });
  const a = app(['shared/transit/static-feed'], {
    Blob: function (parts) { sources.push(parts.join('')); }, URL: { createObjectURL: () => 'blob:', revokeObjectURL: noop },
    Worker: function () { this.terminate = noop; this.postMessage = () => this.onmessage({ data: { rows: 3 } }); },
    fetch: (url, options) => { asked.push([url, options.integrity]); return answer(); }
  });
  a.document.getElementById = () => ({ src: 'https://cdn.example/jszip.js', integrity: 'sha384-pinned' });
  answer = () => Promise.reject(new TypeError('integrity'));
  await assert.rejects(a.runArchiveJob([], async function () {}), /integrity/);
  assert.equal(sources.length, 0);
  answer = () => Promise.resolve({ text: async () => 'LIBRARY_TEXT;' });
  assert.equal((await a.runArchiveJob([], async function () {})).rows, 3);   // a failed download is asked for again
  await a.runArchiveJob([], async function () {});
  assert.deepEqual(asked, [['https://cdn.example/jszip.js', 'sha384-pinned'], ['https://cdn.example/jszip.js', 'sha384-pinned']]);
  assert.match(sources[0], /^LIBRARY_TEXT;/);
  assert.doesNotMatch(sources[0], /importScripts/);
});

// The shared tile download alone (base-map.js as a whole needs a map)
function tiles() {
  const source = readFileSync(path.join(site, 'src/shared/map/base-map.js'), 'utf8').replace(/\r\n/g, '\n');
  const from = source.indexOf('  var tileInflight = {};'), to = source.indexOf('  // A month-old build');
  assert.ok(from > 0 && to > from);
  const downloads = [];
  const context = vm.createContext({
    AbortController, DOMException, Date, TILE_TIMEOUT_MS: 1000, KEEP_T: 0,
    idb: { put: (store, key, value) => Promise.resolve(value.url) },
    fetchWithin: (url, ms, read, signal) => new Promise((resolve, reject) => {
      downloads.push({ url, signal, finish: resolve });
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })
  });
  vm.runInContext(source.slice(from, to), context);
  return { fetchTile: context.fetchTile, downloads };
}

test('tiles: the map giving a tile up does not fail the offline area waiting for the same download', async () => {
  const { fetchTile, downloads } = tiles(), map = new AbortController();
  const forMap = fetchTile('u', map.signal), forArea = fetchTile('u', undefined, true);
  map.abort();
  await assert.rejects(forMap, { name: 'AbortError' });
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].signal.aborted, false);
  downloads[0].finish(new ArrayBuffer(3));
  assert.equal((await forArea).byteLength, 3);
});

test('tiles: a download nobody waits for any more stops, and the next request starts afresh', async () => {
  const { fetchTile, downloads } = tiles(), a = new AbortController(), b = new AbortController();
  const one = fetchTile('u', a.signal), two = fetchTile('u', b.signal);
  a.abort();
  b.abort();
  const again = fetchTile('u');
  await assert.rejects(one, { name: 'AbortError' });
  await assert.rejects(two, { name: 'AbortError' });
  assert.equal(downloads[0].signal.aborted, true);
  assert.equal(downloads.length, 2);
  downloads[1].finish(new ArrayBuffer(4));
  assert.equal((await again).byteLength, 4);
  await assert.rejects(fetchTile('v', a.signal), { name: 'AbortError' });   // given up before it was asked for
  await tick();
});

function guidance(extra = {}) {
  const locks = [], asked = [];
  const a = app(['features/vehicles/route-line', 'features/journeys/guidance'], {
    store: noop, toast: noop, savedPlaces: { find: () => null }, route: null, loc: { watchId: 1, fix: null }, onFix: noop,
    navigator: {
      wakeLock: { request: () => new Promise(resolve => {
        asked.push(() => {
          const lock = Object.assign(new EventTarget(), { held: true, release() { this.held = false; this.dispatchEvent(new Event('release')); } });
          locks.push(lock); resolve(lock);
        });
      }) },
      geolocation: { getCurrentPosition: noop }
    }, ...extra
  });
  return { a, asked, held: () => locks.filter(l => l.held).length };
}

test('screen lock: one granted after the route ended is given back, and requests do not double', async () => {
  const { a, asked, held } = guidance();
  a.keepScreenOn(true);
  a.keepScreenOn(true);
  assert.equal(asked.length, 1);
  a.keepScreenOn(false);
  asked[0]();
  await tick();
  assert.equal(held(), 0);
  a.keepScreenOn(true);
  asked[1]();
  await tick();
  assert.equal(held(), 1);
  a.keepScreenOn(false);
  assert.equal(held(), 0);
});

test('location switched off during guidance stays off when the phone is unlocked', async () => {
  const fixes = [], waiting = [];
  const { a, asked } = guidance({ onFix: p => fixes.push(p), setTimeout: noop });
  a.navigator.geolocation.getCurrentPosition = ok => waiting.push(ok);
  a.route = { go: true, state: 'wait', ways: [] };
  a.courseTick = noop;
  a.document.hidden = false;
  a.loc.watchId = null;   // location.js, stopLocation
  a.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(waiting.length, 0);
  assert.equal(asked.length, 0);   // and the screen may go dark
  a.loc.watchId = 4;
  a.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(asked.length, 1);
  a.loc.watchId = null;   // switched off while the fresh fix was on its way
  waiting[0]({ coords: {} });
  assert.equal(fixes.length, 0);
});

test('page: the policy names the built script by its hash and every library by address, each with its own hash', () => {
  const html = readFileSync(path.join(site, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  const allowed = /script-src ([^;]+)/.exec(policy)[1].split(' ');
  const own = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  assert.ok(allowed.includes("'sha256-" + crypto.createHash('sha256').update(own).digest('base64') + "'"));
  assert.ok(!allowed.includes("'unsafe-inline'"));
  const libraries = [...html.matchAll(/<script [^>]*src="([^"]+)"[^>]*>/g)];
  assert.equal(libraries.length, 3);
  for (const [tag, src] of libraries) {
    assert.ok(allowed.includes(src), src);
    assert.match(tag, /integrity="sha384-[^"]{64}"/);
  }
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<link'));
});
