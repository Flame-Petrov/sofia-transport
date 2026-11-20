// The shared rider-facing formats in shared/ui/format.js. deviceClock replaced four identical copies
// (chipClock, clockOf, clockHM and one inline) and must keep showing the device's own clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./app.cjs');

const a = app(['shared/ui/format']);

test('format: clock times follow the device, 24-hour', () => {
  const at = new Date(2026, 10, 20, 7, 5).getTime();   // 07:05 on this device's clock
  assert.equal(a.deviceClock(at), new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }));
  assert.match(a.deviceClock(at), /07.05/);
  assert.match(a.deviceClock(new Date(2026, 10, 20, 23, 59).getTime()), /23.59/);
});

test('format: minutes until something read "now" once due', () => {
  assert.deepEqual([a.minsText(-2), a.minsText(0), a.minsText(1), a.minsText(45)], ['now', 'now', '1 min', '45 min']);
});

test('format: distances in metres, then kilometres', () => {
  assert.deepEqual([a.fmtM(44), a.fmtM(999), a.fmtM(1500), a.fmtM(12345)], ['40 m', '1000 m', '1.5 km', '12 km']);
});
