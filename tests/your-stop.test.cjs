// "Your stop" (features/stops/your-stop.js): the stop a tracked vehicle counts down to, changed only through its
// owner's functions (refactor step E1a).
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./app.cjs');

function yourStop() {
  const calls = [];
  const a = app(['features/stops/your-stop'], {
    selected: null, shapes: {},
    drawRouteStops: () => calls.push('route stops'), drawPath: () => calls.push('path')
  });
  a.select = v => { calls.push('select'); a.selected = v; a.takeAimedStop(); };   // as tracking.js's select() does
  a.drawFocusStop = () => calls.push('your stop');
  return { a, calls };
}

test('your stop: a vehicle picked from a stop\'s list is tracked to that stop', () => {
  const { a, calls } = yourStop();
  const bus = { d: { key: 'A1' } }, stop = { id: 'S1' }, guess = { predicted: 1 };
  a.aimYourStop(stop, guess);
  a.trackAimed(bus);
  assert.deepEqual(calls, ['select']);
  assert.equal(a.focusedStop, stop);
  assert.equal(a.focusGuessEta, guess);
  assert.equal(a.pendingFocusStop, null);
  assert.equal(a.pendingGuessEta, null);
});

test('your stop: picking another stop for the vehicle already tracked retargets it at once', () => {
  const { a, calls } = yourStop();
  const bus = { d: { key: 'A1' } };
  a.selected = bus;
  a.setYourStop({ id: 'S1' }, { predicted: 1 });
  a.aimYourStop({ id: 'S2' });
  a.trackAimed(bus);
  assert.deepEqual(calls, ['your stop', 'route stops', 'path']);
  assert.equal(a.focusedStop.id, 'S2');
  assert.equal(a.focusGuessEta, null);
});

test('your stop: clearing it leaves nothing aimed or current', () => {
  const { a } = yourStop();
  a.setYourStop({ id: 'S1' }, { predicted: 1 });
  a.setYourStop(null);
  assert.equal(a.focusedStop, null);
  assert.equal(a.focusGuessEta, null);
});
