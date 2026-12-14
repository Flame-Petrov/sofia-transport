  // ---------- Rails for the 3D vehicle models (view.js) ----------
  // A tram model sits on the drawn track: its centre snaps to the nearest rail and each carriage end follows the
  // connected rails. This runs every frame for every tram in view, so nothing here allocates per query: nodes are
  // integer ids found by their exact coordinates, segment lists are flat arrays of node id pairs, and results are
  // written into structs the caller keeps (railNetwork().hit()).
  var RAIL_REACH_M = 50;   // a rail farther than this from a vehicle does not hold it
  function railNetwork() {
    var lngs = [], lats = [], next = [], byLng = new Map(), all = [], version = 0;
    var best = { lng: 0, lat: 0, bearing: 0, fwd: -1, bwd: -1, end: -1 }, found = false, score = Infinity;
    var joint = [0, 0, 0, 0], here = [0, 0], routeAt = [0, 0], routeHeading = { deg: 0 };

    function node(p) {
      var byLat = byLng.get(p[0]);
      if (!byLat) { byLat = new Map(); byLng.set(p[0], byLat); }
      var id = byLat.get(p[1]);
      if (id === undefined) { id = lngs.length; lngs.push(p[0]); lats.push(p[1]); next.push([]); byLat.set(p[1], id); }
      return id;
    }
    function connect(a, b) { if (next[a].indexOf(b) < 0) next[a].push(b); }
    // One segment from node a to node b, measured in local metres around the query point.
    function consider(a, b, lng, lat, east, north, heading, distanceOnly) {
      var a0 = lngs[a], a1 = lats[a], b0 = lngs[b], b1 = lats[b];
      if (lng < Math.min(a0, b0) - RAIL_REACH_M / east || lng > Math.max(a0, b0) + RAIL_REACH_M / east ||
          lat < Math.min(a1, b1) - RAIL_REACH_M / north || lat > Math.max(a1, b1) + RAIL_REACH_M / north) return;
      var x = (a0 - lng) * east, y = (a1 - lat) * north;
      var dx = (b0 - a0) * east, dy = (b1 - a1) * north, length2 = dx * dx + dy * dy;
      if (!length2) return;
      var t = Math.max(0, Math.min(1, -(x * dx + y * dy) / length2));
      var distance = Math.hypot(x + t * dx, y + t * dy);
      if (distance > RAIL_REACH_M) return;
      var bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
      var diff = angleDiff(heading, bearing);
      var reversed = diff > 90;
      if (reversed) { bearing = (bearing + 180) % 360; diff = 180 - diff; }
      var cost = distanceOnly ? distance : distance + diff * 0.25;
      if (cost < score) {
        score = cost; found = true;
        best.lng = a0 + t * (b0 - a0); best.lat = a1 + t * (b1 - a1); best.bearing = bearing;
        best.fwd = reversed ? a : b; best.bwd = reversed ? b : a;
        best.end = t === 0 ? a : t === 1 ? b : -1;
      }
    }
    function scan(pairs, count, lng, lat, heading, distanceOnly) {
      var east = M_PER_DEG * Math.cos(toRad(lat)), north = M_PER_DEG;
      found = false; score = Infinity;
      for (var i = 0; i < count; i++) consider(pairs[2 * i], pairs[2 * i + 1], lng, lat, east, north, heading, distanceOnly);
    }
    function copy(out) {
      out.lng = best.lng; out.lat = best.lat; out.bearing = best.bearing; out.fwd = best.fwd; out.bwd = best.bwd; out.end = best.end;
      return true;
    }
    function direction(a0, a1, b0, b1, east) { return Math.atan2((b0 - a0) * east, (b1 - a1) * RAIL_NORTH) * 180 / Math.PI; }
    var RAIL_NORTH = M_PER_DEG;

    // The positions of a carriage's pivot and far end (`offsets` in metres) along the rails from the snapped centre,
    // forward or backward, written into out[0..3] as pivot lng, lat, end lng, lat. At a junction (three or more rails)
    // the branch closest to the trip's own heading wins; a simple bend just continues.
    function ends(rail, v, forward, pivotM, endM, east, out) {
      here[0] = rail.lng; here[1] = rail.lat;
      var nextNode = forward ? rail.fwd : rail.bwd, prevNode = forward ? rail.bwd : rail.fwd;
      var heading = rail.bearing + (forward ? 0 : 180), walked = 0;
      for (var k = 0; k < 2; k++) {
        var distance = k ? endM : pivotM, placed = false;
        while (nextNode >= 0) {
          var n0 = lngs[nextNode], n1 = lats[nextNode];
          var length = Math.hypot((n0 - here[0]) * east, (n1 - here[1]) * RAIL_NORTH);
          if (length > 0.001) heading = direction(here[0], here[1], n0, n1, east);
          if (walked + length >= distance) {
            var t = (distance - walked) / length;
            out[2 * k] = here[0] + (n0 - here[0]) * t; out[2 * k + 1] = here[1] + (n1 - here[1]) * t;
            placed = true;
            break;
          }
          walked += length;
          var at = nextNode, branches = next[at], target = heading, bestCost = Infinity;
          if (branches.length > 2 && v.mo && v.mo.kind === 'route' && Number.isFinite(v.along)) {
            var m = v.mo.m, sign = forward ? 1 : -1;
            pointLL(m, Math.max(0, Math.min(m.total, v.along + sign * (walked + 5))), routeAt, routeHeading);
            target = routeHeading.deg + (forward ? 0 : 180);
          }
          nextNode = -1;
          for (var j = 0; j < branches.length; j++) {
            var candidate = branches[j];
            if (candidate === prevNode) continue;
            var h = direction(n0, n1, lngs[candidate], lats[candidate], east);
            var turn = angleDiff(h, heading), cost = angleDiff(h, target) + turn * 0.2;
            if (turn < 100 && cost < bestCost) { bestCost = cost; nextNode = candidate; }
          }
          prevNode = at; here[0] = n0; here[1] = n1;
        }
        if (!placed) {
          var r = toRad(heading);
          out[2 * k] = here[0] + Math.sin(r) * (distance - walked) / east;
          out[2 * k + 1] = here[1] + Math.cos(r) * (distance - walked) / RAIL_NORTH;
        }
      }
    }
    var front = new Float64Array(4), rear = new Float64Array(4);

    return {
      // A struct for results: hit() returns a new one, kept by the caller (one per vehicle pose).
      hit: function () { return { lng: 0, lat: 0, bearing: 0, fwd: -1, bwd: -1, end: -1 }; },
      // Node ids change when the network is cleared: version() tells a kept result it is stale.
      clear: function () { lngs.length = lats.length = next.length = all.length = 0; byLng.clear(); version++; },
      version: function () { return version; },
      copy: function (from, to) { to.lng = from.lng; to.lat = from.lat; to.bearing = from.bearing; to.fwd = from.fwd; to.bwd = from.bwd; to.end = from.end; return to; },
      addLine: function (line) {
        for (var i = 1; i < line.length; i++) {
          var a = line[i - 1], b = line[i];
          if (a[0] === b[0] && a[1] === b[1]) continue;
          var ia = node(a), ib = node(b);
          all.push(ia, ib);
          connect(ia, ib); connect(ib, ia);
        }
      },
      segments: function () { return all.length / 2; },
      // The nearest rail to (lng, lat) within RAIL_REACH_M, preferring one along `heading` unless `distanceOnly`.
      // `pairs` (node ids a0, b0, a1, b1 …, `count` pairs) narrows the search; null searches every rail. Writes
      // `out` and returns true, or returns false and leaves `out` alone. A GPS chord through a bend can favour the
      // next segment before the centre reaches it: at a simple joint the closer of its two rails is used.
      position: function (lng, lat, heading, pairs, count, distanceOnly, out) {
        if (!pairs) { pairs = all; count = all.length / 2; }
        scan(pairs, count, lng, lat, heading, distanceOnly);
        if (!found) return false;
        if (!distanceOnly && best.end >= 0 && next[best.end].length === 2) {
          var e = best.end;
          joint[0] = e; joint[1] = next[e][0]; joint[2] = e; joint[3] = next[e][1];
          scan(joint, 2, lng, lat, heading, true);
          if (!found) return false;
        }
        return copy(out);
      },
      // The rails a vehicle on `rail` can reach before its next fleet update: its own segment and the branches at
      // both ends, as node id pairs written into `out` (a plain array, reused). Returns the pair count.
      local: function (rail, out) {
        var n = 0;
        out[n++] = rail.bwd; out[n++] = rail.fwd;
        for (var side = 0; side < 2; side++) {
          var at = side ? rail.bwd : rail.fwd, other = side ? rail.fwd : rail.bwd, list = next[at];
          for (var i = 0; i < list.length; i++) if (list[i] !== other) { out[n++] = at; out[n++] = list[i]; }
        }
        out.length = n;
        return n / 2;
      },
      // A three-section model's headings on the rails: rear section, middle, front section, into out[0..2].
      headings: function (rail, v, metresPerUnit, out) {
        var east = M_PER_DEG * Math.cos(toRad(rail.lat));
        var pivotM = vehicleModelPivotUnits * metresPerUnit, endM = vehicleModelEndUnits * metresPerUnit;
        ends(rail, v, true, pivotM, endM, east, front);
        ends(rail, v, false, pivotM, endM, east, rear);
        out[0] = direction(rear[2], rear[3], rear[0], rear[1], east);
        out[1] = direction(rear[0], rear[1], front[0], front[1], east);
        out[2] = direction(front[0], front[1], front[2], front[3], east);
        return out;
      }
    };
  }
