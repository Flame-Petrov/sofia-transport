  // ---------- 3D debug HUD: ?debug3d=1, or Shift+D while the 3D view is open ----------
  // Baseline numbers for the tilted view, written into one <pre> four times a second: frame times, resolution and
  // WebGL context, CPU time of the vehicle, number-overlay and building work, draw calls and triangles of each custom
  // layer in the last frame, and cache sizes that show leaks. Its switches leave out one part of the scene at a time.
  // Off, it measures nothing: the hooks in the layers read one flag, and the WebGL draw calls are wrapped only while
  // the HUD is on. Measuring never allocates per frame: counters are typed arrays, swapped at each map frame.
  // Guide: docs/3d-debug-hud.md.
  var debug3d = (function () {
    var P = { FACADES: 0, FITTINGS: 1, LANDMARKS: 2, METRO: 3, ROADS: 4, TREES: 5, VEHICLES: 6, SHADOWS: 7, SHOPS: 8, WEATHER: 9, MAPLIBRE: 10 };
    var PASS_NAMES = ['architecture', 'fittings', 'landmarks', 'metro-roofs', 'roads', 'trees', 'vehicles', 'shadows', 'shops', 'weather', 'maplibre'];
    var C = { ADVANCE: 0, VEHICLES: 1, OVERLAY: 2, QUERY: 3, REBUILD: 4 };
    var CPU_NAMES = ['advanceVehicles', 'buildVeh + setData', 'number overlay', 'city decode', 'city upload'];
    var NP = PASS_NAMES.length, NC = CPU_NAMES.length, RING = 120, TEXT_MS = 250, ANISOTROPY_DEFAULT = '0';   // 0: the façade layer's own default
    // The isolation switches: [key, label, on by default]
    var SWITCHES = [
      ['extrusions', 'Base building extrusions', true],
      ['facades', 'City models', true],
      ['landmarks', 'Landmarks & metro roofs', true],
      ['roads', 'Custom roads', true],
      ['trees', 'Trees', true],
      ['shops', 'Shop fronts', true],
      ['vehicles', '3D vehicle models', true],
      ['weather', 'Weather particles', true],
      ['vehData', '15 Hz vehicle setData', true],
      ['overlay', 'Line-number overlay', true],
      ['detail', 'Architectural details', true],
      ['lockDpr', 'Lock DPR at max', false]
    ];

    // Read by the hooks in the layers and view.js. `anisotropy` 0 keeps the façade default.
    var api = { P: P, C: C, active: false, vehData: true, overlay: true, roads: true, detail: true,
      anisotropy: 0 };
    var shown = new Uint8Array(NP).fill(1);   // custom layers drawn (P index)
    var current = P.MAPLIBRE;                 // the pass the next draw call belongs to
    var accDraws = new Int32Array(NP), accTris = new Float64Array(NP), accInst = new Float64Array(NP);
    var lastDraws = new Int32Array(NP), lastTris = new Float64Array(NP), lastInst = new Float64Array(NP);
    var cpuMs = new Float64Array(NC), cpuN = new Int32Array(NC);
    var ring = new Float32Array(RING), sorted = new Float32Array(RING), ringAt = 0, ringN = 0, lastTs = 0, lastText = 0;
    var mapFrames = 0, raf = 0;
    var view = null, gl = null, info = null, wrapped = null;   // view: what view.js passes to attach()
    var live = [];   // the tagged layers currently in the map's style: { layer, pass }
    var wanted = /[?&]debug3d=1(?:&|#|$)/.test(location.search);
    var root = null, pre = null, boxes = {}, anisotropyBox = null, weatherSelect = null, changeListeners = [];
    function emitChange() { changeListeners.slice().forEach(function (fn) { fn(wanted); }); }
    function syncWeatherSelect() {
      if (!weatherSelect || typeof weather === 'undefined') return;
      weatherSelect.value = weather.previewing() || (weather.enabled() ? 'live' : 'off');
    }

    // A custom layer's draw calls count for `pass`, and its switch can leave it out. The wrapper also keeps `live`,
    // which shows whether closing 3D really removes the layers.
    function tag(layer, pass) {
      var render = layer.render, add = layer.onAdd, remove = layer.onRemove, entry = { layer: layer, pass: pass };
      layer.render = function (g, matrix, options) {
        if (!shown[pass]) return;
        if (!api.active) { render.call(layer, g, matrix, options); return; }
        current = pass;
        try { render.call(layer, g, matrix, options); } finally { current = P.MAPLIBRE; }
      };
      layer.onAdd = function (map, g) {
        live.push(entry);
        if (add) add.call(layer, map, g);
        if (!shown[pass] && layer.pauseMarks) layer.pauseMarks(true);   // added while its switch is off
      };
      layer.onRemove = function (map, g) {
        var i = live.indexOf(entry);
        if (i >= 0) live.splice(i, 1);
        if (remove) remove.call(layer, map, g);
      };
      return layer;
    }
    // Sets the pass for the draw calls that follow and returns the previous one (shadows.js wraps its passes).
    function swap(pass) { var before = current; current = pass; return before; }
    function clock() { return api.active ? performance.now() : 0; }
    function cpu(slot, t0) { if (t0) { cpuMs[slot] += performance.now() - t0; cpuN[slot]++; } }

    // ---- counting draw calls (only while the HUD is on) ----
    function count(mode, vertices, instances) {
      var p = current;
      accDraws[p]++;
      if (instances >= 0) accInst[p] += instances; else instances = 1;
      accTris[p] += (mode === 4 ? vertices / 3 : mode === 5 || mode === 6 ? Math.max(0, vertices - 2) : 0) * instances;
    }
    function wrapGl() {
      if (wrapped || !gl) return;
      wrapped = [];
      function wrap(target, name, make) {
        if (!target || typeof target[name] !== 'function') return;
        var original = target[name];
        wrapped.push([target, name, original, Object.prototype.hasOwnProperty.call(target, name)]);
        target[name] = make(original);
      }
      wrap(gl, 'drawArrays', function (f) { return function (mode, first, n) { count(mode, n, -1); f.call(gl, mode, first, n); }; });
      wrap(gl, 'drawElements', function (f) { return function (mode, n, type, offset) { count(mode, n, -1); f.call(gl, mode, n, type, offset); }; });
      wrap(gl, 'drawArraysInstanced', function (f) { return function (mode, first, n, k) { count(mode, n, k); f.call(gl, mode, first, n, k); }; });
      wrap(gl, 'drawElementsInstanced', function (f) { return function (mode, n, type, offset, k) { count(mode, n, k); f.call(gl, mode, n, type, offset, k); }; });
      var angle = gl.drawArraysInstanced ? null : gl.getExtension('ANGLE_instanced_arrays');
      wrap(angle, 'drawArraysInstancedANGLE', function (f) { return function (mode, first, n, k) { count(mode, n, k); f.call(angle, mode, first, n, k); }; });
      // One multi-draw call counts as one draw with the triangles of all its ranges.
      var multi = frustum.multi(gl);
      wrap(multi, 'multiDrawArraysWEBGL', function (f) {
        return function (mode, firsts, firstsOffset, counts, countsOffset, n) {
          var vertices = 0;
          for (var i = 0; i < n; i++) vertices += counts[countsOffset + i];
          count(mode, vertices, -1);
          f.call(multi, mode, firsts, firstsOffset, counts, countsOffset, n);
        };
      });
    }
    function unwrapGl() {
      if (!wrapped) return;
      wrapped.forEach(function (w) { if (w[3]) w[0][w[1]] = w[2]; else delete w[0][w[1]]; });
      wrapped = null;
    }
    // The end of a map frame: its counts become "last frame" and the next frame starts from zero.
    function onRender() {
      mapFrames++;
      for (var i = 0; i < NP; i++) {
        lastDraws[i] = accDraws[i]; lastTris[i] = accTris[i]; lastInst[i] = accInst[i];
        accDraws[i] = 0; accTris[i] = 0; accInst[i] = 0;
      }
    }
    function tick(ts) {
      raf = requestAnimationFrame(tick);
      if (lastTs) { ring[ringAt] = ts - lastTs; ringAt = (ringAt + 1) % RING; if (ringN < RING) ringN++; }
      lastTs = ts;
      if (!lastText) lastText = ts;
      else if (ts - lastText >= TEXT_MS) { write(ts - lastText); lastText = ts; }
    }

    // ---- the text ----
    function pad(s, n) { return String(s).padEnd(n); }
    function num(x, n) { return String(x).padStart(n); }
    function short(x) { return x >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : x >= 1e4 ? Math.round(x / 1e3) + 'k' : String(Math.round(x)); }
    function write(windowMs) {
      var n = ringN, sum = 0, worst = 0, i;
      for (i = 0; i < RING; i++) {
        var d = i < n ? ring[i] : Infinity;
        sorted[i] = d;
        if (i < n) { sum += d; if (d > worst) worst = d; }
      }
      sorted.sort();
      var avg = n ? sum / n : 0, p95 = n ? sorted[Math.floor(0.95 * (n - 1))] : 0, map3 = view.map;
      var canvas = map3.getCanvas(), ratio = map3.getPixelRatio(), cap = renderBudget.level === 2 ? 0.75 : renderBudget.level === 1 ? 1 : 2;
      var facades = live.filter(function (e) { return e.pass === P.FACADES; }), aniso = facades.length ? facades[0].layer.anisotropy() : 0;
      var lines = [
        '3D debug HUD · Shift+D closes',
        'FPS ' + (avg ? (1000 / avg).toFixed(1) : '-') + ' · avg ' + avg.toFixed(2) + ' ms · p95 ' + p95.toFixed(1) + ' · max ' + worst.toFixed(1) + ' (' + n + ' frames)',
        'map frames ' + Math.round(mapFrames * 1000 / windowMs) + '/s',
        'DPR native ' + (window.devicePixelRatio || 1) + ' · map ' + ratio + ' · budget level ' + renderBudget.level + ' (cap ' + cap + '×' + (renderBudget.locked ? ', locked' : '') + ')',
        'canvas ' + canvas.width + '×' + canvas.height + ' px for ' + canvas.clientWidth + '×' + canvas.clientHeight + ' CSS px',
        info.version + ' · antialias ' + (info.antialias ? 'on' : 'off') + ' · multi-draw ' + (info.multiDraw ? 'yes' : 'no') +
          ' · façade anisotropy ' + (info.anisotropyMax ? (aniso || '-') + ' / max ' + info.anisotropyMax : 'unsupported'),
        '',
        pad('CPU', 20) + num('ms/call', 8) + num('calls/s', 9) + num('ms/s', 7)
      ];
      for (i = 0; i < NC; i++) {
        lines.push(pad(CPU_NAMES[i], 20) + num(cpuN[i] ? (cpuMs[i] / cpuN[i]).toFixed(2) : '-', 8) + num(Math.round(cpuN[i] * 1000 / windowMs), 9) + num((cpuMs[i] * 1000 / windowMs).toFixed(1), 7));
        cpuMs[i] = 0; cpuN[i] = 0;
      }
      lines.push('', pad('GPU (last frame)', 20) + num('draws', 8) + num('triangles', 11) + num('instances', 11));
      var draws = 0, tris = 0;
      for (i = 0; i < NP; i++) {
        lines.push(pad(PASS_NAMES[i], 20) + num(lastDraws[i], 8) + num(short(lastTris[i]), 11) + num(lastInst[i] ? short(lastInst[i]) : '', 11));
        draws += lastDraws[i]; tris += lastTris[i];
      }
      lines.push(pad('total', 20) + num(draws, 8) + num(short(tris), 11));
      var slots = 0, modelled = 0;
      live.forEach(function (e) {
        if (e.layer.slots) slots += e.layer.slots();
        if (e.layer.modelled) modelled += e.layer.modelled();
      });
      var treeStats = trees.stats();
      lines.push('', 'building slots ' + slots + ' · landmark layers ' + buildingMaterials.landmarkLayerCount(map3) + ' · custom layers ' + live.length,
        'tree tiles ' + treeStats.tiles + ' · road tiles ' + (roadStore.available() ? roadStore.ready.length : '-'),
        'extrusion left out: modelled ' + modelled);
      facades.forEach(function(e) {
        var b=e.layer.cityStats();
        if (!b) { lines.push('City fallback'); return; }
        lines.push('City '+b.buildings+' buildings · '+b.cells+' cells · '+b.parts+' fittings · '+b.triangles+' shell tris',
          'City buffers '+(b.bytes/1048576).toFixed(1)+' MiB · uploads '+b.uploads+' · pending '+b.loading+' · failed '+b.failures);
      });
      if (typeof weather !== 'undefined' && weather.enabled()) {
        var ws = weather.state();
        lines.push('Weather ' + ws.kind + (weather.previewing() ? ' (preview)' : '') + ' · cloud ' + ws.cloud.toFixed(2) +
          ' · haze ' + ws.haze.toFixed(2) + ' · wet ' + ws.wet.toFixed(2) + ' · snow ' + ws.snow.toFixed(2));
      }
      mapFrames = 0;
      pre.textContent = lines.join('\n');
    }

    // ---- switches ----
    // Pausing the city restores the base extrusions without releasing its geometry.
    function pauseMarks(pass, off) {
      for (var i = 0; i < live.length; i++) if (live[i].pass === pass && live[i].layer.pauseMarks) live[i].layer.pauseMarks(off);
    }
    function applySwitch(key, on) {
      if (key === 'extrusions') { buildingMaterials.setExtrusionsShown(on); if (view) view.applyBuildings(); }
      else if (key === 'facades') { shown[P.FACADES] = on ? 1 : 0; pauseMarks(P.FACADES, !on); }
      else if (key === 'landmarks') shown[P.LANDMARKS] = shown[P.METRO] = on ? 1 : 0;
      // Roads switch through the layer itself: it shows the flat street lines again while it is off.
      else if (key === 'roads') { api.roads = on; if (view) view.roadsChanged(); }
      else if (key === 'trees') shown[P.TREES] = on ? 1 : 0;
      else if (key === 'shops') shown[P.SHOPS] = on ? 1 : 0;
      else if (key === 'vehicles') shown[P.VEHICLES] = on ? 1 : 0;
      else if (key === 'weather') shown[P.WEATHER] = on ? 1 : 0;
      else if (key === 'vehData') { api.vehData = on; if (on && view) view.vehiclesChanged(); }
      else if (key === 'overlay') api.overlay = on;
      else if (key === 'detail') api.detail=on;
      else if (key === 'lockDpr') renderBudget.lock(on);
      if (view) view.map.triggerRepaint();
    }
    function applyAnisotropy() {
      var v = anisotropyBox.value;
      api.anisotropy = v === 'max' ? Infinity : +v;
      if (view) view.map.triggerRepaint();
    }
    function applyAll() {
      SWITCHES.forEach(function (s) { applySwitch(s[0], boxes[s[0]].checked); });
      applyAnisotropy();
    }
    function resetAll() {
      SWITCHES.forEach(function (s) { boxes[s[0]].checked = s[2]; });
      anisotropyBox.value = ANISOTROPY_DEFAULT;
      applyAll();
      api.anisotropy = 0;
    }
    function build() {
      if (root) return;
      root = document.createElement('div');
      root.className = 'd3hud';
      root.setAttribute('role', 'region');
      root.setAttribute('aria-label', '3D debug HUD');
      var controls = document.createElement('div');
      controls.className = 'd3hud-controls';
      SWITCHES.forEach(function (s) {
        var label = document.createElement('label'), box = document.createElement('input');
        box.type = 'checkbox'; box.checked = s[2];
        box.onchange = function () { applySwitch(s[0], box.checked); };
        label.appendChild(box); label.appendChild(document.createTextNode(' ' + s[1]));
        controls.appendChild(label);
        boxes[s[0]] = box;
      });
      var label = document.createElement('label');
      anisotropyBox = document.createElement('select');
      [['0', 'Default'], ['1', '1x'], ['4', '4x'], ['max', 'Max']].forEach(function (o) {
        var option = document.createElement('option');
        option.value = o[0]; option.textContent = o[1];
        anisotropyBox.appendChild(option);
      });
      anisotropyBox.value = ANISOTROPY_DEFAULT;
      anisotropyBox.onchange = applyAnisotropy;
      label.appendChild(document.createTextNode('Façade anisotropy '));
      label.appendChild(anisotropyBox);
      controls.appendChild(label);
      pre = document.createElement('pre');
      root.appendChild(controls);
      if (typeof weather !== 'undefined') {
        var wBar = document.createElement('div');
        wBar.className = 'd3hud-weather';
        weatherSelect = document.createElement('select');
        [['off', 'Off'], ['live', 'Live Sofia'], ['clear', 'Clear'], ['partly', 'Partly cloudy'], ['overcast', 'Overcast'],
          ['fog', 'Fog'], ['drizzle', 'Light rain'], ['rain', 'Rain'], ['storm', 'Thunderstorm'], ['snow', 'Snow']].forEach(function (o) {
          var opt = document.createElement('option');
          opt.value = o[0]; opt.textContent = o[1];
          weatherSelect.appendChild(opt);
        });
        weatherSelect.value = weather.previewing() || (weather.enabled() ? 'live' : 'off');
        weatherSelect.onchange = function () {
          var v = weatherSelect.value;
          if (v === 'off') { weather.preview(null); weather.setEnabled(false); }
          else if (v === 'live') { weather.preview(null); weather.setEnabled(true); }
          else { weather.preview(v); weather.setEnabled(true); }
          if (view) view.map.triggerRepaint();
        };
        wBar.appendChild(document.createTextNode('Weather preset '));
        wBar.appendChild(weatherSelect);
        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.title = 'Close';
        closeBtn.setAttribute('aria-label', 'Close');
        closeBtn.style.cssText = 'margin-left:auto;background:none;border:0;color:inherit;font-size:15px;line-height:1;cursor:pointer;padding:0 4px;';
        closeBtn.onclick = function () { setOpen(false); };
        wBar.appendChild(closeBtn);
        root.appendChild(wBar);
        if (weather.subscribe) weather.subscribe(syncWeatherSelect);
      }
      root.appendChild(pre);
      root.hidden = true;
      document.body.appendChild(root);
    }

    // ---- on and off ----
    function start() {
      if (api.active || !view) return;
      build();
      ringN = ringAt = 0; lastTs = lastText = 0; mapFrames = 0;
      cpuMs.fill(0); cpuN.fill(0);
      wrapGl();
      view.map.on('render', onRender);
      api.active = true;
      applyAll();
      syncWeatherSelect();
      pre.textContent = '3D debug HUD · measuring…';
      root.hidden = false;
      raf = requestAnimationFrame(tick);
    }
    function stop() {
      if (!api.active) return;
      api.active = false;
      cancelAnimationFrame(raf); raf = 0;
      if (view) view.map.off('render', onRender);
      unwrapGl();
      current = P.MAPLIBRE;
      root.hidden = true;
    }
    // view.js, once the 3D layers are in: { map, applyBuildings(), roadsChanged(), vehiclesChanged() }
    function attach(v) {
      view = v;
      var canvas = v.map.getCanvas();
      gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      var attrs = gl && gl.getContextAttributes(), sharp = gl && gl.getExtension('EXT_texture_filter_anisotropic');
      info = { version: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'WebGL 2' : 'WebGL 1',
        antialias: !!(attrs && attrs.antialias), multiDraw: !!(gl && frustum.multi(gl)),
        anisotropyMax: sharp ? gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0 };
      if (wanted) start();
    }
    // 3D is closing. The switches keep their state for the next open while the HUD stays wanted; only the
    // resolution lock reaches the flat map, so it is released here.
    function detach() {
      stop();
      if (root) renderBudget.lock(false);
      view = null; gl = null;
    }
    function setOpen(on) {
      on = !!on;
      if (on === wanted && (!view || api.active === on)) return;
      wanted = on;
      if (view) {
        if (wanted) start();
        else { resetAll(); stop(); }
      }
      emitChange();
    }
    document.addEventListener('keydown', function (e) {
      if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.repeat || (e.key !== 'D' && e.key !== 'd')) return;
      var target = e.target;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (!view) return;   // only while the 3D view is open
      e.preventDefault();
      setOpen(!wanted);
    });

    api.tag = tag; api.swap = swap; api.clock = clock; api.cpu = cpu; api.attach = attach; api.detach = detach;
    api.setOpen = setOpen;
    api.wanted = function () { return wanted; };
    api.onChange = function (fn) { changeListeners.push(fn); };
    return api;
  })();
