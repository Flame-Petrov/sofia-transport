// Data from outside the app checked where it comes in (refactor step C7): the CORS proxy prefix, a saved route under
// way and saved offline areas. The feed's route colour is checked in tests/static-feed.test.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');

function withProxy(saved) {
  return app(['shared/storage/preferences', 'shared/transit/proxy'], { localStorage: { getItem: () => saved, setItem: noop } }).proxy;
}

test('proxy: only an https prefix (or this computer\'s own http server) carries the feed requests', () => {
  assert.equal(withProxy(null), '');
  assert.equal(withProxy('https://corsproxy.io/?url='), 'https://corsproxy.io/?url=');
  assert.equal(withProxy('http://localhost:8080/fetch?u='), 'http://localhost:8080/fetch?u=');
  assert.equal(withProxy('http://127.0.0.1/p/'), 'http://127.0.0.1/p/');
  for (const bad of ['http://evil.example/?u=', 'javascript:alert(1)//', '/relative/', 'corsproxy.io/?url=', 'https://two words/']) {
    assert.equal(withProxy(bad), '', bad);
  }
});

function restoreCourse(saved) {
  const stored = new Map([['sofia_course', saved]]), started = [], timers = [];
  const a = app(['features/vehicles/route-line', 'features/journeys/guidance'], {
    store: (k, v) => { if (v === undefined) return stored.get(k); stored.set(k, v); },
    savedPlaces: { find: id => id === 'home' ? { id: 'home', name: 'Home' } : null },
    route: null, setTimeout: fn => timers.push(fn), navigator: {}, toast: noop
  });
  a.startRoute = p => { started.push(p.id); a.route = { placeId: p.id }; };
  a.setLocFollow = noop;
  a.document.getElementById = () => ({ classList: { add: noop, toggle: noop } });
  timers.forEach(fn => fn());
  return { stored, started };
}

test('a saved route under way comes back after a reload only while it is fresh and well formed', () => {
  const fresh = restoreCourse(JSON.stringify({ placeId: 'home', at: Date.now() - 60e3 }));
  assert.deepEqual(fresh.started, ['home']);
  for (const saved of [JSON.stringify({ placeId: 'home' }), JSON.stringify({ placeId: 'home', at: 'yesterday' }),
                       JSON.stringify({ placeId: 'home', at: Date.now() - 86400e3 }), '{not json', JSON.stringify({ placeId: 'gone', at: Date.now() })]) {
    const r = restoreCourse(saved);
    assert.deepEqual(r.started, [], saved);
    assert.equal(r.stored.get('sofia_course'), '', saved);
  }
});

function savedAreas(list) {
  const stored = new Map([['sofia_offline_areas', JSON.stringify(list)]]);
  const a = app(['shared/ui/format', 'shared/ui/place-icons', 'shared/storage/preferences',
    'features/vehicles/route-line', 'shared/map/preload', 'features/offline/areas'], {
    localStorage: { getItem: k => stored.get(k), setItem: (k, v) => stored.set(k, v) },
    builtStyle: { sources: { streets: { type: 'vector', maxzoom: 14, tiles: ['ofm://tiles.test/{z}/{x}/{y}'] } } },
    keepUrls: {}, verSwap: false, mapMode: 'vector', storageOn: false, mapVer: 'fixture', mapVerAt: 0,
    renderDiag: noop, useVectorMap: noop, navigator: {}, setTimeout: noop,
    idb: { keptKeys: async () => ({ keys: {} }), get: async () => null, dropTiles: async () => {} }, fetchTile: async () => new Uint8Array(1)
  });
  return a.offline.info().areas;   // how many areas were kept
}

test('saved offline areas larger than the app lets you add are dropped (the built-in Sofia area is kept)', () => {
  const sofia = { id: 'sofia', name: 'Sofia', b: [23.12, 42.52, 23.55, 42.83] };
  const town = { id: 'bansko', name: 'Bansko', b: [23.47, 41.83, 23.51, 41.85] };
  const country = { id: 'all', name: 'Bulgaria', b: [22.3, 41.2, 28.6, 44.2] };
  const backwards = { id: 'flip', name: 'Flip', b: [23.51, 41.85, 23.47, 41.83] };
  assert.equal(savedAreas([sofia, town]), 2);
  assert.equal(savedAreas([country]), 0);
  assert.equal(savedAreas([backwards]), 0);
  assert.equal(savedAreas([sofia, town, country, backwards]), 2);
});
