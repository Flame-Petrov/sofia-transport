  // While a camera follows, the full 'moveend' (fleet filter, results list, stop cards, layout measurements) waits
  // until it settles. A light 'followrefresh' every FOLLOW_REFRESH_PX of pan or FOLLOW_REFRESH_MS brings markers and
  // stops into the padded view (trackedViewPad keeps that pad at least FOLLOW_REFRESH_PX wide). The camera counts as
  // settled CAM_SETTLE_MS after its last step: the vehicle stopped, or Follow ended.
  var FOLLOW_REFRESH_PX = 300, FOLLOW_REFRESH_MS = 5000, CAM_SETTLE_MS = 600;
  var camPanned = 0, camRefreshAt = 0, camLastStep = -Infinity, camDirty = false;
  // v90: the "offset decay" lock (feed-forward, from the research report): each frame the camera moves by
  // exactly the subject's own motion, and only the gap left over from a start, a switch, a zoom, a drag or a
  // flight (st.off) shrinks, by exp(−dt/τ) — the same feel at 30, 60 or 120 frames a second. No lag behind
  // a moving subject and nothing to snap at the end. Before: 12 % of the gap per frame (τ 130 ms at 60 Hz,
  // 65 ms at 120 Hz, 261 ms at 30 Hz), then a jump of up to 3 px once within 3 px.
  // A sudden jump of the subject (a replanned path) or of the target (a panel, card or inset changed size) goes into
  // a second offset (st.jog) that eases out over JUMP_TAU, so the map glides instead of moving the whole jump in
  // one frame. Ordinary motion never reaches it, so the steady state keeps no lag.
  var FOLLOW_TAU = 130, JUMP_TAU = 200, FOLLOW_ZOOM_TAU = 85;   // ms
  var JUMP_SPEED = 40, TELEPORT_M = 1500;   // m/s faster than any vehicle; a longer jump re-centres like a switch
  var followCam = { off: null }, locCam = { off: null, at: 0, rest: false }, followZoomGoal = null;
  function followZoomCancel() { followZoomGoal = null; }
  function followZoomRange() {
    return (typeof view3d !== 'undefined' && view3d.on && view3d.zoomRange) ? view3d.zoomRange() : [9, 19];
  }
  function followZoomBy(delta) {
    if (!following || !selected || !selected.pos || !delta) return map;
    if (typeof cancelFollowHold === 'function') cancelFollowHold();
    if (typeof view3d !== 'undefined' && view3d.on) {
      if (view3d.stopCam) view3d.stopCam();
    } else if (map.stop) map.stop();
    var cur = (typeof view3d !== 'undefined' && view3d.on && view3d.zoom) ? view3d.zoom() : map.getZoom();
    var range = followZoomRange(), base = followZoomGoal === null ? cur : followZoomGoal;
    followZoomGoal = Math.max(range[0], Math.min(range[1], base + delta));
    return map;
  }
  function followZoomStep(cur, dt) {
    if (followZoomGoal === null) return null;
    var diff = followZoomGoal - cur, done = reduceMotion || Math.abs(diff) < 0.0015;
    var next = done ? followZoomGoal : cur + diff * (1 - Math.exp(-dt / FOLLOW_ZOOM_TAU));
    if (done) followZoomGoal = null;
    return { zoom: next, done: done };
  }
  function lockCam(st, icon, target, dt, tau, live, jog) {
    var gap = icon.subtract(target);
    if (!st.off || reduceMotion) { st.off = reduceMotion ? L.point(0, 0) : gap; st.jog = L.point(0, 0); }
    else if (jog) st.jog = (st.jog || L.point(0, 0)).add(jog);
    st.off = st.off.multiplyBy(Math.exp(-dt / tau));
    if (Math.abs(st.off.x) < 0.005 && Math.abs(st.off.y) < 0.005) st.off = L.point(0, 0);
    if (st.jog) {
      st.jog = st.jog.multiplyBy(Math.exp(-dt / JUMP_TAU));
      if (Math.abs(st.jog.x) < 0.005 && Math.abs(st.jog.y) < 0.005) st.jog = L.point(0, 0);
    }
    var step = st.jog ? gap.subtract(st.off).subtract(st.jog) : gap.subtract(st.off);
    if (Math.abs(step.x) < 0.005 && Math.abs(step.y) < 0.005) return;
    camStep(step, live);
  }
  map.on('zoomend', function () { followCam.off = null; locCam.off = null; });
  function camStep(step, live) {
    map._rawPanBy(step, live);
    map.fire('move');
    var now = performance.now(), size = map.getSize();
    camLastStep = now; camDirty = true;
    camPanned += Math.abs(step.x) + Math.abs(step.y);
    if (camPanned >= FOLLOW_REFRESH_PX || now - camRefreshAt > FOLLOW_REFRESH_MS) {
      camRefreshAt = now; camPanned = 0; map.fire('followrefresh');
    }
  }
  // Called once a frame after the cameras: the full settle work once the camera has rested CAM_SETTLE_MS.
  function camSettle() {
    if (camDirty && performance.now() - camLastStep > CAM_SETTLE_MS) {
      camDirty = false;
      if (map.flush) map.flush();
      map.fire('moveend');
    }
  }
  map.on('moveend', function () { camDirty = false; camPanned = 0; camRefreshAt = performance.now(); });
  // A camera is moving the flat map: the render budget keeps the canvas size until it rests.
  function cameraBusy() {
    return performance.now() - camLastStep < CAM_SETTLE_MS || zooming ||
      !!(map._panAnim && map._panAnim._inProgress) || mapHandsOn();
  }
  // The rider is touching, dragging or wheel-zooming the map: the following cameras pause (no jumpTo).
  function mapHandsOn() {
    return !!(map.dragging && map.dragging.moving()) || !!(map.handsOn && map.handsOn());
  }
  // Markers and stops are culled to the view padded by `pad`. While a flat camera follows, the light refresh runs
  // only every FOLLOW_REFRESH_PX, so the pad grows to cover that distance.
  function trackedViewPad(pad) {
    if (view3d.on || !(following || (typeof loc !== 'undefined' && loc && loc.follow))) return pad;
    var size = map.getSize();
    return Math.max(pad, FOLLOW_REFRESH_PX / Math.max(1, Math.min(size.x, size.y)));
  }
  function exactLayerPoint(ll) { return map.project(ll).subtract(map.getPixelOrigin()); }
  // A discontinuity since the last frame, to fold into the camera's jump offset: the vehicle moving faster than
  // JUMP_SPEED (its path was replanned) or the target point moving (layout). Positions are world pixels at zoom z.
  function followJog(st, world, center, z, dt) {
    var jog = null;
    if (st.off && st.world && st.z === z) {
      var moved = world.subtract(st.world), px = Math.sqrt(moved.x * moved.x + moved.y * moved.y);
      if (px > 2) {
        var metres = px * metersPerPixel(selected.pos[0]);
        if (metres >= TELEPORT_M) st.off = null;
        else if (metres / (Math.max(dt, 8) / 1000) > JUMP_SPEED) jog = moved;
      }
      var shifted = center.subtract(st.center);
      if (st.off && (Math.abs(shifted.x) > 0.25 || Math.abs(shifted.y) > 0.25)) jog = (jog || L.point(0, 0)).subtract(shifted);
    }
    st.world = world; st.center = center; st.z = z;
    return jog;
  }
  function followFrame(now) {
    if (view3d.on) { followCam.off = null; return; }   // v100: the 3D map has its own camera
    if (!following || followHold || (map._panAnim && map._panAnim._inProgress) || !selected || !selected.pos || zooming ||
        mapHandsOn()) { followCam.off = null; if (mapHandsOn() || !following || !selected) followZoomCancel(); return; }
    var frame = followTarget(selected, now);
    // ease the lean towards the look-ahead direction (starts centred for a newly followed vehicle)
    var t = now, dt = lookAt ? Math.min(100, t - lookAt) : 16;
    lookAt = t;
    if (lookFor !== selected) { lookFor = selected; lookOff = L.point(0, 0); followCam.off = null; }
    lookOff = lookOff.add(frame.lean.subtract(lookOff).multiplyBy(1 - Math.exp(-dt / LOOK_EASE_MS)));
    var target = frame.center.subtract(lookOff);
    // The map glides by fractions of a pixel (moving it only in whole pixels made the whole map, and every
    // icon on it, tick 1 px about 10 times a second at street zoom). The vehicle lands exactly on target.
    var z = map.getZoom(), world = map.project(selected.pos, z);
    var jog = followJog(followCam, world, frame.center, z, dt);
    var icon = world.subtract(map.getPixelOrigin()).add(map._getMapPanePos());   // where the vehicle is on screen
    var zStep = followZoomStep(z, dt);
    if (zStep && map._rawZoomTo) {
      var st = followCam, gap = icon.subtract(target);
      if (!st.off || reduceMotion) { st.off = reduceMotion ? L.point(0, 0) : gap; st.jog = L.point(0, 0); }
      else if (jog) st.jog = (st.jog || L.point(0, 0)).add(jog);
      st.off = st.off.multiplyBy(Math.exp(-dt / FOLLOW_TAU));
      if (Math.abs(st.off.x) < 0.005 && Math.abs(st.off.y) < 0.005) st.off = L.point(0, 0);
      if (st.jog) {
        st.jog = st.jog.multiplyBy(Math.exp(-dt / JUMP_TAU));
        if (Math.abs(st.jog.x) < 0.005 && Math.abs(st.jog.y) < 0.005) st.jog = L.point(0, 0);
      }
      var anchor = st.jog ? target.add(st.off).add(st.jog) : target.add(st.off);
      var nextWorld = map.project(selected.pos, zStep.zoom);
      var nextCenter = map.unproject(nextWorld.subtract(anchor).add(map.getSize().divideBy(2)), zStep.zoom);
      st.world = nextWorld; st.z = zStep.zoom;
      map._rawZoomTo(nextCenter, zStep.zoom);
      if (typeof clearArrows === 'function') clearArrows();
      map.fire('zoom');
      map.fire('move');
      camLastStep = performance.now(); camDirty = true;
      if (zStep.done) {
        var keepOff = st.off, keepJog = st.jog;
        map.fire('zoomend');
        st.off = keepOff; st.jog = keepJog;
        if (typeof render === 'function') render(false);
      }
      return;
    }
    lockCam(followCam, icon, target, dt, FOLLOW_TAU, true, jog);
  }

  // v89: your location, kept in view the same way: every frame, the camera locks on to the dot as it glides
  // between GPS readings (glideMe). Before, each reading (~1 per second) started a 0.8 s pan to it and the dot
  // jumped: stop-and-go (the camera stood still in ~36 % of frames, measured) with a jump each second.
  function locFrame() {
    if ((loc.state !== 'on' && loc.state !== 'wait') || !loc.show || (!view3d.on && !loc.marker)) return;
    var sh = loc.show, now = performance.now();
    if (sh.dur && sh.ll !== sh.to) {
      var k = Math.min(1, (now - sh.t0) / sh.dur);
      sh.ll = k >= 1 ? sh.to : L.latLng(sh.from.lat + (sh.to.lat - sh.from.lat) * k, sh.from.lng + (sh.to.lng - sh.from.lng) * k);
      if (!view3d.on) {
        loc.marker.setLatLng(sh.ll);
        if (loc.acc) loc.acc.setLatLng(sh.ll);
      }
    }
    if (view3d.on) { locCam.off = null; locCam.at = 0; return; }   // v100: the glide above feeds the 3D dot; its camera is the 3D map's
    if (!loc.follow || following || loc.camHold || zooming || mapHandsOn()) {
      locCam.off = null; locCam.at = 0; return;
    }
    var dt = locCam.at ? Math.min(100, now - locCam.at) : 16;
    locCam.at = now;
    var size = map.getSize(), top = freeTop(), bottom = freeBottom();
    var target = L.point(size.x / 2, top + (bottom - top) / 2);   // middle of the free map area
    var icon = exactLayerPoint(sh.ll).add(map._getMapPanePos()), gap = icon.subtract(target);
    // v90: moving (≥ 1 m/s): locked like a vehicle. Standing: GPS wanders a few metres, so the camera rests
    // while the dot stays within ME_DEAD_PX of the middle, and only re-centres (gently) once it leaves.
    if (meSpeed() >= 1) { locCam.rest = false; lockCam(locCam, icon, target, dt, ME_TAU, false); return; }
    locCam.off = null;
    var dist = Math.sqrt(gap.x * gap.x + gap.y * gap.y);
    if (locCam.rest && dist <= ME_DEAD_PX) return;
    locCam.rest = dist < 0.5;
    if (!locCam.rest) camStep(gap.multiplyBy(1 - Math.exp(-dt / ME_RECENTRE_MS)), false);
  }
  var ME_TAU = 300, ME_DEAD_PX = 24, ME_RECENTRE_MS = 500;
  // walking pace or faster? The phone's own speed when it gives one, else the last ~6 s of readings
  // (only when they moved further than the reading's accuracy, so standing still with a wandering GPS is 0)
  function meSpeed() {
    var f = loc.fix;
    if (!f) return 0;
    if (typeof f.speed === 'number' && f.speed >= 0 && !isNaN(f.speed)) return f.speed;
    var h = loc.hist;
    if (!h || h.length < 2) return 0;
    var a = h[0], b = h[h.length - 1], d = a.ll.distanceTo(b.ll), sec = (b.t - a.t) / 1000;
    return sec > 0 && d > Math.max(10, f.acc || 0) ? d / sec : 0;
  }

