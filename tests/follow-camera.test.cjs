const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');

// The follow camera with a fake map that records pans and events, on a clock the test moves.
function camera(extra = {}) {
  const clock = { t: 1000 }, steps = [], events = [];
  const map = {
    on: noop, flush: noop, getSize: () => ({ x: 800, y: 600 }),
    _rawPanBy: (step, live) => steps.push({ x: step.x, y: step.y, live }),
    fire: name => { events.push(name); return map; }
  };
  const a = app(['shared/map/coordinates', 'shared/map/follow-camera'], {
    map, performance: { now: () => clock.t }, reduceMotion: false, following: true, zooming: false,
    selected: { pos: [42.7, 23.3] }, metersPerPixel: () => 1, ...extra
  });
  return { a, clock, steps, events };
}

test('a steady subject moves the map by its own motion, a sudden jump eases out over about 200 ms', () => {
  const { a, steps } = camera();
  const { L } = a, st = { off: L.point(0, 0), jog: L.point(0, 0) };
  a.lockCam(st, L.point(1, 0), L.point(0, 0), 16, a.FOLLOW_TAU, true, null);
  assert.equal(steps.length, 1);
  assert.ok(Math.abs(steps[0].x - 1) < 1e-9 && steps[0].live);   // no lag behind a moving subject
  steps.length = 0;
  // the subject jumps 50 px: folded, the map moves only a share of it this frame
  a.lockCam(st, L.point(50, 0), L.point(0, 0), 16, a.FOLLOW_TAU, true, L.point(50, 0));
  assert.ok(steps[0].x > 3 && steps[0].x < 4.5, String(steps[0].x));
  let moved = steps[0].x;
  for (let i = 0; i < 62; i++) {
    a.lockCam(st, L.point(50 - moved, 0), L.point(0, 0), 16, a.FOLLOW_TAU, true, null);
    moved += steps[steps.length - 1].x;
  }
  assert.ok(Math.abs(moved - 50) < 0.5, String(moved));   // all of it after about a second
});

test('followJog folds replans and layout shifts, ignores ordinary motion and re-centres after a teleport', () => {
  const { a } = camera();
  const { L } = a, st = { off: L.point(0, 0) }, center = L.point(400, 300);
  assert.equal(a.followJog(st, L.point(1000, 1000), center, 16, 16), null);           // first frame: remembers
  assert.equal(a.followJog(st, L.point(1000.3, 1000), center, 16, 16), null);         // 19 m/s: ordinary motion
  assert.deepEqual(a.followJog(st, L.point(1030.3, 1000), center, 16, 16), L.point(30, 0));   // 30 m in 16 ms
  assert.deepEqual(a.followJog(st, L.point(1030.3, 1000), L.point(400, 260), 16, 16), L.point(0, 40));   // card opened
  assert.equal(a.followJog(st, L.point(5000, 1000), L.point(400, 260), 16, 16), null);   // > 1,500 m
  assert.equal(st.off, null);                                                         // glides like a switch
});

test('a following camera sends a light refresh every 300 px and the full moveend only once it rests', () => {
  const { a, clock, events } = camera();
  const { L } = a;
  for (let i = 0; i < 140; i++) { clock.t += 16; a.camStep(L.point(2, 0), true); a.camSettle(); }
  assert.equal(events.filter(e => e === 'moveend').length, 0);
  assert.equal(events.filter(e => e === 'followrefresh').length, 0);   // 280 px in 2.2 s
  for (let i = 0; i < 20; i++) { clock.t += 16; a.camStep(L.point(2, 0), true); a.camSettle(); }
  assert.equal(events.filter(e => e === 'followrefresh').length, 1);
  assert.ok(a.cameraBusy());
  clock.t += 300; a.camSettle();
  assert.equal(events.filter(e => e === 'moveend').length, 0);
  clock.t += 400; a.camSettle(); a.camSettle();
  assert.equal(events.filter(e => e === 'moveend').length, 1);          // settled: once
  assert.ok(!a.cameraBusy());
  assert.ok(a.trackedViewPad(0.2) >= 0.5);                            // 300 px of the 600 px side
  a.following = false;
  assert.equal(a.trackedViewPad(0.2), 0.2);
});

test('the motion clock advances with the frame time and corrects drift from the wall clock gently', () => {
  let wall = 50000, perf = 0;
  const a = app(['features/vehicles/motion'], {
    Date: { now: () => wall }, performance: { now: () => perf }, vehicles: {}, selected: null, zooming: false,
    followFrame: noop, locFrame: noop, camSettle: noop, toRad: d => d * Math.PI / 180
  });
  const first = a.motionClock(0);
  perf = 16.7; wall = 50017;                                     // the wall clock reads a whole millisecond
  assert.ok(Math.abs(a.motionClock(16.7) - first - 16.7) < 0.05);
  perf = 1000; wall = 51200;                                     // 200 ms of drift: a small share per call
  const before = a.motionClock(1000);
  assert.ok(before - first < 1010);
  perf = 2000; wall = 60000;                                     // the computer slept: taken at once
  assert.ok(Math.abs(a.motionClock(2000) - 60000) < 1);
});

