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
  // Instanced drawing with WebGL 2, or WebGL 1's ANGLE extension: { divisor(attribute, n), draw(vertexCount, instances) }.
  // Throws when neither is there.
  function glInstancing(gl) {
    var ext = gl.drawArraysInstanced ? null : gl.getExtension('ANGLE_instanced_arrays');
    if (!gl.drawArraysInstanced && !ext) throw Error('Instanced drawing is unavailable');
    return ext ? { divisor: function (a, n) { ext.vertexAttribDivisorANGLE(a, n); }, draw: function (count, n) { ext.drawArraysInstancedANGLE(gl.TRIANGLES, 0, count, n); } }
      : { divisor: function (a, n) { gl.vertexAttribDivisor(a, n); }, draw: function (count, n) { gl.drawArraysInstanced(gl.TRIANGLES, 0, count, n); } };
  }
