const test = require('node:test');
const assert = require('node:assert/strict');
const { app, fixedDate, noop } = require('./app.cjs');

const MOONLESS_DAY = { clearInterval: noop, Date: fixedDate('2026-11-11T10:00:00Z') };

test('WMO codes classify into all eight Sofia weather presets and physical sensors upgrade dry codes', () => {
  const { weather } = app([]);
  assert.equal(weather.classifyWmo(0), 'clear');
  assert.equal(weather.classifyWmo(1), 'clear');
  assert.equal(weather.classifyWmo(2), 'partly');
  assert.equal(weather.classifyWmo(3), 'overcast');
  assert.equal(weather.classifyWmo(45), 'fog');
  assert.equal(weather.classifyWmo(48), 'fog');
  assert.equal(weather.classifyWmo(53), 'drizzle');
  assert.equal(weather.classifyWmo(61), 'drizzle');
  assert.equal(weather.classifyWmo(63), 'rain');
  assert.equal(weather.classifyWmo(81), 'rain');
  assert.equal(weather.classifyWmo(73), 'snow');
  assert.equal(weather.classifyWmo(86), 'snow');
  assert.equal(weather.classifyWmo(95), 'storm');

  // Sensor upgrades when WMO code lags behind actual precipitation or low visibility
  const snowy = weather.vectorFromSample(weather.sanitize({ current: { weather_code: 3, cloud_cover: 95, snowfall: 0.4, temperature_2m: -1.5 } }));
  assert.equal(snowy.kind, 'snow');
  assert.ok(snowy.snow > 0.4 && snowy.flurry > 0.4 && snowy.rain === 0);

  const foggy = weather.vectorFromSample(weather.sanitize({ current: { weather_code: 3, cloud_cover: 90, visibility: 600, relative_humidity_2m: 96 } }));
  assert.equal(foggy.kind, 'fog');
  assert.ok(foggy.haze > 0.85 && foggy.headlights > 0.4);

  // Guard against false fog WMO 45/48 when visibility is high (e.g. 31.7 km on a clear cold morning)
  const clearCold = weather.vectorFromSample(weather.sanitize({ current: { weather_code: 45, cloud_cover: 20, visibility: 31700, temperature_2m: 2.7 } }));
  assert.equal(clearCold.kind, 'clear');
  assert.equal(clearCold.haze, 0);
});

test('malformed, hostile or out-of-range API payloads are clamped or rejected safely', () => {
  const { weather } = app([]);
  for (const bad of [null, undefined, '', 42, [], {}, { current: null }, { current: [] }, { current: { temperature_2m: 10 } },
    { current: { weather_code: NaN, cloud_cover: 'sunny' } }, { current: { weather_code: {}, cloud_cover: true } }]) {
    assert.equal(weather.sanitize(bad), null);
  }

  const clamped = weather.sanitize({
    current_units: { wind_speed_10m: 'km/h' },
    current: {
      weather_code: 999,
      cloud_cover: 500,
      precipitation: -10,
      rain: 9999,
      snowfall: -4,
      visibility: -200,
      wind_speed_10m: 36,   // 36 km/h -> 10 m/s
      wind_direction_10m: 90,   // easterly wind -> blows west (-X)
      temperature_2m: -100,
      relative_humidity_2m: 250
    }
  });
  assert.ok(clamped);
  assert.equal(clamped.code, 99);
  assert.equal(clamped.cloudCover, 100);
  assert.equal(clamped.precip, 0);
  assert.equal(clamped.rainMm, 100);
  assert.equal(clamped.snowCm, 0);
  assert.equal(clamped.visibility, 50);
  assert.ok(Math.abs(clamped.windSpeed - 10) < 1e-6);
  assert.equal(clamped.tempC, -40);
  assert.equal(clamped.humidity, 100);

  const vec = weather.vectorFromSample(clamped);
  for (const k of ['cloud', 'haze', 'wet', 'snow', 'rain', 'flurry', 'headlights']) {
    assert.ok(vec[k] >= 0 && vec[k] <= 1, k + ' out of [0,1]: ' + vec[k]);
  }
  assert.ok(vec.wind[0] < -9.9 && Math.abs(vec.wind[1]) < 1e-6, 'east wind blows west: ' + vec.wind);
});

