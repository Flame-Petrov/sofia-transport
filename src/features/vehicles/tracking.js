  // ---------- Tracking a vehicle: the bar under the search, select and deselect ----------
  // Tracking bar: line badge, then the state (top line) and its detail (bottom line).
  // "Your stop" wins (it's what the rider waits for), then a just-started run, waiting at the
  // terminus, end of the line, and plain tracking.
  function showTracking(v) {
    var bar = document.getElementById('tracking');
    showProgress(v);
    if (!v) { bar.hidden = true; return; }
    var badge = document.getElementById('trackBadge');
    setText(badge, v.d.line || v.d.label || '?');
    if (badge._c !== v.d.color) { badge._c = v.d.color; badge.style.background = v.d.color; badge.style.color = lineTones(v.d.color).ink; }
    var top = t('Tracking'), bot = '→ ' + (titleCaseBg(v.d.headsign) || typeInfo(v.d.type).name + ' ' + (v.d.line || v.d.label));
    if (focusedStop) {
      var r = routeStops.filter(function (x) { return x.stop.id === focusedStop.id; })[0];
      if (r && focusGuessEta) focusGuessEta = null;   // the stop is now on this bus's own run: its own time
      top = '→ ' + (titleCaseBg(focusedStop.name) || t('your stop'));
      bot = r ? etaPhrase(r.eta)
        : focusGuessEta ? '≈ ' + deviceClock(guessArrival(v, focusedStop, focusGuessEta.g, focusGuessEta.predicted) || focusGuessEta.predicted || Date.now()) +
            (focusGuessEta.g.sameWay ? '' : ' · ' + t('after turning at {stop}', { stop: lastStopText(v) })) + ' ' + t('(best guess)')
        : (routeStops.length ? t('already passed') : '…');
    } else if (v.runNote && Date.now() < v.runNoteUntil) {
      top = t('Started next run');
    } else if (v.parked) {
      top = t('Waiting at terminus');
      bot = t('last seen {n} min ago', { n: Math.max(1, Math.round((Date.now() - (v.d.ts ? v.d.ts * 1000 : v.parkedSince)) / 60000)) });
    } else if (/end of the line/.test(v.pathNote || '')) {
      var nr = v.nextRun, ni = nr && trips[nr.tripId];
      top = t('End of the line');
      bot = ni ? t('Next run → {dest} ≈ {time}', { dest: titleCaseBg(ni.headsign) || '?', time: deviceClock(nr.t) }) + (nr.linked ? '' : ' ' + t('(best guess)'))
               : t('At {stop}', { stop: lastStopText(v) });
    }
    setText(document.getElementById('trackTop'), top);
    setText(document.getElementById('trackBot'), bot);
    bar.hidden = false;
  }
  function deselect() {
    if (selected) selected.pathNote = '';
    var was = selected;
    selected = null;
    markVehicle(was, false);
    focusedStop = null;
    focusGuessEta = null;
    drawFocusStop();
    clearPath();
    clearRouteStops();
    showTracking(null);
  }
  function select(v) {
    var was = selected;
    selected = v;
    setLocFollow(false);   // tracking a vehicle: the camera is its, not your location's
    if (was && was !== v) { markVehicle(was, false); clearPath(); }
    markVehicle(v, true);
    // v99: one of your way's vehicles, however it was picked (a tap on the map, the card): tracked to the stop
    // where you get on it, so the tracking bar and its card count down to that stop
    var rv = routeVeh[v.d.key];
    if (rv && !pendingFocusStop && stops[rv.stopId]) { pendingFocusStop = stops[rv.stopId]; pendingGuessEta = rv.guess; }
    focusedStop = pendingFocusStop;   // set only when picked from a stop's list (v99: or your way's vehicle)
    focusGuessEta = pendingGuessEta;  // set only when that pick was a best guess
    pendingFocusStop = null;
    pendingGuessEta = null;
    drawFocusStop();
    showTracking(v);
    clearRouteStops();
    drawRouteStops();
    if (following) map.panTo(v.pos || [v.d.lat, v.d.lon]);
    if (!shapes) { v.pathNote = 'Loading route…'; refreshVehPopup(v); }
    var tTap = performance.now();
    // 1) the route line first…
    loadShapes().then(function () {
      if (selected !== v) return;
      planMotion(v, false);
      drawPath(v);
      timings.route = Math.round(performance.now() - tTap) + ' ms';
      refreshVehPopup(v);
      // 2) …then, once it's on screen and the camera has landed, the stop timetable and the road snapping
      afterCamera(function () {
        if (selected !== v) return;
        renderDiag();
        var info = trips[v.d.tripRef];
        if (v.d.type !== 1 && info && info.shape_id && shapes && shapes[info.shape_id]) {
          snapShape(info.shape_id).then(function () { if (selected === v) { planMotion(v, false); drawPath(v); drawRouteStops(); } });
        }
        if (v.d.tripRef) {
          var tid = v.d.tripRef, cached = !!tripStopsCache[tid], t1 = performance.now();
          loadTripStops(tid).then(function () {
            timings.stops = cached ? 'already loaded' : Math.round(performance.now() - t1) + ' ms';
            renderDiag();
            if (selected === v) drawRouteStops();
          });
        }
      });
    });
  }
  // v89: runs fn once the camera isn't flying or gliding (30 ms at the earliest, at most 2 s later)
  var camMoving = false;
  map.on('movestart', function () { camMoving = true; });
  map.on('moveend', function () { camMoving = false; });
  function afterCamera(fn) {
    var done = false;
    function go() { if (!done) { done = true; setTimeout(fn, 60); } }
    setTimeout(function () {
      if (!camMoving) { done = true; fn(); return; }
      map.once('moveend', go);
      setTimeout(go, 2000);
    }, 30);
  }
  // Tapping a vehicle starts tracking it. Closing its popup (X) only hides the popup;
  // tracking stops via the Stop button, a tap on empty map, or tapping another vehicle.
