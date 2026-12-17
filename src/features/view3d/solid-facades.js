  // Each wall carries a whole number of window bays and floors from facade-styles.js, so no
  // window is cut at a corner or roofline and camera zoom never changes the repeat.
  // One texture array holds every style: four layers each (ground floor, the two repeating floors,
  // top floor), so a pixel costs one lookup and all styles share one draw call.
  var FACADE_VERTEX = '#version 300 es\nin vec3 pos, surface; in vec2 paint; uniform vec4 anchor; uniform mat4 offsets;' +
    'uniform vec3 sunDir, sunColor, ambient;' +
    'out vec2 uv; out vec4 wall; out vec3 band, shade; flat out float sheet;' +
    'void main(){gl_Position=anchor+offsets*vec4(pos,0.);uv=surface.xy;' +
    // surface.z is the floor count, plus 100 for a ground floor or 200 for a windowless wall, plus 1000 per style.
    'float style=floor(surface.z/1000.+.0001),rest=surface.z-style*1000.;sheet=style*4.;' +
    'float kind=floor(rest/100.+.001);band=vec3(rest-kind*100.,kind,floor(paint.y));' +
    // paint.x packs the wall colour, paint.y the building seed plus the direction the wall faces.
    'float r=floor(paint.x/65536.),g=floor((paint.x-r*65536.)/256.);' +
    'wall=vec4(vec3(r,g,paint.x-r*65536.-g*256.)/255.,1.);' +
    // The fraction of paint.y is the wall normal's angle in the east/south plane. Light is ambient plus the sun or moon.
    'float ang=(fract(paint.y)-.005)/.99*6.2831853-3.1415927;' +
    'shade=ambient+sunColor*max(cos(ang)*sunDir.x+sin(ang)*sunDir.y,0.);}';
  var FACADE_FRAGMENT = '#version 300 es\nprecision highp float; precision highp sampler2DArray;\n' +
    'in vec2 uv; in vec4 wall; in vec3 band, shade; flat in float sheet; uniform sampler2DArray sheets; uniform float lit;' +
    'out vec4 fragColor;' +
    'void main(){float level=min(floor(uv.y),band.x-1.);' +
    // The layer changes floor by floor while the coordinates stay continuous, which keeps mipmapping seamless.
    'float part=level>=band.x-1. ? 3. : 1.+mod(level,2.);' +
    'if(band.y>.5&&level<1.)part=0.;' +
    'vec4 t=texture(sheets,vec3(uv.x*.5,uv.y,sheet+part));' +
    'if(band.y>1.5)t=vec4(.93,.93,.93,1.);' +
    // Each window gets its own brightness, and a few have light curtains drawn.
    'float n=fract(sin(dot(vec2(floor(uv.x),level)+band.z*.37,vec2(12.9898,78.233)))*43758.5453);' +
    // Release 113: that choice is made per pixel, so no mipmap filters it. Once a window is smaller than about two
    // pixels, neighbouring pixels pick unrelated windows and every camera move re-rolls them: distant façades
    // sparkled while the camera moved (following a vehicle). The variation fades to its average there (k: 1 close
    // up, 0 when a pixel spans a whole window).
    'vec2 fw=fwidth(uv);float k=1.-smoothstep(.3,.8,max(fw.x,fw.y));' +
    'vec3 own=t.rgb*(1.+.4*(n-.5)*k);' +
    'float dim=1.-smoothstep(.3,.55,dot(t.rgb,vec3(.3,.6,.1)));' +
    'own=mix(own,vec3(.86,.8,.66),.6*mix(.12,step(.88,n),k)*dim);' +
    'vec3 c=mix(own,t.rgb*wall.rgb,t.a);' +
    'c*=shade*(1.-.14*(1.-smoothstep(0.,.4,uv.y)));' +
    // After dark some windows are lit: the dark glass of the sheet takes a warm or, now and then, a cool light.
    'float glow=dim*mix(lit,step(n,lit),k);' +
    'vec3 lamp=mix(mix(vec3(1.,.76,.42),vec3(.75,.86,1.),step(.93,fract(n*91.7)))*(.65+.6*fract(n*37.1)),vec3(.98,.77,.47)*.95,1.-k);' +
    'fragColor=vec4(mix(c,lamp,.9*glow),1.);}';

  function solidFacadeLayer(materialId, sourceId, classified) {
    var map, program, buffer, sheets = null, origin, ready = false;
    var anchorBuf = new Float32Array(4), offsetsBuf = new Float32Array(16);   // this frame's camera (glAnchor, glOffsets)
    var attrs, uniforms, shadowProgram, dirty = true, lastBuild = -Infinity, view, built = -1, asleep = false;
    var STRIDE = 8;   // floats per corner: position, then u, v, bands, colour and seed with shade
    var batch = buildingBuffer(STRIDE);
    var inView = frustum.pieces(1.15);   // the buildings on screen, for a fence 15 % wider than the screen
    var meshCache = new Map(), previousKeys = null, balconyBatch=null;
    // Footprints the house layer models get no walls here while it draws: the model's walls stand a few
    // centimetres outside the footprint, and two wall sets that close z-fight as the camera zooms.
    var houses = false, modelled = new Map();
    var walls = buildingMarks(sourceId, 'walled'), marksPaused = false;   // the extrusion keeps only the roofs of these (building-materials.js)
    // Anisotropic filtering of the façade sheets keeps windows sharp on walls seen at a slant: up to 16 on a desktop,
    // 4 on a phone, or what the 3D debug HUD picks (debug3d.anisotropy).
    var FACADE_ANISOTROPY = typeof isPhone === 'function' && isPhone() ? 4 : 16, sharp = null, anisotropyMax = 0, anisotropyApplied = 0;
    // This frame's wall draw, kept as functions so a frame makes no closures (render() sets what they draw).
    var wallGl=null, wallRanges=null, wallCount=0, listAdd=null;
    function drawWalls() { if (wallRanges) frustum.draw(wallGl,wallRanges); else if (wallCount) wallGl.drawArrays(wallGl.TRIANGLES,0,wallCount); }
    function listWall(first,n,b,key) {
      var group=meshCache.get(key).balconies;
      // Include the one-metre projection even though the wall buffer no longer contains it.
      var pad=group ? group.rows[3] : 0;
      if (group) balconyBatch.add(first,group);
      listAdd(first,n,b[0]-pad,b[1]-pad,b[2],b[3]+pad,b[4]+pad,b[5]);
    }
    function listWalls(add) {
      if (balconyBatch) balconyBatch.reset();
      listAdd=add; batch.each(listWall); listAdd=null;
    }
    function drawShadow() {
      drawWalls();
      // Same stencil as the wall shadows, so the overhang never darkens the ground twice.
      if (balconyBatch) balconyBatch.draw(anchorBuf,offsetsBuf,null,shadows.strength(map));
    }
    function forget() { previousKeys=null; meshCache.clear(); modelled.clear(); batch.reset(); }
    function terrainChanged() { forget(); dirty = true; }
    function cameraChanged() { if (balconyBatch) balconyBatch.move(); }
    function moved() { cameraChanged(); view.cameraMoved(); }
    function resized() { cameraChanged(); view.invalidate(); }
    function sourceChanged(event) {
      if (event.sourceId === sourceId) view.invalidate();
      else if (map.getTerrain() && event.sourceId === map.getTerrain().source) terrainChanged();
    }

    // Two triangles per wall edge.
    // `detailed` (band 0, building-view.js) adds the block detail after the walls: a plinth, a cornice, a parapet on
    // taller blocks and balconies under the windows of the styles that have them. Detail faces are plain walls in the
    // building's tint (lighter or darker), lit by the wall's direction.
    var BALCONY_STYLES = { plaster: true, panel: true, modern: true, brick: true }, BALCONIES_MAX = 160, detailScratch = new Float32Array(0);
    var rowScratch=new Float32Array(BALCONIES_MAX*BALCONY_STRIDE);
    function wallMesh(rings, base, top, terrain, look, detailed, instance) {
      var edges = 0, edge = 0, style = facadeStyles.styles[look.style];
      rings.forEach(function (ring) { edges += Math.max(0, ring.length-1); });
      var mesh = new Float32Array(edges*6*STRIDE), n = 0, balconies = 0;
      // detail goes into one scratch array kept between buildings (at most 8 faces a wall and 5 a balcony)
      var extraNeed = detailed ? (edges*8 + (!instance && BALCONY_STYLES[style.name] ? BALCONIES_MAX*5 : 0))*6*STRIDE : 0, e = 0;
      if (detailScratch.length < extraNeed) detailScratch = new Float32Array(extraNeed * 1.5);
      var extra = detailed ? detailScratch : null;
      var floors = Math.max(1, Math.min(99, Math.round((top-base)/style.floor)));
      var bands, paint;
      var first = rings[0][0];
      var unit = 1 / (2*Math.PI*MERCATOR_EARTH_RADIUS_M*Math.cos(first[1]*Math.PI/180));   // one metre in Mercator units here
      var elevation = terrain ? map.queryTerrainElevation(first) || 0 : 0;
      var bottom = (base + elevation) * unit / origin.unit;
      var roof = (top + elevation) * unit / origin.unit;
      function corner(x,y,z,u,v) {
        mesh[n++]=x; mesh[n++]=y; mesh[n++]=z; mesh[n++]=u; mesh[n++]=v; mesh[n++]=bands; mesh[n++]=look.color; mesh[n++]=paint;
      }
      rings.forEach(function (ring) {
        var px = mercatorX(ring[0][0]), py = mercatorY(ring[0][1]);
        var area=0;
        for (var k=1; k<ring.length; k++) area+=ring[k-1][0]*ring[k][1]-ring[k][0]*ring[k-1][1];
        var sgn=area<=0 ? 1 : -1;   // longitude/latitude winding is the reverse of Mercator's
        for (var j=1; j<ring.length; j++) {
          var qx = mercatorX(ring[j][0]), qy = mercatorY(ring[j][1]);
          var dx = qx-px, dy = qy-py, len = Math.hypot(dx,dy);
          if (!len) continue;
          var x=(px-origin.x)/origin.unit, y=(py-origin.y)/origin.unit;
          var nx=(qx-origin.x)/origin.unit, ny=(qy-origin.y)/origin.unit;
          var metres=len/unit, bays=Math.round(metres/style.bay);
          // Stub walls stay plain. Longer ones start on either bay of the two-bay sheets.
          var plain=metres<2.2 || bays<1, u0=plain ? 0 : (edge+look.seed)&1, u=u0+(plain ? 1 : bays);
          bands=floors+(plain ? 200 : base>0 ? 0 : 100)+look.style*1000;
          // The wall's outward normal in the east/south plane, from the ring's winding, packed into the fraction of the seed.
          paint=look.seed+0.005+0.99*(Math.atan2(-sgn*dx/len,sgn*dy/len)+Math.PI)/(2*Math.PI);
          corner(x,y,bottom,u0,0); corner(nx,ny,bottom,u,0); corner(nx,ny,roof,u,floors);
          corner(x,y,bottom,u0,0); corner(nx,ny,roof,u,floors); corner(x,y,roof,u0,floors);
          if (extra && !plain) detail(x,y,nx,ny,sgn*dy/len,-sgn*dx/len,bays,paint);
          px=qx; py=qy; edge++;
        }
      });
      var walls = n < mesh.length ? mesh.subarray(0,n) : mesh;
      if (!e) return {mesh:walls};
      var all = new Float32Array(walls.length + e);
      all.set(walls); all.set(extra.subarray(0, e), walls.length);
      return {mesh:all, balconies:instance && balconies ? {
        rows:rowScratch.slice(0,balconies*BALCONY_STRIDE), levels:new Uint8Array(balconies)
      } : null};

      // One wall's detail. (ox, oy) is the outward normal; m is a metre in local units.
      function detail(x,y,nx,ny,ox,oy,bays,facing) {
        var m = unit / origin.unit, height = roof - bottom, plainBands = 1 + 200 + look.style*1000;
        var inward = facing - Math.floor(facing) < 0.5 ? facing + 0.5 : facing - 0.5;   // the opposite direction, same seed
        var dark = shadeColor(look.color, 0.78), light = shadeColor(look.color, 1.1);
        var ex = nx-x, ey = ny-y;
        function put(t, out, z, color, face) {
          extra[e++] = x + ex*t + ox*out*m; extra[e++] = y + ey*t + oy*out*m; extra[e++] = z;
          extra[e++] = 0.5; extra[e++] = 1.5; extra[e++] = plainBands; extra[e++] = color; extra[e++] = face;
        }
        // a face through four points (t along the wall, metres out from it, height), as two triangles
        function quad(t0,o0,z0, t1,o1,z1, t2,o2,z2, t3,o3,z3, color, face) {
          put(t0,o0,z0,color,face); put(t1,o1,z1,color,face); put(t2,o2,z2,color,face);
          put(t0,o0,z0,color,face); put(t2,o2,z2,color,face); put(t3,o3,z3,color,face);
        }
        // between the wall line (out 0) and `out` metres at height z: a horizontal strip
        function shelf(t0,t1,out,z,color) { quad(t0,0,z, t1,0,z, t1,out,z, t0,out,z, color, facing); }
        function front(t0,t1,out,z0,z1,color,face) { quad(t0,out,z0, t1,out,z0, t1,out,z1, t0,out,z1, color, face || facing); }
        var plinthTop = bottom + 0.7*m;
        if (base <= 0 && height > 1.4*m) { front(0,1,0.1,bottom,plinthTop,dark); shelf(0,1,0.1,plinthTop,dark); }
        if (height > 3*m) {
          var corniceLow = roof - 0.35*m;
          front(0,1,0.3,corniceLow,roof,light); shelf(0,1,0.3,corniceLow,light); shelf(0,1,0.3,roof,light);
        }
        if (height >= 9*m) {   // a parapet round the flat roof
          var parapet = roof + 0.8*m;
          front(0,1,0.02,roof,parapet,light); front(1,0,-0.2,roof,parapet,light,inward); shelf(0,1,-0.2,parapet,light);
        }
        if (!BALCONY_STYLES[style.name] || floors < 3 || bays < 1) return;
        var floorHeight = height / floors;
        for (var f = 1; f < floors - 1; f++) {
          for (var b = 0; b < bays; b++) {
            if ((b + f + look.seed) % 2 || balconies >= BALCONIES_MAX) continue;
            balconies++;
            var t0 = (b + 0.15) / bays, t1 = (b + 0.85) / bays, z = bottom + (f + 0.2) * floorHeight, slab = z + 0.15*m, rail = slab + 1*m;
            if (instance) {
              var at=(balconies-1)*BALCONY_STRIDE;
              rowScratch[at++]=x+ex*t0; rowScratch[at++]=y+ey*t0; rowScratch[at++]=z; rowScratch[at++]=m;
              rowScratch[at++]=ex*(t1-t0); rowScratch[at++]=ey*(t1-t0); rowScratch[at++]=ox*m; rowScratch[at++]=oy*m;
              rowScratch[at++]=light; rowScratch[at++]=dark; rowScratch[at++]=facing; rowScratch[at]=inward;
              continue;
            }
            shelf(t0,t1,1,slab,light);                      // floor
            front(t0,t1,1,z,slab,light);                   // slab edge
            quad(t0,0,z, t0,1,z, t1,1,z, t1,0,z, dark, facing);   // underside
            front(t0,t1,1,slab,rail,dark);                  // railing, outside
            front(t1,t0,0.95,slab,rail,dark,inward);        // and inside
          }
        }
      }
    }
    // A packed 0xRRGGBB colour scaled by k.
    function shadeColor(color, k) {
      var r = Math.min(255, Math.round((color >> 16 & 255) * k)), g = Math.min(255, Math.round((color >> 8 & 255) * k)), b = Math.min(255, Math.round((color & 255) * k));
      return r * 65536 + g * 256 + b;
    }

    // Brings the GPU buffer up to date with the visible buildings. Returns the bytes uploaded.
    function rebuild(gl) {
      var center = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
      var next = glOrigin(origin, center, 0.001);
      if (next !== origin) { origin = next; forget(); }
      var seen = new Set(), ids = new Set(), bandOf = {};
      var terrain = !!map.getTerrain();
      view.features.forEach(function (f) {
        var props = f.properties, top = Number(props.render_height), base = Number(props.render_min_height || 0);
        if (!(top > base)) return;
        var band = view.bandOf(f);
        if (band >= 2) return;   // far: MapLibre's untextured extrusion
        var polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        polygons.forEach(function (rings) {
          // Retain separate parts of the same ID at a tile boundary.
          var look = facadeStyles.look(props, f.id, classified, props.style == null && rings[0][0]);
          var detailed = band === 0 && debug3d.detail;   // the HUD's Block detail switch can leave it out
          var instance=detailed && balconyBatch && debug3d.balconyInstances;
          var key = look.style + '/' + look.color + '/' + f.id + '/' + base + '/' + top + '/' + footprintKey(rings) + (instance ? '/i' : detailed ? '/d' : '');
          if (seen.has(key)) return;
          if (houses && band === 0) {   // the house layer models these near footprints only
            if (!modelled.has(key)) modelled.set(key, takesHouseModel(f));
            if (modelled.get(key)) return;
          }
          seen.add(key);
          if (!meshCache.has(key)) meshCache.set(key, wallMesh(rings, base, top, terrain, look, detailed, instance));
          if (f.id != null && meshCache.get(key).mesh.length) ids.add(f.id);
          bandOf[key] = band;
        });
      });
      if (sameBuildingKeys(previousKeys,seen)) return 0;
      previousKeys=seen;
      meshCache.forEach(function(_,key){ if (!seen.has(key)) meshCache.delete(key); });
      var tally = view.lod.triangles.walls;
      tally[0] = tally[1] = 0;
      seen.forEach(function (key) {
        var entry=meshCache.get(key);
        // Keep the full-detail reservation independent of the current projection.
        tally[bandOf[key]] += entry.mesh.length / STRIDE / 3 + (entry.balconies ? entry.balconies.levels.length*10 : 0);
      });
      modelled.forEach(function(skip,key){ if (!skip && !seen.has(key)) modelled.delete(key); });
      var bytes = batch.sync(gl,seen,function(key){ return meshCache.get(key).mesh; });
      if (!marksPaused) walls.sync(map, ids);   // after the upload: these walls draw from this frame on
      return bytes;
    }

    return {
      id:materialId+'-facades', type:'custom', renderingMode:'3d',
      culling:inView.stats,   // the last selection: pieces, shown, vertices drawn of total
      setClassified:function(value) { if (classified!==value) { classified=value; dirty=true; } },
      redraw:function() { dirty=true; if (map) map.triggerRepaint(); },   // build again (the HUD's Block detail switch)
      // For the 3D debug HUD: buildings held in the buffer, and the façade filtering in use and its device limit.
      slots:function() { return batch.slots(); },
      balconyStats:function() { return balconyBatch && balconyBatch.stats; },
      walled:function() { return walls.size(); },
      // The 3D debug HUD stops drawing the walls: their buildings get the full extrusion back until it resumes.
      pauseMarks:function(off) { marksPaused=off; if (off) walls.clear(map); else { previousKeys=null; dirty=true; if (map) map.triggerRepaint(); } },
      anisotropy:function() { return anisotropyApplied; },
      anisotropyMax:function() { return anisotropyMax; },
      onAdd:function(owner,gl) {
        map=owner;
        if (!gl.texStorage3D) return;   // WebGL 1: the walls keep the plain extrusion colour
        view=buildingView(map,materialId); view.invalidate();
        program=glProgram(gl,FACADE_VERTEX,FACADE_FRAGMENT);
        attrs=['pos','surface','paint'].map(function(k){return gl.getAttribLocation(program,k);});
        uniforms=['anchor','offsets','sheets','sunDir','sunColor','ambient','lit'].map(function(k){return gl.getUniformLocation(program,k);});
        buffer=gl.createBuffer();
        try { balconyBatch=balconyRenderer(gl); } catch (e) { console.warn('Using baked balconies',e); }
        try { shadowProgram=shadows.create(gl); } catch (e) { console.warn('3D shadows failed:', e); }
        sharp=gl.getExtension('EXT_texture_filter_anisotropic');
        anisotropyMax=sharp ? gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0;
        // Four layers per style: ground floor, the two repeating floors and the top floor.
        var cell=facadeStyles.images(0).ground, row=cell.width*cell.height*4;
        sheets=gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,sheets);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY,Math.floor(Math.log2(cell.width))+1,gl.RGBA8,cell.width,cell.height,facadeStyles.names.length*4);
        facadeStyles.names.forEach(function(_,index){
          var set=facadeStyles.images(index);
          [[set.ground,0],[set.middle,0],[set.middle,row],[set.crown,0]].forEach(function(part,layer){
            var pixels=new Uint8Array(part[0].data.buffer,part[0].data.byteOffset+part[1],row);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY,0,0,0,index*4+layer,cell.width,cell.height,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          });
        });
        gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        if (sharp) { anisotropyApplied=Math.min(FACADE_ANISOTROPY,anisotropyMax); gl.texParameterf(gl.TEXTURE_2D_ARRAY,sharp.TEXTURE_MAX_ANISOTROPY_EXT,anisotropyApplied); }
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,null);
        map.on('move',moved); map.on('resize',resized); map.on('terrain',terrainChanged);
        map.on('moveend',cameraChanged);
        map.on('sourcedata',sourceChanged);
        ready=true;   // only now: a shader that fails above throws, and MapLibre keeps calling render() on the layer
      },
      render:function(gl,matrix) {
        if (!ready) return;
        var layer=map.getLayer(materialId);
        if (!layer || map.getZoom()<(layer.minzoom || 0) || map.getLayoutProperty(materialId,'visibility')==='none') { asleep=true; return; }
        if (asleep) { asleep=false; dirty=true; view.invalidate(); }
        // Same gate as the house layer: it is installed and the camera is close enough for it to draw.
        var housesDrawn=!!map.getLayer(materialId+'-houses') && map.getZoom()>=HOUSE_MIN_ZOOM;
        if (housesDrawn!==houses) { houses=housesDrawn; dirty=true; }
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        // The shared query decides when the visible buildings may have changed.
        var now=performance.now(), version=view.refresh(now), due=dirty || version!==built;
        if (due && now-lastBuild>=180 && now>view.queriedAt) {
          var t0=debug3d.clock();
          rebuild(gl);
          debug3d.cpu(debug3d.C.REBUILD,t0);
          dirty=false; lastBuild=now; built=version;
        } else if (due) map.triggerRepaint();
        if (!origin) return;
        gl.useProgram(program);
        var anchor=glAnchor(matrix,origin,anchorBuf);
        var offsets=glOffsets(matrix,origin.unit,offsetsBuf);
        gl.uniform4fv(uniforms[0],anchor); gl.uniformMatrix4fv(uniforms[1],false,offsets);
        gl.uniform1i(uniforms[2],0);
        var light=daylight.lighting();
        gl.uniform3fv(uniforms[3],light.dir); gl.uniform3fv(uniforms[4],light.color); gl.uniform3fv(uniforms[5],light.ambient); gl.uniform1f(uniforms[6],light.lit);
        gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-1,-1);
        for (var i=0;i<attrs.length;i++) { gl.enableVertexAttribArray(attrs[i]); gl.vertexAttribPointer(attrs[i],i<2 ? 3 : 2,gl.FLOAT,false,STRIDE*4,i*12); }
        var count=batch.count();
        // Only the buildings in view (frustum.js); null draws the whole buffer. While shadows are cast, a building
        // whose shadow reaches the screen counts as in view.
        inView.update(batch.version(),listWalls);
        wallGl=gl; wallCount=count;
        wallRanges=count ? inView.ranges(matrix,origin,shadowProgram && shadows.strength(map) ? shadows.reach() : null,!!frustum.multi(gl)) : null;
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY,sheets);
        if (sharp) {
          var anisotropy=Math.max(1,Math.min(debug3d.anisotropy || FACADE_ANISOTROPY,anisotropyMax));
          if (anisotropy!==anisotropyApplied) { gl.texParameterf(gl.TEXTURE_2D_ARRAY,sharp.TEXTURE_MAX_ANISOTROPY_EXT,anisotropy); anisotropyApplied=anisotropy; }
        }
        drawWalls();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,null);
        for (i=0;i<attrs.length;i++) gl.disableVertexAttribArray(attrs[i]);
        if (balconyBatch) {
          balconyBatch.prepare(map,wallRanges,inView.stats.selections,now,anchor,offsets);
          balconyBatch.draw(anchor,offsets,light,0);
          gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        }
        gl.disable(gl.POLYGON_OFFSET_FILL);
        shadows.pass(gl,shadowProgram,map,anchor,offsets,STRIDE*4,drawShadow);
      },
      onRemove:function(owner,gl) {
        owner.off('move',moved); owner.off('resize',resized); owner.off('terrain',terrainChanged);
        owner.off('sourcedata',sourceChanged);
        owner.off('moveend',cameraChanged);
        if (balconyBatch) balconyBatch.destroy();
        walls.clear(owner);
        // whatever onAdd made, also before a failure
        if (sheets) gl.deleteTexture(sheets);
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
        if (shadowProgram) gl.deleteProgram(shadowProgram.program);
      }
    };
  }