test('offline or failed weather fetches fall back to clear with backoff, and fresh cache avoids an extra network hit', async () => {
  let now = 1_700_000_000_000, fetches = 0, shouldFail = true;
  const stored = new Map(), timers = [];
  const make = () => app([], {
    Date: { now: () => now },
    store: (k, v) => { if (v === undefined) return stored.get(k) || null; stored.set(k, v); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; },
    fetchWithin: async () => {
      fetches++;
      if (shouldFail) throw new Error('offline');
      return { current: { weather_code: 63, cloud_cover: 95, rain: 2.8, visibility: 3500, temperature_2m: 8.2, wind_speed_10m: 4, wind_direction_10m: 270 } };
    }
  });

  const a = make();
  a.weather.setEnabled(true);
  await new Promise(r => setImmediate(r));
  assert.equal(fetches, 1);
  assert.equal(a.weather.state().kind, 'clear');
  assert.equal(timers.at(-1).ms, 120000);   // 2 min initial failure backoff

  shouldFail = false;
  now += 15 * 60e3;
  await a.weather.refresh();
  assert.equal(fetches, 2);
  assert.equal(a.weather.state().kind, 'rain');
  assert.match(a.weather.summary(), /Sofia · 8°C · Rain/);
  assert.ok(stored.has('sofia_weather_cache_v2'));
  a.weather.preview('snow');
  assert.equal(a.weather.summary(), 'Snow · Preview');
  a.weather.preview(null);

  // Reload 3 minutes later: fresh cache restores immediately with 0 network calls
  now += 3 * 60e3;
  const b = make();
  const before = fetches;
  b.weather.setEnabled(true);
  assert.equal(fetches, before);
  assert.equal(b.weather.state().kind, 'rain');

  // Reload 40 minutes later: expired cache is discarded and a fresh fetch runs
  now += 40 * 60e3;
  const c = make();
  c.weather.setEnabled(true);
  await new Promise(r => setImmediate(r));
  assert.equal(fetches, before + 1);
});

test('daylight + weather compose standalone and together: softening shadows, preserving night lamps and restoring afternoon when off', () => {
  const { weather, daylight, shadows } = app([], MOONLESS_DAY);

  // Both off: exact fixed afternoon
  const base = daylight.state();
  assert.equal(base.lighting.wrap, 0);
  assert.equal(base.lighting.fogDensity, 0);
  assert.equal(base.lighting.lamp, 0);
  assert.equal(base.sky['sky-color'], '#DCE9F5');

  // Standalone weather (Day & Night off, Live weather on with rain):
  weather.preview('rain');
  weather.setEnabled(true);
  const rainyAfternoon = daylight.state();
  assert.equal(daylight.enabled(), false);
  assert.ok(rainyAfternoon.lighting.wrap > 0.4);
  assert.ok(rainyAfternoon.lighting.fogDensity > 0.0003);
  assert.ok(rainyAfternoon.lighting.wet > 0.8);
  assert.ok(rainyAfternoon.lighting.lamp > 0.35, 'early vehicle headlights in daytime rain');
  assert.notEqual(rainyAfternoon.sky['sky-color'], '#DCE9F5');

  // Combined with Day & Night at noon: clouds and fog attenuate shadows smoothly
  daylight.setEnabled(true);
  daylight.preview(12 * 60);
  weather.preview('clear');
  const clearShadow = shadows.strength(null);
  weather.preview('overcast');
  const overcastShadow = shadows.strength(null);
  weather.preview('fog');
  const fogShadow = shadows.strength(null);
  assert.ok(clearShadow > 0.25, 'clear shadow ' + clearShadow);
  assert.ok(overcastShadow < clearShadow * 0.45 && overcastShadow > 0.02, 'overcast shadow ' + overcastShadow);
  assert.ok(fogShadow < 0.06, 'fog shadow ' + fogShadow);

  // Combined at night + rain: full night lamps stay on and fog color stays dark for night
  daylight.preview(22 * 60);
  weather.preview('rain');
  const rainyNight = daylight.state();
  assert.ok(rainyNight.night > 0.99);
  assert.ok(rainyNight.lighting.lamp > 0.99);
  assert.ok(rainyNight.lighting.fogColor[2] < 0.25, 'night fog stays dark: ' + rainyNight.lighting.fogColor);

  // Turning both off restores the exact fixed afternoon
  weather.preview(null);
  weather.setEnabled(false);
  daylight.preview(null);
  daylight.setEnabled(false);
  assert.equal(daylight.state(), base);
});

test('weatherParticles sleeps when dry or under prefers-reduced-motion, and degrades safely without WebGL instancing', () => {
  const a = app(['features/view3d/weather-particles'], { reduceMotion: false });
  a.weather.setEnabled(true);
  a.weather.preview('fog');
  assert.equal(a.weatherParticles.active(), false, 'fog alone uses mist shader, no rain/snow particles');
  a.weather.preview('rain');
  assert.equal(a.weatherParticles.active(), true);
  a.weather.preview('snow');
  assert.equal(a.weatherParticles.active(), true);

  const reduced = app(['features/view3d/weather-particles'], { reduceMotion: true });
  reduced.weather.setEnabled(true);
  reduced.weather.preview('storm');
  assert.equal(reduced.weatherParticles.active(), false, 'reduced motion disables animated particles');

  // WebGL 1 without ANGLE_instanced_arrays must not throw in onAdd, render or onRemove
  const layer = a.weatherParticles.layer();
  const glNoInst = new Proxy({ drawArraysInstanced: undefined, getExtension: () => null }, { get: (o, k) => k in o ? o[k] : noop });
  const mockMap = { getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), triggerRepaint: noop };
  assert.doesNotThrow(() => layer.onAdd(mockMap, glNoInst));
  assert.doesNotThrow(() => layer.render(glNoInst));
  assert.doesNotThrow(() => layer.onRemove(mockMap, glNoInst));
});
