  // ---------- Geo helpers (distances, bearings) shared by the map, vehicles, stops, journeys and 3D ----------
  // These figures are not interchangeable: each keeps the value its callers were tuned with.
  var EARTH_RADIUS_M = 6371000;              // spherical Earth for distances along routes and stop matching
  var M_PER_DEG = 111320;                    // metres per degree of latitude, rounded (a degree of longitude: × cos(latitude))
  var MERCATOR_EARTH_RADIUS_M = 6371008.8;   // MapLibre's Earth radius, for metres in Mercator units
  var MERCATOR_M_PER_PX_Z0 = 156543.03392;   // metres per pixel at zoom 0 on the equator (256 px tiles)

  // toRad and distM also run inside the timetable worker, which receives them as source text with
  // nothing else of the page: they must not use the names above (tests/scope.test.cjs checks this).
  function toRad(x) { return x * Math.PI / 180; }
  function distM(a, b) {   // [lat, lon] pairs, metres (equirectangular, fine at city scale)
    var x = toRad(b[1] - a[1]) * Math.cos(toRad((a[0] + b[0]) / 2)), y = toRad(b[0] - a[0]);
    return Math.sqrt(x * x + y * y) * 6371000;   // EARTH_RADIUS_M
  }
  function bearingDeg(a, b) {
    var y = Math.sin(toRad(b[1] - a[1])) * Math.cos(toRad(b[0]));
    var x = Math.cos(toRad(a[0])) * Math.sin(toRad(b[0])) - Math.sin(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.cos(toRad(b[1] - a[1]));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function angleDiff(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

  function pathMeta(pts) {
    var cum = [0], bear = [], i;
    for (i = 1; i < pts.length; i++) { cum.push(cum[i - 1] + distM(pts[i - 1], pts[i])); bear.push(bearingDeg(pts[i - 1], pts[i])); }
    bear.push(bear.length ? bear[bear.length - 1] : 0);
    return { pts: pts, cum: cum, bear: bear, total: cum[cum.length - 1] };
  }

  function pointLL(m, s, out, heading) {
    var lo = 0, hi = m.cum.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (m.cum[mid] <= s) lo = mid; else hi = mid; }
    var a = m.pts[lo], b = m.pts[hi], seg = m.cum[hi] - m.cum[lo], t = seg > 0 ? (s - m.cum[lo]) / seg : 0;
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    if (heading) heading.deg = m.bear[lo];
    return out;
  }
  function pointAt(m, s) {
    var point = { ll: [0, 0], deg: 0 };
    pointLL(m, s, point.ll, point);
    return point;
  }

  // Closest point on the route (to the segment, not just a vertex). The vehicle's heading and its
  // previous position along the route break ties where the route passes the same street twice.
  // Index segment bounding boxes once per immutable route shape. Long outliers
  // stay in a short overflow list instead of filling thousands of grid cells.
  function nearbySegments(m, lat, lon, cosLat) {
    if (m.pts.length < 64 || cosLat < 0.1) return null;
    var cellSize = 0.005;
    if (!m.segmentGrid) {
      var cells = new Map(), long = [];
      for (var i = 0; i + 1 < m.pts.length; i++) {
        var a = m.pts[i], b = m.pts[i+1];
        var s = Math.floor(Math.min(a[0],b[0])/cellSize), n = Math.floor(Math.max(a[0],b[0])/cellSize);
        var w = Math.floor(Math.min(a[1],b[1])/cellSize), e = Math.floor(Math.max(a[1],b[1])/cellSize);
        if ((n-s+1)*(e-w+1) > 64) { long.push(i); continue; }
        for (var y=s;y<=n;y++) for (var x=w;x<=e;x++) {
          var key=y+','+x;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(i);
        }
      }
      m.segmentGrid={cells:cells,long:long};
    }
    var radius=150/(EARTH_RADIUS_M*Math.PI/180), ids=new Set(m.segmentGrid.long);
    for (var y=Math.floor((lat-radius)/cellSize);y<=Math.floor((lat+radius)/cellSize);y++) {
      for (var x=Math.floor((lon-radius/cosLat)/cellSize);x<=Math.floor((lon+radius/cosLat)/cellSize);x++) {
        var hits=m.segmentGrid.cells.get(y+','+x);
        if (hits) for (var i of hits) ids.add(i);
      }
    }
    return Array.from(ids).sort(function(a,b){return a-b;});
  }

  function projectAlong(m, lat, lon, bearing, prevS, minS) {
    // Stops use a tighter search radius and must follow the preceding stop in trip order.
    var stop = typeof minS === 'number';
    var pts = m.pts, R = EARTH_RADIUS_M * Math.PI / 180, cosLat = Math.cos(toRad(lat));
    var best = null, bestScore = Infinity;
    var candidates = nearbySegments(m, lat, lon, cosLat);
    var length = candidates ? candidates.length : pts.length - 1;
    for (var j = 0; j < length; j++) {
      var i = candidates ? candidates[j] : j;
      if (stop && m.cum[i + 1] < minS) continue;
      var a = pts[i], b = pts[i + 1];
      var ax = (a[1] - lon) * cosLat * R, ay = (a[0] - lat) * R, bx = (b[1] - lon) * cosLat * R, by = (b[0] - lat) * R;
      var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      var t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      var px = ax + dx * t, py = ay + dy * t, dist = Math.sqrt(px * px + py * py);
      if (stop ? dist >= 80 : dist > 150) continue;
      var sAt = m.cum[i] + t * (m.cum[i + 1] - m.cum[i]);
      if (stop && sAt < minS) continue;
      var score = dist;
      if (typeof bearing === 'number' && len2 > 1) score += angleDiff(m.bear[i], bearing) * 0.5;
      if (typeof prevS === 'number' && Math.abs(sAt - prevS) > 500) score += 100;
      if (score < bestScore) { bestScore = score; best = { s: sAt, dist: dist }; }
    }
    return best;
  }
