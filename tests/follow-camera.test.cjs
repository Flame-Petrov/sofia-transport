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
