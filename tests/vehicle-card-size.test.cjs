// Measuring the vehicle card before the camera frames it (features/vehicles/focus.js, vehPopupSize).
const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');

function measure(patchVeh, brokenHeight) {
  const body = [], logged = [];
  const node = () => { const n = { children: [], style: {}, isConnected: false, offsetHeight: 300, parentNode: null,
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); c.parentNode = null; return c; } }; return n; };
  const card = node();
  if (brokenHeight) Object.defineProperty(card, 'offsetHeight', { get() { throw new Error('layout broke'); } });
  const a = app(['features/vehicles/focus'], { vpW: () => 349, vehPopupEl: () => card, patchVeh, ui: 1, VP_GAP: 23,
    console: { warn: noop, error: (...m) => logged.push(m.map(String).join(' ')) } });
  a.document.createElement = node;
  a.document.body = { appendChild(c) { body.push(c); c.parentNode = this; return c; },
    removeChild(c) { body.splice(body.indexOf(c), 1); c.parentNode = null; return c; } };
  return { size: { ...a.vehPopupSize({}) }, body, card, logged, a };
}

test('the card is measured off-screen at its real width, and the probe is removed', () => {
  const { size, body, card } = measure(noop);
  assert.deepEqual(size, { w: (349 + 36), h: 300 + 44 + 11 + 23 });
  assert.equal(body.length, 0);
  assert.equal(card.parentNode, null);
});

test('a card that fails to render still gets a full card of room, and no probe is left on the page', () => {
  const { size, body, card, logged, a } = measure(() => { throw new Error('row broke'); });
  assert.deepEqual(size, { w: (349 + 36), h: 230 + 11 + 23 });
  assert.equal(body.length, 0);
  assert.equal(card.parentNode, null);
  assert.equal(a.appErrors.count, 1);
  assert.ok(logged.some(l => /row broke/.test(l)));
});

test('a measurement that fails with the probe attached still takes the probe off the page', () => {
  const { size, body, card, a } = measure(noop, true);
  assert.deepEqual(size, { w: (349 + 36), h: 230 + 11 + 23 });
  assert.equal(body.length, 0);
  assert.equal(card.parentNode, null);
  assert.equal(a.appErrors.count, 1);
});
