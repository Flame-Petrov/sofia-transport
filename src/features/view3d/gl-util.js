  // ---------- WebGL helpers shared by the 3D view's custom layers ----------
  // A linked program from vertex and fragment source. `attributes` (optional) fixes their locations 0, 1, 2…
  // before linking. Throws with the driver's log when a shader does not compile or the program does not link.
  function glProgram(gl, vertex, fragment, attributes) {
    var program = gl.createProgram();
    [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].forEach(function (pair) {
      var shader = gl.createShader(pair[0]);
      gl.shaderSource(shader, pair[1]); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader); gl.deleteShader(shader);
    });
    (attributes || []).forEach(function (name, i) { gl.bindAttribLocation(program, i, name); });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    return program;
  }
  // Custom layers draw in metres from a Mercator origin near the camera, so float32 keeps detail at close zoom.
  // The origin stays until the map's centre is more than `limit` Mercator units from it; a new origin (that centre)
  // carries .unit, one metre in Mercator units. A layer rebuilds its geometry when the origin changes.
  function glOrigin(origin, center, limit) {
    if (origin && !(Math.hypot(center.x - origin.x, center.y - origin.y) > limit)) return origin;
    center.unit = center.meterInMercatorCoordinateUnits();
    return center;
  }
  // The map's matrix split for an origin: the origin in clip space (`anchor`, worked out in double precision so close
  // zoom does not jitter) and the matrix scaled to metres (`offsets`). Each fills and returns an array the layer
  // keeps from frame to frame (Float32Array(4) and Float32Array(16)): the values the GPU gets are the same float32s.
  function glAnchor(matrix, origin, anchor) {
    for (var i = 0; i < 4; i++) anchor[i] = matrix[i] * origin.x + matrix[i + 4] * origin.y + matrix[i + 12];
    return anchor;
  }
  function glOffsets(matrix, unit, offsets) {
    for (var i = 0; i < 16; i++) offsets[i] = matrix[i] * unit;
    return offsets;
  }
  // Instanced drawing with WebGL 2, or WebGL 1's ANGLE extension: { divisor(attribute, n), draw(vertexCount, instances) }.
  // Throws when neither is there.
  function glInstancing(gl) {
    var ext = gl.drawArraysInstanced ? null : gl.getExtension('ANGLE_instanced_arrays');
    if (!gl.drawArraysInstanced && !ext) throw Error('Instanced drawing is unavailable');
    return ext ? { divisor: function (a, n) { ext.vertexAttribDivisorANGLE(a, n); }, draw: function (count, n) { ext.drawArraysInstancedANGLE(gl.TRIANGLES, 0, count, n); } }
      : { divisor: function (a, n) { gl.vertexAttribDivisor(a, n); }, draw: function (count, n) { gl.drawArraysInstanced(gl.TRIANGLES, 0, count, n); } };
  }

  function mercatorX(lng) { return (lng + 180) / 360; }
  function mercatorY(lat) {
    return (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
  }

  // Shared weather uniform uploader (zero allocations per frame):
  // uFogColor = vec3(r, g, b), uWeather = vec4(wrap, fogScalePerClipW, wet, snow).
  // Clip-space gl_Position.w is camera depth in MapLibre world pixels; dividing fogDensity (1/m)
  // by worldPixelsPerMetre converts exp(-w * uWeather.y) directly to exp(-depthMetres * fogDensity).
  var glFogBuf = new Float32Array(3), glWeatherBuf = new Float32Array(4);
  function glWorldPxPerMetre(map) {
    if (!map || typeof map.getZoom !== 'function') return 1;
    var c = (map.transform && map.transform.center) || (map.getCenter && map.getCenter());
    var lat = c && Number.isFinite(c.lat) ? c.lat : 42.6977;
    var unit = 1 / (2 * Math.PI * MERCATOR_EARTH_RADIUS_M * Math.cos(lat * Math.PI / 180));
    return Math.max(1e-6, 512 * Math.pow(2, map.getZoom()) * unit);
  }
  function glApplyWeather(gl, locFog, locWeather, map, light, fogMult) {
    var fc = light && light.fogColor;
    glFogBuf[0] = fc ? fc[0] : 0.965;
    glFogBuf[1] = fc ? fc[1] : 0.953;
    glFogBuf[2] = fc ? fc[2] : 0.933;
    var density = ((light && light.fogDensity) || 0) * (fogMult === undefined ? 1 : fogMult);
    glWeatherBuf[0] = (light && light.wrap) || 0;
    glWeatherBuf[1] = density > 0 ? density / glWorldPxPerMetre(map) : 0;
    glWeatherBuf[2] = (light && light.wet) || 0;
    glWeatherBuf[3] = (light && light.snow) || 0;
    if (locFog) gl.uniform3fv(locFog, glFogBuf);
    if (locWeather) gl.uniform4fv(locWeather, glWeatherBuf);
    return glWeatherBuf;
  }
