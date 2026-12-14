// Frustum culling (src/features/view3d/frustum.js) against a camera built the way MapLibre 4.7.1 builds its
// custom-layer matrix (transform._calcMatrices): perspective, flip, step back, pitch, bearing, then Mercator units.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./app.cjs');

const { frustum } = app([]);

// ---- a MapLibre-style camera ----
function multiply(a, b) {   // column-major 4x4
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
const ident = () => Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const scale = (x, y, z) => { const m = ident(); m[0] = x; m[5] = y; m[10] = z; return m; };
const translate = (x, y, z) => { const m = ident(); m[12] = x; m[13] = y; m[14] = z; return m; };
const rotateX = a => { const m = ident(); m[5] = Math.cos(a); m[6] = Math.sin(a); m[9] = -Math.sin(a); m[10] = Math.cos(a); return m; };
const rotateZ = a => { const m = ident(); m[0] = Math.cos(a); m[1] = Math.sin(a); m[4] = -Math.sin(a); m[5] = Math.cos(a); return m; };
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), m = new Float64Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = 2 * far * near / (near - far);
  return m;
}
// center: Mercator [x, y]; returns the matrix a custom layer gets, from Mercator x, y, z to clip space.
function camera({ center = [0.5641, 0.3801], zoom = 16.5, pitch = 60, bearing = 0, width = 1280, height = 800, fov = 36.87 }) {
  const worldSize = 512 * Math.pow(2, zoom), fovR = fov * Math.PI / 180, pitchR = pitch * Math.PI / 180;
  const toCenter = 0.5 / Math.tan(fovR / 2) * height;
  const groundAngle = Math.PI / 2 + pitchR, fovAbove = fovR / 2;
  const topHalf = Math.sin(fovAbove) * toCenter / Math.sin(Math.min(Math.max(Math.PI - groundAngle - fovAbove, 0.01), Math.PI - 0.01));
  const far = (Math.cos(Math.PI / 2 - pitchR) * topHalf + toCenter) * 1.01, near = height / 50;
  let m = perspective(fovR, width / height, near, far);
  m = multiply(m, scale(1, -1, 1));
  m = multiply(m, translate(0, 0, -toCenter));
  m = multiply(m, rotateX(pitchR));
  m = multiply(m, rotateZ(-bearing * Math.PI / 180));
  m = multiply(m, translate(-center[0] * worldSize, -center[1] * worldSize, 0));
  return multiply(m, scale(worldSize, worldSize, worldSize));
}
function clip(m, x, y, z) {
  return [0, 1, 2, 3].map(r => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
}
const insideClip = (c, k = 1) => c[3] > 0 && Math.abs(c[0]) <= k * c[3] && Math.abs(c[1]) <= k * c[3] && Math.abs(c[2]) <= c[3];
const insidePlanes = (p, x, y, z) => [0, 4, 8, 12, 16, 20].every(k => p[k] * x + p[k + 1] * y + p[k + 2] * z + p[k + 3] >= -1e-9);
// A deterministic stream of numbers in [0, 1).
function random(seed) { return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }; }
const METRE = 1 / (2 * Math.PI * 6371008.8 * Math.cos(42.7 * Math.PI / 180));   // Mercator units per metre in Sofia

const cameras = [{}, { bearing: 45, pitch: 62, zoom: 16.8 }, { bearing: 200, pitch: 50, zoom: 15.6 }, { pitch: 0, zoom: 17 },
  { pitch: 75, bearing: 300, zoom: 18.4 }, { pitch: 85, zoom: 14.3, width: 390, height: 844 }];

test('the planes agree with clip space for points around the view', () => {
  for (const cam of cameras) {
    const m = camera(cam), p = frustum.planes(m, 1), rnd = random(7);
    const c = cam.center || [0.5641, 0.3801], span = 1500 * METRE * Math.pow(2, 16.5 - (cam.zoom || 16.5));
    let inside = 0;
    for (let i = 0; i < 4000; i++) {
      const x = c[0] + (rnd() - 0.5) * 2 * span, y = c[1] + (rnd() - 0.5) * 2 * span, z = rnd() * 300 * METRE;
      // Points within a few centimetres of a plane can fall either way in rounding.
      if ([0, 4, 8, 12, 16, 20].some(k => Math.abs(p[k] * x + p[k + 1] * y + p[k + 2] * z + p[k + 3]) < 1e-8)) continue;
      const want = insideClip(clip(m, x, y, z)), got = insidePlanes(p, x, y, z);
      assert.equal(got, want, `camera ${JSON.stringify(cam)} point ${x} ${y} ${z}`);
      if (want) inside++;
    }
    assert.ok(inside > 20, 'some points fall inside: ' + inside);
  }
});

