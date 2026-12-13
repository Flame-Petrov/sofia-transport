  // ---------- Frustum culling for the 3D view's custom layers ----------
  // MapLibre gives each custom layer the camera as one matrix from Mercator coordinates (x and y from 0 to 1, z in the
  // same unit) to clip space. Its six planes bound what the screen can show. The GPU clips a triangle outside them
  // only after running the vertex shader on all three corners, so a layer that leaves out whole buildings, trees and
  // models beyond the planes saves that work and draws the same picture. Shadows are the one catch: the ground shadow
  // of a building just off screen can fall on screen, so while shadows are cast every box is stretched along them.
  // ?cull=0 in the address switches culling off (to compare); frustum.setEnabled() does the same at run time.
  var frustum = (function () {
    var on = !(typeof location === 'object' && /[?&]cull=0(?:&|$)/.test(location.search || ''));
    var EPS = 1e-10;   // Mercator units: about 4 mm, room for rounding where three planes meet

    // The view volume as six planes (a, b, c, d) in a Float64Array(24): left, right, bottom, top, near, far.
    // A point is inside when a·x + b·y + c·z + d ≥ 0 for every plane; (a, b, c) has unit length, so the value is the
    // distance in Mercator units. `grow` above 1 widens the left, right and bottom planes by that share of the half
    // screen: a fence that a moving camera stays inside for a while. The top plane and the far plane get a quarter of
    // that margin, because in a tilted view a small angle at the top of the screen spans a long way toward the horizon.
    // Returns null for a matrix with no view volume (a test's zero matrix): nothing is culled then.
    function planes(m, grow, out) {
      var g = grow || 1, up = 1 + (g - 1) / 4, p = out || new Float64Array(24);
      for (var i = 0; i < 4; i++) {
        var x = m[i * 4], y = m[i * 4 + 1], z = m[i * 4 + 2], w = m[i * 4 + 3];   // column i of each row
        p[i] = g * w + x; p[4 + i] = g * w - x;            // left, right
        p[8 + i] = g * w + y; p[12 + i] = up * w - y;      // bottom, top
        p[16 + i] = w + z; p[20 + i] = w - z;              // near, far
      }
      for (var k = 0; k < 24; k += 4) {
        var len = Math.sqrt(p[k] * p[k] + p[k + 1] * p[k + 1] + p[k + 2] * p[k + 2]);
        if (!(len > 0) || !isFinite(len) || !isFinite(p[k + 3])) return null;
        p[k] /= len; p[k + 1] /= len; p[k + 2] /= len; p[k + 3] /= len;
      }
      // The near and far planes face each other, so their two distances add up to the depth of the volume.
      if (g !== 1) p[23] += (up - 1) * (p[19] + p[23]);
      return p;
    }

    // The same planes in a layer's own frame: metres east, south and up from `origin` (a MercatorCoordinate with
    // .unit, one metre in Mercator units), the frame the custom layers keep their vertices in.
    function local(p, origin, out) {
      var q = out || new Float64Array(24), u = origin.unit;
      for (var k = 0; k < 24; k += 4) {
        q[k] = p[k]; q[k + 1] = p[k + 1]; q[k + 2] = p[k + 2];
        q[k + 3] = (p[k] * origin.x + p[k + 1] * origin.y + p[k + 3]) / u;
      }
      return q;
    }

    // 0 when the box lies wholly outside one plane, 2 when it lies wholly inside all six, else 1.
    function classify(p, x0, y0, z0, x1, y1, z1) {
      var all = 2;
      for (var k = 0; k < 24; k += 4) {
        var a = p[k], b = p[k + 1], c = p[k + 2], d = p[k + 3];
        if (a * (a > 0 ? x1 : x0) + b * (b > 0 ? y1 : y0) + c * (c > 0 ? z1 : z0) + d < 0) return 0;
        if (all && a * (a > 0 ? x0 : x1) + b * (b > 0 ? y0 : y1) + c * (c > 0 ? z0 : z1) + d < 0) all = 1;
      }
      return all;
    }
    function box(p, x0, y0, z0, x1, y1, z1) {
      for (var k = 0; k < 24; k += 4) {
        var a = p[k], b = p[k + 1], c = p[k + 2];
        if (a * (a > 0 ? x1 : x0) + b * (b > 0 ? y1 : y0) + c * (c > 0 ? z1 : z0) + p[k + 3] < 0) return false;
      }
      return true;
    }
    function sphere(p, x, y, z, r) {
      for (var k = 0; k < 24; k += 4) if (p[k] * x + p[k + 1] * y + p[k + 2] * z + p[k + 3] < -r) return false;
      return true;
    }

    // The corners of the volume cut to heights z0 to z1 (everything a layer draws lies in that slab): the points
    // where three of its eight planes meet and that lie inside the other five. At most 32 points, in `out`.
    var slab = new Float64Array(32), corners = new Float64Array(96);
    function polytope(p, z0, z1, out) {
      for (var k = 0; k < 24; k++) slab[k] = p[k];
      slab[24] = 0; slab[25] = 0; slab[26] = 1; slab[27] = -z0;    // z ≥ z0
      slab[28] = 0; slab[29] = 0; slab[30] = -1; slab[31] = z1;    // z ≤ z1
      var n = 0, pts = out || corners;
      for (var i = 0; i < 8; i++) for (var j = i + 1; j < 8; j++) for (var l = j + 1; l < 8; l++) {
        var a = i * 4, b = j * 4, c = l * 4;
        // Cramer's rule for the three planes' normals against minus their distances.
        var c0 = slab[b + 1] * slab[c + 2] - slab[b + 2] * slab[c + 1];
        var c1 = slab[b + 2] * slab[c] - slab[b] * slab[c + 2];
        var c2 = slab[b] * slab[c + 1] - slab[b + 1] * slab[c];
        var det = slab[a] * c0 + slab[a + 1] * c1 + slab[a + 2] * c2;
        if (Math.abs(det) < 1e-12) continue;   // two of them parallel
        var da = -slab[a + 3], db = -slab[b + 3], dc = -slab[c + 3];
        var x = (da * c0 + db * (slab[c + 1] * slab[a + 2] - slab[c + 2] * slab[a + 1]) + dc * (slab[a + 1] * slab[b + 2] - slab[a + 2] * slab[b + 1])) / det;
        var y = (da * c1 + db * (slab[c + 2] * slab[a] - slab[c] * slab[a + 2]) + dc * (slab[a + 2] * slab[b] - slab[a] * slab[b + 2])) / det;
        var z = (da * c2 + db * (slab[c] * slab[a + 1] - slab[c + 1] * slab[a]) + dc * (slab[a] * slab[b + 1] - slab[a + 1] * slab[b])) / det;
        var inside = true;
        for (var t = 0; t < 32 && inside; t += 4) if (slab[t] * x + slab[t + 1] * y + slab[t + 2] * z + slab[t + 3] < -EPS) inside = false;
        if (inside && n < 32) { pts[n * 3] = x; pts[n * 3 + 1] = y; pts[n * 3 + 2] = z; n++; }
      }
      return n;
    }
    // Whether everything `view` (planes) shows between heights z0 and z1 lies inside `fence` (planes).
    function covers(fence, view, z0, z1) {
      if (!fence || !view) return false;
      var n = polytope(view, z0, z1);
      for (var i = 0; i < n; i++) {
        var x = corners[i * 3], y = corners[i * 3 + 1], z = corners[i * 3 + 2];
        for (var k = 0; k < 24; k += 4) if (fence[k] * x + fence[k + 1] * y + fence[k + 2] * z + fence[k + 3] < -EPS) return false;
      }
      return true;
    }
    // The ground area [west, north, east, south] in Mercator x and y that the planes take in between heights z0 and z1.
    function footprint(p, z0, z1) {
      var n = polytope(p, z0, z1), box = [Infinity, Infinity, -Infinity, -Infinity];
      for (var i = 0; i < n; i++) {
        var x = corners[i * 3], y = corners[i * 3 + 1];
        if (x < box[0]) box[0] = x; if (x > box[2]) box[2] = x;
        if (y < box[1]) box[1] = y; if (y > box[3]) box[3] = y;
      }
      return n ? box : null;
    }

    // ---- pieces of one vertex buffer ----
    // A layer that keeps many buildings or models in one buffer lists each piece's vertex range and box (in the
    // layer's frame). ranges() answers which ranges to draw. The answer is worked out for a fence a little larger
    // than the screen and kept until the camera leaves it or the pieces change, so a follow drift costs one plane
    // test a frame. Pieces are grouped in square cells first: a cell wholly in or out settles all its pieces at once.
    var CELL_M = 160;          // cell side in metres
    // Every range is a draw for the driver (ANGLE on Direct3D 11 replays a multi-draw one range at a time), so ranges
    // are merged across their smallest gaps down to these many: a few hidden buildings cost less than more draws.
    var MAX_RANGES = 48;       // with WEBGL_multi_draw: one call
    var MAX_DRAWS = 24;        // without it: one drawArrays per range
    function pieces(grow) {
      var count = 0, first = new Int32Array(256), size = new Int32Array(256), boxes = new Float64Array(256 * 6);
      var shown = new Uint8Array(256), cells = new Map(), zLo = 0, zHi = 0, version = -1;
      var fence = null, view = new Float64Array(24), fenceBuf = new Float64Array(24), lp = new Float64Array(24);
      var lastOrigin = null, lastReach = [NaN, NaN], stale = true, merged = null, mergedFor = -1;
      var out = { n: 0, firsts: new Int32Array(64), counts: new Int32Array(64), drawn: 0, total: 0, pieces: 0, shown: 0, selections: 0 };

      function growTo(n) {
        if (n <= first.length) return;
        var cap = Math.max(n, first.length * 2);
        var f = new Int32Array(cap), s = new Int32Array(cap), b = new Float64Array(cap * 6);
        f.set(first); s.set(size); b.set(boxes);
        first = f; size = s; boxes = b; shown = new Uint8Array(cap);
      }
      function push(at, n) {
        if (out.n === out.firsts.length) {
          var f = new Int32Array(out.n * 2), c = new Int32Array(out.n * 2);
          f.set(out.firsts); c.set(out.counts); out.firsts = f; out.counts = c;
        }
        out.firsts[out.n] = at; out.counts[out.n] = n; out.n++;
      }
      // Recomputes `out` for the planes `p` (layer frame); `rx`, `ry` stretch each box along its shadow.
      function select(p, rx, ry) {
        var i, b, total = 0;
        shown.fill(0, 0, count);
        cells.forEach(function (cell) {
          var x0 = cell.box[0], y0 = cell.box[1], z0 = cell.box[2], x1 = cell.box[3], y1 = cell.box[4], z1 = cell.box[5];
          if (rx || ry) { var s = stretch(x0, y0, z0, x1, y1, z1, rx, ry); x0 = s[0]; y0 = s[1]; z0 = s[2]; x1 = s[3]; y1 = s[4]; z1 = s[5]; }
          var where = classify(p, x0, y0, z0, x1, y1, z1);
          if (!where) return;
          cell.items.forEach(function (k) {
            if (where === 2) { shown[k] = 1; return; }
            b = k * 6;
            var bx0 = boxes[b], by0 = boxes[b + 1], bz0 = boxes[b + 2], bx1 = boxes[b + 3], by1 = boxes[b + 4], bz1 = boxes[b + 5];
            if (rx || ry) { var t = stretch(bx0, by0, bz0, bx1, by1, bz1, rx, ry); bx0 = t[0]; by0 = t[1]; bz0 = t[2]; bx1 = t[3]; by1 = t[4]; bz1 = t[5]; }
            if (box(p, bx0, by0, bz0, bx1, by1, bz1)) shown[k] = 1;
          });
        });
        // Ranges in buffer order. Two shown pieces with nothing hidden between them share a range (a gap left by a
        // building that went away holds zero-area triangles only).
        out.n = 0; out.shown = 0;
        var start = -1, end = 0;
        for (i = 0; i < count; i++) {
          total += size[i];
          if (!shown[i]) { if (start >= 0) { push(start, end - start); start = -1; } continue; }
          out.shown++;
          if (start < 0) start = first[i];
          end = first[i] + size[i];
        }
        if (start >= 0) push(start, end - start);
        out.total = total; out.selections++;
        out.drawn = 0;
        for (i = 0; i < out.n; i++) out.drawn += out.counts[i];
      }
      // The ranges merged across their smallest gaps until `most` remain.
      function fewer(most) {
        if (out.n <= most) return out;
        var gaps = [];
        for (var i = 1; i < out.n; i++) gaps.push(out.firsts[i] - out.firsts[i - 1] - out.counts[i - 1]);
        var limit = gaps.slice().sort(function (a, b) { return a - b; })[out.n - most - 1];
        var f = new Int32Array(most), c = new Int32Array(most), n = 0, joins = 0, drawn = 0;
        f[0] = out.firsts[0]; c[0] = out.counts[0];
        for (var j = 1; j < out.n; j++) {
          if (gaps[j - 1] <= limit && joins < out.n - most) { c[n] = out.firsts[j] + out.counts[j] - f[n]; joins++; }
          else { n++; f[n] = out.firsts[j]; c[n] = out.counts[j]; }
        }
        for (j = 0; j <= n; j++) drawn += c[j];
        return { n: n + 1, firsts: f, counts: c, drawn: drawn };
      }

      return {
        stats: out,
        // Lists the pieces again when `v` (the layer's own version of its buffer) changed: fill(add) calls
        // add(first, count, x0, y0, z0, x1, y1, z1) for each piece, in vertices and the layer's frame.
        update: function (v, fill) {
          if (v === version) return;
          version = v; count = 0; cells.clear(); stale = true; zLo = Infinity; zHi = -Infinity;
          fill(function (at, n, x0, y0, z0, x1, y1, z1) {
            growTo(count + 1);
            var k = count++, b = k * 6;
            first[k] = at; size[k] = n;
            boxes[b] = x0; boxes[b + 1] = y0; boxes[b + 2] = z0; boxes[b + 3] = x1; boxes[b + 4] = y1; boxes[b + 5] = z1;
            if (z0 < zLo) zLo = z0; if (z1 > zHi) zHi = z1;
            var key = Math.floor((x0 + x1) / 2 / CELL_M) + ',' + Math.floor((y0 + y1) / 2 / CELL_M), cell = cells.get(key);
            if (!cell) cells.set(key, cell = { box: [x0, y0, z0, x1, y1, z1], items: [] });
            else {
              var c = cell.box;
              if (x0 < c[0]) c[0] = x0; if (y0 < c[1]) c[1] = y0; if (z0 < c[2]) c[2] = z0;
              if (x1 > c[3]) c[3] = x1; if (y1 > c[4]) c[4] = y1; if (z1 > c[5]) c[5] = z1;
            }
            cell.items.push(k);
          });
          // Ranges are built in buffer order.
          var order = [];
          for (var i = 0; i < count; i++) order.push(i);
          var sorted = true;
          for (i = 1; i < count && sorted; i++) if (first[i] < first[i - 1]) sorted = false;
          if (!sorted) {
            order.sort(function (a, b) { return first[a] - first[b]; });
            var f = first.slice(0, count), s = size.slice(0, count), bx = boxes.slice(0, count * 6), back = new Int32Array(count);
            order.forEach(function (from, to) {
              first[to] = f[from]; size[to] = s[from]; back[from] = to;
              for (var j = 0; j < 6; j++) boxes[to * 6 + j] = bx[from * 6 + j];
            });
            cells.forEach(function (cell) { cell.items = cell.items.map(function (k) { return back[k]; }); });
          }
          out.pieces = count;
        },
        // The ranges to draw this frame, or null to draw the whole buffer (culling off, no usable matrix).
        // `origin` is the layer's frame; `reach` the shadow offset per metre of height while shadows are cast, else null.
        ranges: function (matrix, origin, reach, multi) {
          if (!on || !origin) return null;
          if (!planes(matrix, 1, view)) return null;
          var rx = reach ? reach[0] : 0, ry = reach ? reach[1] : 0;
          if (!count) { out.n = 0; out.drawn = 0; return out; }
          var u = origin.unit, lo = Math.min(zLo, rx || ry ? 0 : zLo) * u, hi = zHi * u;
          if (stale || origin !== lastOrigin || Math.abs(rx - lastReach[0]) > 0.02 || Math.abs(ry - lastReach[1]) > 0.02 ||
              !covers(fence, view, lo, hi)) {
            fence = planes(matrix, grow, fenceBuf);
            if (!fence) return null;
            select(local(fence, origin, lp), rx, ry);
            mergedFor = -1;
            stale = false; lastOrigin = origin; lastReach[0] = rx; lastReach[1] = ry;
          }
          var most = multi ? MAX_RANGES : MAX_DRAWS;
          if (mergedFor !== most) { merged = fewer(most); mergedFor = most; out.merged = merged.n; out.mergedDrawn = merged.drawn || out.drawn; }
          return merged;
        },
        // Ranges with `holes` (a list of {first, count}, sorted) left out: the layer draws those itself.
        without: function (r, holes) {
          if (!holes.length) return r;
          var f = [], c = [];
          for (var i = 0; i < r.n; i++) {
            var at = r.firsts[i], end = at + r.counts[i];
            holes.forEach(function (h) {
              if (h.first + h.count <= at || h.first >= end) return;
              if (h.first > at) { f.push(at); c.push(h.first - at); }
              at = Math.max(at, h.first + h.count);
            });
            if (end > at) { f.push(at); c.push(end - at); }
          }
          return { n: f.length, firsts: Int32Array.from(f), counts: Int32Array.from(c) };
        }
      };
    }
    // A box (x0 … z1) together with its ground shadow: a point at height z falls (x − rx·z, y − ry·z, 0).
    var stretched = new Float64Array(6);
    function stretch(x0, y0, z0, x1, y1, z1, rx, ry) {
      var ax = -rx * z0, bx = -rx * z1, ay = -ry * z0, by = -ry * z1;
      stretched[0] = x0 + Math.min(0, ax, bx); stretched[3] = x1 + Math.max(0, ax, bx);
      stretched[1] = y0 + Math.min(0, ay, by); stretched[4] = y1 + Math.max(0, ay, by);
      stretched[2] = Math.min(z0, 0); stretched[5] = z1;
      return stretched;
    }
    // The bounds of a vertex array's positions (the first three floats of each `stride`): [x0, y0, z0, x1, y1, z1].
    function bounds(data, from, to, stride, outBox) {
      var b = outBox || [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (var i = from; i < to; i += stride) {
        var x = data[i], y = data[i + 1], z = data[i + 2];
        if (x < b[0]) b[0] = x; if (x > b[3]) b[3] = x;
        if (y < b[1]) b[1] = y; if (y > b[4]) b[4] = y;
        if (z < b[2]) b[2] = z; if (z > b[5]) b[5] = z;
      }
      return b;
    }

    // Draws ranges of TRIANGLES from the bound buffer: one call with WEBGL_multi_draw, else one per range.
    var multiDraw = new WeakMap();
    function multi(gl) {
      if (!multiDraw.has(gl)) {
        var ext = null;
        try { ext = gl.getExtension('WEBGL_multi_draw') || null; } catch (e) { ext = null; }
        multiDraw.set(gl, ext && typeof ext.multiDrawArraysWEBGL === 'function' ? ext : null);
      }
      return multiDraw.get(gl);
    }
    function draw(gl, r) {
      if (!r.n) return;
      var ext = multi(gl);
      if (ext && r.n > 1) ext.multiDrawArraysWEBGL(gl.TRIANGLES, r.firsts, 0, r.counts, 0, r.n);
      else for (var i = 0; i < r.n; i++) gl.drawArrays(gl.TRIANGLES, r.firsts[i], r.counts[i]);
    }

    return {
      planes: planes, local: local, classify: classify, box: box, sphere: sphere, covers: covers, footprint: footprint,
      polytope: polytope, stretch: stretch, bounds: bounds, pieces: pieces, multi: multi, draw: draw,
      enabled: function () { return on; },
      setEnabled: function (value) { on = !!value; }
    };
  })();
