  // Single-draw-call soft precipitation (rain streaks and snowflakes) for the 3D view.
  // Placed below `v3-stops` and `.v3-vehicle-numbers` so transit stop icons, vehicle badges and popups
  // always sit crisp and unobstructed on top. Sleeping at 0 draw calls and 0 repaints when dry or under
  // `prefers-reduced-motion: reduce`.
  var weatherParticles = (function () {
    var MAX_DESKTOP = 360, MAX_MOBILE = 180;
    var VERTEX = [
      'attribute vec2 aQuad;',
      'attribute vec4 aSeed;',   // x0, y0, depthLayer (0 far .. 1 near), phase
      'uniform vec4 uView;',     // width, height, timeSec, slant
      'uniform vec4 uMode;',     // rain, flurry, camShiftX, camShiftY
      'void main(){',
      '  bool isSnow = uMode.y > uMode.x;',
      '  float intensity = isSnow ? uMode.y : uMode.x;',
      '  float depth = aSeed.z, phase = aSeed.w;',
      '  float t = uView.z, slant = uView.w;',
      '  float speed = isSnow ? (0.13 + 0.19 * depth) * (0.75 + 0.35 * intensity) : (0.95 + 0.85 * depth) * (0.8 + 0.35 * intensity);',
      '  float parallax = 0.35 + 0.9 * depth;',
      '  float fall = fract(aSeed.y + t * speed + uMode.w * parallax * 0.25);',
      '  float flutter = isSnow ? sin(t * (1.1 + phase * 1.4) + phase * 6.2832) * (0.018 + 0.016 * depth) : 0.0;',
      '  float x = fract(aSeed.x + fall * slant * (isSnow ? 0.55 : 0.85) + flutter + uMode.z * parallax);',
      '  float y = 1.0 - fall;',
      '  vec2 center = vec2(x * 2.0 - 1.0, y * 2.0 - 1.0);',
      '  vec2 pxSize;',
      '  vec2 offset;',
      '  if (isSnow) {',
      '    float r = (2.4 + 4.4 * depth) * (0.85 + 0.25 * intensity);',
      '    pxSize = vec2(r, r);',
      '    offset = aQuad * pxSize;',
      '  } else {',
      '    float w = 1.05 + 1.1 * depth;',
      '    float len = (15.0 + 24.0 * depth) * (0.75 + 0.4 * intensity);',
      '    vec2 dir = normalize(vec2(slant * 0.7, -1.0));',
      '    vec2 perp = vec2(-dir.y, dir.x);',
      '    offset = perp * (aQuad.x * w) + dir * (aQuad.y * len);',
      '  }',
      '  vec2 ndc = center + offset * 2.0 / max(uView.xy, vec2(1.0));',
      '  gl_Position = vec4(ndc, 0.0, 1.0);',
      '  vUv = aQuad;',
      '  vAlpha = (isSnow ? (0.24 + 0.22 * (1.0 - depth * 0.35)) : (0.10 + 0.11 * (1.0 - depth * 0.45)))',
      '    * clamp(intensity * 1.15, 0.25, 1.0)',
      '    * smoothstep(0.0, 0.12, fall) * smoothstep(1.0, 0.86, fall);',
      '  vSnow = isSnow ? 1.0 : 0.0;',
      '}'
    ];
    // Add varyings at top of VERTEX cleanly:
    var VERTEX_SRC = 'varying vec2 vUv; varying float vAlpha, vSnow;\n' + VERTEX.join('\n');
    var FRAGMENT_SRC = [
      'precision mediump float;',
      'uniform vec3 uTint;',
      'varying vec2 vUv; varying float vAlpha, vSnow;',
      'void main(){',
      '  float mask;',
      '  if (vSnow > 0.5) {',
      '    float d = length(vUv);',
      '    mask = smoothstep(1.0, 0.08, d);',
      '    mask *= mask;',
      '  } else {',
      '    float across = smoothstep(1.0, 0.12, abs(vUv.x));',
      '    float along = smoothstep(1.0, 0.0, abs(vUv.y));',
      '    mask = across * along;',
      '  }',
      '  float a = mask * vAlpha;',
      '  gl_FragColor = vec4(uTint * a, a);',
      '}'
    ].join('\n');

    function buildSeeds(n) {
      var data = new Float32Array(n * 4), seed = 1337;
      function next() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
      for (var i = 0; i < n; i++) {
        var o = i * 4;
        data[o] = next();
        data[o + 1] = next();
        data[o + 2] = Math.pow(next(), 1.25);   // slightly more mid/far particles than huge foreground ones
        data[o + 3] = next();
      }
      return data;
    }

    function buildQuad() {
      return new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    }

    var isDrawing = false;
    function reduced() {
      return typeof reduceMotion !== 'undefined' ? !!reduceMotion
        : !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    function active() {
      if (typeof weather === 'undefined' || !weather.enabled() || reduced()) return false;
      var s = weather.state();
      return (s.rain || 0) >= 0.02 || (s.flurry || 0) >= 0.02;
    }

    function layer(options) {
      var map = null, program = null, quadBuf = null, seedBuf = null, instanced = null, loc = {}, ready = false;
      var viewBuf = new Float32Array(4), modeBuf = new Float32Array(4), tintBuf = new Float32Array(3);
      var slowTimer = 0, startedAt = 0;

      function scheduleNext() {
        if (!map || (typeof document !== 'undefined' && document.hidden)) return;
        if (typeof renderBudget !== 'undefined' && renderBudget.slow) {
          if (!slowTimer) slowTimer = setTimeout(function () { slowTimer = 0; if (map) map.triggerRepaint(); }, 33);
        } else {
          map.triggerRepaint();
        }
      }

      return {
        id: (options && options.id) || 'v3-weather',
        type: 'custom',
        renderingMode: '2d',
        onAdd: function (owner, gl) {
          map = owner;
          startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          try { instanced = glInstancing(gl); } catch (e) { ready = false; return; }
          program = glProgram(gl, VERTEX_SRC, FRAGMENT_SRC, ['aQuad', 'aSeed']);
          ['uView', 'uMode', 'uTint'].forEach(function (k) { loc[k] = gl.getUniformLocation(program, k); });
          loc.aQuad = gl.getAttribLocation(program, 'aQuad');
          loc.aSeed = gl.getAttribLocation(program, 'aSeed');
          quadBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
          gl.bufferData(gl.ARRAY_BUFFER, buildQuad(), gl.STATIC_DRAW);
          seedBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
          gl.bufferData(gl.ARRAY_BUFFER, buildSeeds(MAX_DESKTOP), gl.STATIC_DRAW);
          ready = true;
        },
        render: function (gl) {
          isDrawing = false;
          if (!ready || !active()) return;
          var w = weather.state(), rain = w.rain || 0, flurry = w.flurry || 0;
          var light = daylight.lighting();
          var canvas = map.getCanvas();
          var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
          var now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
          var bearing = (map.getBearing ? map.getBearing() : 0) * Math.PI / 180;
          var wx = w.wind ? w.wind[0] : 0, wy = w.wind ? w.wind[1] : 0;
          var screenWind = wx * Math.cos(bearing) - wy * Math.sin(bearing);
          var slant = Math.max(-0.44, Math.min(0.44, screenWind * 0.055));

          var c = (map.transform && map.transform.center) || (map.getCenter && map.getCenter()) || { lng: 23.3219, lat: 42.6977 };
          var panE = (c.lng - 23.3219) * 180, panN = (c.lat - 42.6977) * 240;
          var shiftX = panE * Math.cos(bearing) - panN * Math.sin(bearing) + bearing * 0.22;
          var shiftY = (map.getPitch ? map.getPitch() : 60) * 0.008;

          viewBuf[0] = cw; viewBuf[1] = ch; viewBuf[2] = now * 0.001; viewBuf[3] = slant;
          modeBuf[0] = rain; modeBuf[1] = flurry; modeBuf[2] = shiftX; modeBuf[3] = shiftY;

          // Tint precipitation by the current sky/ambient light so night rain/snow stays subtle, never glaring white.
          var amb = light.ambient || [0.74, 0.75, 0.78], fog = light.fogColor || [0.85, 0.87, 0.9];
          var lampLift = (light.lamp || 0) * 0.12;
          var isSnow = flurry > rain;
          for (var i = 0; i < 3; i++) {
            var base = isSnow ? (0.45 * amb[i] + 0.55 * Math.min(1, fog[i] * 1.12)) : (0.5 * amb[i] + 0.5 * fog[i]);
            tintBuf[i] = Math.min(1, Math.max(0.14, base + lampLift * (i === 0 ? 1.05 : i === 1 ? 0.95 : 0.85)));
          }

          var mobileOrSlow = (typeof IS_IOS !== 'undefined' && IS_IOS) || (typeof renderBudget !== 'undefined' && renderBudget.slow);
          var cap = mobileOrSlow ? MAX_MOBILE : MAX_DESKTOP;
          var intensity = Math.max(rain, flurry);
          var count = Math.max(24, Math.min(cap, Math.round(cap * (0.3 + 0.7 * intensity))));

          gl.useProgram(program);
          gl.disable(gl.CULL_FACE);
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

          gl.uniform4fv(loc.uView, viewBuf);
          gl.uniform4fv(loc.uMode, modeBuf);
          gl.uniform3fv(loc.uTint, tintBuf);

          gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
          gl.enableVertexAttribArray(loc.aQuad);
          gl.vertexAttribPointer(loc.aQuad, 2, gl.FLOAT, false, 8, 0);

          gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
          gl.enableVertexAttribArray(loc.aSeed);
          gl.vertexAttribPointer(loc.aSeed, 4, gl.FLOAT, false, 16, 0);
          instanced.divisor(loc.aSeed, 1);

          instanced.draw(6, count);
          isDrawing = true;

          instanced.divisor(loc.aSeed, 0);
          gl.disableVertexAttribArray(loc.aSeed);
          gl.disableVertexAttribArray(loc.aQuad);
          gl.depthMask(true);
          gl.enable(gl.DEPTH_TEST);

          scheduleNext();
        },
        onRemove: function (_, gl) {
          isDrawing = false;
          if (slowTimer) { clearTimeout(slowTimer); slowTimer = 0; }
          if (quadBuf) gl.deleteBuffer(quadBuf);
          if (seedBuf) gl.deleteBuffer(seedBuf);
          if (program) gl.deleteProgram(program);
          map = null; ready = false;
        }
      };
    }

    return {
      layer: layer,
      active: active,
      drawing: function () { return isDrawing; }
    };
  })();
