  // One padded building query per map and layer, shared by the wall and house batches.
  // It repeats when the tiles change, or once the camera has carried the ground further
  // than the padding. Ordinary pans, follow and small turns reuse the previous result.
  // The batches rebuild on the frames after a query, so one frame never carries all the work.
  var buildingViews = new WeakMap();
  var BUILDING_QUERY_PAD = 0.3;        // extra margin on each side, as a share of the longer screen edge
  var BUILDING_QUERY_INTERVAL = 200;   // ms between queries while the camera keeps leaving the margin
  // Levels of detail by ground distance from the camera (docs/rendering-performance.md):
  //   band 0, near: house models and block detail (plinth, cornice, parapet, balconies), from MapLibre zoom 15.5
  //   band 1, middle: textured walls on the extrusion's flat roof
  //   band 2, far, and band 3 past the detail radius: MapLibre's own untextured extrusion, nothing built here
  // A building keeps its band until it is LOD_HYSTERESIS_M past a boundary. Walking out from the camera, buildings
  // that would push the estimated triangles past BUILDING_TRIANGLE_BUDGET drop a band, and a frame-time governor
  // shrinks the near and middle radii under load (like road-store.js).
  var BUILDING_DETAIL_RADIUS_M = 2400, LOD_NEAR_M = 550, LOD_MID_M = 1500, LOD_HYSTERESIS_M = 75, LOD_NEAR_ZOOM = 15.5;
  var BUILDING_TRIANGLE_BUDGET = 300000;
  var LOD_SCALE = [1, 0.85, 0.7, 0.55, 0.45];
  var LOD_REBAND_M = 60;   // the camera moved this far on the ground: bands are worked out again (each change rebuilds)
  // Estimated triangles of one building in band 0 and band 1 (walls: 2 a wall; block detail: about 16 more a wall,
  // and up to 160 balconies of 14).
  function lodCost(f, band) {
    if (band >= 2) return 0;
    if (band === 1) return 2 * f.lod.edges;
    var floors = Math.max(0, Math.round(f.lod.height / 3.2) - 2);
    return 18 * f.lod.edges + 14 * Math.min(160, Math.floor(f.lod.perimeter / 3.4 / 2) * floors);
  }
  // The frame-time governor: two seconds in a row whose frames' p95 is above 20 ms take a step down, three below
  // 18 ms a step back (a 60 Hz display never goes below 16.7 ms, so a lower mark would never recover). Each step moves many buildings to another band, which costs a rebuild, so it reacts slowly.
  function lodGovernor() {
    var samples = new Float32Array(120), scratch = new Float32Array(120), count = 0, last = 0, windowAt = 0, step = 0, slow = 0, fast = 0;
    return {
      frame: function (now) {
        var dt = now - last;
        last = now;
        if (dt > 0 && dt < 250 && count < samples.length) samples[count++] = dt;
        if (!windowAt) windowAt = now;
        if (now - windowAt < 1000) return false;
        var before = step;
        if (count >= 20) {
          for (var i = 0; i < count; i++) scratch[i] = samples[i];
          for (var j = count; j < scratch.length; j++) scratch[j] = Infinity;
          scratch.sort();
          var p95 = scratch[Math.min(count - 1, Math.floor(count * 0.95))];
          if (p95 > 20) { fast = 0; if (++slow >= 2 && step < LOD_SCALE.length - 1) { step++; slow = 0; } }
          else if (p95 < 18) { slow = 0; if (++fast >= 3 && step > 0) { step--; fast = 0; } }
          else slow = fast = 0;
        }
        count = 0; windowAt = now;
        return step !== before;
      },
      step: function () { return step; }
    };
  }

  function mercatorX(lng) { return (lng + 180) / 360; }
  function mercatorY(lat) {
    return (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
  }

  // Cheap stand-in for serializing a footprint: its point count and a rolling hash.
  function footprintKey(rings) {
    var hash = rings.length, points = 0;
    for (var i = 0; i < rings.length; i++) {
      var ring = rings[i];
      points += ring.length;
      for (var j = 0; j < ring.length; j++) {
        hash = (hash * 33 + Math.round(ring[j][0] * 1e7) + 3 * Math.round(ring[j][1] * 1e7)) % 4294967291;
      }
    }
    return points + ':' + hash;
  }

  // Buildings are written in Z order of their first corner on a 32 m grid: neighbours sit next to each other in the
  // buffer, so the buildings in view form a few long ranges for frustum.js instead of hundreds of short ones.
  function zOrder(x, y) {
    function spread(n) {
      n = Math.max(0, Math.min(65535, n + 32768));
      n = (n | (n << 8)) & 0x00FF00FF; n = (n | (n << 4)) & 0x0F0F0F0F;
      n = (n | (n << 2)) & 0x33333333; return (n | (n << 1)) & 0x55555555;
    }
    return (spread(Math.floor(x / 32)) | (spread(Math.floor(y / 32)) << 1)) >>> 0;
  }
  function nearbyFirst(keys, meshOf) {
    return keys.map(function (key) { var m = meshOf(key); return { key: key, z: m.length ? zOrder(m[0], m[1]) : 0 }; })
      .sort(function (a, b) { return a.z - b.z; }).map(function (e) { return e.key; });
  }

  // A GPU vertex buffer that keeps each building where it was first written. A sync appends the
  // new buildings and blanks the ones that left, so a pan uploads only what changed. The buffer
  // is rewritten whole when it is full or more than half blank. Each building also keeps its box,
  // so the layer can draw only the buildings in view (frustum.js).
  function buildingBuffer(stride) {
    var slots = new Map(), used = 0, capacity = 0, holes = 0, stale = false, blank = new Float32Array(0), version = 0;
    return {
      count: function () { return used / stride; },
      // Buildings held, written or blank-pending (the 3D debug HUD's cache check).
      slots: function () { return slots.size; },
      // Changes whenever a building is written, blanked or the buffer rewritten.
      version: function () { return version; },
      // fn(first vertex, vertex count, box [x0, y0, z0, x1, y1, z1]) for each building, in buffer order.
      each: function (fn) { slots.forEach(function (slot) { fn(slot.at / stride, slot.size / stride, slot.box); }); },
      // The meshes behind the keys have changed: the next sync writes everything again.
      reset: function () { stale = true; },
      // `keys` is the set of buildings to draw and `meshOf` returns a key's vertices. The buffer
      // must be bound to ARRAY_BUFFER. Returns the bytes uploaded.
      sync: function (gl, keys, meshOf) {
        if (stale) { slots.clear(); used = 0; holes = 0; stale = false; version++; }
        var added = [], addedSize = 0, live = 0, gone = [], bytes = 0;
        keys.forEach(function (key) {
          var size = meshOf(key).length;
          live += size;
          if (!slots.has(key)) { added.push(key); addedSize += size; }
        });
        slots.forEach(function (slot, key) { if (!keys.has(key)) { gone.push(key); holes += slot.size; } });
        function write(list, size, at) {
          var data = new Float32Array(size), offset = 0;
          list.forEach(function (key) {
            var mesh = meshOf(key);
            data.set(mesh, offset);
            slots.set(key, { at: at + offset, size: mesh.length, box: frustum.bounds(mesh, 0, mesh.length, stride) });
            offset += mesh.length;
          });
          gl.bufferSubData(gl.ARRAY_BUFFER, at * 4, data);
          version++;
          return data.byteLength;
        }
        if (used + addedSize > capacity || holes * 2 > used) {
          // Room for the next buildings to arrive, in whole triangles.
          capacity = Math.ceil(live * 1.5 / (3 * stride)) * 3 * stride;
          gl.bufferData(gl.ARRAY_BUFFER, capacity * 4, gl.DYNAMIC_DRAW);
          slots.clear(); used = live; holes = 0;
          return write(nearbyFirst(Array.from(keys), meshOf), live, 0);
        }
        gone.forEach(function (key) {
          var slot = slots.get(key);
          if (blank.length < slot.size) blank = new Float32Array(slot.size);
          gl.bufferSubData(gl.ARRAY_BUFFER, slot.at * 4, blank.subarray(0, slot.size));   // zero-area triangles
          bytes += slot.size * 4; slots.delete(key); version++;
        });
        if (addedSize) { bytes += write(nearbyFirst(added, meshOf), addedSize, used); used += addedSize; }
        return bytes;
      }
    };
  }

  // One feature-state flag ('walled' or 'modelled') on the buildings a layer currently draws. The material
  // extrusion (building-materials.js) reads it to leave out what the layer already covers. sync() sets the flag
  // on new ids and clears it from ids that left; clear() releases them all (layer removed or asleep).
  function buildingMarks(sourceId, flag) {
    var marked = new Set(), on = {}, off = {};
    on[flag] = true; off[flag] = false;
    function set(map, id, state) {
      try { map.setFeatureState({ source: sourceId, sourceLayer: 'building', id: id }, state); } catch (e) {}
    }
    return {
      sync: function (map, ids) {
        if (!map.getSource(sourceId)) { marked = new Set(); return; }
        ids.forEach(function (id) { if (!marked.has(id)) set(map, id, on); });
        marked.forEach(function (id) { if (!ids.has(id)) set(map, id, off); });
        marked = ids;
      },
      clear: function (map) {
        if (marked.size && map && map.getSource(sourceId)) marked.forEach(function (id) { set(map, id, off); });
        marked = new Set();
      },
      size: function () { return marked.size; }
    };
  }

  // The bands of the map's busiest building view, for the 3D debug HUD (null before any query).
  function buildingLod(map) {
    var views = buildingViews.get(map), best = null;
    if (views) views.forEach(function (v) { if (!best || v.features.length > best.features.length) best = v; });
    return best && best.lod;
  }

  function buildingView(map, layerId) {
    var views = buildingViews.get(map);
    if (!views) buildingViews.set(map, views = new Map());
    if (views.has(layerId)) return views.get(layerId);
    var stale = true, moved = false, queried = -Infinity, anchors = null, zoom = 0;

    function query() {
      var canvas = map.getCanvas(), w = canvas.clientWidth, h = canvas.clientHeight;
      var pad = BUILDING_QUERY_PAD * Math.max(w, h);
      var pitch = map.getPitch() * Math.PI / 180, bearing = map.getBearing() * Math.PI / 180;
      var fov = (map.transform && map.transform.fov || 36.87) * Math.PI / 180;
      var focal = h / 2 / Math.tan(fov / 2);
      // Screen distance from the centre up to the horizon. The padded top edge stays below it.
      var horizon = pitch > 0.01 ? focal / Math.tan(pitch) : Infinity;
      var top = pitch > Math.PI / 4 ? 0 : Math.max(0, Math.min(pad, (horizon - h / 2) / 2));   // steep: no band above the screen
      // Nothing past the detail radius: the screen row where the ground is that far from the camera (rows above it
      // look farther away). `ahead` is the distance in screen pixels at the centre's scale, from the centre on.
      var centre = map.getCenter(), worldPx = 512 * Math.pow(2, map.getZoom());
      var metrePx = worldPx / (2 * Math.PI * MERCATOR_EARTH_RADIUS_M * Math.cos(centre.lat * Math.PI / 180));
      var ahead = BUILDING_DETAIL_RADIUS_M * metrePx - focal * Math.sin(pitch), y0 = -top;
      if (pitch > 0.01) y0 = Math.max(y0, ahead <= 0 ? h / 2 : h / 2 - ahead * focal * Math.cos(pitch) / (focal + ahead * Math.sin(pitch)));
      view.features = y0 < h + pad ? map.queryRenderedFeatures([[-pad, y0], [w + pad, h + pad]], { layers: [layerId] }) : [];
      measure(view.features);
      view.queryTop = y0;
      bands(true);
      view.version++;

      // Ground points under the screen corners and centre. Their later screen positions
      // measure how far the picture has shifted since this query.
      var center = map.getCenter(), cx = mercatorX(center.lng), cy = mercatorY(center.lat);
      var world = 512 * Math.pow(2, map.getZoom());
      var up = Math.min(h / 2, horizon * 0.6);
      zoom = map.getZoom();
      anchors = [[-w / 2, -up, top], [w / 2, -up, top], [-w / 2, h / 2, pad], [w / 2, h / 2, pad], [0, 0, pad]].map(function (a) {
        var back = a[1] * focal / (focal * Math.cos(pitch) + a[1] * Math.sin(pitch));
        var side = a[0] * (focal - back * Math.sin(pitch)) / focal;
        var x = cx + (side * Math.cos(bearing) - back * Math.sin(bearing)) / world;
        var y = cy + (side * Math.sin(bearing) + back * Math.cos(bearing)) / world;
        var ll = [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI];
        var at = map.project(ll);
        return { ll: ll, x: at.x, y: at.y, limit: 0.7 * a[2] };
      });
    }

    // Each feature's middle (Mercator), walls, perimeter and height, for its band and its cost.
    function measure(features) {
      for (var i = 0; i < features.length; i++) {
        var f = features[i], g = f.geometry, rings = g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates[0] : null;
        if (!rings || !rings[0] || !rings[0].length) { f.lod = { x: NaN, y: NaN, edges: 0, perimeter: 0, height: 0, key: '' }; continue; }
        var ring = rings[0], x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, edges = 0, perimeter = 0;
        var east = M_PER_DEG * Math.cos(ring[0][1] * Math.PI / 180);
        for (var r = 0; r < rings.length; r++) edges += Math.max(0, rings[r].length - 1);
        for (var k = 0; k < ring.length; k++) {
          var p = ring[k];
          if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
          if (k) perimeter += Math.hypot((p[0] - ring[k - 1][0]) * east, (p[1] - ring[k - 1][1]) * M_PER_DEG);
        }
        f.lod = { x: mercatorX((x0 + x1) / 2), y: mercatorY((y0 + y1) / 2), edges: edges, perimeter: perimeter,
          height: Number(f.properties.render_height) || 0, key: f.id != null ? f.id : ring[0][0] + ',' + ring[0][1] };
      }
    }
    // The camera's foot on the ground, in Mercator units.
    function eyeGround() {
      var c = map.getCenter(), pitch = map.getPitch() * Math.PI / 180, bearing = map.getBearing() * Math.PI / 180;
      var h = map.getCanvas().clientHeight || 600, fov = (map.transform && map.transform.fov || 36.87) * Math.PI / 180;
      var back = h / 2 / Math.tan(fov / 2) * Math.sin(pitch) / (512 * Math.pow(2, map.getZoom()));
      eye.x = mercatorX(c.lng) - Math.sin(bearing) * back; eye.y = mercatorY(c.lat) + Math.cos(bearing) * back;
      eye.metre = 1 / (2 * Math.PI * MERCATOR_EARTH_RADIUS_M * Math.cos(c.lat * Math.PI / 180));
      return eye;
    }
    // Gives every feature its band (lod.band). Returns whether any building changed band.
    var eye = { x: 0, y: 0, metre: 1 }, bandedAt = { x: NaN, y: NaN, zoom: NaN, step: -1 }, held = new Map(), order = [];
    function bands(force) {
      var features = view.features, zoom = map.getZoom(), step = governor.step();
      eyeGround();
      if (!force && Math.hypot(eye.x - bandedAt.x, eye.y - bandedAt.y) / eye.metre < LOD_REBAND_M &&
          (zoom >= LOD_NEAR_ZOOM) === (bandedAt.zoom >= LOD_NEAR_ZOOM) && step === bandedAt.step) return false;
      bandedAt.x = eye.x; bandedAt.y = eye.y; bandedAt.zoom = zoom; bandedAt.step = step;
      var scale = LOD_SCALE[step], near = zoom >= LOD_NEAR_ZOOM ? LOD_NEAR_M * scale : -Infinity, mid = LOD_MID_M * scale;
      var limits = [near, mid, BUILDING_DETAIL_RADIUS_M], i, changed = false, spent = 0, stats = view.lod;
      stats.counts[0] = stats.counts[1] = stats.counts[2] = stats.counts[3] = 0; stats.estimate[0] = stats.estimate[1] = 0;
      order.length = features.length;
      for (i = 0; i < features.length; i++) {
        var lod = features[i].lod;
        lod.distance = Math.hypot(lod.x - eye.x, lod.y - eye.y) / eye.metre;
        order[i] = features[i];
      }
      order.sort(function (a, b) { return a.lod.distance - b.lod.distance || 0; });
      var given = new Map();
      for (i = 0; i < order.length; i++) {
        var f = order[i], d = f.lod.distance, band;
        if (!(d === d)) band = 3;
        else if (given.has(f.lod.key)) band = given.get(f.lod.key);   // another piece of the same building
        else {
          band = d < limits[0] ? 0 : d < limits[1] ? 1 : d < limits[2] ? 2 : 3;
          var before = held.get(f.lod.key);
          if (before !== undefined && before !== band) {
            // stay in the old band until LOD_HYSTERESIS_M past the boundary between them
            var edge = limits[Math.min(before, band)];
            if (Math.abs(d - edge) < LOD_HYSTERESIS_M) band = before;
          }
          while (band < 2 && spent + lodCost(f, band) > BUILDING_TRIANGLE_BUDGET) band++;
          spent += lodCost(f, band);
          if (band < 2) stats.estimate[band] += lodCost(f, band);
          if (before !== band) changed = true;
          given.set(f.lod.key, band);
        }
        f.lod.band = band;
        stats.counts[band]++;
      }
      held = given;
      order.length = 0;
      stats.near = near > 0 ? Math.round(near) : 0; stats.mid = Math.round(mid); stats.step = step;
      return changed;
    }

    function covered() {
      if (!anchors || Math.abs(map.getZoom() - zoom) > 0.5) return false;
      return anchors.every(function (a) {
        var at = map.project(a.ll);
        return Math.hypot(at.x - a.x, at.y - a.y) <= a.limit;   // false for NaN as well
      });
    }

    var governor = lodGovernor();
    var view = {
      features: [], version: 0, queriedAt: -Infinity, queryTop: 0,
      // band counts (0-3), estimated triangles of bands 0 and 1, the radii in metres and the governor step;
      // `triangles` holds what the wall and house layers actually built per band (3D debug HUD)
      lod: { counts: [0, 0, 0, 0], estimate: [0, 0], near: 0, mid: 0, step: 0, triangles: { walls: [0, 0], houses: 0 } },
      // A feature's band (from this view's features): 0 near, 1 middle, 2 far, 3 past the detail radius.
      bandOf: function (f) { return f.lod && f.lod.band !== undefined ? f.lod.band : 1; },
      invalidate: function () { stale = true; },
      cameraMoved: function () { moved = true; },
      // Returns the version of `features`, querying again first when it is due.
      refresh: function (now) {
        var stepped = governor.frame(now);
        if (moved && !stale) stale = !covered();
        moved = false;
        if (!stale) {
          if ((stepped || view.features.length) && bands(stepped)) view.version++;   // the camera crossed band edges
          return view.version;
        }
        if (now - queried < BUILDING_QUERY_INTERVAL) { map.triggerRepaint(); return view.version; }
        var t0 = debug3d.clock();
        query();
        debug3d.cpu(debug3d.C.QUERY, t0);
        stale = false; queried = view.queriedAt = now;
        return view.version;
      }
    };
    views.set(layerId, view);
    return view;
  }