test('a fence takes in what lies a little beyond the screen edges, less toward the horizon', () => {
  const m = camera({ bearing: 30 }), p = frustum.planes(m, 1), fence = frustum.planes(m, 1.2), rnd = random(11);
  const c = [0.5641, 0.3801];
  let extra = 0;
  for (let i = 0; i < 4000; i++) {
    const x = c[0] + (rnd() - 0.5) * 6000 * METRE, y = c[1] + (rnd() - 0.5) * 6000 * METRE, z = rnd() * 100 * METRE;
    const cc = clip(m, x, y, z);
    if (insidePlanes(p, x, y, z)) assert.ok(insidePlanes(fence, x, y, z), 'the fence holds the view');
    // left, right and bottom are 20 % wider, the top 5 %
    const sideways = cc[3] > 0 && Math.abs(cc[0]) <= 1.19 * cc[3] && cc[1] >= -1.19 * cc[3] && cc[1] <= 1.04 * cc[3] && Math.abs(cc[2]) <= cc[3];
    if (sideways) assert.ok(insidePlanes(fence, x, y, z));
    if (!insidePlanes(p, x, y, z) && insidePlanes(fence, x, y, z)) extra++;
  }
  assert.ok(extra > 0);
  assert.equal(frustum.planes(new Float32Array(16), 1), null, 'no view volume: nothing to cull');
});

test('box tests never drop a box with a corner on screen, and drop boxes wholly off it', () => {
  for (const cam of cameras) {
    const m = camera(cam), p = frustum.planes(m, 1), rnd = random(3);
    const c = cam.center || [0.5641, 0.3801], span = 4000 * METRE * Math.pow(2, 16.5 - (cam.zoom || 16.5));
    let dropped = 0;
    for (let i = 0; i < 3000; i++) {
      const x0 = c[0] + (rnd() - 0.5) * 2 * span, y0 = c[1] + (rnd() - 0.5) * 2 * span, s = rnd() * 80 * METRE, h = rnd() * 60 * METRE;
      const corners = [];
      for (let k = 0; k < 8; k++) corners.push(clip(m, k & 1 ? x0 + s : x0, k & 2 ? y0 + s : y0, k & 4 ? h : 0));
      const any = corners.some(cc => insideClip(cc));
      const kept = frustum.box(p, x0, y0, 0, x0 + s, y0 + s, h);
      if (any) assert.ok(kept, 'a box with a corner on screen is kept');
      const where = frustum.classify(p, x0, y0, 0, x0 + s, y0 + s, h);
      assert.equal(where > 0, kept);
      if (where === 2) assert.ok(corners.every(cc => insideClip(cc)), 'wholly inside means every corner inside');
      if (!kept) dropped++;
    }
    assert.ok(dropped > 100, 'boxes off screen are dropped: ' + dropped);
  }
});

