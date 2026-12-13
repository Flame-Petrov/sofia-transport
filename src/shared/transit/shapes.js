  var shapes = null, shapesLoading = null;

  // Both the worker and the fallback use the same parser and keep GTFS point order.
  async function parseShapeText(text, yieldToUI) {
    var start = text.indexOf('\n') + 1;
    var header = text.slice(0, start).replace(/["\r]/g, '').split(',').map(function (h) { return h.trim(); });
    var idCol = header.indexOf('shape_id'), latCol = header.indexOf('shape_pt_lat');
    var lonCol = header.indexOf('shape_pt_lon'), seqCol = header.indexOf('shape_pt_sequence');
    var groups = Object.create(null), row = 0;
    if ([idCol, latCol, lonCol, seqCol].includes(-1)) return groups;
    // Scan one row at a time. Avoid keeping a second copy of the whole file as split lines.
    var until = performance.now() + 5;
    while (start < text.length) {
      var end = text.indexOf('\n', start);
      if (end < 0) end = text.length;
      var cells = text.slice(start, end).replace(/"/g, '').split(',');
      start = end + 1;
      var id = (cells[idCol] || '').trim(), lat = +cells[latCol], lon = +cells[lonCol], seq = +cells[seqCol];
      if (id && Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(seq)) {
        (groups[id] || (groups[id] = [])).push([lat, lon, seq]);
      }
      if (yieldToUI && ++row % 256 === 0 && performance.now() >= until) {
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        until = performance.now() + 5;
      }
    }
    Object.keys(groups).forEach(function (id) { groups[id].sort(function (a, b) { return a[2] - b[2]; }); });
    return groups;
  }

  async function packShapes(zip, yieldToUI) {
    var groups = await parseShapeText(await zipFile(zip, 'shapes.txt'), yieldToUI);
    var ids = Object.keys(groups), offsets = [0];
    ids.forEach(function (id) { offsets.push(offsets[offsets.length - 1] + groups[id].length * 2); });
    var points = new Float64Array(offsets[ids.length]);
    ids.forEach(function (id, i) {
      var at = offsets[i];
      groups[id].forEach(function (p) { points[at++] = p[0]; points[at++] = p[1]; });
    });
    return { ids: ids, offsets: offsets, points: points };
  }

  function unpackShapes(data) {
    // Existing callers consume arrays. Expand only the routes they actually use.
    var routesById = Object.create(null);
    data.ids.forEach(function (id, i) {
      Object.defineProperty(routesById, id, { enumerable: true, configurable: true, get: function () {
        var route = [], points = data.points;
        for (var j = data.offsets[i]; j < data.offsets[i + 1]; j += 2) {
          route.push([points[j], points[j + 1]]);
        }
        Object.defineProperty(routesById, id, { value: route, enumerable: true });
        return route;
      } });
    });
    return routesById;
  }

  function loadShapes() {
    if (shapes) return Promise.resolve(shapes);
    if (shapesLoading) return shapesLoading;
    if (!staticZip) return Promise.resolve(null);
    var started = performance.now();
    shapesLoading = runArchiveJob([zipFile, parseShapeText], packShapes).then(unpackShapes).catch(function () {
      return packShapes(staticZip, true).then(unpackShapes);
    }).then(function (result) {
      timings.shapes = Math.round(performance.now() - started) + ' ms';
      return shapes = result;
    }).catch(function (error) { console.warn('Shapes failed:', error); return shapes = {}; });
    return shapesLoading;
  }

  // toRad, distM, bearingDeg and angleDiff live in shared/map/geo.js
  // Per-shape lookup tables: cumulative distance and heading of each segment (built once per shape)
  var shapeMeta = Object.create(null);
  function tripShapeMeta(info) {
    if ((routes[info.route_id] || {}).type !== 1) return metaFor(info.shape_id);
    var key = 'metro|' + info.shape_id;
    if (!shapeMeta[key]) shapeMeta[key] = smoothMetroShape(pathMeta(shapes[info.shape_id]));
    return shapeMeta[key];
  }

  // Average by track distance so clusters of feed vertices at a station
  // cannot pull the line sideways. Taper the window at each terminus.
  function smoothMetroShape(raw) {
    if (!raw.total) return raw;
    var count = Math.ceil(raw.total / 8), points = [], sample = [0, 0];
    for (var i = 0; i <= count; i++) {
      var s = raw.total * (i / count), radius = Math.min(100, s, raw.total - s);
      var lat = 0, lon = 0, weight = 0;
      for (var j = -12; j <= 12; j++) {
        pointLL(raw, s + j * radius / 12, sample);
        var w = 13 - Math.abs(j);
        lat += sample[0] * w;
        lon += sample[1] * w;
        weight += w;
      }
      points.push([lat / weight, lon / weight]);
    }
    return pathMeta(points);
  }

  function metaFor(id) {
    if (!shapeMeta[id]) shapeMeta[id] = pathMeta(shapes[id]);
    return shapeMeta[id];
  }
