  // Tilted style and interactions on the shared MapLibre surface.
  (function () {
    var MEMO_KEY = 'sofia_3d_memo', OPEN_KEY = 'sofia_3d_open', PAD0 = { top: 0, bottom: 0, left: 0, right: 0 };
    var EMPTY = { type: 'FeatureCollection', features: [] };
    var CRASH_WINDOW_MS = 10 * 60e3;       // an open-3D mark younger than this at start-up: the last session died in 3D
    var BACKGROUND_CLOSE_MS = 10 * 60e3;   // 3D closes after this long in the background
    var FRAME_DT_MAX_MS = 250, FRAME_DT_FIRST_MS = 16;   // one frame's easing step: capped on slow frames, 60 Hz at first
    var LABEL_LIFT_PX = 30;                // a line number floats this far above its vehicle model (× ui)
    var VEH_DIM = 0.35, PARKED_OPACITY = 0.45;   // other vehicles while one is followed; parked vehicles' dots
    var VEH_DOT_LAYERS = ['v3-veh-dot', 'v3-veh-far'];
    var MPP_Z0 = 156543.03;                // metres per pixel at MapLibre zoom 0 on the equator, as tuned here (geo.js: MERCATOR_M_PER_PX_Z0)
    var mapEl = map.getContainer();
    var m3 = null, el = null, ready = false, closing = false, revealTimer = 0;
    var camBusy = false, camTimer = 0;   // one of our own camera moves is running (the cameras that follow wait for it)
    var meMk = null, beamMk = null, meKey = '', accKey = '', pinMks = {};
    var pop = null, popKind = '', popRef = null, popClosedAt = 0;
    var info = { opens: 0, lastClose: '', tiles0: 0, hits0: 0, lost: 0 };
    var hiddenAt = 0, hideTimer = 0, addedAt = 0, lp = null;
    // v101: vehicles, the tracked one, its route and stops
    var shown = [], drawn = [], vehDue = 0, vehN = 0, farN = 0, vehMs = [], inkOf = {}, trkMk = null, stopMks = {}, stopsQueued = false;
    var trk = { color: '#888', tailRef: null }, fontB = ['Noto Sans Bold'];
    // v102: following cameras, route to a place
    var headingUp = store('sofia_3d_heading') !== 'north', fc = { off: null, at: 0 }, lc = { off: null, at: 0, rest: false };
    var manualVehicleBearing = false;
    function rotateVehicleCamera() {
      if (following && !manualVehicleBearing) { manualVehicleBearing = true; refreshNorth(); }
    }
    var stopsDrawn = [], terrainOn = store('sofia_3d_terrain') === null ? VIEW3D_TERRAIN : store('sofia_3d_terrain') === '1', demAttr = false;   // v103
    var textureBox = document.getElementById('v3Textures');
    var houseBox = document.getElementById('v3HouseDesigns');
    var dayBox = document.getElementById('v3Daylight');
    var weatherBox = document.getElementById('v3Weather');
    // The controls guide (release 109): shown the first time 3D opens on this device (saved as sofia_3d_help_seen) and
    // from the menu's "How to move around in 3D". It shows the hint for this device only: the gestures on a touch
    // screen, Ctrl + arrows with a mouse. Okay, Escape and a tap outside it all close it.
    var HELP_KEY = 'sofia_3d_help_seen';
    var controlsHelp = document.getElementById('v3Help');
    var touchOnly = !!(window.matchMedia && matchMedia('(hover: none) and (pointer: coarse)').matches);
    document.getElementById('v3HelpKeys').hidden = touchOnly;
    document.getElementById('v3HelpTouch').hidden = !touchOnly;
    function closeHelp() {
      if (controlsHelp.open) controlsHelp.close();
    }
    controlsHelp.addEventListener('close', function () {
      store(HELP_KEY, '1');
      if (m3 && !closing) m3.getCanvas().focus({ preventScroll: true });
    });
    controlsHelp.querySelector('button').onclick = closeHelp;
    controlsHelp.addEventListener('click', function (event) { if (event.target === controlsHelp) closeHelp(); });   // the backdrop
    function showHelp() { if (!controlsHelp.open) controlsHelp.showModal(); }
    // Ctrl+arrows. A tap turns 10° or tilts 5°; a key held past KEY_HOLD_MS keeps going at a steady rate. The turn still owed is
    // paid out a share each frame, so the camera eases into and out of every move instead of stepping.
    var KEY_TURN_DEG_S = 100, KEY_TILT_DEG_S = 45, KEY_EASE_MS = 90, KEY_HOLD_MS = 220;
    var keyTurn = { held: {}, bearing: 0, pitch: 0, at: 0, frame: 0 };
    function keyTurnFrame(now) {
      keyTurn.frame = 0;
      if (!m3 || !ready || closing) { keyTurn.held = {}; keyTurn.bearing = keyTurn.pitch = 0; return; }
      var dt = Math.max(0, Math.min(FRAME_DT_MAX_MS, now - keyTurn.at)), held = keyTurn.held;   // slow frames still turn at the same rate
      keyTurn.at = now;
      function down(key) { return held[key] && now - held[key] > KEY_HOLD_MS ? 1 : 0; }
      keyTurn.bearing += (down('ArrowRight') - down('ArrowLeft')) * KEY_TURN_DEG_S * dt / 1000;
      keyTurn.pitch += (down('ArrowUp') - down('ArrowDown')) * KEY_TILT_DEG_S * dt / 1000;
      var share = 1 - Math.exp(-dt / KEY_EASE_MS), turn = keyTurn.bearing * share, tilt = keyTurn.pitch * share;
      keyTurn.bearing -= turn; keyTurn.pitch -= tilt;
      var pitch = Math.max(0, Math.min(VIEW3D_MAX_PITCH, m3.getPitch() + tilt));
      if (pitch !== m3.getPitch() + tilt) keyTurn.pitch = 0;   // at a tilt limit: nothing more is owed
      if (turn || tilt) m3.jumpTo({ bearing: m3.getBearing() + turn, pitch: pitch });
      if (Object.keys(held).length || Math.abs(keyTurn.bearing) > 0.02 || Math.abs(keyTurn.pitch) > 0.02) keyTurn.frame = requestAnimationFrame(keyTurnFrame);
      else keyTurn.bearing = keyTurn.pitch = 0;
    }
    function keyboardCamera(event) {
      if (!ready || closing || controlsHelp.open || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
      var key = event.key;
      if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === 'ArrowLeft' || key === 'ArrowRight') rotateVehicleCamera();
      if (event.repeat || keyTurn.held[key]) return;
      keyTurn.held[key] = performance.now();
      if (key === 'ArrowLeft' || key === 'ArrowRight') keyTurn.bearing += key === 'ArrowLeft' ? -10 : 10;
      else keyTurn.pitch += key === 'ArrowUp' ? 5 : -5;
      if (!keyTurn.frame) { keyTurn.at = performance.now(); keyTurn.frame = requestAnimationFrame(keyTurnFrame); }
    }
    function keyboardCameraRelease(event) {
      if (!event || event.type === 'blur' || event.key === 'Control') keyTurn.held = {};
      else delete keyTurn.held[event.key];
    }
    // A saved on/off switch of the 3D menu: shown as stored ('1' or '0'; `defaultOn` until the rider changes it), saved on
    // every change, then onChange(on). setBuildLevel() switches three of them by dispatching 'change'.
    function bindSwitch(box, key, defaultOn, onChange) {
      box.checked = defaultOn ? store(key) !== '0' : store(key) === '1';
      box.onchange = function () { store(key, this.checked ? '1' : '0'); onChange(this.checked); };
    }
    // What the view draws: vehicle models, the city's buildings, roads, trees, and the landmark and monument models.
    var newCity = !!window.DecompressionStream && store('sofia_3d_house_designs') == null;
    bindSwitch(textureBox, 'sofia_3d_building_textures', newCity, function () { refresh(); applyBuildingTextures(); });
    var vehicleModelBox = document.getElementById('v3VehicleModels'), buildingBox = document.getElementById('v3Buildings'), landmarkBox = document.getElementById('v3Landmarks');
    bindSwitch(vehicleModelBox, 'sofia_3d_vehicle_models', true, function () { view3d.vehicleSceneChanged(); if (m3) m3.triggerRepaint(); });
    bindSwitch(buildingBox, 'sofia_3d_buildings', true, function () { refresh(); applyBuildingTextures(); applyShops(); });
    bindSwitch(landmarkBox, 'sofia_3d_landmarks', true, function () { applyBuildingTextures(); });
    var treeBox = document.getElementById('v3Trees');
    bindSwitch(treeBox, 'sofia_3d_trees', true, function (on) { trees.setShown(on); if (m3) m3.triggerRepaint(); });
    trees.setShown(treeBox.checked);
    // Shop fronts stand on the buildings' walls, so they show only while the buildings do.
    var shopBox = document.getElementById('v3Shops');
    function applyShops() { shops.setShown(shopBox.checked && buildingBox.checked); if (m3) m3.triggerRepaint(); }
    bindSwitch(shopBox, 'sofia_3d_shops', true, applyShops);
    applyShops();
    var roadBox = document.getElementById('v3Roads'), roads = null;   // the 3D road layer while the 3D map is open
    bindSwitch(roadBox, 'sofia_3d_roads', true, function (on) { if (roads) roads.setShown(on && debug3d.roads); });
    bindSwitch(houseBox, 'sofia_3d_house_designs', false, function () { refresh(); applyBuildingTextures(); });
    var userMoving = false, pointerDown = false, dragFrom = null, dragAt = 0, selfMove = false, lastRender = 0, rtSig = '', rtAt = 0, rtMks = {}, dimNow = null;
    // ---- after a crash: 3D is paused for VIEW3D_RETRY_MS ----
    // 2026-11-19: the button no longer hides. It keeps a red dot, and a tap opens a dialog (#v3Issue) with the reason
    // and Try 3D again. memo.why: 'graphics memory lost', 'the page reloaded while 3D was open' or 'could not start'
    // (memo.err holds the browser's message).
    function memo() {
      try { var m = JSON.parse(store(MEMO_KEY) || 'null'); return m && Date.now() - m.t < VIEW3D_RETRY_MS ? m : null; } catch (e) { return null; }
    }
    function unstore(k) { try { localStorage.removeItem(k); } catch (e) {} }
    // WebKit can kill and reload a page that uses too much memory without any event: a 3D view still marked open at
    // start-up (opened less than 10 min ago) means the last session died in it. The mark is only kept while the 3D
    // view is on screen: a normal reload or close clears it (pagehide), and so does leaving for another app
    // (visibilitychange, below), because phones discard background tabs without pagehide and that is no 3D crash.
    (function () {
      var t = +(store(OPEN_KEY) || 0);
      if (t && Date.now() - t < CRASH_WINDOW_MS) store(MEMO_KEY, JSON.stringify({ t: Date.now(), why: 'the page reloaded while 3D was open' }));
      unstore(OPEN_KEY);
    })();
    window.addEventListener('pagehide', function () { unstore(OPEN_KEY); });
    function markOpen() { if (view3d.on && !document.hidden) store(OPEN_KEY, String(Date.now())); }
    function canDraw() { return /^vector/.test(mapMode) && !!builtStyle; }
    function available() { return canDraw() && !memo(); }
    function issueText(m) {
      if (m.why === 'graphics memory lost') return t('The device ran out of graphics memory while the 3D view was on screen, so the browser stopped drawing it (WebGL context lost).');
      if (m.why === 'the page reloaded while 3D was open') return t('The page restarted while the 3D view was open. The browser most likely closed it because 3D used too much memory.');
      if (m.why === 'could not start') return t('The 3D view could not start: {err}', { err: m.err || '?' });
      return t('The 3D view stopped: {why}', { why: m.why });
    }
    var issueDlg = document.getElementById('v3Issue');
    function showIssue() {
      var m = memo();
      if (!m) return;
      setText(document.getElementById('v3IssueWhat'), issueText(m));
      setText(document.getElementById('v3IssueWhen'), t('It happened at {time}. 3D comes back by itself at {back} tomorrow, or try again now.',
        { time: deviceClock(m.t), back: deviceClock(m.t + VIEW3D_RETRY_MS) }));
      if (!issueDlg.open) issueDlg.showModal();
    }
    function retry3d() {
      unstore(MEMO_KEY);
      if (issueDlg.open) issueDlg.close();
      refresh();
      open();
    }
    document.getElementById('v3IssueRetry').onclick = retry3d;
    document.getElementById('v3IssueClose').onclick = function () { issueDlg.close(); };
    issueDlg.addEventListener('click', function (e) { if (e.target === issueDlg) issueDlg.close(); });   // the backdrop

    // ---- the buttons and the menu note ----
    function refresh() {
      var issue = !view3d.on && canDraw() && !!memo();
      var show = view3d.on || canDraw(), a = box3d.querySelector('a'), relayout = false;
      if (box3d.hidden === show) { box3d.hidden = !show; relayout = true; }
      if (northBox.inert === view3d.on) { northBox.inert = !view3d.on; relayout = true; }
      box3d.classList.toggle('on', view3d.on);
      box3d.classList.toggle('issue', issue);
      var tip = view3d.on ? t('Back to the flat map') : issue ? t('3D is paused: tap for the reason') : t('Show the city in 3D');
      setText(a, view3d.on ? '2D' : '3D');
      if (a.title !== tip) { a.title = tip; a.setAttribute('aria-label', tip); }
      a.setAttribute('aria-pressed', view3d.on ? 'true' : 'false');
      var vector = /^vector/.test(mapMode);
      document.getElementById('v3Menu').hidden = !vector;   // release 109: the settings row (closed by default)
      document.getElementById('v3TerRow').hidden = !vector;   // v103
      show = view3d.on || available();   // the settings below only while 3D can open
      document.getElementById('v3ShowRow').hidden = !show;
      document.getElementById('v3VehGroup').hidden = !show;
      document.getElementById('v3LandmarkRow').hidden = !window.DecompressionStream;
      document.getElementById('v3TreeRow').hidden = !show || !window.DecompressionStream;
      document.getElementById('v3ShopRow').hidden = !window.DecompressionStream;
      document.getElementById('v3RoadRow').hidden = !show || !roadStore.available();
      document.getElementById('v3DayRow').hidden = !show;
      document.getElementById('v3WeatherRow').hidden = !show;
      document.getElementById('v3HudRow').hidden = !show;
      document.getElementById('v3HelpBtn').hidden = !show;
      showBuildLevel();
      var m = memo(), bx = document.getElementById('v3Box');
      bx.hidden = !m || !vector;
      if (m) setText(document.getElementById('v3Note'), issueText(m) + ' ' + t('It happened at {time}. 3D comes back by itself at {back} tomorrow, or try again now.',
        { time: deviceClock(m.t), back: deviceClock(m.t + VIEW3D_RETRY_MS) }));
      if (relayout) layoutRightEdge();
    }
    document.getElementById('v3Retry').onclick = retry3d;

    // ---- the 3D style: the 2D map's finished style, changed for 3D only ----
    function firstOf(type) {
      var ls = m3.getStyle().layers || [];
      for (var i = 0; i < ls.length; i++) if (ls[i].type === type) return ls[i].id;
      return undefined;
    }
    function style3d() {
      var s = JSON.parse(JSON.stringify(builtStyle)), z = VIEW3D_BUILDING_ZOOM - 1;
      // Basemap labels and POI icons are stripped in 3D so they do not float unreadable over 3D buildings and roofs.
      s.layers = (s.layers || []).filter(function (l) { return l.type !== 'symbol'; });
      s.layers.forEach(function (l) {
        if (l.type === 'fill-extrusion') {
          l.minzoom = z;
          l.paint = l.paint || {};
          l.paint['fill-extrusion-opacity'] = VIEW3D_BUILDING_OPACITY;
          if (l['source-layer'] === 'building') l.paint['fill-extrusion-opacity-transition'] = { duration: 0, delay: 0 };
          // a gentle tint by height: most buildings have no height in OpenStreetMap and are drawn 5 m tall
          l.paint['fill-extrusion-color'] = ['interpolate', ['linear'], ['to-number', ['get', 'render_height'], 0], 0, '#E6E0D7', 60, '#F2EEE8'];
        } else if (l.type === 'fill' && l['source-layer'] === 'building' && typeof l.maxzoom === 'number') l.maxzoom = z;
      });
      // light from the south-west, fixed to the map, so walls have shade whichever way the camera turns
      s.light = { anchor: 'map', position: [1.5, 225, 35], intensity: 0.35, color: '#FFFFFF' };
      // a pale sky, and fog that matches the land and hides the coarse tiles near the horizon
      s.sky = { 'sky-color': '#DCE9F5', 'horizon-color': '#F6F3EE', 'fog-color': '#F6F3EE',
                'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 };
      return s;
    }

    // ---- open / close ----
    var subscriptions = new Set();
    function listen(event, callback) {
      var g = m3;
      function stop() {
        subscriptions.delete(stop);
        g.off(event, callback);
      }
      g.on(event, callback);
      subscriptions.add(stop);
      return stop;
    }
    function listenOnce(event, callback) {
      var stop = listen(event, function (e) {
        stop();
        callback(e);
      });
    }
    function releaseTilt(g) {
      subscriptions.forEach(function (stop) { stop(); });
      g.getCanvas().removeEventListener('keydown', keyboardCamera, true);
      g.getCanvas().removeEventListener('keyup', keyboardCameraRelease, true);
      g.getCanvas().removeEventListener('blur', keyboardCameraRelease);
      g.getCanvasContainer().removeEventListener('mousedown', pointerOn, true);
      g.getCanvasContainer().removeEventListener('touchstart', pointerOn, true);
      g.getCanvas().removeEventListener('webglcontextlost',onLost);
      [meMk,beamMk,trkMk,...Object.values(pinMks),...Object.values(stopMks),...Object.values(rtMks)]
        .forEach(function(marker){if(marker)marker.remove();});
      var labels=map.surface.querySelector('.v3-vehicle-numbers');
      if(labels)labels.remove();
      g.stop();
      if(g.getTerrain())g.setTerrain(null);
      g.jumpTo({pitch:0,bearing:0,padding:PAD0,zoom:Math.min(18,g.getZoom())});
      flatInteractions(g);
      map.followZoom(following);
      removeCustomLayers(g);
      buildingMaterials.release(g);
      g.setStyle(builtStyle,{diff:false});
    }
    // MapLibre 4.7's setStyle() drops custom layers without calling their onRemove. The 2D and 3D views share one
    // map, so each open would leave its layers' GL buffers, programs, façade textures and map listeners behind.
    // removeLayer() runs onRemove. getStyle() leaves custom layers out, so they are found by id.
    function removeCustomLayers(g) {
      var ids = [];
      try { ids = g.getLayersOrder(); } catch (e) { return; }   // the 3D style had not loaded yet: nothing was added
      ids.forEach(function (id) {
        var layer = g.getLayer(id);
        if (!layer || layer.type !== 'custom') return;
        try { g.removeLayer(id); } catch (e) { reportAppError('Removing a 3D layer', e); }
      });
    }
    function open(quiet) {
      cancelFocusCard();
      reopenOnShow = false;
      if (view3d.on || !available()) return;
      if (savedPlaces && savedPlaces.isPlacing) savedPlaces.cancelPlacement();
      if (typeof followZoomCancel === 'function') followZoomCancel();
      map.closePopup();
      map.stop();map.flush();
      map.surface.style.cursor = '';
      m3=vectorMap;el=map.surface;
      mapEl.classList.add('v3on');
      view3d.on = true; ready = false; closing = false;
      if (typeof appPointer !== 'undefined') appPointer.sync();
      m3.getCanvas().addEventListener('keydown', keyboardCamera, true);
      m3.getCanvas().addEventListener('keyup', keyboardCameraRelease, true);
      m3.getCanvas().addEventListener('blur', keyboardCameraRelease);
      if (!quiet && store(HELP_KEY) !== '1') showHelp();   // first time only; not when 3D comes back by itself after the phone dropped it in the background
      viewBounds01 = null;
      function invalidateBounds() { viewBounds01 = null; fleetDirty=true; farPending=true; }
      listen('move', scheduleViewportPrefetch);
      listen('move', invalidateBounds);
      listen('resize', invalidateBounds);
      info.opens++; info.tiles0 = tileReq; info.hits0 = tileHits;
      markOpen();
      m3.resize();
      m3.setMaxZoom(20);
      m3.dragRotate.enable();m3.touchPitch.enable();
      map.followZoom(following);
      m3.touchZoomRotate.enableRotation();
      m3.keyboard.enableRotation();
      m3.getCanvas().addEventListener('webglcontextlost', onLost, false);
      // our layers go in as soon as the style is there ('load' waits for the first complete picture)
      listenOnce('style.load', onLoad);
      m3.setStyle(style3d(),{diff:false});
      listen('styleimagemissing', function (e) {
        if (!m3 || m3.hasImage(e.id)) return;
        if (/^v3pill-/.test(e.id)) addPill(e.id);        // v101: a pill per line colour
        else if (/^v3stop-/.test(e.id)) addStopImg(e.id);   // v103: the stop icon, in a searched line's colour
      });
      // Bound the wait for the first settled frame on a slow connection.
      revealTimer = setTimeout(reveal, 8000);
      setTimeout(function () { if (view3d.on && !ready && !closing) toast(t('Loading the 3D view…'), 2500); }, 1500);
      // v102: the follow cameras move the map every frame (jumpTo): their moveend refreshes labels and stops at most
      // once a second; a user's gesture pauses them until it ends
      listen('movestart', function (e) { if (e && e.originalEvent) userMoving = true; });
      listen('moveend', function () {
        var now = performance.now();
        if (selfMove) { if (now - lastRender > 1000) { lastRender = now; renderStops(); } return; }
        camBusy = false; userMoving = false; lastRender = now;
        if (view3d.on) render(false);
        if (pop && popKind === 'stop') fitStopCard(popRef._spEl);   // release 109: the card stays clear of the map's edges
      });
      // dragging takes over from a following camera once the map has moved DRAG_TAKEOVER_PX (as in 2D)
      // a finger or the mouse on the map pauses the follow cameras: their jumpTo every frame would stop MapLibre's
      // gesture handlers (jumpTo calls stop()), so a drag could never start and the release counted as a tap
      var cont = m3.getCanvasContainer();
      cont.addEventListener('mousedown', pointerOn, true);
      cont.addEventListener('touchstart', pointerOn, { capture: true, passive: true });
      window.addEventListener('mouseup', pointerOff, true);
      window.addEventListener('touchend', pointerOff, true);
      window.addEventListener('touchcancel', pointerOff, true);
      listen('dragstart', function () { cancelFocusCard(); dragFrom = m3.getCenter(); dragAt = Date.now(); });
      listen('drag', function (event) {
        if (following && event.originalEvent && event.originalEvent.touches && event.originalEvent.touches.length > 1) { dragFrom = null; return; }
        if (!dragFrom) return;
        var p = m3.project(dragFrom), c = m3.project(m3.getCenter());
        if (Math.sqrt((p.x - c.x) * (p.x - c.x) + (p.y - c.y) * (p.y - c.y)) < DRAG_TAKEOVER_PX) return;
        dragFrom = null;
        if (following) setFollow(false);
        setLocFollow(false);
      });
      listen('dragend', function () { dragFrom = null; dragAt = Date.now(); });
      listen('rotate', function (event) {
        if (event.originalEvent) rotateVehicleCamera();
        needle();
      });
      listen('click', onClick);
      if (hoverMouse) {
        // a button held is a drag: nothing grows while the map moves under the pointer
        listen('mousemove', function (e) { hoverAt(e.originalEvent && e.originalEvent.buttons ? null : e.point); });
        listen('mouseout', function () { hoverAt(null); });
        listen('dragstart', function () { hoverAt(null); });   // MapLibre sends no mousemove during its drag
        listen('move', hoverRecheck);
      }
      listen('contextmenu', function (e) { cancelPress(); addHere(e.lngLat); });
      // a long press: Android and PC send their own (contextmenu, above); iPhones don't, so there it is timed here
      listen('touchstart', function (e) {
        cancelPress();
        if (!IS_IOS || e.points.length !== 1) return;
        var at = e.point, ll = e.lngLat;
        lp = { p: at, t: setTimeout(function () { lp = null; addHere(ll); }, 650) };
      });
      listen('touchmove', function (e) { if (lp && (e.points.length !== 1 || Math.abs(e.point.x - lp.p.x) + Math.abs(e.point.y - lp.p.y) > 8)) cancelPress(); });
      listen('touchend', cancelPress);
      listen('touchcancel', cancelPress);
      refresh();
      renderDiag();
    }
    function onLoad() {
      if (!m3 || m3.getSource('v3-me-acc')) return;
      var sym = firstOf('symbol');
      daylightMap.attach(m3);
      m3.addSource('v3-me-acc', { type: 'geojson', data: EMPTY });
      m3.addLayer({ id: 'v3-me-acc', type: 'fill', source: 'v3-me-acc',
        paint: { 'fill-color': '#1A73E8', 'fill-opacity': 0.12, 'fill-outline-color': 'rgba(26,115,232,.45)' } }, sym);
      accKey = '';
      // release 110: zoomed out, a landmark under the mouse (or tapped) lifts off and spins; vehicles and stops come first
      landmarkLift.attach(m3, { blocked: function (p) { return !!(vehAtPoint(p, true, true) || stopAtPoint(p)); } });
      addOverlays(sym);
      applyBuildingTextures();
      syncPins();
      drawMe3();
      listenOnce('render', reveal);
      debug3d.attach({ map: m3, applyBuildings: applyBuildingTextures,
        roadsChanged: function () { if (roads) roads.setShown(roadBox.checked && debug3d.roads); },
        vehiclesChanged: function () { fleetDirty = true; vehDue = 0; farDue = 0; } });
    }

    // ---- v101: images, sources and layers for vehicles and the tracked route ----
    function canvas2(w, h, draw) {
      var cv = document.createElement('canvas'), g;
      cv.width = w * 2; cv.height = h * 2;
      g = cv.getContext('2d'); g.scale(2, 2); draw(g);
      return g.getImageData(0, 0, w * 2, h * 2);
    }
    function rr(g, x, y, w, h, r) {
      g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    }
    // the line-number label: the line's colour with a white rim, stretched around the text (as the 2D pill)
    function addPill(id) {
      var color = id.slice(7), W = 20, H = 18, R = 7;
      var img = canvas2(W, H, function (g) { g.fillStyle = '#fff'; rr(g, 0, 0, W, H, R); g.fill(); g.fillStyle = color; rr(g, 1.5, 1.5, W - 3, H - 3, R - 1.5); g.fill(); });
      m3.addImage(id, img, { pixelRatio: 2, stretchX: [[2 * R, 2 * (W - R)]], stretchY: [[2 * R, 2 * (H - R)]], content: [6, 4, 2 * W - 6, 2 * H - 4] });
    }
    // v103: the 2D stop icon (white rounded square, bus glyph) as a map image; colour 'x' = the plain dark one
    var BUS_D = (/ d="([^"]+)"/.exec(BUS_SVG) || [])[1] || '';
    function addStopImg(id) {
      var metro = id === 'v3stop-metro', color = metro ? TYPES[1].color : id.slice(7) === 'x' ? '#263238' : id.slice(7), S = 20;
      var img = canvas2(S, S, function (g) {
        g.fillStyle = '#fff'; rr(g, 0.5, 0.5, S - 1, S - 1, 6); g.fill();
        g.lineWidth = 2; g.strokeStyle = color; rr(g, 1.5, 1.5, S - 3, S - 3, 5); g.stroke();
        if (metro) { g.fillStyle = color; g.font = 'bold 13px sans-serif'; g.textAlign = 'center'; g.fillText('M', S / 2, 14.5); }
        else if (BUS_D && window.Path2D) { g.save(); g.translate(3.5, 3.5); g.scale(13 / 24, 13 / 24); g.fillStyle = color; g.fill(new Path2D(BUS_D)); g.restore(); }
      });
      m3.addImage(id, img, { pixelRatio: 2 });
    }
    function setSrc(id, data) { var s = m3 && m3.getSource(id); if (s) s.setData(data); }
    function addOverlays(sym) {
      // a small arrow ahead of each labelled vehicle, lying on the street in its direction
      m3.addImage('v3arrow', canvas2(10, 10, function (g) {
        g.beginPath(); g.moveTo(5, 0.8); g.lineTo(9.2, 9); g.lineTo(5, 7); g.lineTo(0.8, 9); g.closePath();
        g.fillStyle = '#263238'; g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.lineJoin = 'round'; g.stroke(); g.fill();
      }), { pixelRatio: 2 });
      // the tracked route's direction arrows (static here; they slide only in 2D)
      m3.addImage('v3chev', canvas2(14, 14, function (g) {
        g.lineCap = 'round'; g.lineJoin = 'round';
        g.beginPath(); g.moveTo(4, 3); g.lineTo(9.5, 7); g.lineTo(4, 11);
        g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 4; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
      }), { pixelRatio: 2 });
      ((builtStyle && builtStyle.layers) || m3.getStyle().layers || []).some(function (l) {
        var tf = l.layout && l.layout['text-font'];
        if (Array.isArray(tf) && tf.length && tf.every(function (x) { return typeof x === 'string'; }) && tf.some(function (x) { return /Bold/.test(x); })) { fontB = tf; return true; }
        return false;
      });
      // the tracked route: under the buildings (a building in front hides it, as it hides the street)
      var under = firstOf('fill-extrusion') || sym, U = ui;
      // Modelled roads and tracks: over the flat street lines, under the route lines, buildings and labels.
      // The street and rail lines they replace are hidden while the meshes cover the view (tunnels and paths stay).
      if (roadStore.available()) {
        try {
          roads = debug3d.tag(roadLayer({ id: 'v3-roads', minzoom: VIEW3D_ROAD_ZOOM - 1, budget: (IS_IOS ? 12 : 24) * 1048576,
            flat: m3.getStyle().layers.filter(function (l) {
              return l.type === 'line' && l['source-layer'] === 'transportation' && !/tunnel|path|pedestrian|ferry|pier|aeroway/.test(l.id);
            }).map(function (l) { return l.id; }) }), debug3d.P.ROADS);
          roads.setShown(roadBox.checked && debug3d.roads);
          m3.addLayer(roads, under);
        } catch (e) { roads = null; console.warn('3D roads failed:', e); }
      }
      ['v3-trk-tail', 'v3-trk-head', 'v3-trk-x'].forEach(function (id) { m3.addSource(id, { type: 'geojson', data: EMPTY }); });
      var caseW = ['interpolate', ['linear'], ['zoom'], 11, 5, 15, 12], lineW = ['interpolate', ['linear'], ['zoom'], 11, 3, 15, 7];
      var round = { 'line-cap': 'round', 'line-join': 'round' };
      m3.addLayer({ id: 'v3-trk-prev', type: 'line', source: 'v3-trk-x', filter: ['==', ['get', 'dash'], 1], layout: round,
        paint: { 'line-color': ['get', 'c'], 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 15, 6], 'line-dasharray': [0.1, 3] } }, under);
      ['tail', 'head'].forEach(function (p) {
        m3.addLayer({ id: 'v3-trk-case-' + p, type: 'line', source: 'v3-trk-' + p, layout: round, paint: { 'line-color': '#1a1a1a', 'line-opacity': 0.55, 'line-width': caseW } }, under);
      });
      ['tail', 'head'].forEach(function (p) {
        m3.addLayer({ id: 'v3-trk-line-' + p, type: 'line', source: 'v3-trk-' + p, layout: round, paint: { 'line-color': ['get', 'c'], 'line-opacity': 0.85, 'line-width': lineW } }, under);
      });
      m3.addLayer({ id: 'v3-trk-arrow', type: 'symbol', source: 'v3-trk-tail',
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 70 * U, 'icon-image': 'v3chev', 'icon-size': U, 'icon-allow-overlap': true, 'icon-ignore-placement': true } }, under);
      m3.addLayer({ id: 'v3-trk-end', type: 'circle', source: 'v3-trk-x', filter: ['==', ['get', 'end'], 1],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 4, 15, 7], 'circle-color': '#fff', 'circle-stroke-color': '#1a1a1a', 'circle-stroke-width': 3, 'circle-pitch-alignment': 'map' } }, under);
      // v102: the route to a place (the same lines as 2D: walks dotted pink, rides in the line's colour with a dark casing)
      m3.addSource('v3-rt', { type: 'geojson', data: EMPTY });
      m3.addLayer({ id: 'v3-rt-line', type: 'line', source: 'v3-rt', filter: ['==', ['get', 'd'], 0], layout: round,
        paint: { 'line-color': ['get', 'c'], 'line-opacity': ['get', 'o'],
                 'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['==', ['get', 'k'], 1], 5, 3], 15, ['case', ['==', ['get', 'k'], 1], 12, 7]] } }, under);
      m3.addLayer({ id: 'v3-rt-walk', type: 'line', source: 'v3-rt', filter: ['==', ['get', 'd'], 1], layout: round,
        paint: { 'line-color': ['get', 'c'], 'line-opacity': ['get', 'o'], 'line-width': 4, 'line-dasharray': [0.1, 2.2] } }, under);
      // the vehicles: over everything else on the map (only the markers are above them)
      m3.addSource('v3-veh', { type: 'geojson', data: EMPTY, buffer: 16 });
      var transport = m3.getStyle().layers.find(function (l) { return l['source-layer'] === 'transportation'; });
      railSource = transport && transport.source;
      railsDirty = true; railRefreshAt = 0; railNet.clear();
      listen('sourcedata', function (e) { if (e.sourceId === railSource) { railsDirty = true; fleetDirty=true; } });
      listen('moveend', function () { if (!selfMove) railsDirty = true; });
      // Trees: under the vehicles, depth-tested against the buildings.
      try { m3.addLayer(debug3d.tag(trees.layer({ id: 'v3-trees', budget: IS_IOS ? 6000 : 12000 }), debug3d.P.TREES)); } catch (e) { console.warn('3D trees failed:', e); }
      // Shop fronts on the ground floors: depth-tested against the walls they stand on, under trees and vehicles.
      try { m3.addLayer(debug3d.tag(shops.layer({ id: 'v3-shops', budget: IS_IOS ? 90000 : 180000 }), debug3d.P.SHOPS), m3.getLayer('v3-trees') ? 'v3-trees' : sym); } catch (e) { console.warn('3D shop fronts failed:', e); }
      // A device without instanced drawing cannot show the models; the stops, dots and the rest still need adding.
      try { m3.addLayer(debug3d.tag(vehicleModelLayer(function () { return drawn; }), debug3d.P.VEHICLES)); } catch (e) { reportAppError('Adding the 3D vehicle models', e); }
      // Soft rain and snow sit right below the transit stop icons and line-number badges so stops and vehicles stay readable.
      try { m3.addLayer(debug3d.tag(weatherParticles.layer({ id: 'v3-weather' }), debug3d.P.WEATHER)); } catch (e) { console.warn('3D weather particles failed:', e); }
      // v103: all stops (from street level, as in 2D; a searched line's stops at any zoom, in its colour).
      // Above the vehicle models and trees, so a bus or tram standing at a stop never hides its icon.
      m3.addSource('v3-stops', { type: 'geojson', data: EMPTY });
      m3.addLayer({ id: 'v3-stops', type: 'symbol', source: 'v3-stops',
        layout: { 'icon-image': ['get', 'img'], 'icon-size': stopSize([]), 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': stopOrder(null) } });
      var LZ = LABEL_ZOOM - 1, faded = function (a) { return ['case', ['==', ['get', 'pk'], 1], a, 1]; };
      var label = function (size) {
        return { 'text-field': ['get', 't'], 'text-font': fontB, 'text-size': size * U, 'text-offset': ['case', ['==', ['get', 'model'], 1], ['literal', [0, -LABEL_LIFT_PX / size]], ['literal', [0, 0]]], 'icon-image': ['concat', 'v3pill-', ['get', 'c']],
          'icon-text-fit': 'both', 'icon-text-fit-padding': [1 * U, 4 * U, 1 * U, 4 * U], 'text-allow-overlap': true, 'icon-allow-overlap': true,
          'text-ignore-placement': true, 'icon-ignore-placement': true, 'symbol-z-order': 'viewport-y' };
      };
      m3.addSource('v3-veh-far', { type: 'geojson', data: EMPTY, buffer: 16 });
      var dotPaint = { 'circle-radius': dotRadius([]), 'circle-color': ['get', 'c'], 'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.5, 'circle-opacity': faded(PARKED_OPACITY), 'circle-stroke-opacity': faded(PARKED_OPACITY), 'circle-pitch-alignment': 'map' };
      m3.addLayer({ id: 'v3-veh-far', type: 'circle', source: 'v3-veh-far', layout: { 'circle-sort-key': dotOrder(null) }, paint: dotPaint });
      m3.addLayer({ id: 'v3-veh-dot', type: 'circle', source: 'v3-veh', filter: ['==', ['get', 'm'], 0], maxzoom: LZ, layout: { 'circle-sort-key': dotOrder(null) }, paint: dotPaint });
      m3.addLayer({ id: 'v3-veh-dir', type: 'symbol', source: 'v3-veh', minzoom: LZ, filter: ['all', ['>=', ['get', 'b'], 0], ['==', ['get', 'model'], 0]],
        layout: { 'icon-image': 'v3arrow', 'icon-size': U, 'icon-rotate': ['get', 'b'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map',
          'icon-offset': [0, -17], 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
      // v99's route vehicles ("Board · 4 min"): bigger, ringed in pink, with their tag, at every zoom
      m3.addLayer({ id: 'v3-veh-ring', type: 'circle', source: 'v3-veh', filter: ['==', ['get', 'm'], 1],
        paint: { 'circle-radius': 17 * U, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#D6336C', 'circle-stroke-width': 3, 'circle-pitch-alignment': 'viewport' } });
      addNumberOverlay();
      var tag = label(10.5);
      tag['text-field'] = ['get', 'tag']; tag['icon-image'] = 'v3pill-#D6336C'; tag['text-offset'] = [0, 2.1];
      m3.addLayer({ id: 'v3-veh-tag', type: 'symbol', source: 'v3-veh', filter: ['==', ['get', 'm'], 1], layout: tag, paint: { 'text-color': '#fff' } });
      pointSnapshots = {};
      shown = []; vehDue = 0; rtSig = ''; dimNow = null;
      view3d.followChanged(following);
      render(false);          // the vehicles to show (fills `shown`)
      view3d.pathChanged();
      syncStops();
      applyTerrain();   // v103
    }

    // ---- v101: vehicles (15 times a second from v.pos; the tracked one is a marker moved every frame) ----
    var labelsBy = null;
    // Near vehicles (inside the clipped view, + 30 %) go to 'v3-veh' 15 times a second; the far ones, toward the
    // horizon, only as dots and twice a second ('v3-veh-far'), so a tilted view doesn't update the whole city 15×/s.
    var farDue = 0, farPending = false, farDrawn = [];
    // Keep snapshots per map instance. Compare geometry, styling and order so a
    // colour change or a disappearing vehicle still reaches the worker.
    var pointSnapshots = {};
    function submitPointSource(id, features, tolerance) {
      var snapshot = pointSnapshots[id], previous = snapshot ? snapshot.features : [];
      // Let small movements accumulate against the last submitted position.
      // Flush the exact endpoint within half a second, even at city zoom.
      if (snapshot && performance.now() - snapshot.at >= 500) tolerance = 0;
      var lngStep = tolerance ? tolerance.lng : 0, latStep = tolerance ? tolerance.lat : 0;
      if (previous.length === features.length && features.every(function (f, i) {
        var old = previous[i], a = f.geometry.coordinates, b = old.geometry.coordinates;
        if (Math.abs(a[0] - b[0]) > lngStep || Math.abs(a[1] - b[1]) > latStep) return false;
        for (var key in f.properties) if (f.properties[key] !== old.properties[key]) return false;
        return true;
      })) return;
      setSrc(id, { type: 'FeatureCollection', features: features });
      pointSnapshots[id] = { features: features, at: performance.now() };
    }
    // The heading of a vehicle's body on its trip shape: the chord between points 5 m behind and ahead of its
    // middle, so the body swings through a corner instead of snapping at each vertex of the shape.
    // These run every frame for every moving model: points go into kept arrays, never into new objects.
    var shapeBack = [0, 0], shapeAhead = [0, 0], shapeAt = [0, 0], shapeDeg = { deg: 0 };
    function shapeHeading(route, s) {
      pointLL(route, Math.max(0, s - 5), shapeBack);
      pointLL(route, Math.min(route.total, s + 5), shapeAhead);
      if (!(route.total > 0) || (shapeBack[0] === shapeAhead[0] && shapeBack[1] === shapeAhead[1])) { pointLL(route, s, shapeAt, shapeDeg); return shapeDeg.deg; }
      return bearingDeg(shapeBack, shapeAhead);
    }
    // Drawn headings ease toward their targets (one for a bus, three for an articulated model), so a new GPS
    // report or a junction turns the model over about half a second. Reversals and long gaps snap.
    // `targets` holds `count` headings in a scratch array; the eased ones stay in v.turn.h, which is returned and
    // which the vehicle's pose keeps as its sections.
    var MODEL_TURN_MS = 260;
    function easedHeadings(v, targets, count, now) {
      var state = v.turn, i;
      if (!state || state.h.length !== count || now - state.at > 1500) {
        state = v.turn = { h: new Array(count), at: now, moving: false };
        for (i = 0; i < count; i++) state.h[i] = targets[i];
        return state.h;
      }
      var share = 1 - Math.exp(-Math.max(0, now - state.at) / MODEL_TURN_MS);
      state.at = now; state.moving = false;
      for (i = 0; i < count; i++) {
        var d = ((targets[i] - state.h[i]) % 360 + 540) % 360 - 180;
        if (!Number.isFinite(d) || Math.abs(d) > 120) state.h[i] = targets[i];
        else {
          state.h[i] = (state.h[i] + d * share + 360) % 360;
          if (Math.abs(d) > 0.3) state.moving = true;
        }
      }
      return state.h;
    }
    function modelBearing(v) {
      var motion = v.mo, bearing = v.d.bearing;
      var roadVehicle = v.d.type === 3 || v.d.type === 11;
      if (roadVehicle && motion && motion.kind === 'line' && distM(motion.a, motion.b) > 3) {
        bearing = bearingDeg(motion.a, motion.b);
      } else {
        // A trip shape is ordered in the direction of service, even at a stop.
        var route = routeMetaFor(v.d);
        if (route && motion && motion.m === route) {
          bearing = shapeHeading(route, Number.isFinite(v.along) ? v.along : motion.s0);
        } else if (route) {
          // While waiting for a route motion plan, project once per GPS report.
          if (v.modelReport !== v.d || v.modelRoute !== route) {
            var projection = projectAlong(route, v.d.lat, v.d.lon, bearing, v.along);
            v.modelTangent = projection && projection.dist < 60 ? shapeHeading(route, projection.s) : null;
            v.modelReport = v.d;
            v.modelRoute = route;
          }
          if (Number.isFinite(v.modelTangent)) bearing = v.modelTangent;
        }
      }
      if (!Number.isFinite(bearing) && motion && motion.kind === 'line' && distM(motion.a, motion.b) > 3) {
        bearing = bearingDeg(motion.a, motion.b);
      }
      if (Number.isFinite(bearing)) {
        v.modelHeading = bearing;
        v.modelTrip = v.d.tripRef;
      }
      return v.modelTrip === v.d.tripRef ? v.modelHeading : null;
    }
    // Tram tracks (rail-snap.js): the road tiles' drawn centrelines while the road meshes cover the view, else the
    // street tiles' tram lines. `railHit` is a scratch result; a pose that animates on the rails keeps its own copy.
    var railSource, railsDirty = true, railRefreshAt = 0;
    var railNet = railNetwork(), railHit = railNet.hit(), turnTargets = [0, 0, 0], coveredAt = [0, 0];
    // The modelled vehicles of this fleet update and of the last one, by vehicle: two maps that swap.
    var modelPoses = new Map(), spareModelPoses = new Map();
    var roadRailVersion = -1;   // the road tiles' centreline version the rails were last built from, or -1
    function refreshRails(now) {
      // While the road meshes cover the view, trams follow the centrelines stored in the road tiles:
      // they sit exactly on the drawn rails and the street tiles are not queried.
      if (roads && roads.covers()) {
        var drawnRails = roadStore.centrelines();
        if (drawnRails.version === roadRailVersion) return;
        roadRailVersion = drawnRails.version;
        railNet.clear();
        drawnRails.lines.forEach(function (line) { if (line.kind === 0) railNet.addLine(line.points); });
        fleetDirty = true;
        return;
      }
      if (roadRailVersion !== -1) { roadRailVersion = -1; railsDirty = true; railRefreshAt = 0; }
      if (!railSource || !railsDirty || now < railRefreshAt) return;
      railsDirty = false;
      railRefreshAt = now + 350;
      railNet.clear();
      var tracks = m3.querySourceFeatures(railSource, { sourceLayer: 'transportation',
        filter: ['any', ['==', 'subclass', 'tram'], ['==', 'class', 'tram']] });
      tracks.forEach(function (track) {
        var g = track.geometry;
        var lines = g.type === 'MultiLineString' ? g.coordinates : g.type === 'LineString' ? [g.coordinates] : [];
        lines.forEach(railNet.addLine);
      });
    }
    // Metro trains under the covered sections ride the roofs' centre line, so they stay inside the canopy.
    var coveredMetro = railNetwork(), coveredHit = coveredMetro.hit();
    metroRoofSections.forEach(function (rows) {
      coveredMetro.addLine(rows.map(function (row) { return [(row[0]+row[2])/2, (row[1]+row[3])/2]; }));
    });
    function coveredMetroPosition(lon, lat, heading, out) {
      if (!coveredMetro.position(lon, lat, heading, null, 0, true, coveredHit) || angleDiff(heading, coveredHit.bearing) > 45) { out[0] = lon; out[1] = lat; return out; }
      var direction = toRad(coveredHit.bearing), east = M_PER_DEG*Math.cos(toRad(lat));
      var dx = (lon-coveredHit.lng)*east, dy = (lat-coveredHit.lat)*M_PER_DEG;
      // Keep the longitudinal motion through each portal. Blend out onto the timetable path.
      var along = dx*Math.sin(direction) + dy*Math.cos(direction);
      var cross = dx*Math.cos(direction) - dy*Math.sin(direction);
      var blend = Math.min(1, Math.max(0, (40-Math.abs(along))/30),
        Math.max(0, (32-Math.abs(cross))/10));
      var shift = (1.65-cross)*blend;
      out[0] = lon + shift*Math.cos(direction)/east; out[1] = lat - shift*Math.sin(direction)/M_PER_DEG;
      return out;
    }
    function vehicleAnchor(v) {
      var pose = modelPoses.get(v);
      return pose ? pose.c : [v.pos[1], v.pos[0]];
    }
    // Use the same carriage pivots as the tram mesh, measured along the metro trip: rear, middle and front section
    // headings into out[0..2].
    var METRO_OFFSETS = [-vehicleModelEndUnits, -vehicleModelPivotUnits, vehicleModelPivotUnits, vehicleModelEndUnits];
    var metroAt = [[0, 0], [0, 0], [0, 0], [0, 0]], metroDeg = [{ deg: 0 }, { deg: 0 }, { deg: 0 }, { deg: 0 }];
    function metroHeadings(v, out) {
      var plan = v.d.metroPlan, path = plan.m, center = Number.isFinite(v.along) ? v.along : plan.s0, i;
      for (i = 0; i < 4; i++) pointLL(path, Math.max(0, Math.min(path.total, center + METRO_OFFSETS[i] * vehicleModelMetresPerUnit)), metroAt[i], metroDeg[i]);
      for (i = 0; i < 3; i++) {
        var a = metroAt[i], b = metroAt[i + 1];
        out[i] = a[0] === b[0] && a[1] === b[1] ? metroDeg[i].deg : bearingDeg(a, b);
      }
      return out;
    }
    // A line-number badge, drawn once per look. A vehicle keeps its last badge (badge3, badgeBig3 when hovered), so
    // most frames find it without building the cache key.
    function numberBadge(pose, ratio, cache, big) {
      var v = pose.vehicle, held = big ? v.badgeBig3 : v.badge3;
      if (held && held.number === pose.number && held.color === pose.color && held.ink === pose.ink && held.m === pose.m && held.ui === ui && held.ratio === ratio) return held;
      var key = [pose.number,pose.color,pose.ink,pose.m,ui,ratio,big ? 1 : 0].join('|'), badge = cache.get(key);
      if (!badge) {
        var u=ui*(big ? HOVER_GROW : 1), size=(pose.m ? 14 : 11)*u, h=size+6*u, pad=2*u;
        var canvas=document.createElement('canvas'), ctx=canvas.getContext('2d');
        var font='bold '+size+'px sans-serif';
        ctx.font=font;
        var w=Math.max(h,ctx.measureText(pose.number).width+10*u);
        canvas.width=Math.ceil((w+2*pad)*ratio);
        canvas.height=Math.ceil((h+2*pad)*ratio);
        ctx.scale(ratio,ratio);
        ctx.font=font; ctx.textAlign='center'; ctx.textBaseline='middle';
        rr(ctx,pad,pad,w,h,6*u);
        ctx.fillStyle=pose.color; ctx.fill();
        ctx.lineWidth=(big ? 2.5 : 1.5)*ui; ctx.strokeStyle='#fff'; ctx.stroke();
        ctx.fillStyle=pose.ink; ctx.fillText(pose.number,pad+w/2,pad+h/2);
        badge={canvas:canvas,width:canvas.width/ratio,height:canvas.height/ratio,number:pose.number,color:pose.color,ink:pose.ink,m:pose.m,ui:ui,ratio:ratio};
        if (cache.size >= 256) cache.delete(cache.keys().next().value);
        cache.set(key,badge);
      }
      if (big) v.badgeBig3 = badge; else v.badge3 = badge;
      return badge;
    }
    function poseGrow(pose) { return hov.cur || hov.prev ? hoverGrow('v:' + pose.k) : 0; }
    // The line numbers over the vehicles, on a canvas above the map. Projected on the frame MapLibre actually paints
    // (camera-only moves included) through its pixel matrix, without a Point per label. The canvas is cleared and
    // drawn again only when a label moved by half a pixel or more, or its look, hover or the label set changed.
    function addNumberOverlay() {
      var map3 = m3, base = map3.getCanvas(), canvas = document.createElement('canvas');
      canvas.className = 'v3-vehicle-numbers';
      canvas.setAttribute('aria-hidden', 'true');
      base.after(canvas);
      var g = canvas.getContext('2d'), painted = false, badges = new Map();
      var sx = new Float64Array(0), sy = sx, sg = sx, sa = sx, lastX = sx, lastY = sx, lastG = sx, lastA = sx;
      var lastPose = [], lastNumber = [], lastColor = [], lastCount = -1, lastW = 0, lastH = 0, onTop = new Int32Array(0);
      function grow(n) {
        sx = new Float64Array(n); sy = new Float64Array(n); sg = new Float64Array(n); sa = new Float64Array(n);
        lastX = new Float64Array(n); lastY = new Float64Array(n); lastG = new Float64Array(n); lastA = new Float64Array(n);
        onTop = new Int32Array(n); lastCount = -1;
      }
      function paint(i, ratio) {
        var pose = numberPoses[i], x = sx[i], y = sy[i], grown = sg[i];
        if (x < -60 || y < -30 || x > lastW + 60 || y > lastH + 30) return;
        // hovered (as 2D's .pill:hover): drawn from the crisp 1.3x badge, scaled while it grows or shrinks
        var badge=numberBadge(pose,ratio,badges,grown > 0), s = grown > 0 ? (1 + (HOVER_GROW - 1) * grown) / HOVER_GROW : 1;
        g.globalAlpha=sa[i];
        if (grown > 0) { g.shadowColor = 'rgba(0,0,0,' + (0.5 * grown).toFixed(3) + ')'; g.shadowBlur = 10 * ui * grown; g.shadowOffsetY = 3 * ui * grown; }
        g.drawImage(badge.canvas,x-badge.width*s/2,y-badge.height*s/2,badge.width*s,badge.height*s);
        if (grown > 0) { g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0; }
      }
      listen('render', function () {
        if (map3 !== m3) return;
        if (!debug3d.overlay) {   // switched off in the 3D debug HUD
          if (painted) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); painted = false; lastCount = -1; }
          return;
        }
        if (!painted && !numberPoses.length) return;
        var t0 = debug3d.clock();
        if (canvas.width !== base.width) { canvas.width = base.width; lastCount = -1; }   // resizing clears the canvas
        if (canvas.height !== base.height) { canvas.height = base.height; lastCount = -1; }
        var width = base.clientWidth, height = base.clientHeight, n = numberPoses.length, i;
        if (!width || !height) return;
        if (sx.length < n) grow(n * 2 + 16);
        var tr = map3.transform, pm = tr && tr.pixelMatrix, world = tr && tr.worldSize, exact = !!map3.getTerrain() || !pm;
        var changed = n !== lastCount || width !== lastW || height !== lastH;
        for (i = 0; i < n; i++) {
          var pose = numberPoses[i], c = pose.c, x, y;
          if (exact) { var point = map3.project(c); x = point.x; y = point.y; }
          else {
            var mx = (180 + c[0]) / 360 * world, my = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + c[1] * Math.PI / 360))) / 360 * world;
            var w = pm[3] * mx + pm[7] * my + pm[15];
            x = (pm[0] * mx + pm[4] * my + pm[12]) / w; y = (pm[1] * mx + pm[5] * my + pm[13]) / w;
          }
          if (pose.model) y -= LABEL_LIFT_PX * ui;
          sx[i] = x; sy[i] = y; sg[i] = poseGrow(pose); sa[i] = pose.m ? 1 : pose.opacity;
          if (!changed && (lastPose[i] !== pose || Math.abs(x - lastX[i]) >= 0.5 || Math.abs(y - lastY[i]) >= 0.5 || sg[i] !== lastG[i] ||
              sa[i] !== lastA[i] || pose.number !== lastNumber[i] || pose.color !== lastColor[i])) changed = true;
        }
        if (changed) {
          for (i = 0; i < n; i++) {
            lastX[i] = sx[i]; lastY[i] = sy[i]; lastG[i] = sg[i]; lastA[i] = sa[i];
            lastPose[i] = numberPoses[i]; lastNumber[i] = numberPoses[i].number; lastColor[i] = numberPoses[i].color;
          }
          for (i = n; i < lastPose.length; i++) lastPose[i] = null;   // hold no vehicle that left
          lastCount = n; lastW = width; lastH = height;
          g.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
          g.clearRect(0, 0, width, height);
          painted = n > 0;
          var ratio = canvas.width / width, raised = 0;
          for (i = 0; i < n; i++) { if (sg[i] > 0) onTop[raised++] = i; else paint(i, ratio); }
          for (i = 0; i < raised; i++) paint(onTop[i], ratio);
        }
        debug3d.cpu(debug3d.C.OVERLAY, t0);
      });
    }
    var numberPoses = [], fleetDirty = true, nearMoving = false;
    view3d.vehicleSceneChanged = function () { fleetDirty=true; farDue=0; };
    // Between fleet updates, every frame: the labelled vehicles in view move along their motion plans, models along
    // the rails or the metro path. Nothing here allocates: poses, rails and headings are updated in place.
    function advanceVehicles(frameTime) {
      var repaint = false, now = performance.now(), version = railNet.version();
      for (var p = 0; p < numberPoses.length; p++) {
        var pose = numberPoses[p], v = pose.vehicle;
        if (!pose.animate || !movingVehicles.has(v)) continue;
        var pos = posAt(v, frameTime);
        if (pos[0] === pose.lat && pos[1] === pose.lon && !(v.turn && v.turn.moving)) continue;
        pose.lat = pos[0]; pose.lon = pos[1];
        var heading = pose.model ? modelBearing(v) : null, count = 1;
        if (pose.rail) {
          if (pose.railVersion !== version) continue;   // the tracks were rebuilt: the next fleet update snaps again
          if (!railNet.position(pose.lon, pose.lat, heading, pose.localRails, pose.localCount, false, railHit)) continue;   // the fleet update will reacquire a track or show the marker
          if (railHit.fwd !== pose.rail.fwd || railHit.bwd !== pose.rail.bwd) pose.localCount = railNet.local(railHit, pose.localRails);
          railNet.copy(railHit, pose.rail);
          railNet.headings(pose.rail, v, vehicleModelMetresPerUnit, turnTargets); count = 3;
          pose.bearing = turnTargets[1];
          pose.c[0] = pose.rail.lng; pose.c[1] = pose.rail.lat;
        } else if (pose.model && v.d.metroPlan) {
          metroHeadings(v, turnTargets); count = 3;
          pose.bearing = turnTargets[1];
          coveredMetroPosition(pose.lon, pose.lat, pose.bearing, pose.c);
        } else {
          pose.bearing = pose.sections ? pose.sections[1] : heading;
          if (pose.sections) { turnTargets[0] = pose.sections[0]; turnTargets[1] = pose.sections[1]; turnTargets[2] = pose.sections[2]; count = 3; }
          pose.c[0] = pose.lon; pose.c[1] = pose.lat;
        }
        if (pose.model && Number.isFinite(pose.bearing)) {
          if (count === 1) turnTargets[0] = pose.bearing;
          var eased = easedHeadings(v, turnTargets, count, now);
          if (count === 3) { pose.sections = eased; pose.bearing = eased[1]; } else pose.bearing = eased[0];
        }
        repaint = true;
      }
      if (repaint) m3.triggerRepaint();
    }
    // Each vehicle keeps one pose object from update to update (v.pose3): the drawn, labelled and modelled lists hold
    // these, so a fleet update writes into them instead of building new ones. GeoJSON features are still new: the
    // source compares them with the ones it last submitted.
    var buildTick = 0;
    function buildVeh(frameTime) {
      if (!m3 || !m3.getSource('v3-veh')) return;
      var t0 = performance.now(), nb = view3d.bounds(0.3), b = m3.getBounds(), now = performance.now(), doFar = now >= farDue;
      var s = nb.getSouth(), n = nb.getNorth(), w = nb.getWest(), e = nb.getEast(), feats = [], far = [];
      var fs = b.getSouth(), fn = b.getNorth(), fw = b.getWest(), fe = b.getEast();
      buildTick++;
      drawn.length = 0; numberPoses.length = 0; nearMoving = false;
      if (doFar) { farDue = now + 500; farPending=false; farDrawn = []; }
      var close = vehicleModelBox.checked && m3.getZoom() >= vehicleModelZoom;
      var previousPoses = modelPoses, repaint = false;
      modelPoses = spareModelPoses; modelPoses.clear(); spareModelPoses = previousPoses;

      function add(v) {
        if (!v || !v.pos || v.seen3 === buildTick) return;
        var model = close && !!vehicleMeshes[vehicleMeshType(v.d.type)];
        if (v === selected && !model) return;
        v.seen3 = buildTick;
        var d = v.d, rv = routeVeh[d.key], la = v.pos[0], lo = v.pos[1];
        if (v !== selected && !rv && !labelsBySearch && (la < s || la > n || lo < w || lo > e)) {   // (a search's few vehicles: all labelled)
          if (doFar && la >= fs && la <= fn && lo >= fw && lo <= fe) {
            far.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lo, la] }, properties: { k: d.key, c: d.color, pk: v.parked ? 1 : 0 } });
            farDrawn.push({ k: d.key, c: [lo, la], m: false });
          }
          return;
        }
        model = model && !!availableVehicleMesh(vehicleMeshType(d.type));
        var numbered = rv || labelsBySearch || m3.getZoom() >= LABEL_ZOOM - 1;
        var animate = numbered && (v === selected || (la >= s && la <= n && lo >= w && lo <= e));
        if (movingVehicles.has(v)) nearMoving = true;
        if (animate && movingVehicles.has(v)) {
          posAt(v, frameTime);
          la = v.pos[0]; lo = v.pos[1];
        }
        var heading = model ? modelBearing(v) : null, count = 1, rail = false;
        model = model && Number.isFinite(heading);
        if (v === selected && !model) return;
        if (model && d.type === 0) {
          refreshRails(now);
          if (railNet.position(lo, la, heading, null, 0, false, railHit)) {
            lo = railHit.lng; la = railHit.lat;
            railNet.headings(railHit, v, vehicleModelMetresPerUnit, turnTargets); count = 3; rail = true;
            heading = turnTargets[1];
          } else {
            model = false;
            if (v === selected) return;
          }
        }
        if (model && d.metroPlan) {
          metroHeadings(v, turnTargets); count = 3;
          heading = turnTargets[1];
          coveredMetroPosition(lo, la, heading, coveredAt);
          lo = coveredAt[0]; la = coveredAt[1];
        }
        var sections;
        if (model) {
          if (count === 1) turnTargets[0] = heading;
          var eased = easedHeadings(v, turnTargets, count, now);
          if (count === 3) { sections = eased; heading = eased[1]; } else heading = eased[0];
        }
        var ink = inkOf[d.color] || (inkOf[d.color] = lineTones(d.color).ink);
        var pose = v.pose3 || (v.pose3 = { c: [0, 0], rail: null, railHit: railNet.hit(), railVersion: -1, localRails: [], localCount: 0 });
        var had = previousPoses.get(v) === pose, oldLo = pose.c[0], oldLa = pose.c[1], oldBearing = pose.bearing;
        pose.k = d.key; pose.c[0] = lo; pose.c[1] = la; pose.m = !!rv; pose.type = d.type; pose.color = d.color;
        pose.bearing = heading; pose.sections = sections; pose.model = model; pose.rail = null;
        pose.opacity = (dimNow && !rv && v !== selected ? VEH_DIM : 1) * (v.parked ? 0.6 : 1);
        drawn.push(pose);
        if (numbered) {
          pose.vehicle = v; pose.number = typeof d.shown === 'string' ? d.shown : String(d.shown); pose.ink = ink;
          pose.animate = animate; pose.lat = v.pos[0]; pose.lon = v.pos[1];
          numberPoses.push(pose);
        }
        if (model) {
          if (!had || lo !== oldLo || la !== oldLa || heading !== oldBearing) repaint = true;
          if (rail && animate) {
            pose.rail = railNet.copy(railHit, pose.railHit); pose.railVersion = railNet.version();
            pose.localCount = railNet.local(pose.rail, pose.localRails);
          }
          modelPoses.set(v, pose);
        }
        if (model && !rv) return; // Mesh, canvas label and tap target already use the pose.
        feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lo, la] },
          properties: { k: d.key, model: model ? 1 : 0, c: d.color, ink: ink, t: String(d.shown), b: typeof d.bearing === 'number' && !v.parked ? Math.round(d.bearing) : -1,
                        pk: v.parked ? 1 : 0, m: rv ? 1 : 0, tag: rv ? rv.tag : '' } });
      }
      for (var i = 0; i < shown.length; i++) add(shown[i]);
      for (var k in routeVeh) add(vehicles[k]);
      add(selected);
      if (repaint || previousPoses.size !== modelPoses.size) m3.triggerRepaint();
      var halfPixel = 180 / (512 * Math.pow(2, m3.getZoom()));
      var tolerance = { lng: halfPixel, lat: halfPixel * Math.cos(toRad(m3.getCenter().lat)) };
      if (debug3d.vehData) {   // the 3D debug HUD can pause the layer updates
        submitPointSource('v3-veh', feats, tolerance);
        if (doFar) submitPointSource('v3-veh-far', far, tolerance);
      }
      vehN = drawn.length; farN = farDrawn.length;
      hoverRecheck();
      vehMs.push(performance.now() - t0);
      if (vehMs.length > 100) vehMs.shift();
      // a search that leaves few vehicles labels them at any zoom (LABEL_MAX), as in 2D
      if (labelsBy !== labelsBySearch) {
        labelsBy = labelsBySearch;
        m3.setLayoutProperty('v3-veh-dot', 'visibility', labelsBy ? 'none' : 'visible');
        m3.setLayerZoomRange('v3-veh-dir', labelsBy ? 0 : LABEL_ZOOM - 1, 24);
      }
    }
    view3d.feedChanged = function (list) { shown = list || []; fleetDirty=true; vehDue = 0; farDue = 0; };
    view3d.drawn = function () { return drawn; };
    view3d.numbered = function () { return numberPoses; };   // the labelled poses (tests and the debug HUD)
    function trackFrame() {
      var v = selected;
      if (!v || !v.pos) { if (trkMk) { trkMk.remove(); trkMk = null; } return; }
      var at = vehicleAnchor(v);
      if (!trkMk || trkMk._v !== v) {
        if (trkMk) trkMk.remove();
        var e = mkEl('veh', '', 7);
        e.addEventListener('click', function (ev) { ev.stopPropagation(); if (selected) openVeh(selected); });
        // exact (fractional) position, as the tracked vehicle in 2D (v90): rounded, it crept and jumped 1 px
        trkMk = screenMarker(e, at, true);
        trkMk._v = v; trkMk._k = '';
      }
      var k = iconKey(v.d);
      if (k !== trkMk._k) { trkMk._k = k; trkMk.getElement().innerHTML = iconFor(v.d).options.html; }
      trkMk.getElement().hidden = m3.getZoom() >= vehicleModelZoom && modelPoses.has(v);
      var atMarker = trkMk.getLngLat();
      if (atMarker.lng === at[0] && atMarker.lat === at[1]) return;
      trkMk.setLngLat(at);
      if (pop && popKind === 'veh' && popRef === v) pop.setLngLat(at);
    }
    view3d.selectChanged = function () {
      fleetDirty=true; vehDue = 0;
      if (pop && popKind === 'veh' && popRef !== selected) closePop();
    };
    // A tap: the closest drawn vehicle within reach wins (as on the 2D map): 12 px around a dot, the size of its
    // label when labels show. Worked out from the drawn positions, not queryRenderedFeatures: on a symbol layer
    // whose data changes 15 times a second, MapLibre 4.7 can throw "feature index out of bounds" there.
    // a vehicle under point p; with skipBodies only its marker or number counts, not a 3D model's body
    // `tight`: only a pointer on the dot itself (the zoomed-out landmark lift uses it, so a nearby dot does not block)
    function vehAtPoint(p, skipBodies, tight) {
      var lbl = labelsBySearch || viewZoom() >= LABEL_ZOOM, best = null, bd = Infinity;
      var all = drawn.concat(farDrawn);
      for (var i = 0; i < all.length; i++) {
        var f = all[i], q = m3.project(f.c), dx = Math.abs(q.x - p.x), dy = Math.abs(q.y - p.y);
        var rx = f.m ? 26 * ui : lbl ? 18 * ui : 12, ry = f.m ? 16 * ui : lbl ? 12 * ui : 12;
        if (tight) { rx = Math.min(rx, 5 * ui); ry = Math.min(ry, 5 * ui); }
        if (f.model) {
          var length = (vehicleMeshType(f.type) === 0 ? 10.5 : 6) * vehicleModelMetresPerUnit;
          var h = toRad(f.bearing), lon = length*Math.sin(h)/(M_PER_DEG*Math.cos(toRad(f.c[1]))), lat = length*Math.cos(h)/M_PER_DEG;
          var front = m3.project([f.c[0]+lon, f.c[1]+lat]), rear = m3.project([f.c[0]-lon, f.c[1]-lat]);
          var vx = front.x-rear.x, vy = front.y-rear.y;
          var t = Math.max(0, Math.min(1, ((p.x-rear.x)*vx+(p.y-rear.y)*vy)/(vx*vx+vy*vy || 1)));
          var bodyDistance = Math.hypot(p.x-rear.x-t*vx, p.y-rear.y-t*vy);
          var labelPoint = q;
          var labelHit = Math.abs(labelPoint.x - p.x) <= rx && Math.abs(labelPoint.y - LABEL_LIFT_PX * ui - p.y) <= ry;
          if (!labelHit && (skipBodies || bodyDistance > 18 * ui)) continue;
          dx = labelHit ? Math.abs(labelPoint.x - p.x) : bodyDistance; dy = 0;
        } else if (dx > rx || dy > ry) continue;
        var d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = f.k; }
      }
      return best !== null ? vehicles[best] || null : null;
    }
    // a vehicle's card: phones in the bottom sheet (as in 2D), PC on the 3D map, following the vehicle
    function openVeh(v, noFocus) {
      if (!m3 || !v) return;
      if (selected !== v) select(v);
      if (noFocus) { openPop('veh', v); return; }
      closePop();
      closeSheet();
      // the vehicle and its card together in the middle of the free map area (as v100's card in 2D)
      focusOn(v.pos ? vehicleAnchor(v).slice().reverse() : [v.d.lat, v.d.lon], null, vpTargetY(vpFreeBottom(), vehPopupSize(v).h), function () {
        if (view3d.on && selected === v) openPop('veh', v);
      });
    }
    // screen px the open 3D card takes below the vehicle (0 when none): the gap, the pointer and the card
    function cardRoom3() {
      var el = pop && popKind === 'veh' && pop.getElement();
      return el ? Math.round(VP_GAP * ui) + el.offsetHeight : 0;
    }
    view3d.cardEl = function () { var el = pop && popKind === 'veh' && pop.getElement(); return el ? el.querySelector('.maplibregl-popup-content') : null; };
    var cardEdgeTimer = 0;
    view3d.openVeh = openVeh;
    view3d.popOf = function () { return pop && popKind === 'veh' ? popRef : null; };
    view3d.popStop = function () { return pop && popKind === 'stop' ? popRef : null; };
    view3d.closePop = function () { closePop(); };

    // ---- v102: cameras that follow (a vehicle, your location) ----
    // Heading-up: the vehicle sits in the lower third of the free map area and the road it is about to drive fills the
    // screen ahead of it. The direction is taken from the route ahead (as 2D's look-ahead), eased over LOOK_EASE_MS and
    // never faster than VIEW3D_TURN_DEG_S, so it doesn't swing at corners. The centre locks on with 2D's "offset decay"
    // (FOLLOW_TAU): it moves with the subject every frame and only the gap left from a start, a zoom or a drag shrinks.
    // where the finger / mouse went down: a "tap" that ends more than 6 px away was a drag, not a tap
    var downXY = null;
    function pointerOn(e) {
      pointerDown = true;
      var t = e && e.touches && e.touches[0] ? e.touches[0] : e;
      downXY = t && typeof t.clientX === 'number' ? [t.clientX, t.clientY] : null;
    }
    function pointerOff(e) { if (!(e && e.touches && e.touches.length)) pointerDown = false; }
    // someone is moving the map: a finger or the mouse is down, or one of MapLibre's gestures (wheel, pinch, glide) runs
    function userBusy() {
      if (pointerDown || userMoving) return true;
      try { return m3.scrollZoom.isActive() || m3.dragPan.isActive() || m3.touchZoomRotate.isActive() || m3.dragRotate.isActive() || m3.touchPitch.isActive(); } catch (e) { return false; }
    }
    function selfJump(o) { selfMove = true; try { m3.jumpTo(o); } finally { selfMove = false; } }
    // padding that puts the camera's centre at screen height y
    function padAt(y) {
      var H = m3.getCanvas().clientHeight;
      return { pad: y >= H / 2 ? { top: 2 * y - H, bottom: 0, left: 0, right: 0 } : { top: 0, bottom: H - 2 * y, left: 0, right: 0 }, y: y };
    }
    // where the followed vehicle goes: the lower third of the free map area heading-up, the middle north-up; with its
    // card open, the vehicle and the card together in the middle (v100's vpTargetY), the card below it
    function followY() {
      var room = cardRoom3(), H = m3.getCanvas().clientHeight;
      if (room) return vpTargetY(vpFreeBottom(), room);
      var top = freeTop(), bottom = Math.min(H, freeBottom());
      return top + (bottom - top) * (headingUp ? 0.67 : 0.5);
    }
    function freePad(share) { var H = m3.getCanvas().clientHeight, top = freeTop(), bottom = Math.min(H, freeBottom()); return padAt(top + (bottom - top) * share); }
    function turnToward(b, target, dt, tau) {
      var d = ((target - b) % 360 + 540) % 360 - 180, step = d * (1 - Math.exp(-dt / tau)), cap = VIEW3D_TURN_DEG_S * dt / 1000;
      return b + Math.max(-cap, Math.min(cap, step));
    }
    function vehBearing(v) {
      var m = routeMetaFor(v.d);
      if (m && v.mo && v.mo.kind === 'route' && v.mo.m === m && typeof v.along === 'number') {
        var c = m3.getCenter(), mpp = MPP_Z0 * Math.cos(toRad(c.lat)) / Math.pow(2, m3.getZoom() + 1);
        var lead = Math.max(40, Math.min(500, LOOK_AHEAD * Math.min(m3.getCanvas().clientWidth, freeBottom() - freeTop()) * mpp * 1.4));
        var ahead = pointAt(m, Math.min(m.total, v.along + lead)).ll;
        if (distM(v.pos, ahead) > 8) return bearingDeg(v.pos, ahead);
      }
      return typeof v.d.bearing === 'number' && !v.parked ? v.d.bearing : null;
    }
    function lockOn(st, ll, y, bearing, dt, tau, zStep) {
      var fp = padAt(y), center = m3.getCenter(), padding = m3.getPadding(), oldZ = m3.getZoom();
      var nextZ = zStep ? zStep.zoom - 1 : oldZ;
      if (!st.off) { var c = m3.unproject([m3.getCanvas().clientWidth / 2, fp.y]); st.off = [c.lng - ll[0], c.lat - ll[1]]; }
      else if (zStep) { var s = Math.pow(2, oldZ - nextZ); st.off[0] *= s; st.off[1] *= s; }
      var k = reduceMotion ? 0 : Math.exp(-dt / tau);
      st.off[0] *= k; st.off[1] *= k;
      var lng = ll[0] + st.off[0], lat = ll[1] + st.off[1];
      var quarterPixel = 90 / (512 * Math.pow(2, nextZ));
      if (!zStep &&
          Math.abs(center.lng - lng) < quarterPixel &&
          Math.abs(center.lat - lat) < quarterPixel * Math.cos(toRad(lat)) &&
          Math.abs(m3.getBearing() - bearing) < 0.005 &&
          Math.abs(padding.top - fp.pad.top) < 0.1 && Math.abs(padding.bottom - fp.pad.bottom) < 0.1) return;
      var jump = { center: [lng, lat], bearing: bearing, padding: fp.pad };
      if (zStep) jump.zoom = nextZ;
      selfJump(jump);
    }
    function followCam3() {
      var v = selected;
      if (!following || followHold || !v || !v.pos || camBusy || userBusy() || !ready) {
        fc.off = null; fc.at = 0;
        if (pointerDown || userMoving) { if (typeof followZoomCancel === 'function') followZoomCancel(); }
        return;
      }
      var now = performance.now(), dt = fc.at ? Math.min(FRAME_DT_MAX_MS, now - fc.at) : FRAME_DT_FIRST_MS;   // (the cap: slow phones still ease at the right speed)
      fc.at = now;
      var b = m3.getBearing(), tb = headingUp ? vehBearing(v) : 0;
      if (!manualVehicleBearing && tb !== null) b = turnToward(b, tb, dt, LOOK_EASE_MS);
      var zStep = typeof followZoomStep === 'function' ? followZoomStep(m3.getZoom() + 1, dt) : null;
      lockOn(fc, vehicleAnchor(v), followY(), b, dt, FOLLOW_TAU, zStep);
      if (zStep && zStep.done) { render(false); routeTagsByZoom(); }
    }
    // your location: heading-up while you walk (compass, or the GPS direction); standing, it rests while the dot stays
    // within ME_DEAD_PX of the middle, as in 2D
    function locCam3() {
      var sh = loc.show;
      if (!loc.follow || following || loc.camHold || camBusy || userBusy() || !ready || !sh || (loc.state !== 'on' && loc.state !== 'wait')) { lc.off = null; lc.at = 0; return; }
      var now = performance.now(), dt = lc.at ? Math.min(FRAME_DT_MAX_MS, now - lc.at) : FRAME_DT_FIRST_MS, t = Date.now();
      lc.at = now;
      var ll = [sh.ll.lng, sh.ll.lat], moving = meSpeed() >= 1, b = m3.getBearing();
      var fresh = loc.heading !== null && (t - loc.compassAt < COMPASS_LIVE_MS || (loc.headingSrc === 'gps' && t - loc.headingAt < GPS_HEADING_FRESH_MS));
      if (moving && headingUp && fresh) b = turnToward(b, loc.heading, dt, 800);
      if (moving) { lc.rest = false; lockOn(lc, ll, freePad(0.5).y, b, dt, ME_TAU); return; }
      lc.off = null;
      var fp = freePad(0.5), p = m3.project(ll), cx = m3.getCanvas().clientWidth / 2, gap = Math.sqrt((p.x - cx) * (p.x - cx) + (p.y - fp.y) * (p.y - fp.y));
      if (lc.rest && gap <= ME_DEAD_PX) return;
      lc.rest = gap < 0.5;
      if (lc.rest) return;
      var c = m3.unproject([cx, fp.y]), k = reduceMotion ? 1 : 1 - Math.exp(-dt / ME_RECENTRE_MS);
      selfJump({ center: [c.lng + (ll[0] - c.lng) * k, c.lat + (ll[1] - c.lat) * k], bearing: b, padding: fp.pad });
    }
    function refreshNorth() {
      var sub = following || (loc && loc.follow), a = northBox.querySelector('a');
      northBox.classList.toggle('hu', !!(sub && headingUp && !manualVehicleBearing));
      var tip = sub ? (headingUp ? t('Heading up (tap for north up)') : t('North up (tap for heading up)')) : t('North up');
      if (following && manualVehicleBearing) tip = headingUp ? t('Free rotation (tap to resume heading up)') : t('Free rotation (tap to resume north up)');
      if (a.title !== tip) { a.title = tip; a.setAttribute('aria-label', tip); }
    }
    view3d.refreshNorth = refreshNorth;
    view3d.followChanged = function (on) {
      manualVehicleBearing = false;
      fc.off = null; fc.at = 0;
      refreshNorth();
    };
    // Follow switched on from a stop's list: the flight lands where the vehicle will be, already heading-up
    view3d.flyFollow = function (v) {
      if (!m3 || !v || !v.pos) return;
      var dur = reduceMotion ? 0 : 900, at = predictedPosition(v, motionClock() + dur), b = headingUp ? vehBearing(v) : 0;
      fc.off = null;
      cam({ center: [at[1], at[0]], bearing: b === null ? m3.getBearing() : b, padding: padAt(followY()).pad, duration: dur }, false);
    };
    // a route to a place: fitted and turned so it runs from you (bottom) up to the place (top); the tilt stays
    view3d.fitRoute = function (pts, me, p, tl, br) {
      if (!m3) return;
      var b = L.latLngBounds(pts), bear = bearingDeg([me.lat, me.lng], [p.lat, p.lon]), cv = m3.getCanvas();
      // phones: the panel and the route sheet can leave less room than MapLibre accepts (it then returns nothing):
      // shrink the margins to keep at least 80 px of map, and if it still can't fit, just turn and centre
      var pad = { top: tl[1], left: tl[0], bottom: br[1], right: br[0] }, H = cv.clientHeight, W = cv.clientWidth;
      if (pad.top + pad.bottom > H - 80) { var ky = (H - 80) / (pad.top + pad.bottom); pad.top *= ky; pad.bottom *= ky; }
      if (pad.left + pad.right > W - 80) { var kx = (W - 80) / (pad.left + pad.right); pad.left *= kx; pad.right *= kx; }
      var c = null;
      try { c = m3.cameraForBounds([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]], { padding: pad, maxZoom: 16, bearing: bear }); } catch (e) {}
      var mid = b.getCenter();
      cam(c ? { center: c.center, zoom: c.zoom, bearing: bear, padding: PAD0, duration: 800 } : { center: [mid.lng, mid.lat], bearing: bear, padding: PAD0, duration: 800 }, true);
    };
    // the route's lines and tags, mirrored from the 2D route layer whenever it changes (checked 3 times a second)
    function routePoll(now) {
      if (now - rtAt < 300 || !m3.getSource('v3-rt')) return;
      rtAt = now;
      var sig = '', dim = mapEl.classList.contains('rt-dim');
      routeLayer.eachLayer(function (l) { sig += L.stamp(l) + ','; });
      if (savedPlaces.destinationLine) { var d0 = savedPlaces.destinationLine.getLatLngs()[0]; sig += 'd' + d0.lat.toFixed(6) + ',' + d0.lng.toFixed(6); }
      if (sig !== rtSig) { rtSig = sig; syncRoute(); }
      if (dim !== dimNow) { dimNow = dim; fleetDirty=true; applyDim(dim); }
      mapEl.classList.toggle('rt-far', viewZoom() < ROUTE_TAG_ZOOM);
    }
    function syncRoute() {
      var feats = [], seen = {};
      function line(lls, c, o, dash, casing) {
        if (lls.length > 1) feats.push({ type: 'Feature', properties: { c: c, o: o, d: dash ? 1 : 0, k: casing ? 1 : 0 }, geometry: { type: 'LineString', coordinates: lls.map(function (q) { return [q.lng, q.lat]; }) } });
      }
      routeLayer.eachLayer(function (l) {
        if (l instanceof L.Polyline) { var o = l.options; line(l.getLatLngs(), o.color, o.opacity, !!o.dashArray, o.color === '#1a1a1a'); return; }
        if (!l.getLatLng) return;
        var id = L.stamp(l), e0 = l.getElement(), html = e0 ? e0.innerHTML : (l.options.icon && l.options.icon.options.html) || '', ll = l.getLatLng();
        seen[id] = 1;
        if (!rtMks[id]) rtMks[id] = screenMarker(mkEl('rt-mk', html, 3), [ll.lng, ll.lat]);
      });
      dropUnseen(rtMks, seen);
      if (savedPlaces.destinationLine) line(savedPlaces.destinationLine.getLatLngs(), savedPlaces.destinationLine.options.color, savedPlaces.destinationLine.options.opacity, true, false);
      setSrc('v3-rt', { type: 'FeatureCollection', features: feats });
    }
    // while a route is open, the other vehicles are dimmed (its own keep their pink ring), as in 2D
    function applyDim(dim) {
      var k = dim ? VEH_DIM : 1, f = function (a) { return ['*', k, ['case', ['==', ['get', 'pk'], 1], a, 1]]; };
      VEH_DOT_LAYERS.forEach(function (id) { m3.setPaintProperty(id, 'circle-opacity', f(PARKED_OPACITY)); m3.setPaintProperty(id, 'circle-stroke-opacity', f(PARKED_OPACITY)); });
      m3.setPaintProperty('v3-veh-dir', 'icon-opacity', k);
    }

    // ---- v101: the tracked vehicle's route (the same points as the 2D line) ----
    function lineFeat(lls, c) {
      return { type: 'Feature', properties: { c: c }, geometry: { type: 'LineString', coordinates: lls.map(function (p) { return [p.lng, p.lat]; }) } };
    }
    view3d.pathChanged = function () {
      if (!m3 || !m3.getSource('v3-trk-tail')) return;
      var x = [];
      trk.color = pathLine ? pathLine.options.color : '#888'; trk.tailRef = null;
      if (selected && selected.pos && pathLine && flow) {
        syncPath(selected, true);
      } else {
        setSrc('v3-trk-tail', EMPTY);
        setSrc('v3-trk-head', EMPTY);
      }
      if (pathPreview) { var f = lineFeat(pathPreview.getLatLngs(), pathPreview.options.color); f.properties.dash = 1; x.push(f); }
      if (pathEnd) { var e = pathEnd.getLatLng(); x.push({ type: 'Feature', properties: { end: 1 }, geometry: { type: 'Point', coordinates: [e.lng, e.lat] } }); }
      setSrc('v3-trk-x', { type: 'FeatureCollection', features: x });
    };
    // every frame: only the short piece from the vehicle to the next point of the route changes
    view3d.pathMoved = function (head, tail) {
      if (!m3 || !m3.getSource('v3-trk-tail')) return;
      if (trk.tailRef !== tail) {
        trk.tailRef = tail;
        setSrc('v3-trk-tail', tail.length > 1 ? lineFeat(tail, trk.color) : EMPTY);
      }
      setSrc('v3-trk-head', head.length ? lineFeat(head, trk.color) : EMPTY);
    };

    // ---- v101: stops — the same markers as on the 2D map: the tracked vehicle's stops and "your stop" ----
    view3d.stopsChanged = function () {
      if (!m3 || stopsQueued) return;
      stopsQueued = true;
      requestAnimationFrame(function () { stopsQueued = false; syncStops(); });
    };
    function syncStops() {
      if (!m3) return;
      var seen = {};
      [focusLayer, routeStopLayer].forEach(function (g) {
        g.eachLayer(function (mk) {
          var id = L.stamp(mk);
          if (seen[id] || !mk.getLatLng) return;
          seen[id] = 1;
          var src = mk.getElement(), html = src ? src.innerHTML : mk.options.icon.options.html, ll = mk.getLatLng(), m = stopMks[id];
          if (mk.getTooltip && mk.getTooltip()) html += '<div class="v3-flabel">' + esc((mk._stop && feedText(mk._stop.name)) || t('Your stop')) + '</div>';
          if (!m) {
            var e = mkEl('stop-mk', '', 2);
            e.addEventListener('click', function (ev) { ev.stopPropagation(); stopTap(mk); });
            m = stopMks[id] = screenMarker(e, [ll.lng, ll.lat]);
          }
          var e2 = markerHtml(m, html);
          e2.style.zIndex = /\bsel\b/.test(html) || mk === focusMarker ? 3 : 2;
        });
      });
      dropUnseen(stopMks, seen);
      // v103: all other stops in one layer (DOM markers for hundreds of stops would be slow); the open one is enlarged
      var feats = [];
      stopsDrawn = [];
      visibleStops.forEach(function (item) {
        var st = item.stop, mk = st._mk;
        var sel = mk && (mk === sheetMarker || (pop && popKind === 'stop' && popRef === mk)) ? 1 : 0;
        var img = metroTimetable.serves(st.id) ? 'v3stop-metro' : 'v3stop-' + (item.color || 'x');
        feats.push({ type: 'Feature', properties: { img: img, sel: sel, sid: String(st.id) }, geometry: { type: 'Point', coordinates: [st.lon, st.lat] } });
        stopsDrawn.push({ item: item, c: [st.lon, st.lat] });
      });
      submitPointSource('v3-stops', feats);
    }
    function stopAtPoint(p) {
      var best = stopItemAt(p);
      return best && ordinaryStopMarker(best.stop, best.color);
    }
    function stopItemAt(p) {
      var best = null, bd = Infinity, rad = 14 * ui;
      for (var i = 0; i < stopsDrawn.length; i++) {
        var q = m3.project(stopsDrawn[i].c), dx = q.x - p.x, dy = q.y - p.y, d = dx * dx + dy * dy;
        if (Math.abs(dx) <= rad && Math.abs(dy) <= rad && d < bd) { bd = d; best = stopsDrawn[i].item; }
      }
      return best;
    }
    // ---- 3D hover (mouse only, as 2D's markers.css and hover.js): the vehicle number, dot or stop icon under the
    // pointer grows over 0.2 s (numbers and stops 1.3 times, dots 1.8 times as 2D's 5 to 9 px), gets a shadow (numbers)
    // and comes to the front; it shrinks back the same way. MapLibre layers and a canvas draw them, so CSS :hover can't.
    // The same order as a click: a vehicle's number or dot, then a stop, then a 3D model's body.
    var HOVER_GROW = 1.3, HOVER_DOT = 1.8, HOVER_MS3 = 200;
    var hoverMouse = !!(window.matchMedia && matchMedia('(hover: hover)').matches);
    function hoverFresh() { return { at: null, cur: null, prev: null, k: 0, pk: 0, t: 0, raf: 0, checked: 0, sig: '' }; }
    var hov = hoverFresh();
    function hoverKeyAt(p) {
      if (!p || !m3) return null;
      var v = vehAtPoint(p, true);
      if (!v) { var s = stopItemAt(p); if (s) return 's:' + s.stop.id; v = vehAtPoint(p); }
      return v ? 'v:' + v.d.key : null;
    }
    // how far key has grown, 0 to 1 (eased out)
    function hoverGrow(key) {
      var k = key === hov.cur ? hov.k : key === hov.prev ? hov.pk : 0;
      return k > 0 ? 1 - (1 - k) * (1 - k) : 0;
    }
    function hoverList(kind) {
      var out = [];
      [hov.cur, hov.prev].forEach(function (key) {
        var g = key && key.charAt(0) === kind ? hoverGrow(key) : 0;
        if (g > 0) out.push([key.slice(2), Math.round(g * 1000) / 1000]);
      });
      return out;
    }
    var DOT_R = [[9, 3], [12, 4.5], [15, 7]];
    function dotRadius(list) {
      var e = ['interpolate', ['linear'], ['zoom']];
      DOT_R.forEach(function (zr) {
        if (!list.length) { e.push(zr[0], zr[1]); return; }
        var c = ['case'];
        list.forEach(function (h) { c.push(['==', ['to-string', ['get', 'k']], h[0]], zr[1] * (1 + (HOVER_DOT - 1) * h[1])); });
        c.push(zr[1]); e.push(zr[0], c);
      });
      return e;
    }
    function dotOrder(key) { return key ? ['case', ['==', ['to-string', ['get', 'k']], key], 1, 0] : 0; }
    function stopSize(list) {
      var c = ['case', ['==', ['get', 'sel'], 1], 1.6 * ui];
      list.forEach(function (h) { c.push(['==', ['get', 'sid'], h[0]], ui * (1 + (HOVER_GROW - 1) * h[1])); });
      c.push(ui);
      return c;
    }
    function stopOrder(key) { return key ? ['case', ['==', ['get', 'sid'], key], 2, ['get', 'sel']] : ['get', 'sel']; }
    function hoverApply() {
      if (!m3 || !m3.getLayer('v3-stops')) return;
      var dots = hoverList('v'), stops = hoverList('s'), sig = JSON.stringify([dots, stops]);
      if (sig !== hov.sig) {
        hov.sig = sig;
        VEH_DOT_LAYERS.forEach(function (id) { if (m3.getLayer(id)) m3.setPaintProperty(id, 'circle-radius', dotRadius(dots)); });
        m3.setLayoutProperty('v3-stops', 'icon-size', stopSize(stops));
      }
      m3.triggerRepaint();   // the number badges
    }
    function hoverTick(now) {
      hov.raf = 0;
      if (!m3) return;
      var step = Math.max(0, now - hov.t) / HOVER_MS3;
      hov.t = now;
      hov.k = Math.min(1, hov.k + step); hov.pk = Math.max(0, hov.pk - step);
      if (!hov.pk) hov.prev = null;
      hoverApply();
      if ((hov.cur && hov.k < 1) || hov.prev) hov.raf = requestAnimationFrame(hoverTick);
    }
    function hoverSet(key) {
      if (key === hov.cur) return;
      if (key && key === hov.prev) { hov.prev = hov.cur; var k = hov.pk; hov.pk = hov.k; hov.k = k; }   // back onto the one shrinking
      else { hov.prev = hov.cur; hov.pk = hov.k; hov.k = 0; }
      hov.cur = key;
      var v = key && key.charAt(0) === 'v' ? key.slice(2) : null, s = key && key.charAt(0) === 's' ? key.slice(2) : null;
      VEH_DOT_LAYERS.forEach(function (id) { if (m3.getLayer(id)) m3.setLayoutProperty(id, 'circle-sort-key', dotOrder(v)); });
      if (m3.getLayer('v3-stops')) m3.setLayoutProperty('v3-stops', 'symbol-sort-key', stopOrder(s));
      var cv = m3.getCanvas();
      if (cv) cv.style.cursor = key ? 'pointer' : '';
      if (typeof appPointer !== 'undefined') appPointer.sync();
      hov.t = performance.now();
      if (!hov.raf) hov.raf = requestAnimationFrame(hoverTick);
    }
    function hoverAt(p) {
      if (!m3) return;
      hov.at = p; hov.checked = performance.now();
      hoverSet(p ? hoverKeyAt(p) : null);
    }
    // vehicles move under a resting pointer and the camera glides: look again, at most 10 times a second
    function hoverRecheck() { if (hov.at && performance.now() - hov.checked > 100) hoverAt(hov.at); }
    function hoverReset() {
      cancelAnimationFrame(hov.raf); hov = hoverFresh();
      var cv = m3 && m3.getCanvas();
      if (cv) cv.style.cursor = '';
      if (typeof appPointer !== 'undefined') appPointer.sync();
    }
    view3d.counts = function () {
      var lbl = labelsBySearch || viewZoom() >= LABEL_ZOOM;
      return { dots: lbl ? farN : vehN + farN, labels: lbl ? vehN : 0, stops: stopsDrawn.length + Object.keys(stopMks).length };
    };
    function stopTap(mk) {
      var st = mk._stop;
      if (!st || !m3) return;
      closePop();
      closeSheet();
      if (isPhone() || !mk._spEl) { openSheet(st, mk); return; }
      focusOn([st.lat, st.lon], null, undefined, function () { openPop('stop', mk); });
    }
    function startBearing() {
      if (headingUp && following && selected && selected.pos) { var b = vehBearing(selected); if (b !== null) return b; }
      if (headingUp && loc.follow && loc.heading !== null && Date.now() - loc.compassAt < COMPASS_LIVE_MS) return loc.heading;
      return m3.getBearing();
    }
    function reveal() {
      clearTimeout(revealTimer);
      if (ready || !m3 || closing) return;
      ready = true;
      // v103: the tilt you last left it at (between 20° and the most allowed), else VIEW3D_PITCH
      var keep = +(store('sofia_3d_pitch') || 0), pitch = keep >= 20 ? Math.min(VIEW3D_MAX_PITCH, keep) : VIEW3D_PITCH;
      cam({ pitch: pitch, bearing: startBearing(), duration: 800 });
      refresh();
    }
    function close(reason, instant) {
      cancelFocusCard();
      if (typeof followZoomCancel === 'function') followZoomCancel();
      if (!view3d.on || closing) return;
      closing = true;
      closeHelp();
      info.lastClose = reason || 'button';
      try { if (m3 && ready && m3.getPitch() >= 20) store('sofia_3d_pitch', String(Math.round(m3.getPitch()))); } catch (e) {}   // v103
      terrainAttr(false);
      closePop();
      cancelPress();
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(revealTimer);
        var mm = m3;
        try {
          scheduleViewportPrefetch();
          try { daylightMap.detach(); } catch(err){reportAppError('Removing daylight',err);}
          try { landmarkLift.detach(); } catch(err){reportAppError('Removing landmarks',err);}
          hoverReset();
          debug3d.detach();
          releaseTilt(mm);
          m3 = null; el = null; viewBounds01 = null;
          meMk = beamMk = null; meKey = accKey = ''; pinMks = {}; pop = null;
          roads = null; roadRailVersion = -1;
          numberPoses = []; modelPoses.clear(); spareModelPoses.clear(); railNet.clear(); trkMk = null; stopMks = {}; stopsDrawn = []; shown = []; drawn = []; farDrawn = []; labelsBy = null; rtMks = {}; rtSig = ''; fc.off = lc.off = null; userMoving = pointerDown = false;
          window.removeEventListener('mouseup', pointerOff, true); window.removeEventListener('touchend', pointerOff, true); window.removeEventListener('touchcancel', pointerOff, true);
        } catch (err) { reportAppError('Closing the 3D view', err); }
        finally {
          view3d.on=false; closing=false; ready=false; camBusy=false;
          m3=null; el=null;
          mapEl.classList.remove('v3on');
          unstore(OPEN_KEY);
          try { mm.resize(); map.restoreFlat(); back2d(); } catch(err){reportAppError('Restoring the flat view',err);}
          refresh();
          renderDiag();
        }
      }
      if (instant || reduceMotion || !ready || !m3) { finish(); return; }
      // Snap the zoom to a flat view level on desktop.
      var snap = map.options.zoomSnap, zs = m3.getZoom();
      if (snap) zs = Math.round((zs + 1) / snap) * snap - 1;
      // The flat map stops at zoom 19 (18 here); the 3D view goes two levels closer for monuments and trees.
      m3.easeTo({ pitch: 0, bearing: 0, zoom: Math.min(zs, map.getMaxZoom() - 1), padding: PAD0, duration: 600 });
      listenOnce('moveend', function () { requestAnimationFrame(finish); });
      setTimeout(finish, 1000);
    }
    // back in 2D: every marker where the motion planner says, the cameras start fresh
    function back2d() {
      drawMe();
      for (var k in vehicles) {
        var v = vehicles[k];
        if (!v.pos) continue;
        if (v.dotInMap) syncMarkerPosition(v.dot,v.pos);
        if (v.pillInMap && v.pill) syncMarkerPosition(v.pill,v.pos);
      }
      followCam.off = null; locCam.off = null; lookAt = 0; invalidatePathSync();
      if (selected && shapes) drawPath(selected);
      render(false);
      routeTagsByZoom();   // v102
    }

    // ---- our own camera moves ----
    function cam(o, fly) {
      if (!m3) return;
      if (reduceMotion) o.duration = 0;
      if (fly && o.duration) m3.flyTo(o); else m3.easeTo(o);
      camBusy = !!o.duration;   // after the call: starting a move ends the previous one (its moveend)
      clearTimeout(camTimer);
      camTimer = setTimeout(function () { camBusy = false; }, (o.duration || 0) + 400);
    }
    // Shared camera calls made by the 2D code while 3D is open (fit a route, show a place, a search…) move the
    // 3D map instead. Pitch and bearing stay; centres are the middle of the screen.
    function msOf(o, dflt) { return o && o.animate === false ? 0 : Math.round(((o && o.duration) || dflt) * 1000); }
    function llOf(c) { var ll = L.latLng(c); return [ll.lng, ll.lat]; }
    function wrap(name, fn) {
      var orig = map[name];
      map[name] = function () { if (view3d.on && m3) { fn.apply(this, arguments); return this; } return orig.apply(this, arguments); };
    }
    wrap('setView', function (c, z, o) { cam({ center: llOf(c), zoom: (typeof z === 'number' ? z : viewZoom()) - 1, padding: PAD0, duration: o && o.animate ? msOf(o, 0.5) : 0 }); });
    wrap('flyTo', function (c, z, o) { cam({ center: llOf(c), zoom: (typeof z === 'number' ? z : viewZoom()) - 1, padding: PAD0, duration: msOf(o, 0.8) }, true); });
    wrap('panTo', function (c, o) { cam({ center: llOf(c), padding: PAD0, duration: msOf(o, 0.45) }); });
    function fitOpts(o) {
      o = o || {};
      var tl = L.point(o.paddingTopLeft || o.padding || [0, 0]), br = L.point(o.paddingBottomRight || o.padding || [0, 0]);
      return { padding: { top: tl.y, left: tl.x, bottom: br.y, right: br.x }, maxZoom: (o.maxZoom || 18) - 1, duration: msOf(o, 0.8) };
    }
    function fit(b, o, fly) {
      b = L.latLngBounds(b);
      if (!b.isValid() || !m3) return;
      var f = fitOpts(o);
      try {
        var c = m3.cameraForBounds([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]], { padding: f.padding, maxZoom: f.maxZoom, bearing: m3.getBearing() });
        if (c) cam({ center: c.center, zoom: c.zoom, bearing: m3.getBearing(), padding: PAD0, duration: f.duration }, fly);
      } catch (e) {}
    }
    wrap('fitBounds', function (b, o) { fit(b, o, false); });
    wrap('flyToBounds', function (b, o) { fit(b, o, true); });
    // put a spot at screen height targetY (the 2D focusOn / centreOnMe), at zoom z
    view3d.focus = function (ll, z, targetY, arrived) {
      if (!m3) return;
      ll = L.latLng(ll);
      var H = el.clientHeight, pad = { top: 0, bottom: 0, left: 0, right: 0 }, cur = viewZoom();
      if (targetY > H / 2) pad.top = Math.min(H - 40, 2 * targetY - H); else pad.bottom = Math.min(H - 40, H - 2 * targetY);
      var zoomed = Math.abs(z - cur) > 0.01;
      if (arrived) {
        m3.stop();
        listenOnce('moveend', function () {
          if (!m3 || !view3d.on) return;
          var pos = m3.getCenter();
          if (Math.abs(pos.lat - ll.lat) < 0.00001 && Math.abs(pos.lng - ll.lng) < 0.00001) arrived();
        });
      }
      cam({ center: [ll.lng, ll.lat], zoom: z - 1, padding: pad, duration: zoomed ? 800 : 450 }, zoomed);
    };
    view3d.zoomBy = function (d) {
      if (!m3) return;
      if (following && selected && selected.pos && typeof followZoomBy === 'function') { followZoomBy(d); return; }
      cam({ zoom: Math.max(7, Math.min(18, m3.getZoom() + d)), duration: 300 });   // (v102: the follow cameras wait for it; around the subject)
    };
    view3d.zoomRange = function () { return m3 ? [m3.getMinZoom() + 1, m3.getMaxZoom() + 1] : [9, 21]; };
    view3d.stopCam = function () { if (m3) m3.stop(); camBusy = false; clearTimeout(camTimer); userMoving = false; };
    // the compass needle: north up; while a camera follows (a vehicle, you) it switches heading-up / north-up (kept)
    view3d.north = function () {
      if (!m3) return;
      if (following || loc.follow) {
        if (manualVehicleBearing) manualVehicleBearing = false;
        else headingUp = !headingUp;
        store('sofia_3d_heading', headingUp ? 'heading' : 'north');
        refreshNorth();
        toast(headingUp ? t('Heading up: the map turns with the way ahead.') : t('North up while following.'), 2200);
        if (!headingUp) cam({ bearing: 0, duration: 600 });   // one smooth turn; the camera then keeps north up
        return;
      }
      cam({ bearing: 0, duration: 500 });
    };
    function needle() {
      var g = northBox.querySelector('.nd');
      if (g && m3) g.setAttribute('transform', 'rotate(' + (-m3.getBearing()).toFixed(1) + ' 12 12)');
    }
    view3d.zoom = function () { return m3 ? m3.getZoom() + 1 : map.getZoom(); };
    // What's on screen. Tilted, the view reaches toward the horizon; it is clipped to about what the flat view at
    // this zoom would show (0.6 × the screen's larger side from the middle, 0.5–2.5 km), so vehicles and stops near
    // the horizon don't all count as on screen (v101: at zoom 16 a fixed 3 km put 526 stop markers on the map).
    function clipM() {
      var c = m3.getCenter(), mpp = MPP_Z0 * Math.cos(toRad(c.lat)) / Math.pow(2, m3.getZoom() + 1), cv = m3.getCanvas();
      return Math.max(500, Math.min(2500, 0.6 * Math.max(cv.clientWidth, cv.clientHeight) * mpp));
    }
    view3d.bounds = function (pad) {
      if (!m3) return map.getBounds().pad(pad);
      var b = m3.getBounds(), c = m3.getCenter(), dLat = clipM() / M_PER_DEG, dLon = dLat / Math.cos(toRad(c.lat));
      var s = Math.max(b.getSouth(), c.lat - dLat), n = Math.min(b.getNorth(), c.lat + dLat);
      var w = Math.max(b.getWest(), c.lng - dLon), e = Math.min(b.getEast(), c.lng + dLon);
      if (s >= n || w >= e) { s = c.lat - dLat; n = c.lat + dLat; w = c.lng - dLon; e = c.lng + dLon; }
      return L.latLngBounds([s, w], [n, e]).pad(pad);
    };
    view3d.camText = function () { return m3 ? 'p' + Math.round(m3.getPitch()) + '° b' + Math.round((m3.getBearing() + 360) % 360) + '°' : ''; };

    // ---- every frame (called at the end of motionFrame while 3D is open) ----
    view3d.frame = function (frameTime) {
      if (!m3 || closing) return;
      drawMe3();
      if (!m3.getSource('v3-veh')) return;
      var now = performance.now();
      if (now >= vehDue && (fleetDirty || nearMoving || ((farPending || movingVehicles.size) && now >= farDue))) {
        var dirty = fleetDirty;
        fleetDirty=false;
        vehDue=now+1000/(renderBudget.slow ? 10 : VIEW3D_VEH_HZ);
        var t0 = debug3d.clock();
        buildVeh(frameTime);
        debug3d.cpu(debug3d.C.VEHICLES, t0);
        if (dirty) m3.triggerRepaint();
      } else if (nearMoving) {
        t0 = debug3d.clock();
        advanceVehicles(frameTime);
        debug3d.cpu(debug3d.C.ADVANCE, t0);
      }
      trackFrame();
      followCam3();   // v102
      locCam3();
      routePoll(now);
    };

    // ---- your location: dot, accuracy circle, and the beam lying on the ground ----
    var BEAM_SVG = '<svg viewBox="-60 -60 120 120" aria-hidden="true"><defs><radialGradient id="meBeam3" cx="0" cy="0" r="58" gradientUnits="userSpaceOnUse">' +
      '<stop offset="0" stop-color="#1A73E8" stop-opacity=".55"/><stop offset="1" stop-color="#1A73E8" stop-opacity="0"/></radialGradient></defs>' +
      '<path d="M0 0L-33.3 -47.5A58 58 0 0 1 33.3 -47.5Z" fill="url(#meBeam3)"/></svg>';
    function mkEl(cls, html, z) {
      var d = document.createElement('div');
      d.className = 'v3-mk ' + cls;
      d.innerHTML = html;
      if (z) d.style.zIndex = z;
      return d;
    }
    // An HTML marker on the 3D map that faces the screen at any tilt; `smooth` for the ones that glide (tracked vehicle, you).
    function screenMarker(element, lngLat, smooth) {
      var options = { element: element, pitchAlignment: 'viewport', rotationAlignment: 'viewport' };
      if (smooth) options.subpixelPositioning = true;
      return new maplibregl.Marker(options).setLngLat(lngLat).addTo(m3);
    }
    // A marker's HTML, written only when it changed (rewriting it every refresh would restart its CSS animations).
    function markerHtml(marker, html) {
      var e = marker.getElement();
      if (e._h !== html) { e._h = html; e.innerHTML = html; }
      return e;
    }
    // Removes the markers (id → marker) whose id is not in `seen`.
    function dropUnseen(markers, seen) {
      Object.keys(markers).forEach(function (id) { if (!seen[id]) { markers[id].remove(); delete markers[id]; } });
    }
    function circlePoly(ll, r) {
      var pts = [], la = toRad(ll.lat);
      for (var i = 0; i <= 40; i++) {
        var a = i / 40 * 2 * Math.PI;
        pts.push([ll.lng + r * Math.sin(a) / (EARTH_RADIUS_M * Math.cos(la)) * 180 / Math.PI, ll.lat + r * Math.cos(a) / EARTH_RADIUS_M * 180 / Math.PI]);
      }
      return pts;
    }
    function setAcc(ll, r) {
      var s = m3 && m3.getSource('v3-me-acc');
      if (!s) return;
      var key = ll ? ll.lat.toFixed(6) + ',' + ll.lng.toFixed(6) + ',' + Math.round(r) : '-';
      if (key === accKey) return;
      accKey = key;
      s.setData(ll ? { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circlePoly(ll, r)] } } : EMPTY);
    }
    function drawMe3() {
      var ll = loc.fix && loc.state !== 'off' && loc.state !== 'err' ? meShown() : null;
      if (!ll) {
        if (meMk) { meMk.remove(); meMk = null; }
        if (beamMk) { beamMk.remove(); beamMk = null; }
        meKey = '';
        setAcc(null);
        return;
      }
      var at = [ll.lng, ll.lat], key = ll.lat + ',' + ll.lng;
      if (!meMk) {
        meMk = screenMarker(mkEl('me-mk', meIcon.options.html, 6), at, true);
        beamMk = new maplibregl.Marker({ element: mkEl('me-beam', BEAM_SVG, 5), pitchAlignment: 'map', rotationAlignment: 'map', subpixelPositioning: true }).setLngLat(at).addTo(m3);
      } else if (key !== meKey) { meMk.setLngLat(at); beamMk.setLngLat(at); }
      meKey = key;
      var now = Date.now(), stale = now - loc.fix.t > LOC_STALE_MS, src = loc.headingSrc;
      var fresh = src === 'compass' ? now - loc.compassAt < COMPASS_LIVE_MS
        : src === 'gps' && now - loc.headingAt < GPS_HEADING_FRESH_MS && (loc.fix.speed || 0) >= GPS_HEADING_SPEED;
      meMk.getElement().classList.toggle('stale', stale);
      beamMk.getElement().classList.toggle('off', !(fresh && loc.heading !== null && !stale));
      if (loc.heading !== null && Math.abs(beamMk.getRotation() - loc.heading) > 0.1) beamMk.setRotation(loc.heading);
      setAcc(loc.fix.ll, loc.fix.acc);
    }

    // ---- My places: the flags (read only here; placing and moving one is done in 2D) ----
    function pinHtml(p) {
      var d = p.id === savedPlaces.destinationId ? savedPlaces.distanceFromMe(p) : null;
      return '<div class="pin-ic">' + savedPlaces.markerSvg(p) + '</div>' + savedPlaces.labelOpen(p) + esc(p.name) + (d !== null ? ' <small>· ' + fmtM(d) + '</small>' : '') + '</div>';
    }
    function syncPins(refreshEditor) {
      if (!m3) return;
      var seen = {};
      savedPlaces.forEach(function (p) {
        var id = p.id, m = pinMks[id], html = pinHtml(savedPlaces.preview(p)), dest = id === savedPlaces.destinationId;
        seen[id] = true;
        if (!m) {
          var e = mkEl('pin-mk', '', 0);
          e.addEventListener('click', function (ev) { ev.stopPropagation(); var q = savedPlaces.find(id); if (q) openPop('pin', q); });
          m = pinMks[id] = screenMarker(e, [p.lon, p.lat]);
        }
        var e2 = markerHtml(m, html);
        e2.classList.toggle('dest', dest);
        e2.style.zIndex = dest ? 4 : 3;
        var ll = m.getLngLat();
        if (ll.lng !== p.lon || ll.lat !== p.lat) m.setLngLat([p.lon, p.lat]);
      });
      dropUnseen(pinMks, seen);
      if (pop && popKind === 'pin') {
        var q = savedPlaces.find(popRef.id);
        if (!q) closePop();
        else if (refreshEditor || !savedPlaces.editing(q.id)) {
          var content = savedPlaces.popupHtml(q);
          if (content !== pop._ticketHtml) { pop._ticketHtml = content; pop.setHTML(content); }
        }
      }
    }
    view3d.placesChanged = function (refreshEditor) { if (m3) syncPins(refreshEditor); };
    // a long-press / right-click: a new place is named and put down on the flat map
    function cancelPress() { if (lp) { clearTimeout(lp.t); lp = null; } }
    function addHere(lngLat) {
      if (!view3d.on || Date.now() - addedAt < 1000) return;
      addedAt = Date.now();
      var ll = L.latLng(lngLat.lat, lngLat.lng);
      close('adding a place');
      toast(t('Places are added in 2D.'), 2500);
      openPinDlg(t('New place here'), '', function (name) { savedPlaces.add(name, ll); });
    }

    // ---- popups (PC and phones: the flag's card) ----
    var POP_OFF = { top: [0, 8], 'top-left': [0, 8], 'top-right': [0, 8], bottom: [0, -34], 'bottom-left': [0, -34], 'bottom-right': [0, -34], left: [10, -16], right: [-10, -16] };
    function popOffset(dy) { return { top: [0, 8], 'top-left': [0, 8], 'top-right': [0, 8], bottom: [0, -dy], 'bottom-left': [0, -dy], 'bottom-right': [0, -dy], left: [12, 0], right: [-12, 0] }; }
    // kind: 'pin' (a flag), 'veh' (v101: the vehicle card, PC) or 'stop' (v101: the stop card, PC)
    function openPop(kind, ref) {
      closePop();
      var p = new maplibregl.Popup({ className: 'v3-pop ' + (kind === 'veh' ? 'veh-pop' : kind === 'stop' ? 'stop-pop' : 'pin-pop'), closeButton: false, closeOnClick: false,
        anchor: kind === 'veh' ? 'top' : undefined,   // v100's card: always below the vehicle
        offset: kind === 'pin' ? POP_OFF : kind === 'veh' ? [0, Math.round(VP_GAP * ui) - 8] : popOffset(18), maxWidth: 'none', focusAfterOpen: false });
      if (kind === 'pin') { p._ticketHtml = savedPlaces.popupHtml(ref); p.setLngLat([ref.lon, ref.lat]).setHTML(p._ticketHtml); }
      else if (kind === 'veh') { var el = vehPopupEl(ref); patchVeh(el, ref); p.setLngLat(vehicleAnchor(ref)).setDOMContent(el); }
      else {
        var st = ref._stop, se = ref._spEl;
        se.style.maxHeight = stopCardCap() + 'px';
        patchStop(se, st);
        p.setLngLat([st.lon, st.lat]).setDOMContent(se);
        collapseStopCard();
      }
      p.addTo(m3);
      var ce = p.getElement() && p.getElement().querySelector('.maplibregl-popup-content');
      if (ce && kind !== 'pin') ce.style.width = (kind === 'veh' ? vpW() + 36 : 348) + 'px';
      popKind = kind; popRef = ref; pop = p;
      if (kind === 'stop') { markSel(ref, true); fitStopCard(ref._spEl); }
      if (kind === 'veh') {   // as v100's card in 2D: body.vp-card, and the map buttons it runs under step aside
        document.body.classList.add('vp-card');
        clearInterval(cardEdgeTimer); cardEdgeTimer = setInterval(vpClearEdge, 250); vpClearEdge();
      }
      p.on('close', function () {
        if (kind === 'pin') savedPlaces.closeTicket(ref.id);
        if (kind === 'veh') { ref.allStops = false; document.body.classList.remove('vp-card'); clearInterval(cardEdgeTimer); setTimeout(vpClearEdge, 0); }
        if (kind === 'stop') { markSel(ref, false); collapseStopCard(); }
        if (pop === p) { pop = null; popKind = ''; popRef = null; popClosedAt = Date.now(); }
      });
    }
    function closePop() { if (pop) { var p = pop; pop = null; try { p.remove(); } catch (e) {} popKind = ''; popRef = null; popClosedAt = Date.now(); } }
    var leafletClosePopup = map.closePopup;
    map.closePopup = function () { if (pop) closePop(); return leafletClosePopup.apply(this, arguments); };

    // ---- a tap on the 3D map ----
    function onClick(e) {
      if (Date.now() - dragAt < 300) return;   // v102: the end of a drag (even a short one) isn't a tap
      var oe = e && e.originalEvent;
      if (downXY && oe && typeof oe.clientX === 'number' && Math.abs(oe.clientX - downXY[0]) + Math.abs(oe.clientY - downXY[1]) > 6) return;
      // The order follows what is drawn on top: vehicle dots and number labels, then stop icons (above the 3D
      // models), then a model's body.
      var v = e && e.point ? vehAtPoint(e.point, true) : null;   // v101: a vehicle under the finger
      if (v) { openVeh(v); return; }
      var sm = e && e.point ? stopAtPoint(e.point) : null;   // v103: a stop of the all-stops layer
      if (sm) { stopTap(sm); return; }
      if (e && e.point && landmarkLift.tap(e.point)) return;   // release 110: zoomed out, a landmark lifts off
      v = e && e.point ? vehAtPoint(e.point) : null;
      if (v) { openVeh(v); return; }
      cancelFocusCard();
      if (pop) { closePop(); return; }                    // this tap only closes the open card
      if (sheetStop || sheetRoute) { closeSheet(); return; }
      if (Date.now() - popClosedAt < 400) return;
      if (selected) deselect();
    }

    // ---- memory: the iPhone's ceiling ----
    // A loss on screen means the 3D view ran out of graphics memory: it closes and its button stays hidden for a day.
    // A loss in the background (or delivered just as the page comes back) is the phone taking the memory back from an
    // app it isn't showing (Android Chrome and iOS do this when another app opens): no memo, and 3D reopens on return.
    var shownAt = 0, reopenOnShow = false, BACKGROUND_LOSS_MS = 3000;
    function onLost(e) {
      if (!view3d.on || !m3 || (e && e.target && e.target !== m3.getCanvas())) return;   // only the open 3D map's own loss
      if (e && e.preventDefault) e.preventDefault();
      info.lost++;
      if (document.hidden || Date.now() - shownAt < BACKGROUND_LOSS_MS) {
        info.bgLost = (info.bgLost || 0) + 1;
        close('graphics dropped in the background', true);
        if (document.hidden) reopenOnShow = true;
        else setTimeout(function () { open(true); }, 0);
        return;
      }
      store(MEMO_KEY, JSON.stringify({ t: Date.now(), why: 'graphics memory lost' }));
      close('ran out of graphics memory', true);
      toast(t('3D view closed: the phone ran out of graphics memory.'), 7000);
    }
    // in the background nothing is drawn; after 10 minutes there the 3D map is closed (iOS kills hidden tabs that
    // hold a lot of graphics memory)
    document.addEventListener('visibilitychange', function () {
      clearTimeout(hideTimer);
      if (document.hidden) {
        hiddenAt = Date.now();
        unstore(OPEN_KEY);   // a background tab the phone discards is not a 3D crash
        if (view3d.on) hideTimer = setTimeout(function () { if (document.hidden) { reopenOnShow = false; close('in the background for 10 min', true); } }, BACKGROUND_CLOSE_MS);
        return;
      }
      shownAt = Date.now();
      if (hiddenAt && Date.now() - hiddenAt > BACKGROUND_CLOSE_MS) { reopenOnShow = false; if (view3d.on) close('in the background for 10 min', true); }
      if (reopenOnShow) setTimeout(function () { if (!document.hidden) open(true); }, 0);
      markOpen();
    });

    // ---- Diagnostics ----
    view3d.diagRows = function () {
      var m = memo(), rows = [];
      var st = view3d.on ? (m3 ? 'On · pitch ' + Math.round(m3.getPitch()) + '° · bearing ' + Math.round((m3.getBearing() + 360) % 360) + '°' : 'On')
        : /^image/.test(mapMode) ? 'Hidden: image map'
        : m ? 'Paused (red dot): stopped ' + deviceClock(m.t) + ' (' + m.why + (m.err ? ': ' + m.err : '') + '), back at ' + deviceClock(m.t + VIEW3D_RETRY_MS) + ' tomorrow'
        : !/^vector/.test(mapMode) ? 'Waiting for the map' : 'Off';
      rows.push(['Status', st]);
      if (view3d.on && m3) {
        var cv = m3.getCanvas(), dpr = cv.clientWidth ? cv.width / cv.clientWidth : 0;
        rows.push(['Drawn at', dpr.toFixed(2) + '× pixels (screen ' + (window.devicePixelRatio || 1) + '×) · buildings from zoom ' + VIEW3D_BUILDING_ZOOM]);
        rows.push(['Tiles since open', fmtN(tileReq - info.tiles0) + ' asked · ' + fmtN(tileHits - info.hits0) + ' from storage']);
        if (vehMs.length) {
          // the median (a pause for garbage collection makes the average meaningless) and the worst of the last 100
          var sorted = vehMs.slice().sort(function (x, y) { return x - y; }), med = sorted[sorted.length >> 1], worst = sorted[sorted.length - 1];
          rows.push(['Vehicles drawn', fmtN(vehN) + ' near + ' + fmtN(farN) + ' far · layer update ' + med.toFixed(2) + ' ms median, ' + worst.toFixed(1) + ' ms worst (' + VIEW3D_VEH_HZ + '×/s)']);
        }
        rows.push(['Terrain', terrainOn ? 'on (Mapterhorn)' : 'off']);   // v103
        rows.push(['Weather', !weather.enabled() ? 'off' : weather.summary() + (weather.previewing() ? ' (preview: ' + weather.previewing() + ')' : '')]);
        if (roads) {
          var rc = roads.counters, gov = roadStore.governor.step();
          rows.push(['3D roads', !roadBox.checked ? 'off' : roadStore.ready.length + ' tiles · ' + (roadStore.usedBytes() / 1048576).toFixed(1) + ' MB · last frame ' +
            rc.draws + ' draws, ' + fmtN(Math.round(rc.triangles)) + ' triangles · ' + (roads.covers() ? 'flat lines hidden' : 'flat lines shown') +
            (gov ? ' · detail reduced ' + gov + '/5' : '')]);
        }
      }
      rows.push(['Opened', info.opens + '× this session' + (info.lastClose ? ' · last closed: ' + info.lastClose : '') + (info.lost - (info.bgLost || 0) ? ' · memory lost ' + (info.lost - (info.bgLost || 0)) + '×' : '') + (info.bgLost ? ' · dropped in the background ' + info.bgLost + '×' : '')]);
      return rows;
    };

    // ---- v103: terrain (off by default): Mapterhorn's free elevation tiles (Copernicus 30 m over Bulgaria) ----
    function terrainAttr(on) {
      if (on === demAttr || !map.attributionControl) return;
      demAttr = on;
      var t = 'Terrain &copy; <a href="https://mapterhorn.com/attribution" target="_blank">Mapterhorn</a>';
      if (on) map.attributionControl.addAttribution(t); else map.attributionControl.removeAttribution(t);
    }
    function applyTerrain() {
      if (!m3 || !m3.getSource('v3-veh')) return;
      try {
        if (terrainOn) {
          if (!m3.getSource('v3-dem')) m3.addSource('v3-dem', { type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], tileSize: 512, encoding: 'terrarium', maxzoom: 12 });
          m3.setTerrain({ source: 'v3-dem', exaggeration: 1 });
        } else if (m3.getTerrain && m3.getTerrain()) m3.setTerrain(null);
      } catch (e) { console.warn('3D terrain failed:', e); }
      terrainAttr(terrainOn && view3d.on);
    }
    var terBox = document.getElementById('v3Terrain');
    terBox.checked = terrainOn;
    terBox.onchange = function () { terrainOn = this.checked; store('sofia_3d_terrain', terrainOn ? '1' : '0'); applyTerrain(); };

    function applyBuildingTextures() {
      if (!m3 || !m3.getSource('v3-me-acc')) return;
      buildingMaterials.apply(m3, textureBox.checked, houseBox.checked, { buildings: buildingBox.checked, landmarks: landmarkBox.checked }, !!window.DecompressionStream);
      m3.triggerRepaint();
    }
    view3d.roads = function () { return roads; };

    // Buildings: Off / Simple / Detailed (release 109). Off = sofia_3d_buildings '0'; Simple = plain blocks; Detailed =
    // the fitted city models. Older saved mixes (one of the two on) read as Detailed.
    var levelBox = document.getElementById('v3BuildLevel');
    function levelHint(level) {   // a function, not a table: refresh() can run before this part of the script
      return level === 'off' ? t('Only landmarks, monuments and vehicles stand up.')
        : level === 'simple' ? t('Plain blocks in their mapped shape. Lightest on the battery.')
        : t('Sofia architecture with fitted roofs, balconies, shops and public buildings. Uses more memory.');
    }
    function buildLevel() {
      if (!buildingBox.checked) return 'off';
      return textureBox.checked || houseBox.checked ? 'detailed' : 'simple';
    }
    function showBuildLevel() {
      var level = buildLevel(), detailedOk = !!window.DecompressionStream;
      document.getElementById('v3BuildLevel').querySelectorAll('button').forEach(function (b) {
        var on = b.dataset.level === level;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
        if (b.dataset.level === 'detailed') b.hidden = !detailedOk;
      });
      setText(document.getElementById('v3BuildHint'), levelHint(level));
    }
    function setBuildLevel(level) {
      var want = { buildings: level !== 'off', textures: level === 'detailed', houses: level === 'detailed' };
      if (level === 'off') { want.textures = textureBox.checked; want.houses = houseBox.checked; }   // kept for the next Detailed
      [[buildingBox, want.buildings], [textureBox, want.textures], [houseBox, want.houses]].forEach(function (p) {
        if (p[0].checked !== p[1]) { p[0].checked = p[1]; p[0].dispatchEvent(new Event('change')); }
      });
      showBuildLevel();
    }
    levelBox.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-level]');
      if (b) setBuildLevel(b.dataset.level);
    });
    levelBox.addEventListener('keydown', function (e) {   // arrow keys move along the radio group
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var bs = Array.prototype.filter.call(levelBox.querySelectorAll('button'), function (b) { return !b.hidden; });
      var i = bs.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      var nb = bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length];
      setBuildLevel(nb.dataset.level); nb.focus();
    });
    // The settings row: closed by default, its state saved like My places
    function setV3MenuOpen(on) {
      // (the menu's reveal() from features/panel/panel.js, written out: this file has its own reveal() for the 3D fade-in)
      var w = document.getElementById('v3Body').parentNode;
      w.classList.toggle('closed', !on);
      if (on) w.removeAttribute('inert'); else w.setAttribute('inert', '');
      document.getElementById('v3Btn').setAttribute('aria-expanded', on ? 'true' : 'false');
      store('sofia_3d_menu', on ? '1' : '0');
    }
    document.getElementById('v3Btn').onclick = function () { setV3MenuOpen(!isRevealed(document.getElementById('v3Body'))); };
    setV3MenuOpen(store('sofia_3d_menu') === '1');
    document.getElementById('v3HelpBtn').onclick = function () {
      if (view3d.on) showHelp();
      else { unstore(HELP_KEY); open(); }   // from the flat map: open 3D, which shows the guide
    };

    // Day and night cycle: the clock and its subscribers live in shared/map/daylight.js and view3d/daylight-map.js.
    var shadowBox = document.getElementById('v3Shadows'), shadowRow = document.getElementById('v3ShadowRow');
    bindSwitch(dayBox, 'sofia_3d_daylight', false, function (on) { daylight.setEnabled(on); shadowRow.hidden = !on; });
    daylight.setEnabled(dayBox.checked);
    bindSwitch(shadowBox, 'sofia_3d_shadows', true, function (on) { shadows.setEnabled(on); if (m3) m3.triggerRepaint(); });
    shadows.setEnabled(shadowBox.checked);
    shadowRow.hidden = !dayBox.checked;
    var timeParam = /[?&]daytime=(\d{1,2}):(\d{2})/.exec(location.search);
    if (timeParam) daylight.preview(+timeParam[1] * 60 + +timeParam[2]);   // test aid: pin Sofia's clock
    daylight.subscribe(function () {
      var on = daylight.enabled();
      if (dayBox.checked !== on) dayBox.checked = on;
      shadowRow.hidden = !on;
      if (m3) m3.triggerRepaint();
    });

    // Live weather: atmosphere, wet streets, snow dusting and soft precipitation (shared/map/weather.js).
    var weatherStatus = document.getElementById('v3WeatherStatus');
    var weatherModeRow = document.getElementById('v3WeatherModeRow');
    var weatherMode = document.getElementById('v3WeatherMode');
    function syncWeatherStatus() {
      var on = weather.enabled();
      weatherStatus.hidden = !on;
      weatherModeRow.hidden = !on;
      if (on) {
        setText(weatherStatus, weather.summary());
        weatherMode.value = weather.previewing() || 'live';
      }
    }
    bindSwitch(weatherBox, 'sofia_3d_weather', false, function (on) {
      if (!on && weather.previewing()) weather.preview(null);
      weather.setEnabled(on);
      syncWeatherStatus();
      if (m3) m3.triggerRepaint();
    });
    weatherMode.onchange = function () {
      var v = weatherMode.value;
      if (v === 'live') weather.preview(null);
      else weather.preview(v);
      if (!weather.enabled()) weather.setEnabled(true);
      syncWeatherStatus();
      if (m3) m3.triggerRepaint();
    };
    weather.setEnabled(weatherBox.checked);
    var weatherParam = /[?&]weather=(clear|partly|overcast|fog|drizzle|rain|storm|snow)(?:&|#|$)/i.exec(location.search);
    if (weatherParam) {
      weather.preview(weatherParam[1].toLowerCase());
      weather.setEnabled(true);
      weatherBox.checked = true;
    }
    syncWeatherStatus();
    weather.subscribe(function () {
      if (weatherBox.checked !== weather.enabled()) weatherBox.checked = weather.enabled();
      syncWeatherStatus();
      if (m3) m3.triggerRepaint();
    });
    // 3D debug window switch (syncs with Shift+D / ?debug3d=1)
    var hudBox = document.getElementById('v3DebugHud');
    hudBox.checked = debug3d.wanted();
    hudBox.onchange = function () { debug3d.setOpen(this.checked); };
    debug3d.onChange(function (on) { hudBox.checked = on; });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { daylight.refresh(); weather.refresh(); }
    });

    view3d.open = open;
    view3d.close = close;
    // the graphics context came back while 3D was open (it had reopened before that): its layers belong to the dead one
    view3d.restart = function () { close('graphics restored', true); open(true); };
    view3d.toggle = function () { if (view3d.on) close('2D button'); else if (canDraw() && memo()) showIssue(); else open(); };
    view3d.refresh = refresh;
    refresh();
  })();