test('covers() says whether the screen is still inside a fence, and footprint() bounds the fence on the ground', () => {
  const at = { bearing: 20, pitch: 60, zoom: 16.5 }, fence = frustum.planes(camera(at), 1.15), top = 60 * METRE;
  assert.ok(frustum.covers(fence, frustum.planes(camera(at), 1), 0, top), 'the same camera');
  assert.ok(frustum.covers(fence, frustum.planes(camera({ ...at, bearing: 21 }), 1), 0, top), 'a one-degree turn');
  assert.ok(!frustum.covers(fence, frustum.planes(camera({ ...at, bearing: 35 }), 1), 0, top), 'a fifteen-degree turn');
  assert.ok(!frustum.covers(fence, frustum.planes(camera({ ...at, center: [0.5641 + 300 * METRE, 0.3801] }), 1), 0, top), 'a 300 m pan');
  assert.ok(!frustum.covers(fence, frustum.planes(camera({ ...at, zoom: 16 }), 1), 0, top), 'zoomed out');
  assert.ok(!frustum.covers(null, frustum.planes(camera(at), 1), 0, top));
  // Every point of the view between the heights lies inside the footprint.
  const m = camera(at), p = frustum.planes(m, 1), area = frustum.footprint(p, 0, top), rnd = random(5);
  let n = 0;
  for (let i = 0; i < 4000; i++) {
    const x = 0.5641 + (rnd() - 0.5) * 3000 * METRE, y = 0.3801 + (rnd() - 0.5) * 3000 * METRE, z = rnd() * top;
    if (!insidePlanes(p, x, y, z)) continue;
    n++;
    assert.ok(x >= area[0] - 1e-12 && x <= area[2] + 1e-12 && y >= area[1] - 1e-12 && y <= area[3] + 1e-12);
  }
  assert.ok(n > 100);
});

test('stretch() adds a box\'s ground shadow, a point at height z falling (x - rx z, y - ry z)', () => {
  assert.deepEqual(Array.from(frustum.stretch(0, 0, 0, 10, 10, 20, 0.5, -1)), [-10, 0, 0, 10, 30, 20]);
  assert.deepEqual(Array.from(frustum.stretch(0, 0, 5, 10, 10, 20, 0, 0)), [0, 0, 0, 10, 10, 20]);
});

// ---- pieces of a buffer (walls, houses, landmarks) ----
function grid(n, step, size, height) {   // n × n boxes in a layer's metre frame, centred on its origin, row by row
  const boxes = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * step, y = (j - (n - 1) / 2) * step;
    boxes.push([x, y, 0, x + size, y + size, height]);
  }
  return boxes;
}
const origin = { x: 0.5641, y: 0.3801, unit: METRE };
function onScreen(m, b) {   // a box with a corner on screen, or one the screen's centre ray hits
  for (let k = 0; k < 8; k++) {
    const c = clip(m, origin.x + (k & 1 ? b[3] : b[0]) * METRE, origin.y + (k & 2 ? b[4] : b[1]) * METRE, (k & 4 ? b[5] : b[2]) * METRE);
    if (insideClip(c)) return true;
  }
  return false;
}
function drawnSet(r, size) {   // which pieces (each `size` vertices, in order) a set of ranges draws
  const set = new Set();
  for (let i = 0; i < r.n; i++) for (let v = r.firsts[i]; v < r.firsts[i] + r.counts[i]; v += size) set.add(Math.floor(v / size));
  return set;
}

test('pieces: every piece on screen is drawn, most of the others are not, in a few ranges', () => {
  const boxes = grid(20, 100, 20, 10), pieces = frustum.pieces(1.15), size = 36;
  pieces.update(1, add => boxes.forEach((b, i) => add(i * size, size, ...b)));
  for (const cam of [{ pitch: 0 }, { pitch: 60, bearing: 30 }, { pitch: 70, bearing: 200, zoom: 17 }]) {
    const m = camera({ center: [origin.x, origin.y], ...cam });
    const r = pieces.ranges(m, origin, null, true), drawn = drawnSet(r, size);
    const visible = boxes.map((b, i) => onScreen(m, b) ? i : -1).filter(i => i >= 0);
    assert.ok(visible.length > 3, 'some boxes on screen');
    for (const i of visible) assert.ok(drawn.has(i), `box ${i} on screen is drawn (${JSON.stringify(cam)})`);
    assert.ok(drawn.size < boxes.length * 0.6, `most boxes off screen are left out: ${drawn.size} of ${boxes.length}`);
    assert.ok(r.n <= 48);
    assert.equal(pieces.stats.total, boxes.length * size);
  }
});

