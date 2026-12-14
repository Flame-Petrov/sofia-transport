// The 3D tram rails (src/features/view3d/rail-snap.js) against the string-keyed implementation they replaced in
// view.js (release 114, copied below as `reference`): every snap, local rail set and carriage heading must match.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./app.cjs');

// ---- the release 114 implementation, verbatim apart from taking its state as arguments ----
function reference(a) {
  const { M_PER_DEG, toRad, angleDiff, pointAt, vehicleModelPivotUnits, vehicleModelEndUnits } = a;
  const railSegments = [], railNeighbors = new Map();
  function addLine(line) {
    for (let i = 1; i < line.length; i++) {
      const p = line[i - 1], q = line[i];
      if (p[0] === q[0] && p[1] === q[1]) continue;
      railSegments.push([p, q]);
      connect(p, q);
      connect(q, p);
    }
  }
  function connect(p, q) {
    const key = p.join(',');
    if (!railNeighbors.has(key)) railNeighbors.set(key, new Map());
    railNeighbors.get(key).set(q.join(','), q);
  }
  function railPosition(lng, lat, heading, segments, distanceOnly) {
    var east = M_PER_DEG * Math.cos(toRad(lat)), north = M_PER_DEG, best = null, score = Infinity;
    for (var i = 0; i < segments.length; i++) {
      var a = segments[i][0], b = segments[i][1];
      if (lng < Math.min(a[0], b[0]) - 50/east || lng > Math.max(a[0], b[0]) + 50/east ||
          lat < Math.min(a[1], b[1]) - 50/north || lat > Math.max(a[1], b[1]) + 50/north) continue;
      var x = (a[0]-lng)*east, y = (a[1]-lat)*north;
      var dx = (b[0]-a[0])*east, dy = (b[1]-a[1])*north, length2 = dx*dx + dy*dy;
      if (!length2) continue;
      var t = Math.max(0, Math.min(1, -(x*dx+y*dy)/length2));
      var distance = Math.hypot(x+t*dx, y+t*dy);
      if (distance > 50) continue;
      var bearing = (Math.atan2(dx,dy)*180/Math.PI + 360) % 360;
      var diff = angleDiff(heading, bearing);
      var reversed = diff > 90;
      if (reversed) { bearing = (bearing+180)%360; diff = 180-diff; }
      var cost = distanceOnly ? distance : distance + diff * 0.25;
      if (cost < score) {
        score = cost;
        best = { at: [a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])], bearing: bearing, forward: reversed ? a : b, backward: reversed ? b : a,
          endpoint: t === 0 ? a : t === 1 ? b : null };
      }
    }
    if (!distanceOnly && best && best.endpoint) {
      var neighbors = railNeighbors.get(best.endpoint.join(','));
      if (neighbors && neighbors.size === 2) {
        var joint = Array.from(neighbors.values(), function (next) { return [best.endpoint, next]; });
        return railPosition(lng, lat, heading, joint, true);
      }
    }
    return best;
  }
  function tramHeadings(rail, v, metresPerUnit) {
    var east = M_PER_DEG * Math.cos(toRad(rail.at[1])), north = M_PER_DEG;
    function direction(a, b) {
      return Math.atan2((b[0]-a[0])*east, (b[1]-a[1])*north)*180/Math.PI;
    }
    function ends(forward) {
      var here = rail.at, next = forward ? rail.forward : rail.backward;
      var prev = forward ? rail.backward : rail.forward;
      var heading = rail.bearing + (forward ? 0 : 180), walked = 0;
      return [vehicleModelPivotUnits, vehicleModelEndUnits].map(function (offset) {
        var distance = offset * metresPerUnit;
        while (next) {
          var length = Math.hypot((next[0]-here[0])*east, (next[1]-here[1])*north);
          if (length > 0.001) heading = direction(here, next);
          if (walked + length >= distance) {
            var t = (distance-walked)/length;
            return [here[0]+(next[0]-here[0])*t, here[1]+(next[1]-here[1])*t];
          }
          walked += length;
          var node = next, neighbors = railNeighbors.get(node.join(','));
          var target = heading, best = Infinity;
          if (neighbors && neighbors.size > 2 && v.mo && v.mo.kind === 'route' && Number.isFinite(v.along)) {
            var m = v.mo.m, sign = forward ? 1 : -1;
            target = pointAt(m, Math.max(0, Math.min(m.total, v.along + sign*(walked+5)))).deg + (forward ? 0 : 180);
          }
          next = null;
          if (neighbors) neighbors.forEach(function (candidate, key) {
            if (key === prev.join(',')) return;
            var h = direction(node, candidate);
            var turn = angleDiff(h, heading), cost = angleDiff(h, target) + turn*.2;
            if (turn < 100 && cost < best) { best = cost; next = candidate; }
          });
          prev = node; here = node;
        }
        var r = toRad(heading);
        return [here[0]+Math.sin(r)*(distance-walked)/east, here[1]+Math.cos(r)*(distance-walked)/north];
      });
    }
    var front = ends(true), rear = ends(false);
    return [direction(rear[1], rear[0]), direction(rear[0], front[0]), direction(front[0], front[1])];
  }
  function localRails(rail) {
    var segments = [[rail.backward, rail.forward]];
    function adjacent(node, other) {
      var neighbors = railNeighbors.get(node.join(','));
      if (neighbors) neighbors.forEach(function (next, key) {
        if (key !== other.join(',')) segments.push([node, next]);
      });
    }
    adjacent(rail.forward, rail.backward);
    adjacent(rail.backward, rail.forward);
    return segments;
  }
  return { addLine, railPosition, tramHeadings, localRails, railSegments };
}

