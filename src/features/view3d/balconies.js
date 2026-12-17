  // One model in wall coordinates. The first face is the distant rail, the first two add the slab.
  // Rows: start xyz, metre scale, span xy, outward xy (one metre), light/dark RGB, outer/inner facing.
  var BALCONY_STRIDE = 12;
  function balconyModel() {
    var data = [];
    function face(depth, z, endDepth, endZ, paint) {
      function point(x,y,h) { data.push(x,y,h,paint); }
      point(0,depth,z); point(1,depth,z); point(1,endDepth,endZ);
      point(0,depth,z); point(1,endDepth,endZ); point(0,endDepth,endZ);
    }
    face(1,.15,1,1.15,1);       // outside
    face(0,.15,1,.15,0);        // floor
    face(1,0,1,.15,0);          // edge
    face(0,0,1,0,1);            // underside
    face(.95,.15,.95,1.15,2);   // inside
    return new Float32Array(data);
  }

  // Project a span at its actual elevation. Also consider the projection out from the wall so
  // a balcony seen end-on does not disappear. Hold each boundary within a 10% hysteresis band.
  function balconyLevel(px, last) {
    function above(limit, level) { return px >= limit * (!last ? 1 : last >= level ? .9 : 1.1); }
    return above(40,4) ? 4 : above(15,3) ? 3 : above(5,2) ? 2 : 1;
  }
  function balconyPixels(r,i,a,m,w,h) {
    var x=r[i], y=r[i+1], z=r[i+2];
    var cx=a[0]+m[0]*x+m[4]*y+m[8]*z, cy=a[1]+m[1]*x+m[5]*y+m[9]*z, cw=a[3]+m[3]*x+m[7]*y+m[11]*z;
    if (cw<=0) return Infinity;
    var atX=cx/cw, atY=cy/cw, size=0;
    for (var k=i+4;k<=i+6;k+=2) {
      var dx=r[k], dy=r[k+1], end=cw+m[3]*dx+m[7]*dy;
      if (end<=0) return Infinity;
      var u=((cx+m[0]*dx+m[4]*dy)/end-atX)*w*.5, v=((cy+m[1]*dx+m[5]*dy)/end-atY)*h*.5;
      size=Math.max(size,u*u+v*v);
    }
    return Math.sqrt(size);
  }

  function balconyRenderer(gl) {
    var vertex = `#version 300 es
      in vec4 corner, start, axes, paint;
      uniform vec4 anchor;
      uniform mat4 offsets;
      uniform vec3 ambient, sunColor, sunDir;
      uniform vec2 reach;
      uniform float shadow;
      out vec4 tint;
      void main(){
        vec3 p=start.xyz+vec3(axes.xy*corner.x+axes.zw*corner.y,start.w*corner.z);
        if(shadow>0.){
          p.xy-=reach*p.z; p.z=0.;
          tint=vec4(0.,0.,0.,shadow);
        } else {
          float c=corner.w==0. ? paint.x : paint.y;
          float r=floor(c/65536.), g=floor((c-r*65536.)/256.);
          float ang=(fract(corner.w==2. ? paint.w : paint.z)-.005)/.99*6.2831853-3.1415927;
          vec3 shade=ambient+sunColor*max(dot(vec2(cos(ang),sin(ang)),sunDir.xy),0.);
          tint=vec4(vec3(r,g,c-r*65536.-g*256.)*(.93/255.)*shade,1.);
        }
        gl_Position=anchor+offsets*vec4(p,0.);
      }`;
    var fragment = `#version 300 es
      precision highp float;
      in vec4 tint;
      out vec4 color;
      void main(){color=tint;}`;
    var program=glProgram(gl,vertex,fragment,['corner','start','axes','paint']), loc={};
    ['anchor','offsets','ambient','sunColor','sunDir','reach','shadow'].forEach(function(k){loc[k]=gl.getUniformLocation(program,k);});
    var model=gl.createBuffer(), instances=gl.createBuffer(), stride=BALCONY_STRIDE, modelReady=false;
    var stats={cached:0, counts:new Int32Array(5), triangles:0, uploaded:0, ms:0};
    var groups=[], packed=new Float32Array(0), cursor=new Int32Array(5), counts=stats.counts;
    var stale=true, selection=-1, adaptive, moved=true, checked=-Infinity;
    function reset() { groups.length=0; stats.cached=0; stale=true; }
    function add(first,group) {
      group.first=first;
      groups.push(group);
      stats.cached+=group.levels.length;
    }
    // Same building ranges as the wall pass, including the shadow fence. Only repack when
    // membership or a level changes. The model and the instance buffer survive camera moves.
    function prepare(map,ranges,serial,now,a,m) {
      var mode=debug3d.balconyLod, switched=mode!==adaptive, changed=stale, stamp=ranges ? serial : -1;
      if (!stale && selection===stamp && mode===adaptive) {
        if (!mode || !moved || !groups.length) return;
        if (now-checked<100 && map.isMoving && map.isMoving()) return;
      }
      var t=debug3d.clock(), canvas=map.getCanvas(), w=canvas.clientWidth, h=canvas.clientHeight;
      selection=stamp; checked=now; moved=stale=false; adaptive=mode;
      counts.fill(0);
      for (var g=0,j=0;g<groups.length;g++) {
        var group=groups[g], rows=group.rows, levels=group.levels;
        while (ranges && j<ranges.n && ranges.firsts[j]+ranges.counts[j]<=group.first) j++;
        var shown=!ranges || (j<ranges.n && ranges.firsts[j]<=group.first);
        if (group.shown!==shown) { group.shown=shown; changed=true; }
        if (!shown) continue;
        for (var b=0;b<levels.length;b++) {
          var level=mode ? balconyLevel(balconyPixels(rows,b*stride,a,m,w,h),switched ? 0 : levels[b]) : 4;
          if (levels[b]!==level) { levels[b]=level; changed=true; }
          counts[level]++;
        }
      }
      stats.triangles=counts[2]*2+counts[3]*4+counts[4]*10;
      if (changed && stats.triangles) {
        var size=(counts[2]+counts[3]+counts[4])*stride;
        if (packed.length<size) packed=new Float32Array(Math.ceil(size*1.25));
        cursor[2]=0; cursor[3]=counts[2]*stride; cursor[4]=cursor[3]+counts[3]*stride;
        for (g=0;g<groups.length;g++) {
          group=groups[g];
          if (!group.shown) continue;
          for (b=0;b<group.levels.length;b++) {
            level=group.levels[b];
            if (level<2) continue;
            var at=cursor[level];
            for (var k=0;k<stride;k++) packed[at+k]=group.rows[b*stride+k];
            cursor[level]+=stride;
          }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER,instances);
        gl.bufferData(gl.ARRAY_BUFFER,packed.subarray(0,size),gl.DYNAMIC_DRAW);
        stats.uploaded+=size*4;
      }
      if (debug3d.active) stats.ms=performance.now()-t;
    }
    function draw(anchor,offsets,light,shadow) {
      if (!stats.triangles) return;
      gl.useProgram(program);
      gl.uniform4fv(loc.anchor,anchor); gl.uniformMatrix4fv(loc.offsets,false,offsets);
      gl.uniform1f(loc.shadow,shadow);
      if (shadow) gl.uniform2fv(loc.reach,shadows.reach());
      else {
        gl.uniform3fv(loc.sunDir,light.dir); gl.uniform3fv(loc.sunColor,light.color); gl.uniform3fv(loc.ambient,light.ambient);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER,model);
      if (!modelReady) { gl.bufferData(gl.ARRAY_BUFFER,balconyModel(),gl.STATIC_DRAW); modelReady=true; }
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,0);
      gl.bindBuffer(gl.ARRAY_BUFFER,instances);
      for (var i=1;i<=3;i++) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i,1); }
      for (var l=2,offset=0;l<=4;l++) {
        if (!counts[l]) continue;
        for (i=1;i<=3;i++) gl.vertexAttribPointer(i,4,gl.FLOAT,false,stride*4,offset+(i-1)*16);
        gl.drawArraysInstanced(gl.TRIANGLES,0,l===4 ? 30 : l===3 ? 12 : 6,counts[l]);
        offset+=counts[l]*stride*4;
      }
      for (i=1;i<=3;i++) gl.vertexAttribDivisor(i,0);
      for (i=0;i<=3;i++) gl.disableVertexAttribArray(i);
    }
    function destroy() { gl.deleteBuffer(model); gl.deleteBuffer(instances); gl.deleteProgram(program); }
    return {reset:reset,add:add,prepare:prepare,draw:draw,destroy:destroy,stats:stats,move:function(){moved=true;}};
  }
