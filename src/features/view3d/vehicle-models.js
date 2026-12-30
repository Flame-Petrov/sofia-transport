  // The release embeds the three GLBs so the numbered page also works on its own.
  // Metro estimates use the rail vehicle silhouette and their own directed timetable path.
  function vehicleMeshType(type) { return type === 1 ? 0 : type; }
  var vehicleMeshes = { 0: '{{vehicle-model tram}}', 3: '{{vehicle-model bus}}', 11: '{{vehicle-model trolleybus}}' };
  var vehicleModelZoom = 16; // MapLibre zoom (17 on the flat map).
  var vehicleModelMetresPerUnit = 1.8;
  // Articulated models (trams, metro): the bellows sit at ±3.6 mesh units, the nose and tail at ±10.8.
  var vehicleModelPivotUnits = 3.6, vehicleModelEndUnits = 10.8;
  var decodedMeshes = {}, meshRequests = {}, meshRetryAt = {};
  function availableVehicleMesh(type) {
    var asset = vehicleMeshes[type];
    if (!asset || decodedMeshes[type]) return decodedMeshes[type];
    if (!asset.startsWith('models/')) {
      decodedMeshes[type] = vehicleMeshVertices(asset);
    } else if (!meshRequests[type] && !(Date.now() < meshRetryAt[type])) {
      meshRequests[type] = fetch(asset).then(function (response) {
        if (!response.ok) throw new Error('Vehicle model HTTP ' + response.status);
        return response.arrayBuffer();
      }).then(function (bytes) {
        decodedMeshes[type] = vehicleMeshVertices(new Uint8Array(bytes));
        view3d.vehicleSceneChanged();
      }).catch(function () {
        meshRetryAt[type] = Date.now() + 30000;
        setTimeout(view3d.vehicleSceneChanged, 30001);
      })
        .finally(function () { delete meshRequests[type]; });
    }
    return decodedMeshes[type];
  }
  function vehicleMeshVertices(encoded) {
    var bytes = typeof encoded === 'string'
      ? Uint8Array.from(atob(encoded), function (c) { return c.charCodeAt(0); }) : encoded;
    var jsonLength = new DataView(bytes.buffer).getUint32(12, true);
    var doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
    function values(index) {
      var a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
      return new Float32Array(bytes.buffer, 28 + jsonLength + view.byteOffset, a.count * 3);
    }
    var vertices = [];
    doc.meshes[0].primitives.forEach(function (primitive) {
      var p = values(primitive.attributes.POSITION), n = values(primitive.attributes.NORMAL);
      var tone = Math.pow(doc.materials[primitive.material].pbrMetallicRoughness.baseColorFactor[0], 1 / 2.2);
      for (var i = 0; i < p.length; i += 3) vertices.push(p[i], p[i+1], p[i+2], n[i], n[i+1], n[i+2], tone);
    });
    return new Float32Array(vertices);
  }

  // Every visible vehicle of one mesh type is drawn in a single instanced call: the mesh is the
  // per-vertex data, and each vehicle adds one row of position, headings, scale and colour.
  var VEHICLE_INSTANCE = [['anchor', 4], ['heading', 2], ['endHeadings', 4], ['scale', 1], ['color', 4]];
  var VEHICLE_INSTANCE_FLOATS = 15;
  var MESH_TYPES = Object.keys(vehicleMeshes).map(Number);   // the mesh types, drawn in this order
  var EARTH_CIRCUMFERENCE_M = 2 * Math.PI * MERCATOR_EARTH_RADIUS_M;   // as MapLibre's MercatorCoordinate
  // A line colour '#rrggbb' as one number, worked out once per colour.
  var vehicleColors = new Map();
  function colorOf(hex) {
    var rgb = vehicleColors.get(hex);
    if (rgb === undefined) { rgb = parseInt(String(hex).slice(1), 16) || 0; vehicleColors.set(hex, rgb); }
    return rgb;
  }
  // Frustum culling (frustum.js): a vehicle is drawn when a sphere round it reaches the screen. Its radius in mesh units
  // is the farthest vertex plus both bellows (an articulated end swings about them) and, while shadows are cast, the
  // shadow's reach from the roof.
  var vehicleMeshRadius = {};
  function vehicleModelRadius(type, reach) {
    var mesh = decodedMeshes[type];
    if (!(type in vehicleMeshRadius) && mesh) {
      var far = 0, high = 0;
      for (var i = 0; i < mesh.length; i += 7) {
        far = Math.max(far, Math.hypot(mesh[i], mesh[i + 1], mesh[i + 2])); high = Math.max(high, mesh[i + 1]);
      }
      vehicleMeshRadius[type] = { far: far + 2 * vehicleModelPivotUnits, high: high };
    }
    var r = vehicleMeshRadius[type];
    return r ? r.far + (reach ? Math.hypot(reach[0], reach[1]) * r.high : 0) : Infinity;
  }
  function vehicleModelLayer(points) {
    var map, program, buffers = {}, loc = {}, rows, instanced, ready = false, scratch = new Float32Array(VEHICLE_INSTANCE_FLOATS * 16);
    var screen = new Float64Array(24), counted = { vehicles: 0, drawn: 0 };
    // Kept from frame to frame, grown when needed: the vehicles in view, their mesh type and Mercator position,
    // and each mesh type's first row and row count in the instance buffer.
    var kept = [], keptType = new Int8Array(0), px = new Float64Array(0), py = new Float64Array(0), pz = new Float64Array(0), pu = new Float64Array(0);
    var groupFirst = new Int32Array(MESH_TYPES.length), groupCount = new Int32Array(MESH_TYPES.length), rowsCapacity = 0, instanceLocs = [], webgl2 = false;
    function grow(size) {
      var t = new Int8Array(size); t.set(keptType); keptType = t;
      [px, py, pz, pu] = [px, py, pz, pu].map(function (old) { var a = new Float64Array(size); a.set(old); return a; });
      kept.length = size;
    }
    return {
      id: 'v3-models', type: 'custom', renderingMode: '3d',
      culling: counted,   // the last frame: modelled vehicles, and how many of them were in view
      onAdd: function (owner, gl) {
        map = owner;
        instanced = glInstancing(gl);
        program = glProgram(gl, [
          'attribute vec3 pos, normal; attribute float tone; uniform mat4 matrix;',
          'attribute vec4 anchor, endHeadings, color; attribute vec2 heading; attribute float scale;',
          'uniform vec3 sunDir, sunColor, ambient; uniform float lamp, shadow; uniform vec2 reach; uniform vec4 uWeather; varying vec3 light, glow; varying vec2 vState; varying vec4 paint;',
          'vec3 orient(vec3 p, vec2 heading){ return vec3(dot(p.xz,heading),dot(p.xz,vec2(heading.y,-heading.x)),p.y); }',
          'void main(){',
          '  float pivot = sign(pos.z)*' + vehicleModelPivotUnits + ';',
          '  vec2 outer = pos.z > 0.0 ? endHeadings.zw : endHeadings.xy;',
          '  vec2 axis = normalize(mix(heading,outer,smoothstep(3.3,3.9,abs(pos.z))));',
          '  vec3 hinge = vec3(0.0,0.0,pivot);',
          '  vec3 world = orient(hinge,heading)+orient(pos-hinge,axis);',
          // Shadow pass: flatten the model onto the ground along the light.
          '  float onGround = shadow; if (shadow > 0.5) { world.xy -= reach*world.z; world.z = 0.0; }',
          '  gl_Position=anchor+matrix*vec4(world*scale,0.0);',
          '  paint = color;',
          '  vec3 facing = orient(normal,axis);',
          '  float wrap = uWeather.x, diff = max((dot(facing,sunDir)+wrap)/(1.0+wrap),0.0);',
          '  light = tone*(ambient+sunColor*diff);',
          // After dark or in rain/fog: lit cabin windows, white headlights, red tail lights and a soft wet roof sheen.
          '  float glass = 1.0-step(0.03,abs(tone-0.455)), side = 1.0-step(0.6,abs(normal.y));',
          '  float lamps = step(0.3,pos.y)*step(pos.y,1.15)*step(0.45,abs(pos.x))*step(0.5,tone);',
          '  float wetSheen = smoothstep(0.65,0.95,facing.z)*uWeather.z*0.07;',
          '  vState = vec2(onGround, clamp(1.0-exp(-max(gl_Position.w,0.0)*uWeather.y),0.0,0.72));',
          '  glow = vec3(wetSheen) + lamp*(glass*side*vec3(0.95,0.78,0.5)*0.8 + lamps*(step(0.6,normal.z)*vec3(1.0,0.95,0.8)*1.2 + step(normal.z,-0.6)*vec3(1.0,0.1,0.08)*0.9)); }'
        ].join('\n'), 'precision mediump float; uniform float strength; uniform vec3 uFogColor; varying vec4 paint; varying vec3 light, glow; varying vec2 vState; void main(){ gl_FragColor=vState.x>0.5 ? vec4(0.0,0.0,0.0,strength*paint.a) : vec4(mix(paint.rgb*light+glow,uFogColor,vState.y)*paint.a,paint.a); }');
        ['matrix','sunDir','sunColor','ambient','lamp','shadow','reach','strength','uFogColor','uWeather'].forEach(function (k) { loc[k] = gl.getUniformLocation(program,k); });
        ['pos','normal','tone'].concat(VEHICLE_INSTANCE.map(function (a) { return a[0]; })).forEach(function (k) { loc[k] = gl.getAttribLocation(program,k); });
        rows = gl.createBuffer(); rowsCapacity = 0;
        webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        instanceLocs = VEHICLE_INSTANCE.map(function (a) { return loc[a[0]]; });
        ready = true;   // only now: MapLibre keeps a layer whose onAdd threw and renders it every frame
      },
      render: function (gl, matrix) {
        if (!ready || map.getZoom() < vehicleModelZoom) return;
        var list = points(), terrain = map.getTerrain(), cast = shadows.strength(map), reach = cast ? shadows.reach() : null;
        var cull = frustum.enabled() && frustum.planes(matrix, 1, screen), n = 0, i;
        counted.vehicles = counted.drawn = 0;
        // The modelled vehicles in view: their Mercator position, worked out here (no MercatorCoordinate per vehicle).
        for (i = 0; i < list.length; i++) {
          var f = list[i];
          if (!f.model) continue;
          var type = vehicleMeshType(f.type), lat = f.c[1], cosLat = Math.cos(lat * Math.PI / 180);
          counted.vehicles++;
          var unit = 1 / (EARTH_CIRCUMFERENCE_M * cosLat), x = (180 + f.c[0]) / 360;
          var y = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
          var z = terrain ? (map.queryTerrainElevation(f.c) || 0) * unit : 0;
          if (cull && !frustum.sphere(screen, x, y, z, vehicleModelRadius(type, reach) * vehicleModelMetresPerUnit * unit)) continue;
          counted.drawn++;
          if (n === kept.length) grow(n * 2 + 16);
          kept[n] = f; keptType[n] = type; px[n] = x; py[n] = y; pz[n] = z; pu[n] = unit; n++;
        }
        if (!n) return;
        // One instance row per vehicle, grouped by mesh type, written into one array and uploaded once.
        var need = n * VEHICLE_INSTANCE_FLOATS, row = 0;
        if (scratch.length < need) scratch = new Float32Array(need * 2);
        for (var t = 0; t < MESH_TYPES.length; t++) {
          var meshType = MESH_TYPES[t];
          groupFirst[t] = row; groupCount[t] = 0;
          for (i = 0; i < n; i++) {
            if (keptType[i] !== meshType) continue;
            var g = kept[i], h = (g.bearing || 0) * Math.PI / 180, o = row * VEHICLE_INSTANCE_FLOATS;
            // Translate in double precision before uploading the small clip-space offset.
            for (var k = 0; k < 4; k++) scratch[o+k] = matrix[k]*px[i] + matrix[k+4]*py[i] + matrix[k+8]*pz[i] + matrix[k+12];
            var rear = g.sections ? g.sections[0] * Math.PI / 180 : h, front = g.sections ? g.sections[2] * Math.PI / 180 : h;
            scratch[o+4] = Math.cos(h); scratch[o+5] = Math.sin(h);
            scratch[o+6] = Math.cos(rear); scratch[o+7] = Math.sin(rear); scratch[o+8] = Math.cos(front); scratch[o+9] = Math.sin(front);
            scratch[o+10] = vehicleModelMetresPerUnit * pu[i];
            var rgb = colorOf(g.color);
            scratch[o+11] = (rgb >> 16)/255; scratch[o+12] = ((rgb >> 8)&255)/255; scratch[o+13] = (rgb&255)/255; scratch[o+14] = g.opacity;
            row++; groupCount[t]++;
          }
        }
        for (i = 0; i < n; i++) kept[i] = null;   // no vehicle is held past this frame
        // A persistent instance buffer: it is reallocated (with headroom) only when the rows outgrow it.
        gl.bindBuffer(gl.ARRAY_BUFFER, rows);
        if (rowsCapacity < need) { rowsCapacity = need * 2; gl.bufferData(gl.ARRAY_BUFFER, rowsCapacity * 4, gl.DYNAMIC_DRAW); }
        if (webgl2) gl.bufferSubData(gl.ARRAY_BUFFER, 0, scratch, 0, need);
        else gl.bufferSubData(gl.ARRAY_BUFFER, 0, scratch.subarray(0, need));   // WebGL 1 has no offset and length
        gl.useProgram(program); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
        gl.uniformMatrix4fv(loc.matrix,false,matrix);
        var daylit = daylight.lighting();
        gl.uniform3fv(loc.sunDir,daylit.dir); gl.uniform3fv(loc.sunColor,daylit.color); gl.uniform3fv(loc.ambient,daylit.ambient); gl.uniform1f(loc.lamp,daylit.lamp); gl.uniform2fv(loc.reach,shadows.reach());
        // Half-strength aerial mist so transit vehicles always stay readable ahead of buildings.
        glApplyWeather(gl,loc.uFogColor,loc.uWeather,map,daylit,0.45);
        gl.uniform1f(loc.shadow,0);
        gl.enableVertexAttribArray(loc.tone); gl.enableVertexAttribArray(loc.pos); gl.enableVertexAttribArray(loc.normal);
        for (i = 0; i < VEHICLE_INSTANCE.length; i++) { gl.enableVertexAttribArray(instanceLocs[i]); instanced.divisor(instanceLocs[i],1); }
        for (t = 0; t < MESH_TYPES.length; t++) {
          var count = groupCount[t];
          if (!count) continue;
          var mesh = buffers[MESH_TYPES[t]];
          if (!mesh) {
            var data = decodedMeshes[MESH_TYPES[t]], buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER,buf);
            gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
            mesh = buffers[MESH_TYPES[t]] = { buf: buf, count: data.length / 7 };
          }
          gl.bindBuffer(gl.ARRAY_BUFFER,rows);
          var offset = groupFirst[t] * VEHICLE_INSTANCE_FLOATS * 4;
          for (i = 0; i < VEHICLE_INSTANCE.length; i++) {
            gl.vertexAttribPointer(instanceLocs[i],VEHICLE_INSTANCE[i][1],gl.FLOAT,false,VEHICLE_INSTANCE_FLOATS*4,offset); offset += VEHICLE_INSTANCE[i][1]*4;
          }
          gl.bindBuffer(gl.ARRAY_BUFFER,mesh.buf);
          gl.vertexAttribPointer(loc.pos,3,gl.FLOAT,false,28,0); gl.vertexAttribPointer(loc.normal,3,gl.FLOAT,false,28,12);
          gl.vertexAttribPointer(loc.tone,1,gl.FLOAT,false,28,24);
          if (cast) {
            gl.uniform1f(loc.shadow,1); gl.uniform1f(loc.strength,cast);
            shadows.begin(gl); instanced.draw(mesh.count,count); shadows.end(gl);
            gl.uniform1f(loc.shadow,0);
          }
          instanced.draw(mesh.count,count);
        }
        // Other layers share these attribute slots, so none may stay per-instance.
        for (i = 0; i < VEHICLE_INSTANCE.length; i++) { instanced.divisor(instanceLocs[i],0); gl.disableVertexAttribArray(instanceLocs[i]); }
        gl.disableVertexAttribArray(loc.tone); gl.disableVertexAttribArray(loc.pos); gl.disableVertexAttribArray(loc.normal);
      },
      onRemove: function (_, gl) {
        Object.values(buffers).forEach(function (m) { gl.deleteBuffer(m.buf); });
        if (rows) gl.deleteBuffer(rows);
        if (program) gl.deleteProgram(program);
      }
    };
  }
