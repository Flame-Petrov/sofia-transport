  // Shop fronts in the 3D view: every shop, café, pharmacy, office and service on a ground floor gets a front on the
  // wall of its building (tools/shop_data.py places them on the footprints the view draws). 29 type models and five
  // placeholder fronts come from models/shops (GLB, metres, Y up, +Z out of the wall); each has a near and a far
  // version and some a pavement terrace. One instance row per front, one instanced draw per model and detail.
  // A front takes its near version while it is tall on screen, its far one while it is still a few pixels high, and
  // the nearest fronts go first under a triangle budget. Glass and lit signs glow after dark. See docs/3d-shops.md.
  var shops = (function () {
    var MODELS = ['clothing', 'restaurant', 'beauty_salon', 'fast_food', 'convenience', 'company_office', 'cafe', 'hairdresser',
      'pharmacy', 'dentist', 'supermarket', 'car_repair', 'post_office', 'bank', 'greengrocer', 'kindergarten',
      'florist', 'school', 'bakery', 'insurance', 'kiosk', 'car_parts', 'liquor_store', 'bar', 'clinic',
      'fuel_station', 'place_of_worship', 'place_of_worship_front', 'jewellery', 'hotel',
      'placeholder_1', 'placeholder_2', 'placeholder_3', 'placeholder_4', 'placeholder_5'];
    var TERRACES = { restaurant: 1, cafe: 1, supermarket: 1, greengrocer: 1, florist: 1, bar: 1, placeholder_5: 1 };
    // build.py puts the model files here: their paths on the hosted page, the files themselves (base64) in the release.
    var files = /*{{shop-models}}*/ {};
    var MIN_ZOOM = 15;     // MapLibre zoom (16 on the flat map)
    var FRONT_M = 4.5;     // a front's height, for its size on screen
    // CSS pixels. A receding shop keeps its current model until it clears the lower threshold.
    var NEAR_PX = 32, KEEP_NEAR_PX = 26, FAR_PX = 5, KEEP_FAR_PX = 4.5;
    var HIDDEN = 0, FAR = 1, NEAR = 2;
    var ROW = 7;           // instance floats: x, y, z (metres from the origin), cos and sin of the heading, width and height scales
    var FENCE = 1.25, REACH_M = 13, TOP_M = 7;   // the fence round the screen, a model's reach from its anchor, and its top
    var VERTEX = 10;       // mesh floats: position, normal, colour, role (0 plain, 1 glass, 2 lit sign)
    var table = typeof sofiaShopTiles === 'object' && sofiaShopTiles ? sofiaShopTiles : {};
    var shown = true;
    // The tile store publishes only uploaded buildings with recessed shop bays.
    // In Simple mode, or on a failed city request, fronts stay on the extrusion.
    var hosts = new Map(), hostVersion = 0;
    function setHosts(ids,heights,on) {
      for(var i=0;i<ids.length;i+=2) {
        if(on)hosts.set(ids[i],heights?heights[ids[i+1]]/16:0);
        else hosts.delete(ids[i]);
      }
      if(ids.length)hostVersion++;
    }

    // ---- the tile store: all of Sofia's fronts are some 20,000 rows, so decoded tiles are kept ----
    var tiles = new Map(), loading = 0, failures = 0, changed = null, loadedCount = 0;
    function decode(buffer, tx, ty) {
      var view = new DataView(buffer), n = view.getUint32(0, true);
      if (buffer.byteLength !== 4 + n * 18) throw new Error('Bad shop tile');
      var t = { x: new Float64Array(n), y: new Float64Array(n), heading: new Float32Array(n), model: new Uint8Array(n),
        scale: new Float32Array(n), vertical: new Float32Array(n), owner: new Float64Array(n), terrace: new Uint8Array(n),
        detail: new Uint8Array(n) }, s = 1 / 16384;
      for (var i = 0; i < n; i++) {
        var o = 4 + i * 18;
        t.x[i] = (tx + view.getUint16(o, true) / 65536) * s; t.y[i] = (ty + view.getUint16(o + 2, true) / 65536) * s;
        t.heading[i] = view.getUint16(o + 4, true) / 65536 * 2 * Math.PI; t.model[i] = view.getUint8(o + 6);
        t.vertical[i] = view.getUint8(o + 9) / 200;
        t.owner[i] = view.getFloat64(o + 10, true);
        t.scale[i] = 0.75 + view.getUint8(o + 7) / 400; t.terrace[i] = view.getUint8(o + 8) & 1;
      }
      return t;
    }
    function tile(key) {
      var entry = tiles.get(key);
      if (entry) return entry;
      entry = { fronts: null };
      tiles.set(key, entry);
      var packed = table[key];
      if (!packed || typeof DecompressionStream !== 'function') { entry.fronts = decode(new ArrayBuffer(4), 0, 0); return entry; }
      loading++;
      var p = key.split('/');
      fetchPreparedTile(packed, 'Shop tile').then(function (buffer) { entry.fronts = decode(buffer, +p[0], +p[1]); loadedCount++; })   // prepared-tiles.js
        .catch(function (e) { failures++; console.warn('Shop tile failed:', key, e); setTimeout(function () { tiles.delete(key); }, 30000); })
        .finally(function () { loading--; if (changed) changed(); });
      return entry;
    }

    // ---- the models ----
    // A GLB as triangles of VERTEX floats. Materials are flat colours (linear, so raised to sRGB here); their names
    // `glass` and `sign_light` mark what lights up at night, and the sheen on the glass lights with it.
    function meshOf(bytes) {
      var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), jsonLength = dv.getUint32(12, true);
      var doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
      var bin = 20 + jsonLength + 8, out = [];
      function accessor(index) {
        var a = doc.accessors[index], v = doc.bufferViews[a.bufferView], at = bytes.byteOffset + bin + (v.byteOffset || 0) + (a.byteOffset || 0);
        var size = { SCALAR: 1, VEC3: 3 }[a.type], count = a.count * size, buf = bytes.buffer;
        if (a.componentType === 5126) return new Float32Array(buf.slice(at, at + count * 4));
        if (a.componentType === 5125) return new Uint32Array(buf.slice(at, at + count * 4));
        if (a.componentType === 5123) return new Uint16Array(buf.slice(at, at + count * 2));
        return new Uint8Array(buf.slice(at, at + count));
      }
      doc.meshes[0].primitives.forEach(function (primitive) {
        var p = accessor(primitive.attributes.POSITION), n = accessor(primitive.attributes.NORMAL);
        var idx = primitive.indices !== undefined ? accessor(primitive.indices) : null;
        var material = doc.materials[primitive.material], c = material.pbrMetallicRoughness.baseColorFactor;
        var name = material.name || '', role = name === 'glass' || name === 'reflection' ? 1 : name === 'sign_light' ? 2 : 0;
        var rgb = [0, 1, 2].map(function (k) { return Math.pow(c[k], 1 / 2.2); });
        var count = idx ? idx.length : p.length / 3;
        for (var i = 0; i < count; i++) {
          var j = idx ? idx[i] : i;
          out.push(p[j * 3], p[j * 3 + 1], p[j * 3 + 2], n[j * 3], n[j * 3 + 1], n[j * 3 + 2], rgb[0], rgb[1], rgb[2], role);
        }
      });
      return new Float32Array(out);
    }
    var meshes = {}, meshRequests = {}, meshRetryAt = {};
    // The mesh of `name` (e.g. 'cafe.lod0'), or undefined while it loads.
    function mesh(name) {
      if (meshes[name] || meshRequests[name] || Date.now() < (meshRetryAt[name] || 0)) return meshes[name];
      var asset = files[name + '.glb'];
      if (!asset) return undefined;
      if (asset.indexOf('models/') !== 0) {
        meshes[name] = meshOf(Uint8Array.from(atob(asset), function (ch) { return ch.charCodeAt(0); }));
        return meshes[name];
      }
      meshRequests[name] = fetch(asset).then(function (r) {
        if (!r.ok) throw new Error('Shop model HTTP ' + r.status);
        return r.arrayBuffer();
      }).then(function (b) { meshes[name] = meshOf(new Uint8Array(b)); })
        .catch(function (e) { meshRetryAt[name] = Date.now() + 30000; console.warn('Shop model failed:', name, e); })
        .finally(function () { delete meshRequests[name]; if (changed) changed(); });
      return undefined;
    }
    function triangles(name) { var m = meshes[name]; return m ? m.length / VERTEX / 3 : 0; }

    // ---- instance rows ----
    // Use the continuous camera position. The tree layer rounds its own eye to a grid
    // tens of metres across, which can flip a whole row of shops on a subpixel pan.
    function cameraEye(map, cx, cy, unit, focal, out) {
      var pitch = map.getPitch() * Math.PI / 180, bearing = map.getBearing() * Math.PI / 180;
      var distance = focal / (512 * Math.pow(2, map.getZoom())), offset = distance * Math.sin(pitch);
      out.x = cx - offset * Math.sin(bearing);
      out.y = cy + offset * Math.cos(bearing);
      out.height = distance * Math.cos(pitch) / unit;
      out.unit = unit;
      return out;
    }

    // Fronts by distance from the camera: near ones take their near version (and terrace where there is room), farther
    // ones the far version, until `budget` triangles are spent or fronts are too small. `fence` (planes in Mercator
    // units) leaves out fronts wholly off screen first. Returns { data, groups: [{ name, first, count }], view }.
    var order = new Float64Array(0), refs = new Int32Array(0);
    function rows(list, origin, eye, focal, budget, fence, lift) {
      var total = 0, i, k, n = 0;
      list.forEach(function (t) { total += t.x.length; });
      if (order.length < total) { order = new Float64Array(total + 1024); refs = new Int32Array((total + 1024) * 2); }
      var nearD = FRONT_M * focal / NEAR_PX, farD = FRONT_M * focal / FAR_PX, per = 1 / eye.unit, up = eye.height * eye.height;
      var keepNearD = FRONT_M * focal / KEEP_NEAR_PX, keepFarD = FRONT_M * focal / KEEP_FAR_PX;
      var u = origin.unit, reach = REACH_M * u, top = TOP_M * u, culled = 0;
      for (k = 0; k < list.length; k++) {
        var t = list[k];
        for (i = 0; i < t.x.length; i++) {
          var dx = (t.x[i] - eye.x) * per, dy = (t.y[i] - eye.y) * per, d = Math.sqrt(dx * dx + dy * dy + up);
          // History belongs to the decoded record, even when sorting changes or several
          // businesses share a building. Loading a GLB or hitting the budget cannot reset it.
          var previous = t.detail[i];
          if (d > (previous === HIDDEN ? farD : keepFarD)) { t.detail[i] = HIDDEN; continue; }
          if (fence && !frustum.classify(fence, t.x[i] - reach, t.y[i] - reach, 0, t.x[i] + reach, t.y[i] + reach, lift ? 3000 * u : top)) { culled++; continue; }
          t.detail[i] = d <= (previous === NEAR ? keepNearD : nearD) ? NEAR : FAR;
          order[n] = d; refs[n * 2] = k; refs[n * 2 + 1] = i; n++;
        }
      }
      // nearest first (an index sort over the distances)
      var idx = new Int32Array(n);
      for (i = 0; i < n; i++) idx[i] = i;
      var dist = order.subarray(0, n);
      idx.sort(function (a, b) { return dist[a] - dist[b]; });
      var groupOf = new Map(), groups = [], spent = 0, near = 0, far = 0, terraces = 0, waiting = 0;
      function group(name) {
        var g = groupOf.get(name);
        if (!g) { g = { name: name, count: 0, first: 0, items: [] }; groupOf.set(name, g); groups.push(g); }
        return g;
      }
      for (var r = 0; r < n; r++) {
        var at = idx[r], tk = refs[at * 2], ti = refs[at * 2 + 1], tt = list[tk], model = MODELS[tt.model[ti]];
        if (!model) continue;
        var lod = tt.detail[ti] === NEAR ? 'lod0' : 'lod1', name = model + '.' + lod;
        if (!mesh(name)) {
          waiting++;
          // Keep the loaded version visible during a handover in either direction.
          // Only request the expensive mesh when the front is actually close.
          if (lod === 'lod1' && !meshes[model + '.lod0']) continue;
          lod = lod === 'lod0' ? 'lod1' : 'lod0';
          name = model + '.' + lod;
          if (!mesh(name)) continue;
        }
        var cost = triangles(name), withTerrace = tt.detail[ti] === NEAR && lod === 'lod0' && tt.terrace[ti] && TERRACES[model] && mesh(model + '.terrace');
        if (withTerrace) cost += triangles(model + '.terrace');
        if (spent + cost > budget) {
          if (lod !== 'lod0') break;
          lod = 'lod1'; name = model + '.lod1'; withTerrace = false;
          // Embedded models decode synchronously on first use. Check cost after decoding.
          if (!mesh(name)) continue;
          cost = triangles(name);
          if (spent + cost > budget) break;
        }
        spent += cost;
        if (lod === 'lod0') near++; else far++;
        group(name).items.push(at);
        if (withTerrace) { group(model + '.terrace').items.push(at); terraces++; }
      }
      var drawn = 0;
      groups.forEach(function (g) { g.first = drawn; g.count = g.items.length; drawn += g.count; });
      var data = new Float32Array(drawn * ROW), o = 0;
      groups.forEach(function (g) {
        for (var q = 0; q < g.items.length; q++) {
          var a = g.items[q], tt = list[refs[a * 2]], ti = refs[a * 2 + 1], h = tt.heading[ti];
          var id=tt.owner[ti], fitted=hosts.has(id), furniture=g.name.endsWith('.terrace');
          var nx=Math.cos(h), ny=Math.sin(h), inset=fitted && !furniture ? .30 : 0;
          data[o] = (tt.x[ti] - origin.x) / u - inset*nx;
          data[o + 1] = (tt.y[ti] - origin.y) / u - inset*ny;
          data[o + 2] = fitted ? hosts.get(id) : lift ? lift(tt.x[ti],tt.y[ti]) : 0;
          data[o + 3] = nx; data[o + 4] = ny; data[o + 5] = tt.scale[ti];
          data[o + 6] = furniture ? 1 : tt.vertical[ti];
          o += ROW;
        }
        g.items = null;
      });
      return { data: data, groups: groups, view: { fronts: n + culled, culled: culled, near: near, far: far, terraces: terraces, triangles: spent, waiting: waiting,
        nearMetres: Math.round(nearD), farMetres: Math.round(farD) } };
    }

    // ---- the layer ----
    var lastView = null;
    function layer(options) {
      var map, program, meshBuffers = {}, rowBuffer, loc = {}, instanced, origin = null, groups = [], attribs = [], dirty = true, lastBuild = 0;
      var hostsAtBuild = -1;
      var budget = (options && options.budget) || 180000, picked = [], eyeNow = {}, builtKey = '', builtFence = null;
      var screen = new Float64Array(24), fence = new Float64Array(24), anchorBuf = new Float32Array(4), offsetsBuf = new Float32Array(16);
      function poke() { dirty = true; if (map) map.triggerRepaint(); }
      return {
        id: (options && options.id) || 'v3-shops', type: 'custom', renderingMode: '3d',
        onAdd: function (owner, gl) {
          map = owner; changed = poke;
          instanced = glInstancing(gl);
          program = glProgram(gl, [
            'attribute vec3 pos, nrm, col; attribute float role; attribute vec3 place; attribute vec4 turn;',
            'uniform vec4 anchor; uniform mat4 offsets; uniform vec3 sunDir, sunColor, ambient; uniform float lamp; uniform vec4 uWeather;',
            'varying mediump vec3 tint; varying mediump vec4 pane;',
            'void main(){',
            // turn: the outward normal (east/south plane) and the width and height scales. +X runs to the right of someone facing the front.
            '  vec2 n = turn.xy, r = vec2(n.y, -n.x);',
            '  vec3 world = vec3(place.xy + r * (pos.x * turn.z) + n * pos.z, place.z + pos.y * turn.w);',
            '  gl_Position = anchor + offsets * vec4(world, 0.0);',
            '  vec3 facing = normalize(vec3(r * (nrm.x / turn.z) + n * nrm.z, nrm.y / turn.w));',
            '  float wrap = uWeather.x, diff = max((dot(facing, sunDir) + wrap) / (1.0 + wrap), 0.0);',
            '  vec3 lit = col * (ambient + sunColor * diff) * (1.0 - 0.06 * uWeather.z);',
            '  float glass = step(0.5, role) * step(role, 1.5), sign = step(1.5, role);',
            '  pane = vec4(pos.xy * turn.zw, glass * (1.0 + uWeather.z), clamp(1.0 - exp(-max(gl_Position.w, 0.0) * uWeather.y), 0.0, 0.82));',
            '  tint = lit * (1.0 - 0.35 * lamp * glass) + lamp * (glass * vec3(0.95, 0.76, 0.46) * 0.8 + sign * col * 0.95); }'
          ].join('\n'), [
            'precision mediump float; uniform vec3 uFogColor; varying mediump vec3 tint; varying mediump vec4 pane;',
            'void main(){',
            '  vec3 c=tint;',
            // Light from the sky above the street, with a darker interior below; wet weather adds a soft damp sky sheen.
            '  if(pane.z>.5){',
            '    float wet=max(pane.z-1.,0.);',
            '    float sky=smoothstep(1.35,1.52,pane.y+.065*pane.x);',
            '    float high=smoothstep(0.,2.85,pane.y);',
            '    c*=.77+.22*high+.16*sky;',
            '    c+=vec3(.035,.045,.053)*sky+uFogColor*(.07*wet*high);',
            '  }',
            '  gl_FragColor=vec4(mix(c,uFogColor,pane.w),1.);',
            '}'
          ].join('\n'));
          ['anchor', 'offsets', 'sunDir', 'sunColor', 'ambient', 'lamp', 'uFogColor', 'uWeather'].forEach(function (k) { loc[k] = gl.getUniformLocation(program, k); });
          ['pos', 'nrm', 'col', 'role', 'place', 'turn'].forEach(function (k) { loc[k] = gl.getAttribLocation(program, k); });
          attribs = [loc.pos, loc.nrm, loc.col, loc.role, loc.place, loc.turn];
          rowBuffer = gl.createBuffer();
          map.on('terrain', poke);
        },
        render: function (gl, matrix) {
          if (!shown || map.getZoom() < MIN_ZOOM) return;
          var center = map.transform && map.transform.center || map.getCenter(), lat = center.lat, now = performance.now();
          var cx = mercatorX(center.lng), cy = mercatorY(lat);
          var unit = 1 / (2 * Math.PI * MERCATOR_EARTH_RADIUS_M * Math.cos(lat * Math.PI / 180));
          var rebase = !origin || Math.hypot(cx - origin.x, cy - origin.y) > 0.0004;
          if (rebase) {
            origin = new maplibregl.MercatorCoordinate(cx, cy, 0); origin.unit = origin.meterInMercatorCoordinateUnits();
          }
          var terrain = map.getTerrain(), top = (terrain ? 3000 : TOP_M) * origin.unit;
          var culling = frustum.enabled() && !!frustum.planes(matrix, 1, screen) && !!frustum.planes(matrix, FENCE, fence);
          var area = culling ? frustum.footprint(fence, 0, top) : null, pad = REACH_M * origin.unit, count = 0, b, nw, se;
          if (!area) {
            culling = false;
            b = map.getBounds(); nw = maplibregl.MercatorCoordinate.fromLngLat(b.getNorthWest()); se = maplibregl.MercatorCoordinate.fromLngLat(b.getSouthEast());
            area = [nw.x, nw.y, se.x, se.y];
          }
          // the tiles under the fence (keys tx/ty at zoom 14)
          var z = 16384, sig = '';
          for (var tx = Math.floor((area[0] - pad) * z); tx <= Math.floor((area[2] + pad) * z); tx++) {
            for (var ty = Math.floor((area[1] - pad) * z); ty <= Math.floor((area[3] + pad) * z); ty++) {
              var key = tx + '/' + ty;
              if (!(key in table)) continue;
              var t = tile(key);
              if (!t.fronts) continue;
              picked[count++] = t.fronts; sig += key + ',';
            }
          }
          picked.length = count;
          var h = map.getCanvas().clientHeight || 600, fov = map.transform && map.transform.fov || 36.87, focal = h / 2 / Math.tan(fov * Math.PI / 360);
          cameraEye(map, cx, cy, unit, focal, eyeNow);
          var key2 = sig + '|' + eyeNow.x + '|' + eyeNow.y + '|' + eyeNow.height + '|' + focal.toFixed(0) + '|' + !!terrain + '|' + loadedCount + '|' + culling;
          var outside = culling && !frustum.covers(builtFence, screen, 0, top);
          if (rebase || hostsAtBuild !== hostVersion || ((key2 !== builtKey || outside || dirty) && now - lastBuild > 150)) {
            hostsAtBuild = hostVersion;
            var lift = terrain ? function (x, y) { return map.queryTerrainElevation(new maplibregl.MercatorCoordinate(x, y).toLngLat()) || 0; } : null;
            var made = rows(picked, origin, eyeNow, focal, budget, culling ? fence : null, lift);
            groups = made.groups; lastView = made.view;
            gl.bindBuffer(gl.ARRAY_BUFFER, rowBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, made.data, gl.DYNAMIC_DRAW);
            builtKey = key2; builtFence = culling ? Float64Array.from(fence) : null; lastBuild = now;
            dirty = false;   // a model or tile that arrives later pokes the layer (changed)
          } else if (key2 !== builtKey || outside || dirty) map.triggerRepaint();
          if (!groups.length) return;
          gl.useProgram(program); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
          gl.uniform4fv(loc.anchor, glAnchor(matrix, origin, anchorBuf));
          gl.uniformMatrix4fv(loc.offsets, false, glOffsets(matrix, origin.unit, offsetsBuf));
          var light = daylight.lighting();
          gl.uniform3fv(loc.sunDir, light.dir); gl.uniform3fv(loc.sunColor, light.color); gl.uniform3fv(loc.ambient, light.ambient); gl.uniform1f(loc.lamp, light.lamp);
          glApplyWeather(gl, loc.uFogColor, loc.uWeather, map, light, 1);
          var i;
          for (i = 0; i < attribs.length; i++) gl.enableVertexAttribArray(attribs[i]);
          instanced.divisor(loc.place, 1); instanced.divisor(loc.turn, 1);
          for (i = 0; i < groups.length; i++) {
            var g = groups[i], m = meshes[g.name];
            if (!g.count || !m) continue;
            var buffer = meshBuffers[g.name];
            if (!buffer) { buffer = meshBuffers[g.name] = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, m, gl.STATIC_DRAW); }
            gl.bindBuffer(gl.ARRAY_BUFFER, rowBuffer);
            gl.vertexAttribPointer(loc.place, 3, gl.FLOAT, false, ROW * 4, g.first * ROW * 4);
            gl.vertexAttribPointer(loc.turn, 4, gl.FLOAT, false, ROW * 4, g.first * ROW * 4 + 12);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, VERTEX * 4, 0); gl.vertexAttribPointer(loc.nrm, 3, gl.FLOAT, false, VERTEX * 4, 12);
            gl.vertexAttribPointer(loc.col, 3, gl.FLOAT, false, VERTEX * 4, 24); gl.vertexAttribPointer(loc.role, 1, gl.FLOAT, false, VERTEX * 4, 36);
            instanced.draw(m.length / VERTEX, g.count);
          }
          // Other layers share these attribute slots, so none may stay per-instance.
          instanced.divisor(loc.place, 0); instanced.divisor(loc.turn, 0);
          for (i = 0; i < attribs.length; i++) gl.disableVertexAttribArray(attribs[i]);
        },
        onRemove: function (owner, gl) {
          owner.off('terrain', poke);
          if (changed === poke) changed = null;
          Object.keys(meshBuffers).forEach(function (k) { gl.deleteBuffer(meshBuffers[k]); });
          gl.deleteBuffer(rowBuffer); gl.deleteProgram(program);
        }
      };
    }

    return {
      models: MODELS, minZoom: MIN_ZOOM, layer: layer, decode: decode, meshOf: meshOf, rows: rows, cameraEye: cameraEye,
      setHosts: setHosts,
      setShown: function (value) { shown = !!value; }, shown: function () { return shown; },
      // Tests: the model files as the numbered release embeds them ({ 'cafe.lod0.glb': base64, … }).
      useFiles: function (embedded) { files = embedded; meshes = {}; },
      // `view` describes the last rows built: fronts in reach, culled, near and far versions, terraces and triangles.
      stats: function () { return { tiles: tiles.size, loading: loading, failures: failures, view: lastView }; }
    };
  })();
