  // ---------- Follow button ----------
  var following = false;
  function setFollow(on) {
    following = on;
    map.followZoom(on);
    if (on) setLocFollow(false);   // one camera at a time: following a vehicle ends following you
    lookFor = null; lookAt = 0;   // the look-ahead lean starts again from the centre
    followCam.off = null;
    document.getElementById('follow').classList.toggle('on', on);
    refreshVehPopup(selected);   // the popup's Follow button shows the same state
    if (view3d.on && view3d.followChanged) view3d.followChanged(on);   // v102: the 3D camera follows (heading-up)
    if (!on) {
      if (map.flush) map.flush();
      map.fire('moveend');   // let the layers settle where the camera stopped
    }
    // Close the card before panning to the vehicle at the current zoom.
    if (on && selected && selected.pos) {
      var v = selected;
      followHold = true;   // the follow camera waits until the popup is gone and the flight has started
      shrinkVehPopup(v, function () {
        followHold = false;
        if (selected !== v || !following) return;
        panToFollow(v);
      });
    }
  }
  // The open vehicle popup shrinks back into the vehicle (0.3 s), then closes for real
  function shrinkVehPopup(v, done) {
    if (view3d.on && view3d.popOf && view3d.popOf() === v) { view3d.closePop(); done(); return; }   // v101
    var mk = v.dot.isPopupOpen() ? v.dot : v.pill && v.pill.isPopupOpen() ? v.pill : null;
    if (!mk) { done(); return; }
    mk.closePopup();   // shrinks back into the vehicle (shrinkOnClose)
    setTimeout(done, reduceMotion ? 0 : SHRINK_MS);
  }
  // v90: it lands where the vehicle will be when the flight ends, with the look-ahead lean already applied,
  // so the follow camera carries on without a second move (before: it aimed at where the vehicle was at
  // take-off, without the lean, then glided to the vehicle and eased the lean in over ~1.2 s).
  // The initial pan and the moving camera share one unobstructed target.
  function followTarget(v) {
    var size = map.getSize(), top = freeTop(), room = vpCardRoom();
    var bottom = room ? vpFreeBottom() : freeBottom();
    var left = followPanelLeftInset;
    return {
      center: L.point((left + size.x) / 2, room ? vpTargetY(bottom) : (top + bottom) / 2),
      lean: lookAhead(v, size.x - left, Math.max(0, bottom - top - room))
    };
  }
  function panToFollow(v) {
    if (view3d.on && view3d.flyFollow) { view3d.flyFollow(v); return; }   // v102: the same flight on the 3D map
    var size = map.getSize(), z = map.getZoom(), frame = followTarget(v), lean = frame.lean;
    lookFor = v; lookOff = lean; lookAt = 0;
    var dur = reduceMotion ? 0 : flyDur(v.pos, z);
    var at = predictedPosition(v, Date.now() + dur * 1000);
    var target = frame.center.subtract(lean);
    var center = map.unproject(map.project(at, z).subtract(target.subtract(size.divideBy(2))), z);
    map.panTo(center, { animate: dur > 0, duration: dur });
  }
  var followHold = false;
  document.getElementById('follow').onclick = function () { setFollow(!following); };
  // v90: dragging the map takes over from a following camera (vehicle Follow, your location) once the finger
  // has moved it DRAG_TAKEOVER_PX — a tap that wobbles a few pixels no longer ends Follow. Below that the
  // camera only pauses, and glides back when the finger lifts (no coasting).
  var DRAG_TAKEOVER_PX = 25, dragFrom = null;
  map.on('dragstart', function () { dragFrom = map._getMapPanePos(); });
  map.on('drag', function () {
    if (!dragFrom || map._getMapPanePos().distanceTo(dragFrom) < DRAG_TAKEOVER_PX) return;
    dragFrom = null;
    if (following) setFollow(false);
    setLocFollow(false);
  });
  map.on('dragend', function () {
    if (dragFrom && (following || (loc && loc.follow))) setTimeout(function () { map.stop(); }, 0);
    dragFrom = null;
  });

  // Keep the tracked vehicle in place during button and image-tile zooms.
  function followPoint() {
    return following && selected && selected.pos ? exactLayerPoint(selected.pos).add(map._getMapPanePos()) : null;
  }
