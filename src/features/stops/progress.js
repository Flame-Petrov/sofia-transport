  // ---------- Progress to your stop (#stopProg, right edge; markup in progress.html) ----------
  // Progress to "your stop" (right edge): shown only while a vehicle is tracked towards a stop picked
  // from a stop's list or from All stops. The bus starts at the bottom and climbs to the stop on top.
  // Distance is along the route (incl. the way back for a return-trip guess); straight line until the
  // route is loaded. 100 % = the farthest it has been from the stop since tracking started.
  var prog = { key: '', total: 0, passed: false, passedAt: 0 };
  function distToStop(v, st) {
    var along = v === selected ? vehicleAlong(v) : null;
    if (flow && along !== null) {
      var m = flow.m, to = stopAlong(m, st, along - 60);
      if (typeof to === 'number') return { m: Math.max(0, to - along), exact: true };
      var leg = returnLeg(v);
      if (leg) {
        var d = Math.max(0, m.cum[m.cum.length - 1] - along);
        for (var i = 1; i < leg.pts.length; i++) d += distM(leg.pts[i - 1], leg.pts[i]);
        return { m: d, exact: true };
      }
    }
    return { m: distM(v.pos || [v.d.lat, v.d.lon], [st.lat, st.lon]), exact: false };
  }
  // The stops the vehicle still calls at before yours, each as its distance left to your stop (same
  // scale as the bus). A return-trip guess adds the rest of this run and the next run's stops up to yours.
  // Stops whose place on the route isn't known yet get null (spread evenly between bus and stop).
  function stopsBetween(v, r) {
    var out = [], along = vehicleAlong(v), m = flow && flow.m;
    function at(x, base) { return typeof x.sAlong === 'number' && typeof base === 'number' ? base - x.sAlong : null; }
    if (r) {
      for (var i = 0; i < routeStops.length && routeStops[i] !== r; i++) out.push(at(routeStops[i], r.sAlong));
      return out;
    }
    var fg = focusGuessEta;
    if (!fg || fg.g.sameWay || !fg.g.tripId || !m || along === null) return out;
    var ti = trips[fg.g.tripId], m2 = ti && ti.shape_id && shapes && shapes[ti.shape_id] ? tripShapeMeta(ti) : null;
    var to = m2 ? stopAlong(m2, focusedStop, 0) : null;
    if (typeof to !== 'number') return out;
    var runEnd = m.cum[m.cum.length - 1];
    routeStops.forEach(function (x) { var d = at(x, runEnd); out.push(d === null ? null : d + to); });
    var list = tripStopsCache[fg.g.tripId];
    if (!list) { loadTripStops(fg.g.tripId); return out; }   // picked up on the next refresh
    var minS = 0;
    for (var j = 1; j < list.length; j++) {   // the first one is the terminus it turns at, already counted
      var st = stops[list[j].stopId];
      if (!st) continue;
      if (st.id === focusedStop.id) break;
      var sa = stopAlong(m2, st, minS);
      if (typeof sa === 'number') { minS = sa - 30; if (sa < to) out.push(to - sa); }
    }
    return out;
  }
  function drawStopDots(dists, busFrac, total) {
    var n = dists.length, html = '';
    dists.forEach(function (d, k) {
      var f = d === null ? busFrac + (1 - busFrac) * (k + 1) / (n + 1) : 1 - d / total;
      if (f > busFrac + 0.005 && f < 0.995) html += '<div class="pg-dot" style="bottom:' + (Math.round(f * 1000) / 10) + '%"></div>';
    });
    var el = document.getElementById('pgDots');
    if (el._h !== html) { el._h = html; el.innerHTML = html; }
  }
  function showProgress(v) {
    var box = document.getElementById('stopProg');
    if (!v || !focusedStop) { box.hidden = true; prog.key = ''; prog.passed = false; return; }
    var key = (v.d.key || v.d.id || v.d.label) + '|' + focusedStop.id;
    if (prog.key !== key) {
      prog.key = key; prog.total = 0; prog.passed = false;
      box.querySelector('.pg-stop').innerHTML = BUS_SVG;
    }
    var r = routeStops.filter(function (x) { return x.stop.id === focusedStop.id; })[0];
    var passed = !r && !focusGuessEta && routeStops.length > 0;
    if (passed && !prog.passed) prog.passedAt = Date.now();
    prog.passed = passed;
    var d = passed ? { m: 0, exact: true } : distToStop(v, focusedStop);
    prog.total = Math.max(prog.total, d.m, 1);
    var frac = passed ? 1 : Math.max(0, Math.min(1, 1 - d.m / prog.total));
    var eta = r ? r.eta : focusGuessEta ? (guessArrival(v, focusedStop, focusGuessEta.g, focusGuessEta.predicted) || focusGuessEta.predicted) : null;
    var min = eta ? Math.round((eta - Date.now()) / 60000) : null;
    setText(document.getElementById('pgEta'), passed ? t('passed') : min === null ? '' : (focusGuessEta ? '≈ ' : '') + minsText(min));
    var km = (d.m / 1000).toFixed(1);
    if (LANG === 'bg') km = km.replace('.', ',');   // Bulgarian decimal comma
    setText(document.getElementById('pgDist'), passed ? '' : (d.exact ? '' : '≈ ') + (d.m >= 1000 ? t('{n} km', { n: km }) : t('{n} m', { n: Math.round(d.m / 10) * 10 })));
    var badge = document.getElementById('pgBadge');
    setText(badge, v.d.line || v.d.label || '?');
    if (badge._c !== v.d.color) {
      badge._c = v.d.color; badge.style.background = v.d.color; badge.style.color = lineTones(v.d.color).ink;
      document.getElementById('pgFill').style.background = v.d.color;
    }
    var pct = Math.round(frac * 1000) / 10;
    var between = passed ? [] : stopsBetween(v, r);
    drawStopDots(between, frac, prog.total);
    if (between.length) setText(document.getElementById('pgDist'), document.getElementById('pgDist').textContent + '\n' + tp(between.length, '{n} stop', '{n} stops'));
    document.getElementById('pgFill').style.height = pct + '%';
    document.getElementById('pgBus').style.bottom = pct + '%';
    box.setAttribute('aria-valuenow', Math.round(pct));
    box.setAttribute('aria-label', t('{line} to {dest}', { line: v.d.line || '', dest: titleCaseBg(focusedStop.name) || t('your stop') }) + ': ' + document.getElementById('pgDist').textContent + ' ' + document.getElementById('pgEta').textContent);
    box.hidden = false;
  }
  document.getElementById('stopProg').onclick = function () {   // tap: show the way to the stop again
    if (selected && focusedStop) { setFollow(false); fitRouteToStop(selected, focusedStop); }
  };
  var PASSED_STOP_MS = 3000;   // how long "passed" shows before tracking ends by itself
  setInterval(function () {
    if (!selected || !focusedStop) return;
    showProgress(selected);
    if (prog.passed && Date.now() - prog.passedAt > PASSED_STOP_MS) stopTracking();
  }, 500);
