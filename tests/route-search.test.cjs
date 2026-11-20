// Searching a route to a saved place (features/journeys/route.js), before the timetable is involved.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');

function search(staticState, staticZip) {
  const timers = [];
  const a = app(['features/journeys/route'], {
    route: { placeId: 'home', ways: [], state: '' }, savedPlaces: { find: () => ({ id: 'home', lat: 42.7, lon: 23.3 }) },
    loc: { state: 'on', fix: { ll: { lat: 42.69, lng: 23.32 } } }, staticState, staticZip,
    renderRoute: noop, endRoute: noop, setTimeout: (fn, ms) => { timers.push(ms); return timers.length; },
    ttEnsure: () => Promise.resolve(null), loadShapes: () => Promise.resolve({}), ttInfo: {}
  });
  a.routeSearch();
  return { a, timers };
}

test('route search waits while the schedule is still loading', () => {
  const { a, timers } = search('loading', null);
  assert.deepEqual(timers, [1500]);
  assert.equal(a.route.state, 'search');
});

test('route search says the timetable is unavailable when the schedule failed, instead of waiting forever', () => {
  const { a, timers } = search('failed', null);
  assert.deepEqual(timers, []);
  assert.equal(a.route.state, 'err');
  assert.match(a.route.msg, /timetable isn't available/);
});
