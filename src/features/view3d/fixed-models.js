  function sameBuildingKeys(previous, current) {
    if (!previous || previous.size !== current.size) return false;
    for (var key of current) if (!previous.has(key)) return false;
    return true;
  }

  // `canopy` is a fixed-model source (metro roofs, landmarks): { suffix, minZoom, visible(bounds), vertices(map, origin, visible) }.
  // A source with awake() decides for itself whether it is drawn; the others follow the building layer's visibility.
  function fixedModelLayer(materialLayer, canopy) {
    var map, program, buffer, matrixLoc, anchorLoc, spinLoc, raiseLoc, position, color, normal, emitLoc, lightLocs, fogLoc, weatherLoc, shadowProgram, origin, attribs=[];
    var anchorBuf=new Float32Array(4), offsetsBuf=new Float32Array(16);   // this frame's camera (glAnchor, glOffsets)
    var ranges = null;   // fixed models: where each site sits in the buffer (landmarks.js), for turning one alone
    var dirty=true, count=0, lastBuild=0, terrain, asleep=false;
    var previousKeys = null;
    var inView = frustum.pieces(1.15), sites = [], uploads = 0;
    function listPieces(add){
      sites.forEach(function(s){ add(s.first,s.count,s.box[0],s.box[1],s.box[2],s.box[3],s.box[4],s.box[5]); });
    }
    // Fixed models: the box of each uploaded site, or of the whole upload.
    function siteBoxes(data){
      var n=data.length/10;
      sites=data.ranges ? Array.from(data.ranges.values()).map(function(r){ return { first:r.first, count:r.count, box:frustum.bounds(data,r.first*10,(r.first+r.count)*10,10) }; })
        : n ? [{ first:0, count:n, box:frustum.bounds(data,0,n*10,10) }] : [];
      uploads++;
    }
    function moved(){ dirty=true; }
    function resetGeometry(){previousKeys=null;dirty=true;}
    function sourceChanged(event){
      var dem=map.getTerrain();
      if (dem && event.sourceId===dem.source) resetGeometry();
    }
    function rebuild(){
      var next=glOrigin(origin,maplibregl.MercatorCoordinate.fromLngLat(map.getCenter()),0.001);
      if (next!==origin) { origin=next; resetGeometry(); }
      var sections=canopy.visible(map.getBounds(),map.getZoom());
      if (sameBuildingKeys(previousKeys,sections)) return null;
      previousKeys=sections;
      return canopy.vertices(map,origin,sections);
    }
    // Shared by render() and drawMoving(): the program, camera, light and vertex layout.
    function begin(gl,matrix){
      gl.useProgram(program);gl.disable(gl.CULL_FACE);gl.enable(gl.DEPTH_TEST);gl.depthMask(true);
      var anchor=glAnchor(matrix,origin,anchorBuf);
      gl.uniform4fv(anchorLoc,anchor);
      gl.uniformMatrix4fv(matrixLoc,false,glOffsets(matrix,origin.unit,offsetsBuf));
      var light=daylight.lighting();
      gl.uniform3fv(lightLocs[0],light.dir);gl.uniform3fv(lightLocs[1],light.color);gl.uniform3fv(lightLocs[2],light.ambient);gl.uniform1f(lightLocs[3],light.lit);
      glApplyWeather(gl,fogLoc,weatherLoc,map,light,1);
      for (var i=0;i<attribs.length;i++) gl.enableVertexAttribArray(attribs[i]);
      gl.vertexAttribPointer(position,3,gl.FLOAT,false,40,0);gl.vertexAttribPointer(color,3,gl.FLOAT,false,40,12);
      gl.vertexAttribPointer(normal,3,gl.FLOAT,false,40,24);gl.vertexAttribPointer(emitLoc,1,gl.FLOAT,false,40,36);
      return anchor;
    }
    // Fixed models that are moving (landmark-lift.js): their buffer range and pose, in buffer order.
    // Nearly every frame nothing moves: then the same empty list comes back, so a frame allocates nothing.
    var NONE_MOVING=[];
    function movingList(){
      var poses=canopy.poses ? canopy.poses() : null;
      if (!poses || !ranges) return NONE_MOVING;
      var moving=[];
      poses.forEach(function(pose,i){var r=ranges.get(i); if(r) moving.push({r:r,pose:pose});});
      return moving.length ? moving.sort(function(a,b){return a.r.first-b.r.first;}) : NONE_MOVING;
    }
    // This frame's draw of the models standing still, kept as one function (render() sets what it draws).
    var stillGl=null, stillShown=null, stillMoving=NONE_MOVING;
    function drawStillRange(first,n){ stillGl.drawArrays(stillGl.TRIANGLES,first,n); }
    function drawStill(){
      if (stillShown) { frustum.draw(stillGl,stillShown); return; }
      var at=0;
      for (var i=0;i<stillMoving.length;i++) { var r=stillMoving[i].r; if (r.first>at) drawStillRange(at,r.first-at); at=r.first+r.count; }
      if (count>at) drawStillRange(at,count-at);
    }
    function drawPoses(gl,moving){
      moving.forEach(function(m){
        gl.uniform4f(spinLoc,m.r.x,m.r.y,Math.cos(m.pose.angle),Math.sin(m.pose.angle));gl.uniform3f(raiseLoc,m.r.z,m.pose.rise*m.r.k,m.pose.scale||1);
        gl.drawArrays(gl.TRIANGLES,m.r.first,m.r.count);
      });
    }
    var overlaid=false;   // a layer on top of the style draws the moving models (drawMoving)
    return {
      id:materialLayer+canopy.suffix,type:'custom',renderingMode:'3d',
      culling:inView.stats,   // the last selection: pieces, shown, vertices drawn of total
      // Called by a custom layer at the very top of the style: the moving models over everything else drawn on the
      // map (labels, vehicle dots, stop icons, other models). The depth buffer is cleared first, so they hide
      // nothing of themselves but nothing drawn before covers them.
      drawMoving:function(gl,matrix){
        overlaid=true;
        if (asleep || !count || !origin || !program) return;
        var moving=movingList();
        if (!moving.length) return;
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.depthMask(true);gl.clearDepth(1);gl.clear(gl.DEPTH_BUFFER_BIT);
        begin(gl,matrix);
        // Lifted zoomed-out landmarks stay crisp over the map without distance mist.
        var lw=daylight.lighting();
        if(weatherLoc)gl.uniform4f(weatherLoc,lw.wrap||0,0,lw.wet||0,lw.snow||0);
        drawPoses(gl,moving);
        for (var i=0;i<attribs.length;i++) gl.disableVertexAttribArray(attribs[i]);
      },
      refresh:function(){dirty=true;},   // the fixed-model source changed what it shows
      onAdd:function(owner,gl){
        map=owner;
        // spin = (centre x, centre y, cos, sin) turns a model about its upright axis; raise = (its ground, rise, scale)
        // lifts and grows it from its foot (landmark-lift.js). Every other draw passes (0, 0, 1, 0) and (0, 0, 1).
        program=glProgram(gl,'attribute vec3 pos,rgb,nrm; attribute float emit; uniform vec4 anchor,spin,uWeather; uniform vec3 raise; uniform mat4 offsetMatrix; uniform vec3 sunDir,sunColor,ambient; varying vec3 tint; varying vec2 vState; mat2 turn(){return mat2(spin.z,spin.w,-spin.w,spin.z);} void main(){vec3 p=vec3(spin.xy+turn()*(pos.xy-spin.xy)*raise.z,raise.x+(pos.z-raise.x)*raise.z+raise.y);vec3 n=vec3(turn()*nrm.xy,nrm.z);gl_Position=anchor+offsetMatrix*vec4(p,0.0);float wrap=uWeather.x,diff=max((dot(n,sunDir)+wrap)/(1.0+wrap),0.0);vec3 base=rgb*(1.0-0.08*uWeather.z*smoothstep(0.5,0.9,n.z));if(uWeather.w>0.001)base=mix(base,vec3(0.93,0.96,1.0),clamp(uWeather.w*smoothstep(0.6,0.9,n.z)*0.8,0.0,0.85));tint=base*(ambient+sunColor*diff);vState=vec2(emit,clamp(1.0-exp(-max(gl_Position.w,0.0)*uWeather.y),0.0,0.82));}',
          'precision mediump float; varying vec3 tint; varying vec2 vState; uniform float lit; uniform vec3 uFogColor; void main(){float on=step(0.001,vState.x)*step(vState.x,lit);vec3 c=mix(tint,vec3(1.0,0.76,0.42)*(0.7+0.5*fract(vState.x*57.3)),0.9*on);gl_FragColor=vec4(mix(c,uFogColor,vState.y),1.0);}');
        position=gl.getAttribLocation(program,'pos');color=gl.getAttribLocation(program,'rgb');normal=gl.getAttribLocation(program,'nrm');emitLoc=gl.getAttribLocation(program,'emit');
        attribs=[position,color,normal,emitLoc];
        lightLocs=['sunDir','sunColor','ambient','lit'].map(function(k){return gl.getUniformLocation(program,k);});
        fogLoc=gl.getUniformLocation(program,'uFogColor');weatherLoc=gl.getUniformLocation(program,'uWeather');
        matrixLoc=gl.getUniformLocation(program,'offsetMatrix');anchorLoc=gl.getUniformLocation(program,'anchor');
        spinLoc=gl.getUniformLocation(program,'spin');raiseLoc=gl.getUniformLocation(program,'raise');
        buffer=gl.createBuffer();
        try { shadowProgram=shadows.create(gl); } catch (e) { console.warn('3D shadows failed:', e); }
        map.on('move',moved);map.on('resize',moved);map.on('sourcedata',sourceChanged);map.on('terrain',resetGeometry);
      },
      render:function(gl,matrix){
        if (canopy.frame) canopy.frame(matrix, map);
        if(map.getZoom()<canopy.minZoom || (canopy.awake ? !canopy.awake() : map.getLayoutProperty(materialLayer,'visibility')==='none')){
          asleep=true;return;
        }
        if (asleep) { asleep=false; dirty=true; }
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        var now=performance.now(),currentTerrain=!!map.getTerrain();
        if((dirty && now-lastBuild>200) || terrain!==currentTerrain){
          if (terrain!==currentTerrain) resetGeometry();
          var data=rebuild();
          if (data !== null) {
            count = data.length / 10;
            ranges = data.ranges || null;
            gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW);
            siteBoxes(data);
          }
          lastBuild=now;dirty=false;terrain=currentTerrain;
        } else if(dirty) map.triggerRepaint();
        if(!count)return;
        var anchor=begin(gl,matrix), moving=movingList();
        // Only what is in view; while shadows are cast, also what casts a shadow into view. null draws everything.
        inView.update(uploads,listPieces);
        var shown=inView.ranges(matrix,origin,shadowProgram && shadows.strength(map) ? shadows.reach() : null,!!frustum.multi(gl));
        if (shown && moving.length) shown=inView.without(shown,moving.map(function(m){return m.r;}));
        // Moving models (a lifted landmark) are left out here: the layer on top of the style draws them (drawMoving).
        // Without that layer they are drawn here, each with its own turn and rise.
        stillGl=gl; stillShown=shown; stillMoving=moving;
        gl.uniform4f(spinLoc,0,0,1,0);gl.uniform3f(raiseLoc,0,0,1);
        drawStill();
        if (!overlaid) drawPoses(gl,moving);
        for (var i=0;i<attribs.length;i++) gl.disableVertexAttribArray(attribs[i]);
        // a model in the air casts no ground shadow here
        shadows.pass(gl,shadowProgram,map,anchor,offsetsBuf,40,drawStill);
      },
      onRemove:function(owner,gl){
        owner.off('move',moved);owner.off('resize',moved);owner.off('sourcedata',sourceChanged);owner.off('terrain',resetGeometry);
        gl.deleteBuffer(buffer);gl.deleteProgram(program);if(shadowProgram)gl.deleteProgram(shadowProgram.program);
      }
    };
  }
