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
  var arrowDrawAt = -Infinity;
  map.on('zoomstart', function () {
    clearArrows();
  });
  // The canvas moves with the route overlay between draws. Clear only the old glyphs.
  var arrowPixels = [];
  function clearArrows() {
    for (var i = 0; i < arrowPixels.length; i += 2) {
      arrowCtx.clearRect(arrowPixels[i] - 18, arrowPixels[i + 1] - 18, 36, 36);
    }
    arrowPixels.length = 0;
    arrowDrawAt = -Infinity;
  }

  function metersPerPixel(lat) { return MERCATOR_M_PER_PX_Z0 * Math.cos(toRad(lat)) / Math.pow(2, map.getZoom()); }
  function arrowFrame(now) {
    arrowRaf = 0;
    if (!flow || view3d.on) return;
    arrowRaf = requestAnimationFrame(arrowFrame);
    // 30 px/s needs only one new picture per pixel of motion.
    if (zooming || now - arrowDrawAt < 1000 / ARROW_SPEED_PX - 1) return;
    syncArrowCanvas();
    var size = map.getSize(), w = size.x, h = size.y;
    arrowCtx.setTransform(arrowDpr, 0, 0, arrowDpr, 0, 0);
    clearArrows();
    arrowDrawAt = now;
    var m = flow.m, mpp = metersPerPixel(m.pts[0][0]);
    var gap = Math.max(ARROW_GAP_PX * mpp, m.total / ARROW_MAX);
    var offset = ((now / 1000) * ARROW_SPEED_PX * mpp) % gap;
    var n = 0, p = { ll: [0, 0], deg: 0 };
    for (var s = Math.floor((flow.along - offset) / gap) * gap + offset; s < m.total && n < ARROW_MAX; s += gap) {
      if (s <= flow.along) continue;
      pointLL(m, s, p.ll, p);
      var pt = map.latLngToContainerPoint(p.ll);
      n++;
      if (pt.x < -15 || pt.x > w + 15 || pt.y < -15 || pt.y > h + 15) continue;
      var rad = (p.deg - 90) * Math.PI / 180;
      arrowPixels.push(pt.x, pt.y);
      arrowCtx.save();
      arrowCtx.translate(pt.x, pt.y);
      arrowCtx.rotate(rad);
      arrowCtx.drawImage(arrowGlyph, -12, -12, 24, 24);
      arrowCtx.restore();
    }
  }
  function startArrows() { if (!arrowRaf) arrowRaf = requestAnimationFrame(arrowFrame); }
  function stopArrows() {
    if (arrowRaf) { cancelAnimationFrame(arrowRaf); arrowRaf = 0; }
    flow = null;
    clearArrows();
  }
  function clearPath() { pathLayer.clearLayers(); headCase = headLine = pathCase = pathLine = pathEnd = pathPreview = null; stopArrows(); if (view3d.on) view3d.pathChanged(); }