test('pieces: the answer is kept while the screen stays inside the fence, and worked out again when it leaves', () => {
  const boxes = grid(20, 100, 20, 10), pieces = frustum.pieces(1.15);
  pieces.update(1, add => boxes.forEach((b, i) => add(i * 36, 36, ...b)));
  const at = { center: [origin.x, origin.y], pitch: 55, bearing: 10 };
  pieces.ranges(camera(at), origin, null, true);
  const first = pieces.stats.selections;
  pieces.ranges(camera(at), origin, null, true);
  pieces.ranges(camera({ ...at, bearing: 10.5 }), origin, null, true);
  assert.equal(pieces.stats.selections, first, 'a drift inside the fence reuses the answer');
  pieces.ranges(camera({ ...at, center: [origin.x + 400 * METRE, origin.y] }), origin, null, true);
  assert.equal(pieces.stats.selections, first + 1, 'a 400 m pan selects again');
  pieces.update(2, add => boxes.slice(0, 10).forEach((b, i) => add(i * 36, 36, ...b)));
  pieces.ranges(camera({ ...at, center: [origin.x + 400 * METRE, origin.y] }), origin, null, true);
  assert.equal(pieces.stats.selections, first + 2, 'changed pieces select again');
  assert.equal(pieces.stats.pieces, 10);
});

test('pieces: scattered pieces are merged down to 48 ranges with multi-draw and 24 without, still drawing all on screen', () => {
  const boxes = grid(30, 60, 20, 10), size = 12, order = boxes.map((_, i) => i);
  const rnd = random(9);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const m = camera({ center: [origin.x, origin.y], pitch: 45, bearing: 15 });
  const visible = boxes.map((b, i) => onScreen(m, b) ? i : -1).filter(i => i >= 0);
  for (const [multi, most] of [[true, 48], [false, 24]]) {
    const pieces = frustum.pieces(1.15);
    pieces.update(1, add => order.forEach((box, slot) => add(slot * size, size, ...boxes[box])));
    const r = pieces.ranges(m, origin, null, multi), drawn = drawnSet(r, size);
    assert.ok(r.n <= most && r.n > 1, `${r.n} ranges`);
    for (const i of visible) assert.ok(drawn.has(order.indexOf(i)), 'box on screen drawn');
    assert.ok(drawn.size < boxes.length, 'some boxes still left out');
  }
});

test('pieces: a box off screen whose shadow falls on screen is drawn while shadows are cast', () => {
  const m = camera({ center: [origin.x, origin.y], pitch: 0, zoom: 17 });   // looking straight down, about ±280 m across
  const pieces = frustum.pieces(1);
  const tower = [330, -10, 0, 350, 10, 60];   // east of the screen, 60 m tall
  pieces.update(1, add => add(0, 36, ...tower));
  assert.equal(pieces.ranges(m, origin, null, true).n, 0, 'no shadow: left out');
  assert.equal(pieces.ranges(m, origin, [1.5, 0], true).n, 1, 'a low sun in the east throws its shadow 90 m west, on screen');
  assert.equal(pieces.ranges(m, origin, [-1.5, 0], true).n, 0, 'a shadow thrown east stays off screen');
});

test('pieces: culling switched off or a matrix without a view draws everything; holes are cut out of ranges', () => {
  const pieces = frustum.pieces(1.15);
  pieces.update(1, add => grid(4, 100, 20, 10).forEach((b, i) => add(i * 36, 36, ...b)));
  assert.equal(pieces.ranges(new Float32Array(16), origin, null, true), null);
  frustum.setEnabled(false);
  try { assert.equal(pieces.ranges(camera({ center: [origin.x, origin.y] }), origin, null, true), null); }
  finally { frustum.setEnabled(true); }
  const cut = pieces.without({ n: 1, firsts: Int32Array.from([0]), counts: Int32Array.from([100]) }, [{ first: 10, count: 20 }, { first: 50, count: 10 }]);
  assert.deepEqual([Array.from(cut.firsts), Array.from(cut.counts)], [[0, 30, 60], [10, 20, 40]]);
});

// ---- the layers that use it ----
const vm = require('node:vm');
const zlib = require('node:zlib');
const noop = () => {};