test('the render budget keeps the canvas size while a camera moves the flat map, then applies it', () => {
  let busy = true, redraws = 0;
  const { renderBudget: budget } = app(['shared/map/render-budget'], {
    mapPixelRatio: () => 2, isPhone: () => false, cameraBusy: () => busy
  });
  const map = { ratio: 2 }, gl = { getExtension: () => null };
  budget.attach({ getCanvas: () => ({ getContext: () => gl }), getPixelRatio: () => map.ratio,
    setPixelRatio: value => { map.ratio = value; }, redraw: () => { redraws++; } });
  let t = 0;
  for (let i = 0; i < 90; i++) budget.sample(t += 40);   // two slow windows while following
  assert.equal(map.ratio, 2);
  assert.ok(budget.waiting);
  busy = false;
  budget.sample(t += 40);
  assert.equal(map.ratio, 1);
  assert.equal(redraws, 1);                               // drawn at the new size in the same task
  assert.ok(!budget.waiting);
});

test('zooming while following a moving vehicle zooms strictly around the vehicle, never around the cursor', () => {
  const clock = { t: 1000 }, events = [];
  const selected = { pos: [42.6977, 23.3250] };
  const map = { on: noop, flush: noop, stop: noop, fire: name => { events.push(name); return map; } };
  const a = app(['shared/map/coordinates', 'shared/map/follow-camera'], {
    map,
    performance: { now: () => clock.t },
    reduceMotion: false,
    following: true,
    followHold: false,
    zooming: false,
    selected,
    lookAt: 1000,
    lookFor: selected,
    LOOK_EASE_MS: 1200,
    metersPerPixel: lat => 156543.03392 * Math.cos(lat * Math.PI / 180) / (2 ** z)
  });
  const { L } = a;
  let z = 16, center = L.latLng([42.6977, 23.3219]);
  const size = L.point(1280, 800);
  const topLeft = () => L.project(center, z).subtract(size.divideBy(2));
  // Off-center vehicle screen target (panel open on the left + look-ahead lean)
  const targetCenter = L.point(850, 420), targetLean = L.point(70, -35);
  const expectedScreen = targetCenter.subtract(targetLean);
  a.lookOff = targetLean;
  a.followTarget = () => ({ center: targetCenter, lean: targetLean });
  center = L.unproject(L.project(selected.pos, z).subtract(expectedScreen).add(size.divideBy(2)), z);
  let origin = topLeft();
  Object.assign(map, {
    getSize: () => size,
    getZoom: () => z,
    getCenter: () => center,
    getPixelOrigin: () => origin,
    _getMapPanePos: () => origin.subtract(topLeft()),
    project: (ll, level = z) => L.project(ll, level),
    unproject: (p, level = z) => L.unproject(p, level),
    _rawPanBy(step) {
      center = L.unproject(L.project(center, z).add(step), z);
    },
    _rawZoomTo(c, level) {
      center = L.latLng(c);
      z = level;
      origin = topLeft();
    }
  });

  // Lock the follow camera onto the vehicle, then trigger +1.5 zoom while the bus drives east every frame
  a.followFrame(clock.t);
  a.followZoomBy(1.5);
  for (let i = 0; i < 45; i++) {
    clock.t += 16;
    selected.pos = [selected.pos[0] + 0.000001, selected.pos[1] + 0.000003];
    a.followFrame(clock.t);
    const screen = L.project(selected.pos, z).subtract(topLeft());
    assert.ok(Math.hypot(screen.x - expectedScreen.x, screen.y - expectedScreen.y) < 0.05,
      `frame ${i}: vehicle drifted to (${screen.x.toFixed(2)}, ${screen.y.toFixed(2)})`);
  }
  assert.ok(Math.abs(z - 17.5) < 0.002, `expected zoom 17.5, got ${z}`);
  assert.ok(events.includes('zoom') && events.includes('zoomend'));
});

test('wheel scrolling inside a 3D popup list does not hijack scroll into follow zoom', () => {
  const listeners = new Map(), zooms = [];
  function fakeEl() {
    return {
      style: {}, classList: { add: noop }, clientWidth: 1280, clientHeight: 800,
      appendChild: noop, prepend: noop,
      addEventListener: (name, fn) => listeners.set(name, fn)
    };
  }
  const a = app(['shared/map/coordinates', 'shared/map/viewport'], {
    window: { addEventListener: noop },
    navigator: { maxTouchPoints: 0 },
    following: true,
    selected: { pos: [42.6977, 23.3219] },
    followPoint: () => null,
    followZoomBy: d => zooms.push(d)
  });
  a.document.createElement = fakeEl;
  const vp = a.createViewport(fakeEl(), [42.6977, 23.3219], 16);
  // Simulate gl attached so zoomFollowBy routes to followZoomBy
  vp.attach({
    on: noop, getZoom: () => 15, getCenter: () => ({ lat: 42.6977, lng: 23.3219 }),
    scrollZoom: { disable: noop, enable: noop }, touchZoomRotate: { disable: noop, enable: noop, disableRotation: noop },
    doubleClickZoom: { disable: noop, enable: noop }, boxZoom: { disable: noop, enable: noop }
  });
  const onWheel = listeners.get('wheel');
  let prevented = false, stopped = false;
  // Scroll inside a 3D popup (.maplibregl-popup): must not preventDefault or zoom
  onWheel({
    deltaY: 120, deltaMode: 0, ctrlKey: false,
    target: { closest: sel => sel.includes('.maplibregl-popup') ? {} : null },
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; }
  });
  assert.equal(prevented, false);
  assert.equal(stopped, false);
  assert.deepEqual(zooms, []);

  // Scroll on the map canvas itself: must preventDefault and zoom around the followed vehicle
  onWheel({
    deltaY: 120, deltaMode: 0, ctrlKey: false,
    target: { closest: () => null },
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; }
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(zooms.length, 1);
});
