  // Ground shadows for the day and night cycle. MapLibre has none, so each custom layer draws its own
  // triangles again, flattened onto the ground along the light direction: a point at height h moves
  // by h * reach away from the sun. The reach is the true shadow length (1 / tan altitude) up to 1.5
  // heights and eases toward 3 heights below that, so a low sun does not smear shadows across the map.
  // The stencil keeps overlapping triangles to one layer of darkness. Only with the cycle and the Shadows switch on, on flat ground, and only while the sun or moon gives direct light.
  var shadows = (function () {
    var VERTEX = 'attribute vec3 pos; uniform vec4 anchor; uniform mat4 offsets; uniform vec2 reach;' +
      'void main(){vec3 p=pos; p.xy-=reach*p.z; gl_Position=anchor+offsets*vec4(p.xy,0.,0.);}';
    var FRAGMENT = 'precision mediump float; uniform float strength; void main(){gl_FragColor=vec4(0.,0.,0.,strength);}';
    var on = true;   // the Shadows switch in the 3D menu
    var outerPass = 0;   // the 3D debug HUD counts draws between begin() and end() as shadows
    var painter = null;   // the MapLibre painter of the map that last asked for shadows (see end())
    function strength(map) {
      if (map && map.painter) painter = map.painter;
      if (!on || !daylight.enabled() || (map && map.getTerrain && map.getTerrain())) return 0;
      var s = daylight.lighting().color[1] * 1.1;
      return s < 0.02 ? 0 : Math.min(0.42, s);
    }
    // East and south ground offset per unit of height, away from the light.
    // One array, refilled on every call: callers read it at once (frame loops call this several times a frame).
    var KNEE = 1.5, LIMIT = 3, reachOut = new Float32Array(2);
    function reach() {
      var d = daylight.lighting().dir, flat = Math.hypot(d[0], d[1]);
      if (!flat) { reachOut[0] = reachOut[1] = 0; return reachOut; }
      var raw = flat / Math.max(d[2], 1e-3);
      var len = raw <= KNEE ? raw : KNEE + (LIMIT - KNEE) * (1 - Math.exp(-(raw - KNEE) / (LIMIT - KNEE)));
      reachOut[0] = d[0] / flat * len; reachOut[1] = d[1] / flat * len;
      return reachOut;
    }
    function compile(gl) {
      var program = glProgram(gl, VERTEX, FRAGMENT);
      var loc = { pos: gl.getAttribLocation(program, 'pos') };
      ['anchor', 'offsets', 'reach', 'strength'].forEach(function (k) { loc[k] = gl.getUniformLocation(program, k); });
      return { program: program, loc: loc };
    }
    // Begin and end a shadow pass: blending, a clean stencil, no depth writes.
    function begin(gl) {
      outerPass = debug3d.swap(debug3d.P.SHADOWS);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false); gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
      gl.enable(gl.STENCIL_TEST); gl.stencilMask(0xFF); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.stencilFunc(gl.EQUAL, 0, 0xFF); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
    }
    // MapLibre clips fill and line layers to their tiles with stencil masks that it draws once and reuses for the
    // next layer of the same source (painter.currentStencilSource). This pass cleared the stencil and wrote its own
    // counts, so it clears the stencil again and makes MapLibre draw fresh masks for the next clipped layer.
    // Without that a line or fill layer drawn after a shadowing custom layer could be clipped away or leak past its tile.
    function end(gl) {
      gl.stencilMask(0xFF); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
      if (painter) painter.currentStencilSource = undefined;
      gl.disable(gl.STENCIL_TEST); gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      debug3d.swap(outerPass);
    }
    // Draw one layer's buffer (already bound) as shadows. `draw` issues the layer's drawArrays calls.
    function pass(gl, sp, map, anchor, offsets, stride, draw) {
      var k = strength(map);
      if (!k || !sp) return;
      gl.useProgram(sp.program);
      gl.uniform4fv(sp.loc.anchor, anchor); gl.uniformMatrix4fv(sp.loc.offsets, false, offsets);
      gl.uniform2fv(sp.loc.reach, reach()); gl.uniform1f(sp.loc.strength, k);
      begin(gl);
      gl.enableVertexAttribArray(sp.loc.pos);
      gl.vertexAttribPointer(sp.loc.pos, 3, gl.FLOAT, false, stride, 0);
      draw();
      gl.disableVertexAttribArray(sp.loc.pos);
      end(gl);
    }
    return { create: compile, pass: pass, strength: strength, reach: reach, begin: begin, end: end,
      enabled: function () { return on; }, setEnabled: function (value) { on = !!value; } };
  })();
