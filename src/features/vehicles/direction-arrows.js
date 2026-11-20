  // ---------- Sliding direction arrows (Hardware-accelerated Canvas overlay) ----------
  var ARROW_GAP_PX = 70, ARROW_SPEED_PX = 30, ARROW_MAX = 120;
  var flow = null, arrowRaf = 0;
  var arrowCanvas = document.createElement('canvas');
  arrowCanvas.style.position = 'absolute';
  arrowCanvas.style.pointerEvents = 'none';
  map.getPane('arrowPane').appendChild(arrowCanvas);
  var arrowCtx = arrowCanvas.getContext('2d');
  var arrowDpr = Math.min(window.devicePixelRatio || 1, 2);

  // Pre-render the arrow icon once on an off-screen canvas glyph for instant drawImage blits
  var arrowGlyph = document.createElement('canvas');
  var arrowGw = Math.round(24 * arrowDpr), arrowGh = Math.round(24 * arrowDpr);
  arrowGlyph.width = arrowGw; arrowGlyph.height = arrowGh;
  var gctx = arrowGlyph.getContext('2d');
  gctx.scale(arrowDpr, arrowDpr);
  gctx.shadowColor = 'rgba(0,0,0,0.85)';
  gctx.shadowBlur = 3;
  gctx.fillStyle = '#ffffff';
  gctx.font = '13px system-ui, -apple-system, sans-serif';
  gctx.textAlign = 'center';
  gctx.textBaseline = 'middle';
  gctx.fillText('➤', 12, 12);

  function syncArrowCanvas() {
    var size = map.getSize();
    var nw = Math.round(size.x * arrowDpr), nh = Math.round(size.y * arrowDpr);
    if (arrowCanvas.width !== nw || arrowCanvas.height !== nh) {
      arrowCanvas.width = nw;
      arrowCanvas.height = nh;
      arrowCanvas.style.width = size.x + 'px';
      arrowCanvas.style.height = size.y + 'px';
    }
    var topLeft = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(arrowCanvas, topLeft);
  }
  map.on('move resize viewreset', syncArrowCanvas);
  map.on('zoomstart', function () {
    if (arrowCtx) arrowCtx.clearRect(0, 0, arrowCanvas.width, arrowCanvas.height);
  });
  syncArrowCanvas();

  function metersPerPixel(lat) { return MERCATOR_M_PER_PX_Z0 * Math.cos(toRad(lat)) / Math.pow(2, map.getZoom()); }
  function pointAt(m, s) {
    var lo = 0, hi = m.cum.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (m.cum[mid] <= s) lo = mid; else hi = mid; }
    var a = m.pts[lo], b = m.pts[hi], seg = m.cum[hi] - m.cum[lo], t = seg > 0 ? (s - m.cum[lo]) / seg : 0;
    return { ll: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], deg: m.bear[lo] };
  }
  function pointLL(m, s, out) {
    var lo = 0, hi = m.cum.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (m.cum[mid] <= s) lo = mid; else hi = mid; }
    var a = m.pts[lo], b = m.pts[hi], seg = m.cum[hi] - m.cum[lo], t = seg > 0 ? (s - m.cum[lo]) / seg : 0;
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    return out;
  }
  function arrowFrame(now) {
    arrowRaf = 0;
    if (!flow || view3d.on) return;
    if (zooming) { arrowRaf = requestAnimationFrame(arrowFrame); return; }   // v101: 3D has its own arrows
    syncArrowCanvas();
    var size = map.getSize(), w = size.x, h = size.y;
    arrowCtx.setTransform(arrowDpr, 0, 0, arrowDpr, 0, 0);
    arrowCtx.clearRect(0, 0, w, h);
    var m = flow.m, mpp = metersPerPixel(m.pts[0][0]);
    var gap = Math.max(ARROW_GAP_PX * mpp, m.total / ARROW_MAX);
    var offset = ((now / 1000) * ARROW_SPEED_PX * mpp) % gap;
    var n = 0;
    for (var s = Math.floor((flow.along - offset) / gap) * gap + offset; s < m.total && n < ARROW_MAX; s += gap) {
      if (s <= flow.along) continue;
      var p = pointAt(m, s);
      var pt = map.latLngToContainerPoint(p.ll);
      n++;
      if (pt.x < -15 || pt.x > w + 15 || pt.y < -15 || pt.y > h + 15) continue;
      var rad = (p.deg - 90) * Math.PI / 180;
      arrowCtx.save();
      arrowCtx.translate(pt.x, pt.y);
      arrowCtx.rotate(rad);
      arrowCtx.drawImage(arrowGlyph, -12, -12, 24, 24);
      arrowCtx.restore();
    }
    arrowRaf = requestAnimationFrame(arrowFrame);
  }
  function startArrows() { if (!arrowRaf) arrowRaf = requestAnimationFrame(arrowFrame); }
  function stopArrows() {
    if (arrowRaf) { cancelAnimationFrame(arrowRaf); arrowRaf = 0; }
    flow = null;
    if (arrowCtx) arrowCtx.clearRect(0, 0, arrowCanvas.width, arrowCanvas.height);
  }
  function clearPath() { pathLayer.clearLayers(); headCase = headLine = pathCase = pathLine = pathEnd = pathPreview = null; stopArrows(); if (view3d.on) view3d.pathChanged(); }

