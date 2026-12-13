  // ---------- Route ahead of the selected vehicle ----------
  map.createPane('pathPane').style.zIndex = 350;   // under the vehicles
  map.createPane('arrowPane').style.zIndex = 390;
  map.getPane('arrowPane').style.pointerEvents = 'none';
  var pathRenderer = L.svg({ pane: 'pathPane' });

  // ---------- Route line width and zooming ----------
  // The line is thinner when zoomed out and grows smoothly as you zoom in. While the map flies or
  // is pinched, the library only stretches the old picture (8× thicker going from zoom 13 to 16),
  // so the route is redrawn at the real zoom on every frame instead. Quick CSS zooms (buttons,
  // double-tap) fade it out for their quarter-second and back in at the right size.
  var pathEnd = null, pathPreview = null;
  function pathWeights(z) {
    var k = Math.max(0, Math.min(1, (z - 12) / 4));   // zoom 12 → thinnest, 16+ → full width
    return { casing: 5 + 7 * k, line: 3 + 4 * k, end: 4 + 3 * k, preview: 3 + 3 * k };
  }
  function applyPathWeights() {
    var w = pathWeights(map.getZoom());
    if (pathCase) pathCase.setStyle({ weight: w.casing });
    if (pathLine) pathLine.setStyle({ weight: w.line });
    if (headCase) headCase.setStyle({ weight: w.casing });
    if (headLine) headLine.setStyle({ weight: w.line });
    if (pathEnd) pathEnd.setRadius(w.end);
    if (pathPreview) pathPreview.setStyle({ weight: w.preview });
  }
  // Release 113: redrawn in the zoom event itself, on the same frame. Flights and pinches move the map once per
  // frame, so this runs once per frame. Before, the redraw waited for the next frame and skipped the zoom events
  // until then: every other frame showed the stretched old picture, so the dots and the route grew and snapped
  // back (they flickered all through a flight).
  map.on('zoom', function () {
    if (map._animatingZoom) return;
    applyPathWeights();
    if (pathRenderer._map) pathRenderer._reset();
    if (canvas._map) canvas._reset();   // vehicle dots keep their size too
  });
  map.on('zoomanim', function () { L.DomUtil.addClass(map.getPane('pathPane'), 'zfade'); });
  map.on('zoomend', function () {
    applyPathWeights();
    requestAnimationFrame(function () { L.DomUtil.removeClass(map.getPane('pathPane'), 'zfade'); });
  });
  var pathLayer = L.layerGroup().addTo(map);
  var selected = null;

  function nextRouteVertex(m, along) {
    var lo = 0, hi = m.cum.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (m.cum[mid] <= along) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // The part of the route still ahead, and how far along the route the vehicle is.
  // When the line passes the same street twice, the vehicle's heading picks the right direction.
  function remainingPath(m, lat, lon, bearing, along) {
    if (typeof along === 'number') {
      return { path: [[lat, lon]].concat(m.pts.slice(nextRouteVertex(m, along))), along: along };
    }
    var pts = m.pts, here = [lat, lon], best = 0, bestD = Infinity, ds = [], i;
    for (i = 0; i < pts.length; i++) { var dd = distM(here, pts[i]); ds.push(dd); if (dd < bestD) { bestD = dd; best = i; } }
    if (typeof bearing === 'number' && pts.length > 1) {
      var bestScore = Infinity;
      for (i = 0; i < pts.length - 1; i++) {
        if (ds[i] > bestD + 80) continue;
        var score = angleDiff(m.bear[i], bearing) + ds[i] / 10;
        if (score < bestScore) { bestScore = score; best = i; }
      }
    }
    var path = [here];
    for (i = best + 1; i < pts.length; i++) path.push(pts[i]);
    var along = best + 1 < pts.length
      ? Math.max(m.cum[best], m.cum[best + 1] - distM(here, pts[best + 1]))
      : m.total;
    return { path: path, along: along };
  }

