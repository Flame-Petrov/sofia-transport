  // ---------- Vehicle dots and labels on the flat map: one canvas for the dots, two layers ----------
  // Dots are drawn on one canvas (cheap); labelled markers are DOM elements (expensive), so few of them.
  // Each dot answers to the mouse within its radius + 5 px, so neighbouring dots overlap. Leaflet then
  // picks the dot drawn last, often a neighbour of the one under the pointer (hover grew the wrong dot,
  // a click could track the wrong vehicle). Here the dot closest to the pointer wins, for hover and clicks.
  var DotCanvas = L.Canvas.extend({
    // release 109: a dot's shape tells the vehicle type (options.shape, set in features/search/render.js):
    // 'square' for trams, 'diamond' for trolleybuses, a circle otherwise. The same area as the circle, so none looks bigger.
    _updateCircle: function (layer) {
      var shape = layer.options.shape;
      if (!shape || shape === 'circle') return L.Canvas.prototype._updateCircle.call(this, layer);
      if (!this._drawing || layer._empty()) return;
      var p = layer._point, ctx = this._ctx, r = Math.max(Math.round(layer._radius), 1);
      ctx.beginPath();
      if (shape === 'square') {
        var h = r * 0.89, k = Math.min(1.5, h * 0.3);   // half side; small rounded corners
        ctx.moveTo(p.x - h + k, p.y - h); ctx.lineTo(p.x + h - k, p.y - h); ctx.quadraticCurveTo(p.x + h, p.y - h, p.x + h, p.y - h + k);
        ctx.lineTo(p.x + h, p.y + h - k); ctx.quadraticCurveTo(p.x + h, p.y + h, p.x + h - k, p.y + h);
        ctx.lineTo(p.x - h + k, p.y + h); ctx.quadraticCurveTo(p.x - h, p.y + h, p.x - h, p.y + h - k);
        ctx.lineTo(p.x - h, p.y - h + k); ctx.quadraticCurveTo(p.x - h, p.y - h, p.x - h + k, p.y - h);
      } else {   // diamond
        var d = r * 1.26;
        ctx.moveTo(p.x, p.y - d); ctx.lineTo(p.x + d, p.y); ctx.lineTo(p.x, p.y + d); ctx.lineTo(p.x - d, p.y);
      }
      ctx.closePath();
      this._fillStroke(ctx, layer);
    },
    _closestAt: function (point, e) {
      var best = null, bestD2 = Infinity, layer;
      for (var order = this._drawFirst; order; order = order.next) {
        layer = order.layer;
        if (!layer.options.interactive || !layer._point) continue;
        if (e && (e.type === 'click' || e.type === 'preclick') && this._map._draggableMoved(layer)) continue;
        var dx = point.x - layer._point.x, dy = point.y - layer._point.y;
        var d2 = dx * dx + dy * dy;
        var r = (layer.options && layer.options.radius) || 5;
        var tol = r + 5;
        if (d2 <= tol * tol && d2 <= bestD2) { bestD2 = d2; best = layer; }   // equal distance: the one drawn on top
      }
      return best;
    },
    _onClick: function (e) {
      var layer = this._closestAt(this._map.mouseEventToLayerPoint(e), e);
      this._fireEvent(layer ? [layer] : false, e);
    },
    _handleMouseHover: function (e, point) {
      if (this._mouseHoverThrottled) return;
      var layer = this._closestAt(point);
      if (layer !== this._hoveredLayer) {
        this._handleMouseOut(e);
        if (layer) {
          L.DomUtil.addClass(this._container, 'leaflet-interactive');   // pointer cursor
          this._fireEvent([layer], e, 'mouseover');
          this._hoveredLayer = layer;
        }
      }
      this._fireEvent(this._hoveredLayer ? [this._hoveredLayer] : false, e);
      this._mouseHoverThrottled = true;
      setTimeout(L.Util.bind(function () { this._mouseHoverThrottled = false; }, this), 32);
    }
  });
  var canvas = new DotCanvas({ padding: 0.3, tolerance: 5 });
  var dotLayer = L.layerGroup().addTo(map);
  var pillLayer = L.layerGroup().addTo(map);