test('the house layer draws only the houses in view, and all of them with culling off', () => {
  // A flat stand-in for the map, as in rendering.test.cjs: one metre is 1e-7 Mercator units from a fixed origin.
  const o = { x: 0.012345, y: 0.023456, unit: 1e-7 };
  const library = { MercatorCoordinate: { fromLngLat: ([x, y]) => ({ x: o.x + x * o.unit, y: o.y + y * o.unit, meterInMercatorCoordinateUnits: () => o.unit }) } };
  const a = app(['features/view3d/building-view', 'features/view3d/bulgarian-houses'], { maplibregl: library });
  const features = [];
  for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) {
    const x = -480 + 120 * i, y = -480 + 120 * j;
    features.push({ id: features.length + 1, properties: { render_height: 16, render_min_height: 0, material: 'green' },
      geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 32, y], [x + 32, y + 16], [x, y + 16], [x, y]]] } });
  }
  const map = { getCenter: () => Object.assign([0, 0], { lng: 0, lat: 0 }), getZoom: () => 16.35, getPitch: () => 0, getBearing: () => 0,
    getCanvas: () => ({ clientWidth: 1280, clientHeight: 800 }), project: () => ({ x: 0, y: 0 }), getLayoutProperty: () => 'visible',
    getLayer: () => ({ minzoom: 14 }), on: noop, getTerrain: () => null, queryTerrainElevation: () => 0,
    queryRenderedFeatures: () => features, triggerRepaint: noop, getSource: () => ({}), setFeatureState: noop };
  // The fake context keeps a copy of the vertex buffer, so a drawn range tells which houses it holds.
  const draws = [];
  let mirror = new Float32Array(0);
  const gl = new Proxy({ getShaderParameter: () => true, getProgramParameter: () => true, TRIANGLES: 4,
    bufferData: (_, data) => { mirror = typeof data === 'number' ? new Float32Array(data / 4) : Float32Array.from(data); },
    bufferSubData: (_, at, data) => mirror.set(data, at / 4),
    drawArrays: (mode, first, count) => draws.push([first, count]) }, { get: (t, k) => k in t ? t[k] : noop });
  let ms = 1000;
  a.performance = { now: () => ms };
  a.buildingView(map, 'material').bandOf = () => 0;   // all near (the bands have their own test in rendering.test.cjs)
  const layer = a.bulgarianHouseLayer('material', 'tiles', false);
  layer.onAdd(map, gl);
  // Looking straight down at the origin from MapLibre zoom 16.35: about 300 m by 190 m of the 1 km grid.
  const m = camera({ center: [o.x, o.y], zoom: 16.35, pitch: 0 });
  for (let i = 0; i < 3; i++) { layer.render(gl, m); ms += 250; }
  const houses = list => {   // the grid cells (i, j) whose vertices the ranges draw: ten floats a corner
    const s = new Set();
    list.forEach(([f, n]) => { for (let v = f; v < f + n; v++) s.add(Math.round((mirror[v * 10] - 16 + 480) / 120) + ',' + Math.round((mirror[v * 10 + 1] - 8 + 480) / 120)); });
    return s;
  };
  draws.length = 0; layer.render(gl, m);
  const shown = houses(draws);
  features.forEach((f, k) => {
    const [x, y] = f.geometry.coordinates[0][0];
    let on = false;
    for (let c = 0; c < 8; c++) on = on || insideClip(clip(m, o.x + (x + (c & 1 ? 32 : 0)) * o.unit, o.y + (y + (c & 2 ? 16 : 0)) * o.unit, (c & 4 ? 16 : 0) * o.unit));
    if (on) assert.ok(shown.has((k % 9) + ',' + Math.floor(k / 9)), 'house on screen drawn: ' + k);
  });
  assert.ok(shown.size >= 3 && shown.size <= 9, 'houses drawn ' + shown.size);
  assert.equal(layer.culling.pieces, 81);
  assert.ok(layer.culling.drawn < layer.culling.total / 8, JSON.stringify(layer.culling));
  a.frustum.setEnabled(false);
  try { draws.length = 0; layer.render(gl, m); assert.equal(houses(draws).size, 81); }
  finally { a.frustum.setEnabled(true); }
});