// A pseudo-random tram network around Sofia's centre: wandering lines that share nodes at junctions and joints,
// plus duplicate segments (two tile features on one track) and repeated points.
function network(seed) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const nodes = [];
  for (let i = 0; i < 60; i++) nodes.push([23.31 + rnd() * 0.02, 42.69 + rnd() * 0.012]);
  const lines = [];
  for (let l = 0; l < 25; l++) {
    let at = Math.floor(rnd() * nodes.length);
    const line = [nodes[at].slice()];
    for (let k = 0; k < 2 + Math.floor(rnd() * 5); k++) {
      // the nearest few nodes, so lines meet and branch
      const near = nodes.map((p, i) => [Math.hypot(p[0] - nodes[at][0], p[1] - nodes[at][1]), i]).sort((x, y) => x[0] - y[0]);
      at = near[1 + Math.floor(rnd() * 3)][1];
      line.push(nodes[at].slice());
      if (rnd() < 0.1) line.push(nodes[at].slice());   // a repeated point
    }
    lines.push(line);
    if (rnd() < 0.2) lines.push(line.slice(0, 2).map(p => p.slice()));   // a duplicate feature
  }
  return { lines, rnd };
}

test('rail snapping, local rails and carriage headings match the release 114 implementation', () => {
  const a = app(['features/view3d/vehicle-models', 'features/view3d/rail-snap']);
  const close = (x, y, what) => assert.ok(Math.abs(x - y) < 1e-9, `${what}: ${x} vs ${y}`);
  let snaps = 0, junctions = 0, misses = 0;
  for (const seed of [7, 42, 2026, 31337]) {
    const { lines, rnd } = network(seed), old = reference(a), rails = a.railNetwork();
    lines.forEach(line => { old.addLine(line); rails.addLine(line); });
    assert.equal(rails.segments(), old.railSegments.length);
    const hit = rails.hit(), local = [];
    for (let q = 0; q < 400; q++) {
      // half the queries anywhere (many miss), half within ~70 m of a track point
      const line = lines[Math.floor(rnd() * lines.length)], p = line[Math.floor(rnd() * line.length)];
      const lng = q % 2 ? 23.308 + rnd() * 0.024 : p[0] + (rnd() - 0.5) * 0.0016, lat = q % 2 ? 42.688 + rnd() * 0.016 : p[1] + (rnd() - 0.5) * 0.0012;
      const heading = q % 7 ? rnd() * 360 : null;
      const want = old.railPosition(lng, lat, heading, old.railSegments, false);
      const got = rails.position(lng, lat, heading, null, 0, false, hit);
      assert.equal(got, !!want, `found at query ${q}`);
      if (!want) { misses++; continue; }
      snaps++;
      close(hit.lng, want.at[0], 'lng'); close(hit.lat, want.at[1], 'lat'); close(hit.bearing, want.bearing, 'bearing');
      // The struct names nodes by id: check them through the network's own snap of the same point.
      const v = { mo: q % 3 ? null : { kind: 'route', m: a.pathMeta(lines[q % lines.length].map(p => [p[1], p[0]])) }, along: 40 };
      const wantH = old.tramHeadings(want, v, 1.8), gotH = rails.headings(hit, v, 1.8, [0, 0, 0]);
      wantH.forEach((h, i) => close(gotH[i], h, `heading ${i}`));
      // Local rails: the same pairs in the same order give the same follow-up snaps.
      const wantLocal = old.localRails(want), count = rails.local(hit, local);
      assert.equal(count, wantLocal.length);
      if (count > 3) junctions++;
      const lng2 = lng + (rnd() - 0.5) * 2e-4, lat2 = lat + (rnd() - 0.5) * 2e-4;
      const want2 = old.railPosition(lng2, lat2, want.bearing, wantLocal, false), hit2 = rails.hit();
      assert.equal(rails.position(lng2, lat2, want.bearing, local, count, false, hit2), !!want2);
      if (want2) { close(hit2.lng, want2.at[0], 'local lng'); close(hit2.lat, want2.at[1], 'local lat'); close(hit2.bearing, want2.bearing, 'local bearing'); }
    }
  }
  assert.ok(snaps > 400 && misses > 100 && junctions > 50, `coverage: ${snaps} snaps, ${misses} misses, ${junctions} with branches`);
});

test('a failed snap leaves the result struct as it was', () => {
  const a = app(['features/view3d/vehicle-models', 'features/view3d/rail-snap']);
  const rails = a.railNetwork(), hit = rails.hit();
  rails.addLine([[23.32, 42.69], [23.321, 42.69]]);
  assert.equal(rails.position(23.3205, 42.69001, 90, null, 0, false, hit), true);
  const before = JSON.stringify(hit);
  assert.equal(rails.position(23.4, 42.7, 90, null, 0, false, hit), false);
  assert.equal(JSON.stringify(hit), before);
  rails.clear();
  assert.equal(rails.segments(), 0);
});
