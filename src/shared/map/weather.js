  // Live weather over Sofia for the 3D view: reads current conditions from Open-Meteo, validates and
  // caches them, and exposes a smooth 0..1 atmosphere vector (`state()`) for `daylight` and the custom
  // 3D shaders. Switched off (or offline without a fresh reading), every reader gets `CLEAR`.
  var weather = (function () {
    var RAD = Math.PI / 180;
    var API_URL = 'https://api.open-meteo.com/v1/forecast?latitude=42.6977&longitude=23.3219' +
      '&current=temperature_2m,relative_humidity_2m,precipitation,rain,snowfall,weather_code,cloud_cover,visibility,wind_speed_10m,wind_direction_10m' +
      '&wind_speed_unit=ms&models=gfs_seamless';
    var CACHE_KEY = 'sofia_weather_cache_v2';
    var POLL_MS = 12 * 60e3, FRESH_MS = 10 * 60e3, TTL_MS = 30 * 60e3, RETRY_BASE_MS = 2 * 60e3, EASE_MS = 2500;

    function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
    function num(v, lo, hi, fallback) {
      if (v === null || v === undefined || v === '' || typeof v === 'boolean' || typeof v === 'object') return fallback;
      var n = +v;
      return Number.isFinite(n) ? clamp(n, lo, hi) : fallback;
    }
    function reducedMotion() {
      return typeof reduceMotion !== 'undefined' ? !!reduceMotion
        : !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function makeVec(kind, label, cloud, haze, wet, snow, rain, flurry, wx, wy, headlights, tempC) {
      return {
        kind: kind, label: label,
        cloud: cloud, haze: haze, wet: wet, snow: snow,
        rain: rain, flurry: flurry,
        wind: [wx, wy], headlights: headlights,
        tempC: tempC === undefined ? null : tempC
      };
    }

    var CLEAR = makeVec('clear', 'Clear', 0, 0, 0, 0, 0, 0, 0, 0, 0, null);
    var PRESETS = {
      clear: makeVec('clear', 'Clear', 0, 0, 0, 0, 0, 0, 0, 0, 0, 18),
      partly: makeVec('partly', 'Partly cloudy', 0.42, 0.06, 0, 0, 0, 0, 1.1, 0.4, 0, 16),
      overcast: makeVec('overcast', 'Overcast', 0.88, 0.18, 0, 0, 0, 0, 1.8, 0.6, 0.12, 12),
      fog: makeVec('fog', 'Fog', 0.94, 0.88, 0.28, 0, 0, 0, 0.5, 0.2, 0.55, 5),
      drizzle: makeVec('drizzle', 'Light rain', 0.86, 0.38, 0.6, 0, 0.4, 0, 2.1, 0.8, 0.38, 9),
      rain: makeVec('rain', 'Rain', 0.95, 0.56, 0.9, 0, 0.78, 0, 3.6, 1.4, 0.52, 8),
      storm: makeVec('storm', 'Thunderstorm', 1.0, 0.72, 1.0, 0, 1.0, 0, 6.2, 2.4, 0.82, 11),
      snow: makeVec('snow', 'Snow', 0.92, 0.62, 0.22, 0.9, 0, 0.85, 2.4, 1.0, 0.55, -2)
    };

    // Classify WMO weather interpretation codes (0..99) into our eight atmosphere presets.
    function classifyWmo(code) {
      if (code >= 95 && code <= 99) return 'storm';
      if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
      if (code === 66 || code === 67) return 'rain';
      if ((code >= 61 && code <= 65) || (code >= 80 && code <= 82)) return code === 61 || code === 80 ? 'drizzle' : 'rain';
      if (code >= 51 && code <= 57) return 'drizzle';
      if (code === 45 || code === 48) return 'fog';
      if (code === 3) return 'overcast';
      if (code === 2) return 'partly';
      return 'clear';
    }

    function sanitize(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      var cur = raw.current && typeof raw.current === 'object' && !Array.isArray(raw.current) ? raw.current : raw;
      var hasCode = num(cur.weather_code, -1, 100, -1) >= 0;
      var hasCloud = num(cur.cloud_cover, -1, 101, -1) >= 0;
      if (!hasCode && !hasCloud) return null;
      var units = raw.current_units && typeof raw.current_units === 'object' ? raw.current_units : null;
      var windScale = units && units.wind_speed_10m === 'km/h' ? 1 / 3.6 : 1;
      var code = Math.round(num(cur.weather_code, 0, 99, 0));
      var temp = num(cur.temperature_2m, -40, 50, null);
      return {
        code: code,
        cloudCover: num(cur.cloud_cover, 0, 100, code >= 3 ? 85 : code === 2 ? 45 : 0),
        precip: num(cur.precipitation, 0, 100, 0),
        rainMm: num(cur.rain, 0, 100, 0),
        snowCm: num(cur.snowfall, 0, 50, 0),
        visibility: num(cur.visibility, 50, 50000, 20000),
        windSpeed: clamp(num(cur.wind_speed_10m, 0, 160, 0) * windScale, 0, 45),
        windDir: num(cur.wind_direction_10m, 0, 360, 270),
        tempC: temp === null ? null : Math.round(temp * 10) / 10,
        humidity: num(cur.relative_humidity_2m, 0, 100, 60)
      };
    }

    function vectorFromSample(s) {
      var kind = classifyWmo(s.code);
      // Guard against NWP models flagging fog (WMO 45/48) during clear cold inversions when visibility is high.
      if (kind === 'fog' && s.visibility >= 3500) {
        kind = s.cloudCover >= 75 ? 'overcast' : s.cloudCover >= 28 ? 'partly' : 'clear';
      }
      // Upgrade dry WMO codes if physical sensors report active snow, rain or thick fog.
      if (kind === 'clear' || kind === 'partly' || kind === 'overcast') {
        if (s.snowCm >= 0.05) kind = 'snow';
        else if (s.rainMm >= 1.2 || s.precip >= 1.2) kind = 'rain';
        else if (s.rainMm >= 0.1 || s.precip >= 0.15) kind = 'drizzle';
        else if (s.visibility < 1400) kind = 'fog';
        else if (s.cloudCover >= 78) kind = 'overcast';
        else if (s.cloudCover >= 28 && kind === 'clear') kind = 'partly';
      }
      var base = PRESETS[kind] || PRESETS.clear;
      var cloud = clamp(Math.max(s.cloudCover / 100, base.cloud * 0.85), 0, 1);
      var visHaze = s.visibility >= 15000 ? 0 : clamp(1 - (s.visibility - 700) / 14300, 0, 1);
      var haze = clamp(Math.max(visHaze * visHaze * (3 - 2 * visHaze), base.haze * 0.85), 0, 1);
      var rainRate = Math.max(s.rainMm, s.snowCm > 0 ? 0 : s.precip);
      var rain = kind === 'snow' ? 0 : clamp(Math.max(rainRate / 3.5, base.rain), 0, 1);
      var flurry = clamp(Math.max(s.snowCm / 0.8, base.flurry), 0, 1);
      var wet = clamp(Math.max(rain * 0.95, s.precip / 2.2, base.wet, s.humidity > 92 && haze > 0.5 ? 0.25 : 0), 0, 1);
      var freezing = s.tempC !== null && s.tempC <= 1.0;
      var snow = clamp(Math.max(flurry * 0.95, base.snow, freezing && s.snowCm > 0 ? 0.55 : 0), 0, 1);
      if (snow > 0.4) wet = Math.min(wet, 0.3);
      // Meteorological wind direction is where wind blows from (clockwise from north).
      // Convert to Mercator east (+X) and south (+Y) drift velocity in m/s.
      var fromRad = s.windDir * RAD;
      var wx = -Math.sin(fromRad) * s.windSpeed, wy = Math.cos(fromRad) * s.windSpeed;
      var headlights = clamp(Math.max(base.headlights, haze * 0.65, rain * 0.6, flurry * 0.6), 0, 0.85);
      return makeVec(kind, base.label, cloud, haze, wet, snow, rain, flurry, wx, wy, headlights, s.tempC);
    }

    var enabled = false, previewKind = null, listeners = [];
    var liveVec = null, lastFetchedAt = 0, inflight = null, pollTimer = 0, easeFrame = 0, failures = 0;
    var fromVec = CLEAR, toVec = CLEAR, easeStart = 0;
    var outVec = makeVec('clear', 'Clear', 0, 0, 0, 0, 0, 0, 0, 0, 0, null);

    function copyVec(src, dst) {
      dst.kind = src.kind; dst.label = src.label;
      dst.cloud = src.cloud; dst.haze = src.haze; dst.wet = src.wet; dst.snow = src.snow;
      dst.rain = src.rain; dst.flurry = src.flurry;
      dst.wind[0] = src.wind[0]; dst.wind[1] = src.wind[1];
      dst.headlights = src.headlights; dst.tempC = src.tempC;
      return dst;
    }
    copyVec(CLEAR, outVec);

    function lerpVec(a, b, k, dst) {
      dst.kind = b.kind; dst.label = b.label; dst.tempC = b.tempC !== null ? b.tempC : a.tempC;
      dst.cloud = a.cloud + (b.cloud - a.cloud) * k;
      dst.haze = a.haze + (b.haze - a.haze) * k;
      dst.wet = a.wet + (b.wet - a.wet) * k;
      dst.snow = a.snow + (b.snow - a.snow) * k;
      dst.rain = a.rain + (b.rain - a.rain) * k;
      dst.flurry = a.flurry + (b.flurry - a.flurry) * k;
      dst.wind[0] = a.wind[0] + (b.wind[0] - a.wind[0]) * k;
      dst.wind[1] = a.wind[1] + (b.wind[1] - a.wind[1]) * k;
      dst.headlights = a.headlights + (b.headlights - a.headlights) * k;
      return dst;
    }

    function notify() {
      var s = state();
      listeners.slice().forEach(function (fn) { fn(s); });
    }

    function stopEase() {
      if (easeFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(easeFrame);
      easeFrame = 0;
    }

    function stepEase() {
      easeFrame = 0;
      if (!enabled || previewKind) return;
      var now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      var t = clamp((now - easeStart) / EASE_MS, 0, 1);
      var k = t * t * (3 - 2 * t);
      lerpVec(fromVec, toVec, k, outVec);
      notify();
      if (t < 1 && typeof requestAnimationFrame === 'function') easeFrame = requestAnimationFrame(stepEase);
    }

    function applyTarget(next, immediate) {
      stopEase();
      toVec = next;
      if (immediate || reducedMotion() || typeof requestAnimationFrame !== 'function') {
        copyVec(next, outVec);
        notify();
        return;
      }
      fromVec = copyVec(outVec, makeVec(outVec.kind, outVec.label, 0, 0, 0, 0, 0, 0, 0, 0, 0, outVec.tempC));
      easeStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      easeFrame = requestAnimationFrame(stepEase);
    }

    function readCache() {
      if (typeof store !== 'function') return null;
      try {
        var raw = store(CACHE_KEY);
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !Number.isFinite(parsed.at)) return null;
        var age = Date.now() - parsed.at;
        if (age < 0 || age > TTL_MS) return null;
        var sample = sanitize(parsed.data);
        if (!sample) return null;
        return { vec: vectorFromSample(sample), at: parsed.at, fresh: age < FRESH_MS };
      } catch (e) { return null; }
    }

    function writeCache(data, at) {
      if (typeof store !== 'function') return;
      try { store(CACHE_KEY, JSON.stringify({ at: at, data: data })); } catch (e) {}
    }

    function clearPoll() {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = 0;
    }

    function scheduleNext(ms) {
      clearPoll();
      if (!enabled || previewKind) return;
      pollTimer = setTimeout(function () {
        pollTimer = 0;
        if (enabled && !previewKind && !(typeof document !== 'undefined' && document.hidden)) fetchNow();
      }, ms);
    }

    function fetchNow() {
      if (!enabled || previewKind) return Promise.resolve(state());
      if (inflight) return inflight;
      var reader = typeof fetchWithin === 'function'
        ? fetchWithin(API_URL, typeof JSON_TIMEOUT_MS === 'number' ? JSON_TIMEOUT_MS : 15000, 'json')
        : typeof fetch === 'function'
          ? fetch(API_URL).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          : Promise.reject(new Error('no fetch'));
      inflight = reader.then(function (json) {
        inflight = null;
        var sample = sanitize(json);
        if (!sample) throw new Error('Invalid weather response');
        failures = 0;
        lastFetchedAt = Date.now();
        writeCache(json, lastFetchedAt);
        var hadLive = !!liveVec;
        liveVec = vectorFromSample(sample);
        if (enabled && !previewKind) applyTarget(liveVec, !hadLive);
        scheduleNext(POLL_MS);
        return state();
      }, function () {
        inflight = null;
        failures++;
        var backoff = Math.min(POLL_MS, RETRY_BASE_MS * Math.pow(2, Math.min(3, failures - 1)));
        scheduleNext(backoff);
        return state();
      });
      return inflight;
    }

    function active() { return enabled; }

    function state() {
      if (!enabled) return CLEAR;
      if (previewKind && PRESETS[previewKind]) return PRESETS[previewKind];
      return outVec;
    }

    function summary() {
      if (!enabled) return '';
      var s = state();
      if (previewKind) return t(s.label) + ' · ' + t('Preview');
      if (!liveVec) return t('Sofia') + ' · ' + t('Checking weather…');
      var parts = [t('Sofia')];
      if (s.tempC !== null && Number.isFinite(s.tempC)) parts.push(Math.round(s.tempC) + '°C');
      parts.push(t(s.label));
      return parts.join(' · ');
    }

    return {
      presets: Object.keys(PRESETS),
      classifyWmo: classifyWmo,
      sanitize: sanitize,
      vectorFromSample: vectorFromSample,
      enabled: active,
      active: active,
      state: state,
      summary: summary,
      previewing: function () { return previewKind; },
      setEnabled: function (on) {
        on = !!on;
        if (on === enabled) return;
        enabled = on;
        if (!enabled) {
          stopEase();
          clearPoll();
          copyVec(CLEAR, outVec);
          notify();
          return;
        }
        if (previewKind && PRESETS[previewKind]) {
          copyVec(PRESETS[previewKind], outVec);
          notify();
          return;
        }
        if (!liveVec) {
          var cached = readCache();
          if (cached) {
            liveVec = cached.vec;
            lastFetchedAt = cached.at;
            copyVec(liveVec, outVec);
            notify();
            if (cached.fresh) { scheduleNext(Math.max(5000, POLL_MS - (Date.now() - cached.at))); return; }
          } else {
            copyVec(CLEAR, outVec);
            notify();
          }
        } else {
          copyVec(liveVec, outVec);
          notify();
        }
        if (!lastFetchedAt || Date.now() - lastFetchedAt >= FRESH_MS) fetchNow();
        else scheduleNext(Math.max(5000, POLL_MS - (Date.now() - lastFetchedAt)));
      },
      preview: function (kind) {
        if (kind === null || kind === undefined || kind === '') {
          if (previewKind === null) return;
          previewKind = null;
          if (enabled) {
            copyVec(liveVec || CLEAR, outVec);
            notify();
            if (!lastFetchedAt || Date.now() - lastFetchedAt >= FRESH_MS) fetchNow();
            else scheduleNext(POLL_MS);
          } else notify();
          return;
        }
        var key = String(kind).toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(PRESETS, key)) return;
        previewKind = key;
        stopEase();
        clearPoll();
        copyVec(PRESETS[key], outVec);
        notify();
      },
      // Test & diagnostics helper: feed a raw Open-Meteo payload directly without waiting on the network.
      ingest: function (json, immediate) {
        var sample = sanitize(json);
        if (!sample) return false;
        failures = 0;
        lastFetchedAt = Date.now();
        liveVec = vectorFromSample(sample);
        if (enabled && !previewKind) applyTarget(liveVec, immediate !== false);
        return true;
      },
      refresh: function () {
        if (!enabled || previewKind) return Promise.resolve(state());
        if (!lastFetchedAt || Date.now() - lastFetchedAt >= FRESH_MS) return fetchNow();
        return Promise.resolve(state());
      },
      subscribe: function (fn) {
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
      }
    };
  })();