test('trees outside the fence are left out before the budget is shared, and none on screen is lost', () => {
  const context = app(['features/view3d/tree-tiles', 'features/view3d/trees'], { Intl, location: { search: '' } });
  const trees = vm.runInContext('trees', context), table = vm.runInContext('sofiaTreeTiles', context);
  const key = Object.keys(table).sort((a, b) => table[b].length - table[a].length)[0];
  const [tx, ty] = key.split('/').map(Number), b = zlib.gunzipSync(Buffer.from(table[key], 'base64'));
  const cells = trees.decode(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), tx, ty).map((cell, i) => ({ key: key + '#' + i, cell })).filter(c => c.cell.x.length);
  const unit = 1 / (40075016.7 * Math.cos(42.7 * Math.PI / 180)), centre = [(tx + 0.5) / 16384, (ty + 0.5) / 16384];
  const origin = { x: centre[0], y: centre[1], unit };
  const m = camera({ center: centre, zoom: 16.4, pitch: 60, bearing: 35 }), view = frustum.planes(m, 1), fence = frustum.planes(m, 1.2);
  const all = trees.rows(cells, origin, null), culled = trees.rows(cells, origin, null, null, null, { planes: fence, reach: null });
  assert.ok(culled.view.culled > all.view.drawn / 3, `culled ${culled.view.culled} of ${all.view.drawn}`);
  assert.equal(culled.view.drawn + culled.view.culled, all.view.drawn);
  const kept = new Set();
  for (let i = 0; i < culled.data.length; i += 6) kept.add(culled.data[i] + ',' + culled.data[i + 1]);
  let onScreen = 0;
  for (let i = 0; i < all.data.length; i += 6) {
    const x = origin.x + all.data[i] * unit, y = origin.y + all.data[i + 1] * unit, h = all.data[i + 3];
    if (insidePlanes(view, x, y, h / 2 * unit)) { onScreen++; assert.ok(kept.has(all.data[i] + ',' + all.data[i + 1]), 'a tree on screen is kept'); }
  }
  assert.ok(onScreen > 500, 'trees on screen ' + onScreen);
  // With a budget too small for the whole wood the trees left after culling share it: they are thinned less.
  const eye = { x: centre[0], y: centre[1] + 300 * unit, height: 320, near: 280, unit };
  const thin = trees.rows(cells, origin, null, eye, 3000), wide = trees.rows(cells, origin, null, eye, 3000, { planes: fence, reach: null });
  assert.ok(wide.view.range > thin.view.range, `range ${thin.view.range} m without culling, ${wide.view.range} m with`);
});

test('vehicle models off screen are not drawn', () => {
  const mercator = { MercatorCoordinate: { fromLngLat: ([lng, lat], alt = 0) => {
    const y = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360, unit = 1 / (40075016.7 * Math.cos(lat * Math.PI / 180));
    return { x: (lng + 180) / 360, y, z: alt * unit, meterInMercatorCoordinateUnits: () => unit };
  } } };
  const a = app(['features/view3d/vehicle-models'], { maplibregl: mercator });
  a.decodedMeshes[3] = new Float32Array([-1, 0, -6, 0, 1, 0, 0.6, 1, 0, -6, 0, 1, 0, 0.6, 0, 1.6, 6, 0, 1, 0, 0.6]);   // a 12-unit bus
  const here = [23.3215, 42.6965], ahead = [23.3215, 42.6985], behind = [23.3215, 42.6800];
  const points = [here, ahead, behind].map(c => ({ model: true, type: 3, c, bearing: 0, color: '#c4161c', opacity: 1 }));
  const instances = [];
  const gl = new Proxy({ getShaderParameter: () => true, getProgramParameter: () => true, drawArraysInstanced: (mode, first, count, n) => instances.push(n) },
    { get: (t, k) => k in t ? t[k] : noop });
  const map = { getZoom: () => 17, getTerrain: () => null };
  const layer = a.vehicleModelLayer(() => points);
  layer.onAdd(map, gl);
  const centre = mercator.MercatorCoordinate.fromLngLat(here);
  layer.render(gl, camera({ center: [centre.x, centre.y], zoom: 17, pitch: 60 }));
  assert.deepEqual([layer.culling.vehicles, layer.culling.drawn, instances.at(-1)], [3, 2, 2], 'the bus 1.7 km behind the camera is left out');
});
