// Characterization of the shared geo helpers (shared/map/geo.js, loaded by the harness for every fixture): these exact
// numbers come from the code as it stood in release 110, when the helpers lived in features/vehicles/route-line.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./app.cjs');

const a = app([]);
const ndk = [42.6850, 23.3189], serdika = [42.6977, 23.3219], far = [42.7300, 23.4100];

test('geo: degrees to radians, distances and bearings keep their values', () => {
  assert.equal(a.toRad(57.3), 1.0000736613927508);
  assert.equal(a.distM(ndk, serdika), 1433.3032492970478);
  assert.equal(a.distM(serdika, far), 8044.137339586106);
  assert.equal(a.distM(ndk, ndk), 0);
  assert.equal(a.bearingDeg(ndk, serdika), 9.848828667467671);
  assert.equal(a.bearingDeg(far, ndk), 236.12122110728563);
  assert.deepEqual([a.angleDiff(10, 350), a.angleDiff(-170, 170), a.angleDiff(90, 90), a.angleDiff(720, 30)], [20, 20, 0, 30]);
});
