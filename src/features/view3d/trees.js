  // Trees in the 3D view: every mapped tree and tree row, and parks and woods filled by tools/tree_data.py.
  // Eight species shapes are built here in metres for a tree one metre tall; each tree is one instance row
  // (position, height, turn and a seed) and every shape is drawn in one instanced call. Every tree in view
  // is considered: trees that are small on screen take a simpler shape, and when the view still holds more
  // than the budget the distant ones are thinned, so no part of a wood is left empty. Deciduous crowns
  // follow Sofia's season: fresh in spring, deep green in summer, yellow, orange and red in autumn, bare
  // branches in winter. The tile format is described in tools/tree_data.py and docs/3d-trees.md.
  var trees = (function () {
    var KINDS = ['broad', 'conifer', 'pine', 'poplar', 'thuja', 'birch', 'willow', 'small'];
    var EVERGREEN = { conifer: 1, pine: 1, thuja: 1 };
    var MIN_ZOOM = 15;   // MapLibre zoom (16 on the flat map)
    var ROW = 6;         // instance floats: x, y, z (metres from the origin), height, turn, seed
    var FAR_COST = 0.3;  // what a simple far tree costs against the budget (about 30 triangles to a full tree's 95)
    var NEAR_PX = 50;    // a 12 m tree drawn taller than this many pixels takes its full shape
    // Frustum culling: the rows hold the trees inside a fence 20 % wider than the screen (frustum.js) and are built
    // again once the screen leaves it. A tree's box reaches 0.7 of its height to each side and 1.1 of it up (the widest
    // crowns, the tallest seed); cells test against the tallest tree, or the whole height of the hills with terrain.
    var FENCE = 1.2, CROWN = 0.7, TOP = 1.1, TALLEST_M = 3 + 1.6 * 15, TERRAIN_TOP_M = 3000;
    var table = typeof sofiaTreeTiles === 'object' && sofiaTreeTiles ? sofiaTreeTiles : {};
    var shown = true, seasonOverride = null;
    var param = typeof location === 'object' && /[?&]season=(spring|summer|late|autumn|winter)/.exec(location.search || '');
    if (param) seasonOverride = param[1];

    // ---- the tile store ----
    // Decoded tiles, at most TILE_LIMIT: past it the tiles unused for longest are dropped (a pan back decodes again).
    var tiles = new Map(), loading = 0, changed = null, failures = 0, lastView = null, TILE_LIMIT = 48, useStamp = 0;
    function fetchTile(packed) { return fetchPreparedTile(packed, 'Tree tile'); }   // prepared-tiles.js
    function seed(x, y) { var h = Math.sin(x * 9.1e7 + y * 3.3e7) * 43758.5453; return h - Math.floor(h); }
    // A tile's 16 cells, each with its trees as Mercator x and y, kind, height and a seed in [0, 1) from the position.
    function decode(buffer, tx, ty) {
      var head = new Uint32Array(buffer.slice(0, 64)), n = 0, k;
      for (k = 0; k < 16; k++) n += head[k];
      if (buffer.byteLength !== 64 + n * 5) throw new Error('Bad tree tile');
      var xs = new Uint16Array(buffer.slice(64, 64 + 2 * n)), ys = new Uint16Array(buffer.slice(64 + 2 * n, 64 + 4 * n));
      var bytes = new Uint8Array(buffer, 64 + 4 * n, n), scale = 1 / 16384, cells = [], at = 0;
      for (k = 0; k < 16; k++) {
        var count = head[k], cell = { x: new Float64Array(count), y: new Float64Array(count), kind: new Uint8Array(count), height: new Float32Array(count), seed: new Float32Array(count),
          x0: (tx + (k % 4) / 4) * scale, y0: (ty + Math.floor(k / 4) / 4) * scale, size: scale / 4 };
        for (var i = 0; i < count; i++, at++) {
          cell.x[i] = (tx + xs[at] / 65536) * scale; cell.y[i] = (ty + ys[at] / 65536) * scale;
          cell.kind[i] = bytes[at] >> 4; cell.height[i] = 3 + 1.6 * (bytes[at] & 15);
          cell.seed[i] = seed(cell.x[i], cell.y[i]);
        }
        cells.push(cell);
      }
      return cells;
    }
    function evictTiles() {
      while (tiles.size > TILE_LIMIT) {
        var oldest = null, oldestUse = Infinity;
        tiles.forEach(function (entry, k) { if (entry.cells && entry.used < oldestUse && entry.used < useStamp) { oldestUse = entry.used; oldest = k; } });
        if (oldest === null) return;   // everything left is loading or in this frame's view
        tiles.delete(oldest);
      }
    }
    function tile(key) {
      var entry = tiles.get(key);
      if (entry) { entry.used = useStamp; return entry; }
      entry = { cells: null, failed: false, used: useStamp };
      tiles.set(key, entry);
      evictTiles();
      var packed = table[key];
      if (!packed || typeof DecompressionStream !== 'function') { entry.cells = []; return entry; }
      loading++;
      var p = key.split('/');
      fetchTile(packed).then(function (buffer) { entry.cells = decode(buffer, +p[0], +p[1]); })
        .catch(function (e) { entry.failed = true; failures++; console.warn('Tree tile failed:', key, e); setTimeout(function () { tiles.delete(key); }, 30000); })
        .finally(function () { loading--; if (changed) changed(); });
      return entry;
    }

    // Every loaded cell with trees inside the Mercator bounds, as { key, cell } (tests and tools).
    function pick(west, north, east, south) {
      var found = [], n = pickInto(found, west, north, east, south);
      return found.slice(0, n).map(function (cell) { return { key: cell.key, cell: cell }; });
    }
    // The same cells written into `out` (kept by the layer, so a frame allocates nothing); returns their count and
    // leaves a 32-bit signature of the set in pickSignature. Tile keys are built once per tile and kept in tileKeys.
    var pickSignature = 0, tileKeys = new Map();
    function tileKey(tx, ty) {
      var row = tileKeys.get(tx);
      if (!row) { row = new Map(); tileKeys.set(tx, row); }
      var key = row.get(ty);
      if (key === undefined) { key = tx + '/' + ty; row.set(ty, key); }
      return key;
    }
    function pickInto(out, west, north, east, south) {
      var n = 16384, count = 0, sig = 0x811c9dc5;
      useStamp++;
      for (var tx = Math.floor(west * n); tx <= Math.floor(east * n); tx++) for (var ty = Math.floor(north * n); ty <= Math.floor(south * n); ty++) {
        var key = tileKey(tx, ty);
        if (!(key in table)) continue;
        var t = tile(key);
        if (!t.cells) continue;
        for (var i = 0; i < t.cells.length; i++) {
          var cell = t.cells[i];
          if (!cell.x.length || cell.x0 > east || cell.x0 + cell.size < west || cell.y0 > south || cell.y0 + cell.size < north) continue;
          if (!cell.key) cell.key = key + '#' + i;
          out[count++] = cell;
          sig = Math.imul(sig ^ tx, 16777619); sig = Math.imul(sig ^ (ty * 16 + i), 16777619);
        }
      }
      for (var k = count; k < out.length && out[k]; k++) out[k] = null;   // hold no dropped tile
      pickSignature = sig ^ count;
      return count;
    }

    // ---- the season ----
    // Sofia's day of the year picks the crown colours; deciduous kinds lose their leaves from December to March.
    // A frame asks some 40 times (the cache key, then each group's mesh and colours), so the formatter is made once
    // and the answer is kept for the minute it was worked out for: Sofia's date cannot change within a minute.
    var sofiaMonthDay = null, seasonMinute = NaN, seasonOfMinute = '';
    function season(now) {
      if (seasonOverride) return seasonOverride;
      var at = now || new Date(), minute = Math.floor(+at / 60000);
      if (minute === seasonMinute) return seasonOfMinute;
      var parts = {};
      try {
        sofiaMonthDay = sofiaMonthDay || new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Sofia', month: 'numeric', day: 'numeric' });
        sofiaMonthDay.formatToParts(at).forEach(function (p) { parts[p.type] = +p.value; });
      } catch (e) { parts = { month: at.getMonth() + 1, day: at.getDate() }; }
      var md = parts.month * 100 + parts.day;
      seasonMinute = minute;
      seasonOfMinute = md >= 1201 || md < 321 ? 'winter' : md < 501 ? 'spring' : md < 901 ? 'summer' : md < 1001 ? 'late' : 'autumn';
      return seasonOfMinute;
    }
    // Three crown colours a kind mixes by seed, per season. Evergreens keep theirs all year.
    var LEAVES = {
      spring: [[0.42, 0.62, 0.24], [0.52, 0.70, 0.30], [0.36, 0.56, 0.20]],
      summer: [[0.22, 0.40, 0.15], [0.30, 0.49, 0.19], [0.19, 0.34, 0.14]],
      late: [[0.28, 0.44, 0.16], [0.44, 0.50, 0.19], [0.24, 0.39, 0.15]],
      autumn: [[0.78, 0.62, 0.19], [0.74, 0.42, 0.14], [0.40, 0.45, 0.18]],
      winter: [[0.36, 0.30, 0.24], [0.36, 0.30, 0.24], [0.36, 0.30, 0.24]]
    };
    var FIXED = { conifer: [[0.12, 0.27, 0.17], [0.14, 0.30, 0.19], [0.10, 0.24, 0.15]],
      pine: [[0.17, 0.31, 0.16], [0.20, 0.34, 0.18], [0.15, 0.28, 0.15]],
      thuja: [[0.19, 0.35, 0.17], [0.23, 0.40, 0.19], [0.17, 0.31, 0.15]] };
    function palette(kind, now) {
      if (FIXED[kind]) return FIXED[kind];
      var s = season(now);
      if (kind === 'small' && s === 'spring') return [[0.96, 0.82, 0.88], [0.97, 0.94, 0.92], [0.52, 0.70, 0.30]];   // blossom
      if (kind === 'small' && s === 'autumn') return [[0.66, 0.19, 0.12], [0.84, 0.48, 0.13], [0.75, 0.30, 0.12]];
      if (kind === 'birch' && s === 'autumn') return [[0.88, 0.72, 0.20], [0.84, 0.64, 0.17], [0.60, 0.56, 0.18]];
      if (kind === 'poplar' && s === 'autumn') return [[0.84, 0.70, 0.20], [0.70, 0.62, 0.18], [0.46, 0.48, 0.17]];
      return LEAVES[s];
    }
    function bare(kind, now) { return !EVERGREEN[kind] && season(now) === 'winter'; }

    // ---- the shapes ----
    // A vertex is position, normal and part: 0 bark, 1 foliage, 2 white bark (birch).
    function shapes() {
      function builder() {
        var v = [];
        function vert(p, n, part) { v.push(p[0], p[1], p[2], n[0], n[1], n[2], part); }
        var b = {
          // A tapering shaft from z0 to z1 with `sides` faces, leaning toward (lx, ly) at the top.
          trunk: function (r0, r1, z0, z1, sides, part, lx, ly) {
            lx = lx || 0; ly = ly || 0;
            for (var i = 0; i < sides; i++) {
              var a0 = 2 * Math.PI * i / sides, a1 = 2 * Math.PI * (i + 1) / sides;
              var n0 = [Math.cos(a0), Math.sin(a0), 0.15], n1 = [Math.cos(a1), Math.sin(a1), 0.15];
              var p00 = [r0 * n0[0], r0 * n0[1], z0], p10 = [r0 * n1[0], r0 * n1[1], z0];
              var p01 = [lx + r1 * n0[0], ly + r1 * n0[1], z1], p11 = [lx + r1 * n1[0], ly + r1 * n1[1], z1];
              vert(p00, n0, part); vert(p10, n1, part); vert(p11, n1, part);
              vert(p00, n0, part); vert(p11, n1, part); vert(p01, n0, part);
            }
          },
          // A branch from a to c as a thin four-sided shaft.
          branch: function (a, c, r0, r1) {
            var d = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]);
            d = d.map(function (x) { return x / l; });
            var e = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
            var s = [d[1] * e[2] - d[2] * e[1], d[2] * e[0] - d[0] * e[2], d[0] * e[1] - d[1] * e[0]], sl = Math.hypot(s[0], s[1], s[2]);
            s = s.map(function (x) { return x / sl; });
            var t = [d[1] * s[2] - d[2] * s[1], d[2] * s[0] - d[0] * s[2], d[0] * s[1] - d[1] * s[0]];
            for (var i = 0; i < 4; i++) {
              var a0 = Math.PI / 2 * i, a1 = Math.PI / 2 * (i + 1);
              var n0 = [0, 1, 2].map(function (k) { return Math.cos(a0) * s[k] + Math.sin(a0) * t[k]; });
              var n1 = [0, 1, 2].map(function (k) { return Math.cos(a1) * s[k] + Math.sin(a1) * t[k]; });
              var p = function (o, n, r) { return [o[0] + n[0] * r, o[1] + n[1] * r, o[2] + n[2] * r]; };
              vert(p(a, n0, r0), n0, 0); vert(p(a, n1, r0), n1, 0); vert(p(c, n1, r1), n1, 0);
              vert(p(a, n0, r0), n0, 0); vert(p(c, n1, r1), n1, 0); vert(p(c, n0, r1), n0, 0);
            }
          },
          // An ellipsoid of foliage with smooth normals; `droop` pulls the lower half wider.
          blob: function (cx, cy, cz, rx, ry, rz, sides, rings, droop) {
            droop = droop || 0;
            function at(i, j) {
              var a = 2 * Math.PI * i / sides + (j % 2) * Math.PI / sides, t = Math.PI * j / rings;
              var w = Math.sin(t) * (1 + droop * Math.max(0, Math.cos(t + 0.0) * -1)), z = Math.cos(t);
              var p = [cx + rx * w * Math.cos(a), cy + ry * w * Math.sin(a), cz + rz * z];
              var n = [w * Math.cos(a) / rx, w * Math.sin(a) / ry, z / rz], l = Math.hypot(n[0], n[1], n[2]) || 1;
              return { p: p, n: [n[0] / l, n[1] / l, n[2] / l] };
            }
            for (var j = 0; j < rings; j++) for (var i = 0; i < sides; i++) {
              var a = at(i, j), b2 = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
              if (j > 0 && j < rings - 1) { vert(a.p, a.n, 1); vert(b2.p, b2.n, 1); vert(c.p, c.n, 1); }
              if (j < rings - 1) { vert(a.p, a.n, 1); vert(c.p, c.n, 1); vert(d.p, d.n, 1); }
              else { vert(a.p, a.n, 1); vert(b2.p, b2.n, 1); vert(d.p, d.n, 1); }
            }
          },
          // A cone of foliage (a spruce tier): its side and its underside.
          cone: function (r, z0, z1, sides) {
            for (var i = 0; i < sides; i++) {
              var a0 = 2 * Math.PI * i / sides, a1 = 2 * Math.PI * (i + 1) / sides, slope = r / (z1 - z0);
              var n0 = [Math.cos(a0), Math.sin(a0), slope], n1 = [Math.cos(a1), Math.sin(a1), slope];
              var l = Math.hypot(1, slope); n0 = n0.map(function (x) { return x / l; }); n1 = n1.map(function (x) { return x / l; });
              var am = (a0 + a1) / 2, nm = [Math.cos(am) / l, Math.sin(am) / l, slope / l];
              vert([r * Math.cos(a0), r * Math.sin(a0), z0], n0, 1); vert([r * Math.cos(a1), r * Math.sin(a1), z0], n1, 1); vert([0, 0, z1], nm, 1);
              vert([r * Math.cos(a1), r * Math.sin(a1), z0], [0, 0, -1], 1); vert([r * Math.cos(a0), r * Math.sin(a0), z0], [0, 0, -1], 1); vert([0, 0, z0 + 0.02], [0, 0, -1], 1);
            }
          },
          // An open hanging curtain (a willow's drooping shoots) from radius r0 at z0 to r1 at z1.
          curtain: function (r0, r1, z0, z1, sides) {
            for (var i = 0; i < sides; i++) {
              var a0 = 2 * Math.PI * i / sides, a1 = 2 * Math.PI * (i + 1) / sides;
              var n0 = [Math.cos(a0), Math.sin(a0), 0.2], n1 = [Math.cos(a1), Math.sin(a1), 0.2];
              var p = function (a, r, z) { return [r * Math.cos(a), r * Math.sin(a), z]; };
              vert(p(a0, r0, z0), n0, 1); vert(p(a1, r0, z0), n1, 1); vert(p(a1, r1, z1), n1, 1);
              vert(p(a0, r0, z0), n0, 1); vert(p(a1, r1, z1), n1, 1); vert(p(a0, r1, z1), n0, 1);
            }
          },
          done: function () { return new Float32Array(v); }
        };
        return b;
      }
      function make(fn) { var b = builder(); fn(b); return b.done(); }
      // Bare winter branches: a trunk and two tiers of limbs out to the crown's width (`simple`: no twigs).
      function branches(b, z0, z1, width, limbs, part, simple) {
        b.trunk(0.03, 0.012, 0, z1 * 0.92, simple ? 3 : 5, part || 0);
        for (var i = 0; i < limbs; i++) {
          var a = 2 * Math.PI * (i + 0.37 * (i % 2)) / limbs, z = z0 + (z1 - z0) * (0.1 + 0.35 * (i % 3) / 2);
          var tip = [Math.cos(a) * width, Math.sin(a) * width, Math.min(z1, z + (z1 - z0) * 0.55)];
          b.branch([0, 0, z], tip, 0.014, 0.004);
          if (!simple) b.branch([tip[0] * 0.55, tip[1] * 0.55, z + (tip[2] - z) * 0.55], [tip[0] * 0.75 + Math.cos(a + 0.9) * width * 0.3, tip[1] * 0.75 + Math.sin(a + 0.9) * width * 0.3, z1 * 0.97], 0.007, 0.003);
        }
      }
      var leafy = {
        broad: make(function (b) { b.trunk(0.035, 0.022, 0, 0.5, 6, 0); b.blob(0, 0, 0.64, 0.34, 0.33, 0.3, 7, 4); b.blob(0.13, 0.09, 0.78, 0.2, 0.2, 0.18, 5, 3); b.blob(-0.15, -0.07, 0.56, 0.22, 0.22, 0.18, 5, 3); }),
        conifer: make(function (b) { b.trunk(0.03, 0.018, 0, 0.25, 5, 0); b.cone(0.29, 0.1, 0.55, 8); b.cone(0.22, 0.36, 0.8, 8); b.cone(0.14, 0.62, 1.0, 7); }),
        pine: make(function (b) { b.trunk(0.032, 0.02, 0, 0.78, 6, 0, 0.05, 0.02); b.blob(0.04, 0.02, 0.8, 0.3, 0.27, 0.13, 7, 3); b.blob(0.15, 0.08, 0.9, 0.17, 0.16, 0.09, 5, 3); b.blob(-0.12, -0.05, 0.74, 0.16, 0.15, 0.08, 5, 3); }),
        poplar: make(function (b) { b.trunk(0.03, 0.02, 0, 0.25, 5, 0); b.blob(0, 0, 0.58, 0.13, 0.13, 0.42, 7, 5); }),
        thuja: make(function (b) { b.blob(0, 0, 0.42, 0.19, 0.19, 0.42, 7, 4); b.cone(0.13, 0.7, 1.0, 7); }),
        birch: make(function (b) { b.trunk(0.025, 0.012, 0, 0.62, 5, 2); b.blob(0, 0, 0.66, 0.22, 0.21, 0.32, 7, 4); b.blob(0.09, -0.05, 0.84, 0.13, 0.13, 0.15, 5, 3); }),
        willow: make(function (b) { b.trunk(0.045, 0.03, 0, 0.42, 6, 0); b.blob(0, 0, 0.66, 0.42, 0.4, 0.28, 8, 4); b.curtain(0.42, 0.46, 0.66, 0.14, 10); }),
        small: make(function (b) { b.trunk(0.04, 0.025, 0, 0.42, 5, 0); b.blob(0, 0, 0.68, 0.36, 0.35, 0.3, 7, 4); b.blob(0.12, 0.1, 0.82, 0.18, 0.18, 0.14, 5, 3); })
      };
      var winter = {
        broad: make(function (b) { branches(b, 0.45, 0.95, 0.33, 6); }),
        poplar: make(function (b) { branches(b, 0.2, 1.0, 0.11, 5); }),
        birch: make(function (b) { branches(b, 0.4, 0.97, 0.2, 5, 2); }),
        willow: make(function (b) { branches(b, 0.4, 0.9, 0.4, 6); }),
        small: make(function (b) { branches(b, 0.4, 0.95, 0.34, 5); })
      };
      // The same trees for the distance: a three-sided trunk and one lump of crown, about 30 triangles.
      var far = {
        broad: make(function (b) { b.trunk(0.035, 0.022, 0, 0.5, 3, 0); b.blob(0, 0, 0.66, 0.36, 0.35, 0.33, 6, 3); }),
        conifer: make(function (b) { b.trunk(0.03, 0.018, 0, 0.25, 3, 0); b.cone(0.29, 0.1, 0.6, 5); b.cone(0.19, 0.45, 1.0, 5); }),
        pine: make(function (b) { b.trunk(0.032, 0.02, 0, 0.78, 3, 0, 0.05, 0.02); b.blob(0.04, 0.02, 0.82, 0.3, 0.27, 0.14, 6, 3); }),
        poplar: make(function (b) { b.trunk(0.03, 0.02, 0, 0.25, 3, 0); b.blob(0, 0, 0.58, 0.13, 0.13, 0.42, 5, 3); }),
        thuja: make(function (b) { b.blob(0, 0, 0.5, 0.19, 0.19, 0.5, 5, 3); }),
        birch: make(function (b) { b.trunk(0.025, 0.012, 0, 0.62, 3, 2); b.blob(0, 0, 0.7, 0.22, 0.21, 0.3, 5, 3); }),
        willow: make(function (b) { b.trunk(0.045, 0.03, 0, 0.42, 3, 0); b.blob(0, 0, 0.58, 0.42, 0.4, 0.36, 6, 3, 0.3); }),
        small: make(function (b) { b.trunk(0.04, 0.025, 0, 0.42, 3, 0); b.blob(0, 0, 0.7, 0.36, 0.35, 0.3, 6, 3); })
      };
      var farWinter = {
        broad: make(function (b) { branches(b, 0.45, 0.95, 0.33, 3, 0, true); }),
        poplar: make(function (b) { branches(b, 0.2, 1.0, 0.11, 3, 0, true); }),
        birch: make(function (b) { branches(b, 0.4, 0.97, 0.2, 3, 2, true); }),
        willow: make(function (b) { branches(b, 0.4, 0.9, 0.4, 3, 0, true); }),
        small: make(function (b) { branches(b, 0.4, 0.95, 0.34, 3, 0, true); })
      };
      return { leafy: leafy, winter: winter, far: far, farWinter: farWinter };
    }
    var meshes = null;
    function mesh(kind, now, far) {
      meshes = meshes || shapes();
      return bare(kind, now) ? (far ? meshes.farWinter : meshes.winter)[kind] : (far ? meshes.far : meshes.leafy)[kind];
    }

    // ---- instance rows ----
    // Where the camera is: the Mercator point under it, its height in metres, one metre in Mercator units and
    // `near`, the distance within which a tree is large enough on screen for its full shape. The position is
    // rounded so a slow drift does not ask for new rows every frame.
    function eye(map, center) { return eyeAt(map, center.x, center.y, center.meterInMercatorCoordinateUnits(), {}); }
    function eyeAt(map, cx, cy, unit, out) {
      var t = map.transform, h = map.getCanvas().clientHeight || 600;
      var focal = h / 2 / Math.tan((t && t.fov || 36.87) * Math.PI / 360), world = 512 * Math.pow(2, map.getZoom());
      var pitch = map.getPitch() * Math.PI / 180, bearing = map.getBearing() * Math.PI / 180, under = focal * Math.sin(pitch);
      var near = 12 * focal / NEAR_PX, step = near / 8 * unit;
      var height = focal * Math.cos(pitch) / world / unit;
      out.x = Math.round((cx - under * Math.sin(bearing) / world) / step) * step; out.y = Math.round((cy + under * Math.cos(bearing) / world) / step) * step;
      out.height = Math.pow(1.06, Math.round(Math.log(Math.max(1, height)) / Math.log(1.06))); out.unit = unit; out.near = near;
      return out;
    }
    // The rows for the cells in view, grouped by kind and detail, in metres from `origin` (a MercatorCoordinate
    // with .unit). With an eye (see above) and a budget, trees beyond eye.near take the simple shape, and when
    // the view costs more than the budget a tree at distance d stays with a chance of range / d, where `range`
    // is the distance that spends the budget exactly: the foreground stays whole and the distance thins evenly.
    // With a `fence` ({ planes, reach } from the layer: the planes in Mercator units, the shadow offset per metre of
    // height or null) the trees wholly outside it are left out first, so the budget goes to trees that can be seen.
    var distances = new Float32Array(0), slots = new Uint8Array(0), lifts = new Float32Array(0), CULLED = 254;
    function rows(cells, origin, lift, eye, budget, fence) {
      if (cells.length && !cells[0].cell) cells = cells.map(function (cell) { return { key: cell.key, cell: cell }; });   // bare cells from pickInto
      var K = KINDS.length, total = 0, at = 0, range = Infinity, culled = 0;
      cells.forEach(function (c) { total += c.cell.kind.length; });
      if (distances.length < total) { distances = new Float32Array(total + 4096); slots = new Uint8Array(total + 4096); lifts = new Float32Array(total + 4096); }
      lifts.fill(NaN, 0, total);
      slots.fill(0, 0, total);
      if (fence) {
        var u = origin.unit, pl = fence.planes, rx = fence.reach ? fence.reach[0] : 0, ry = fence.reach ? fence.reach[1] : 0;
        var cellTop = (lift ? TERRAIN_TOP_M : TALLEST_M * TOP) * u, pad = TALLEST_M * CROWN * u;
        var inFence = function (x0, y0, z0, x1, y1, z1) {
          if (rx || ry) { var b = frustum.stretch(x0, y0, z0, x1, y1, z1, rx, ry); return frustum.classify(pl, b[0], b[1], b[2], b[3], b[4], b[5]); }
          return frustum.classify(pl, x0, y0, z0, x1, y1, z1);
        };
        cells.forEach(function (c) {
          var cell = c.cell, n = cell.kind.length;
          var where = inFence(cell.x0 - pad, cell.y0 - pad, 0, cell.x0 + cell.size + pad, cell.y0 + cell.size + pad, cellTop);
          for (var i = 0; i < n; i++, at++) {
            if (where === 2) continue;
            if (where === 1) {
              var h = cell.height[i], r = CROWN * h * u, z = lift ? (lifts[at] = lift(cell.x[i], cell.y[i])) : 0;
              if (inFence(cell.x[i] - r, cell.y[i] - r, z * u, cell.x[i] + r, cell.y[i] + r, (z + TOP * h) * u)) continue;
            }
            slots[at] = CULLED; culled++;
          }
        });
        at = 0;
      }
      if (eye) {
        // Cost and cost over distance in bins of the logarithm of distance, from which any range is priced.
        var BINS = 96, whole = new Float64Array(BINS), thinned = new Float64Array(BINS), all = 0;
        var ex = eye.x, ey = eye.y, perMetre = 1 / eye.unit, up = Math.max(1, eye.height * eye.height), near = eye.near;
        cells.forEach(function (c) {
          var cell = c.cell;
          for (var i = 0; i < cell.kind.length; i++, at++) {
            if (slots[at] === CULLED) continue;
            var dx = (cell.x[i] - ex) * perMetre, dy = (cell.y[i] - ey) * perMetre, d = Math.sqrt(dx * dx + dy * dy + up);   // Math.hypot is many times slower
            var cost = d < near ? 1 : FAR_COST, bin = Math.log2(d) * 6 | 0;
            if (bin >= BINS) bin = BINS - 1;
            distances[at] = d; whole[bin] += cost; thinned[bin] += cost / d; all += cost;
          }
        });
        if (all > budget) {
          var lo = 0, hi = 65536;
          for (var step = 0; step < 24; step++) {
            var mid = (lo + hi) / 2, spent = 0;
            for (var bin = 0; bin < BINS; bin++) spent += Math.min(whole[bin], mid * thinned[bin]);
            if (spent > budget) hi = mid; else lo = mid;
          }
          range = lo;
        }
      }
      var counts = new Array(K * 2).fill(0), covered = 0, full = 0, open = 0;
      at = 0;
      cells.forEach(function (c) {
        var cell = c.cell, kept = 0, seen = 0;
        for (var i = 0; i < cell.kind.length; i++, at++) {
          if (slots[at] === CULLED) { slots[at] = 255; continue; }
          seen++;
          var slot = cell.kind[i];
          if (eye) {
            var d = distances[at], chance = cell.seed[i] * 57.31;
            if (d > range && (chance - Math.floor(chance)) * d > range) { slots[at] = 255; continue; }
            if (d >= eye.near) slot += K; else full++;
          }
          slots[at] = slot; counts[slot]++; kept++;
        }
        if (seen) open++;
        if (kept) covered++;
      });
      var offsets = [], drawn = 0;
      counts.forEach(function (n, k) { offsets[k] = drawn; drawn += n; });
      var data = new Float32Array(drawn * ROW), fill = offsets.slice();
      at = 0;
      cells.forEach(function (c) {
        var cell = c.cell;
        for (var i = 0; i < cell.kind.length; i++, at++) {
          if (slots[at] === 255) continue;
          var o = fill[slots[at]]++ * ROW, s = cell.seed[i];
          data[o] = (cell.x[i] - origin.x) / origin.unit; data[o + 1] = (cell.y[i] - origin.y) / origin.unit;
          data[o + 2] = lift ? (lifts[at] === lifts[at] ? lifts[at] : lift(cell.x[i], cell.y[i])) : 0;   // NaN: not measured yet
          data[o + 3] = cell.height[i] * (0.92 + 0.16 * s); data[o + 4] = s * 2 * Math.PI; data[o + 5] = s;
        }
      });
      return { data: data, groups: counts.map(function (n, k) { return { kind: KINDS[k % K], far: k >= K, first: offsets[k], count: n }; }),
        view: { cells: open, covered: covered, trees: total, culled: culled, drawn: drawn, full: full, range: range === Infinity ? null : Math.round(range) } };
    }

    // ---- the layer ----
    function layer(options) {
      var map, program, meshBuffers = {}, rowBuffer, loc = {}, instanced, origin = null, groups = [], lastBuild = 0, dirty = true, attribs = [];
      // Kept between frames: the picked cells, the eye, the clock, and what the current rows were built for.
      var picked = [], eyeNow = {}, date = new Date(), dateAt = 0;
      var builtSig = NaN, builtCount = -1, builtEye = { x: NaN, y: NaN, height: NaN, near: NaN }, builtSeason = '', builtTerrain = false, builtCulling = false, builtReachX = 0, builtReachY = 0;
      var screen = new Float64Array(24), fence = new Float64Array(24), builtFence = null;   // frustum planes (frustum.js)
      var anchorBuf = new Float32Array(4), offsetsBuf = new Float32Array(16), windBuf = new Float32Array(3);   // this frame's camera & wind
      var budget = (options && options.budget) || 12000;   // in full trees; a far tree costs FAR_COST of one
      function poke() { dirty = true; if (map) map.triggerRepaint(); }
      return {
        id: (options && options.id) || 'v3-trees', type: 'custom', renderingMode: '3d',
        onAdd: function (owner, gl) {
          map = owner; changed = poke;
          instanced = glInstancing(gl);
          program = glProgram(gl, [
            'attribute vec3 pos, nrm; attribute float part; attribute vec4 place; attribute vec2 turnSeed;',
            'uniform vec4 anchor; uniform mat4 offsets; uniform vec3 sunDir, sunColor, ambient, leafA, leafB, leafC; uniform float shadow; uniform vec2 reach;',
            'uniform vec4 uWeather; uniform vec3 uWind;',
            'varying vec3 tint; varying vec2 vState;',
            'void main(){',
            '  float s = turnSeed.y, c = cos(turnSeed.x), n = sin(turnSeed.x), wide = 0.86 + 0.28 * fract(s * 7.13);',
            '  vec3 p = vec3(pos.xy * wide, pos.z) * place.w;',
            '  vec3 world = vec3(place.x + p.x * c - p.y * n, place.y + p.x * n + p.y * c, place.z + p.z);',
            '  float swayTip = smoothstep(0.25, 1.0, pos.z);',
            '  float gust = uWind.z > 0.0 ? 0.65 + 0.35 * sin(uWind.z + s * 6.2832) : 1.0;',
            '  world.xy += uWind.xy * (swayTip * gust);',
            '  float onGround = shadow; if (shadow > 0.5) { world.xy -= reach * (world.z - place.z); world.z = place.z; }',
            '  gl_Position = anchor + offsets * vec4(world, 0.0);',
            '  vec3 facing = vec3(nrm.x * c - nrm.y * n, nrm.x * n + nrm.y * c, nrm.z);',
            '  float pick = fract(s * 3.71), d = dot(facing, sunDir), wrap = uWeather.x;',
            '  vec3 leaf = pick < 0.45 ? leafA : pick < 0.8 ? leafB : leafC;',
            '  vec3 bark = part > 1.5 ? vec3(0.86, 0.85, 0.80) : vec3(0.32, 0.25, 0.19);',
            '  float foliage = step(0.5, part) * step(part, 1.5);',
            // Foliage wraps the light round the crown and darkens toward its underside; bark widens under cloud cover.
            '  float lightAmount = foliage > 0.5 ? clamp(d * (0.55 - 0.15 * wrap) + (0.45 + 0.15 * wrap), 0.0, 1.0) : max((d + wrap) / (1.0 + wrap), 0.0);',
            '  float inner = foliage > 0.5 ? 0.72 + 0.36 * clamp(nrm.z * 0.5 + 0.5, 0.0, 1.0) : 1.0;',
            '  vec3 baseCol = mix(bark, leaf * (0.92 + 0.16 * fract(s * 13.7)), foliage);',
            '  if (uWeather.w > 0.001) {',
            '    float crownUp = smoothstep(0.25, 0.85, facing.z) * mix(0.42, 1.0, foliage);',
            '    baseCol = mix(baseCol, vec3(0.92, 0.95, 1.0), clamp(uWeather.w * crownUp * (0.7 + 0.3 * fract(s * 19.3)), 0.0, 0.88));',
            '  }',
            '  vState = vec2(onGround, clamp(1.0 - exp(-max(gl_Position.w, 0.0) * uWeather.y), 0.0, 0.82));',
            '  tint = baseCol * (ambient + sunColor * lightAmount) * inner; }'
          ].join('\n'), 'precision mediump float; uniform float strength; uniform vec3 uFogColor; varying vec3 tint; varying vec2 vState; void main(){ gl_FragColor = vState.x > 0.5 ? vec4(0.0, 0.0, 0.0, strength) : vec4(mix(tint, uFogColor, vState.y), 1.0); }');
          ['anchor', 'offsets', 'sunDir', 'sunColor', 'ambient', 'leafA', 'leafB', 'leafC', 'shadow', 'reach', 'strength', 'uFogColor', 'uWeather', 'uWind'].forEach(function (k) { loc[k] = gl.getUniformLocation(program, k); });
          ['pos', 'nrm', 'part', 'place', 'turnSeed'].forEach(function (k) { loc[k] = gl.getAttribLocation(program, k); });
          attribs = [loc.pos, loc.nrm, loc.part, loc.place, loc.turnSeed];
          rowBuffer = gl.createBuffer();
          map.on('terrain', poke);
        },
        render: function (gl, matrix) {
          if (!shown || map.getZoom() < MIN_ZOOM) return;
          // The camera's centre in Mercator units, worked out here; a MercatorCoordinate only for a new origin.
          var center = map.transform && map.transform.center || map.getCenter(), lat = center.lat, now = performance.now();
          var cx = (180 + center.lng) / 360, cy = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
          if (!origin || Math.hypot(cx - origin.x, cy - origin.y) > 0.0004) {   // trees move their origin sooner than buildings
            origin = new maplibregl.MercatorCoordinate(cx, cy, 0); origin.unit = origin.meterInMercatorCoordinateUnits(); dirty = true; builtSig = NaN;
          }
          var terrain = map.getTerrain(), cast = shadows.strength(map), reach = cast ? shadows.reach() : null, count;
          // With culling the trees come from the cells under a fence a little wider than the screen, widened by the
          // largest crown and, while shadows are cast, by the longest shadow toward the sun.
          var culling = frustum.enabled() && !!frustum.planes(matrix, 1, screen) && !!frustum.planes(matrix, FENCE, fence);
          var top = (terrain ? TERRAIN_TOP_M : TALLEST_M * TOP) * origin.unit;
          var area = culling ? frustum.footprint(fence, 0, top) : null;
          if (area) {
            var crown = TALLEST_M * CROWN * origin.unit, tall = TALLEST_M * TOP * origin.unit;
            var sx = reach ? reach[0] * tall : 0, sy = reach ? reach[1] * tall : 0;
            count = pickInto(picked, area[0] - crown + Math.min(0, sx), area[1] - crown + Math.min(0, sy), area[2] + crown + Math.max(0, sx), area[3] + crown + Math.max(0, sy));
          } else {
            culling = false;
            var b = map.getBounds(), nw = maplibregl.MercatorCoordinate.fromLngLat(b.getNorthWest()), se = maplibregl.MercatorCoordinate.fromLngLat(b.getSouthEast());
            count = pickInto(picked, nw.x, nw.y, se.x, se.y);
          }
          var from = eyeAt(map, cx, cy, 1 / (2 * Math.PI * MERCATOR_EARTH_RADIUS_M * Math.cos(lat * Math.PI / 180)), eyeNow);
          if (now - dateAt > 10000) { date = new Date(); dateAt = now; }   // the season changes by the day: a clock read every 10 s
          var season3 = season(date), reachX = culling && reach ? Math.round(reach[0] * 20) : 0, reachY = culling && reach ? Math.round(reach[1] * 20) : 0;
          // What the rows were built for, compared field by field (no key string per frame).
          var same = pickSignature === builtSig && count === builtCount && from.x === builtEye.x && from.y === builtEye.y && from.height === builtEye.height &&
            from.near === builtEye.near && season3 === builtSeason && !!terrain === builtTerrain && culling === builtCulling && reachX === builtReachX && reachY === builtReachY;
          // The screen has left the fence the rows were built for.
          var outside = culling && !frustum.covers(builtFence, screen, 0, top);
          if ((!same || outside) && (now - lastBuild > 200 || dirty)) {
            var lift = terrain ? function (x, y) { return map.queryTerrainElevation(new maplibregl.MercatorCoordinate(x, y).toLngLat()) || 0; } : null;
            var made = rows(picked.slice(0, count), origin, lift, from, budget, culling ? { planes: fence, reach: reach } : null);
            groups = made.groups; lastView = made.view;
            gl.bindBuffer(gl.ARRAY_BUFFER, rowBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, made.data, gl.DYNAMIC_DRAW);
            builtFence = culling ? Float64Array.from(fence) : null;
            builtSig = pickSignature; builtCount = count; builtEye.x = from.x; builtEye.y = from.y; builtEye.height = from.height; builtEye.near = from.near;
            builtSeason = season3; builtTerrain = !!terrain; builtCulling = culling; builtReachX = reachX; builtReachY = reachY;
            lastBuild = now; dirty = false;
          } else if (!same || outside) map.triggerRepaint();
          var any = false, i;
          for (i = 0; i < groups.length; i++) if (groups[i].count) { any = true; break; }
          if (!any) return;
          gl.useProgram(program); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
          gl.uniform4fv(loc.anchor, glAnchor(matrix, origin, anchorBuf));
          gl.uniformMatrix4fv(loc.offsets, false, glOffsets(matrix, origin.unit, offsetsBuf));
          var light = daylight.lighting();
          gl.uniform3fv(loc.sunDir, light.dir); gl.uniform3fv(loc.sunColor, light.color); gl.uniform3fv(loc.ambient, light.ambient);
          gl.uniform2fv(loc.reach, shadows.reach()); gl.uniform1f(loc.strength, cast);
          glApplyWeather(gl, loc.uFogColor, loc.uWeather, map, light, 1);
          var allowMotion = !(typeof reduceMotion !== 'undefined' && reduceMotion) && !(typeof renderBudget !== 'undefined' && renderBudget.slow);
          var wVec = allowMotion && light.wind ? light.wind : null;
          if (wVec && (wVec[0] || wVec[1])) {
            var wSpeed = Math.hypot(wVec[0], wVec[1]), sway = Math.min(0.32, wSpeed * 0.035) / (wSpeed || 1);
            windBuf[0] = wVec[0] * sway; windBuf[1] = wVec[1] * sway;
            windBuf[2] = typeof weatherParticles !== 'undefined' && weatherParticles.active() ? now * 0.0018 : 0;
          } else { windBuf[0] = windBuf[1] = windBuf[2] = 0; }
          gl.uniform3fv(loc.uWind, windBuf);
          for (i = 0; i < attribs.length; i++) gl.enableVertexAttribArray(attribs[i]);
          instanced.divisor(loc.place, 1); instanced.divisor(loc.turnSeed, 1);
          for (i = 0; i < groups.length; i++) {
            var g = groups[i];
            if (!g.count) continue;
            if (g.season !== season3) {   // the group's mesh and colours, looked up once per season
              g.season = season3; g.shape = mesh(g.kind, date, g.far); g.colors = palette(g.kind, date);
              g.name = g.kind + (bare(g.kind, date) ? '-bare' : '') + (g.far ? '-far' : '');
            }
            var shape = g.shape, buffer = meshBuffers[g.name];
            if (!buffer) {
              buffer = meshBuffers[g.name] = gl.createBuffer();
              gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, shape, gl.STATIC_DRAW);
            }
            gl.uniform3fv(loc.leafA, g.colors[0]); gl.uniform3fv(loc.leafB, g.colors[1]); gl.uniform3fv(loc.leafC, g.colors[2]);
            gl.bindBuffer(gl.ARRAY_BUFFER, rowBuffer);
            gl.vertexAttribPointer(loc.place, 4, gl.FLOAT, false, ROW * 4, g.first * ROW * 4);
            gl.vertexAttribPointer(loc.turnSeed, 2, gl.FLOAT, false, ROW * 4, g.first * ROW * 4 + 16);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, 28, 0); gl.vertexAttribPointer(loc.nrm, 3, gl.FLOAT, false, 28, 12);
            gl.vertexAttribPointer(loc.part, 1, gl.FLOAT, false, 28, 24);
            var vertices = shape.length / 7;
            if (cast) {
              gl.uniform1f(loc.shadow, 1);
              shadows.begin(gl); instanced.draw(vertices, g.count); shadows.end(gl);
            }
            gl.uniform1f(loc.shadow, 0);
            instanced.draw(vertices, g.count);
          }
          // Other layers share these attribute slots, so none may stay per-instance.
          instanced.divisor(loc.place, 0); instanced.divisor(loc.turnSeed, 0);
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
      kinds: KINDS, minZoom: MIN_ZOOM, layer: layer, decode: decode, pick: pick, rows: rows, mesh: mesh, season: season, palette: palette, tileLimit: TILE_LIMIT,
      setShown: function (value) { shown = !!value; }, shown: function () { return shown; },
      farCost: FAR_COST, eye: eye,
      // `view` describes the last rows built: cells and trees in view, cells with a tree drawn, trees drawn, how many
      // in full detail, and the thinning range in metres (null when nothing was thinned).
      stats: function () { return { tiles: tiles.size, loading: loading, failures: failures, view: lastView }; }
    };
  })();
