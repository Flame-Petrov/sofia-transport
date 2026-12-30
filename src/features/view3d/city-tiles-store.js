  // Geometry arrives fully triangulated, in GPU order. Reverse the byte-plane deltas, once.
  function decodeCityTile(buffer,key) {
    var view=new DataView(buffer);
    if(buffer.byteLength<24 || view.getUint32(0,true)!==0x31414353) throw Error('Bad city tile signature');
    var n=view.getUint32(4,true), buildings=view.getUint32(8,true), nv=view.getUint32(12,true);
    var ni=view.getUint32(16,true), nb=view.getUint32(20,true), width=nv<65536?2:4;
    var at=24+n*28, expected=at+buildings*20+nv*16+ni*width+nb*20;
    if(n>64 || ni%3 || expected!==buffer.byteLength) throw Error('Bad city tile length');
    function restore(rows,stride) {
      var src=new Uint8Array(buffer,at,rows*stride), out=new Uint8Array(src.length);
      at+=src.length;
      for(var c=0,p=0;c<stride;c++){
        var v=0;
        for(var i=c;i<out.length;i+=stride) out[i]=v=(v+src[p++])&255;
      }
      return out;
    }
    var cells=[], end=0, boxes=0;
    for(var j=0;j<n;j++){
      var o=24+j*28, b=[];
      for(var d=0;d<5;d++) b.push(view.getInt16(o+d*2,true)/16);
      var first=view.getUint32(o+12,true), count=view.getUint32(o+16,true);
      var start=view.getUint32(o+20,true), size=view.getUint32(o+24,true);
      if(first!==end || start!==boxes || count%3) throw Error('Invalid city cell');
      end+=count; boxes+=size;
      cells.push({box:b,first:first,count:count,start:start,size:size});
    }
    if(end!==ni || boxes!==nb) throw Error('Incomplete city cells');
    var parts=key.split('/'), x=(+parts[0]+.5)/16384, y=(+parts[1]+.5)/16384;
    var unit=Math.cosh(Math.PI*(1-2*y))/(2*Math.PI*MERCATOR_EARTH_RADIUS_M);
    var spans=new DataView(restore(buildings,20).buffer), vertices=restore(nv,16);
    // Find the owner of each commercial floor once, while decoding. Flag 252
    // is the solid back of an actual shop opening (not a garage or lobby).
    var hosts=[],buildingCount=0;
    for(var k=0;k<buildings;k++){
      // Freestanding parking and metro spans use the same terrain anchors
      // and draw ranges, but have no matching basemap building or shop.
      if(spans.getFloat64(k*20,true)<0)continue;
      buildingCount++;
      var stop=(k+1<buildings?spans.getUint32(k*20+32,true):nv)*16;
      for(var v=spans.getUint32(k*20+12,true)*16+15;v<stop;v+=16){
        if(vertices[v]===252){hosts.push(spans.getFloat64(k*20,true),k);break;}
      }
    }
    return {key:key,origin:{x:x,y:y,unit:unit},cells:cells,spans:spans,count:buildings,
      buildingCount:buildingCount,hosts:hosts,vertices:vertices,indices:restore(ni,width),details:restore(nb,20),width:width,
      bytes:nv*16+ni*width+nb*20,anchor:new Float32Array(4),offsets:new Float32Array(16)};
  }

  // Terrain is optional. Only vertical offsets change when the elevation source changes.
  // All components of a building share one height, including those outside its footprint.
  function cityElevation(tile,map) {
    var spans=tile.spans, o=tile.origin, terrain=map.getTerrain(), changed=false;
    if(!terrain && !tile.heights) return false;
    if(!tile.heights) tile.heights=new Int16Array(tile.count);
    var verts=new Int16Array(tile.vertices.buffer), boxes=new Int16Array(tile.details.buffer);
    for(var i=0;i<tile.count;i++){
      var p=i*20, x=o.x+spans.getInt16(p+8,true)*o.unit/16, y=o.y+spans.getInt16(p+10,true)*o.unit/16;
      var elevation=terrain ? map.queryTerrainElevation([x*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI]) : 0;
      if(elevation==null) continue;
      var h=Math.round(Math.min(1950,elevation)*16), diff=h-tile.heights[i];
      if(!diff) continue;
      changed=true;tile.heights[i]=h;
      var end=i+1<tile.count?spans.getUint32(p+32,true)*8:verts.length;
      for(var j=spans.getUint32(p+12,true)*8+2;j<end;j+=8) verts[j]+=diff;
      end=i+1<tile.count?spans.getUint32(p+36,true)*10:boxes.length;
      for(j=spans.getUint32(p+16,true)*10+2;j<end;j+=10) boxes[j]+=diff;
    }
    return changed;
  }

  // One owner per whole building. The prepared extrusion stays in place until the
  // corresponding GPU buffers exist. A failed request never claims any buildings.
  function cityStore(map,gl,sourceId) {
    var limit=(typeof isPhone==='function' && isPhone()?36:64)*1048576;
    var resident=new Map(), pending=new Set(), retry=new Map(), queue=[], wanted=[], alive=true, paused=false;
    var table=sofiaCityTiles, plans=Object.keys(table).map(function(key){
      var a=key.split('/');
      return {key:key,x:(+a[0]+.5)/16384,y:(+a[1]+.5)/16384,distance:0,bytes:0};
    });
    var stats={bytes:0,uploads:0,evictions:0,failures:0,buildings:0,cells:0,parts:0,triangles:0,loading:0};
    var fence=new Float64Array(24), dirty=true, last=-Infinity, dem=0;
    function move(){dirty=true;}
    function elevation(){dem++;dirty=true;map.triggerRepaint();}
    function source(e){var t=map.getTerrain();if(t && e.sourceId===t.source && e.isSourceLoaded) elevation();}
    function shopGround(t,on) {
      if(t.hosts && typeof shops!=='undefined') shops.setHosts(t.hosts,t.heights,on);
    }
    function mark(t,on) {
      shopGround(t,on);
      if(!map.getSource(sourceId)) return;
      var id={source:sourceId,sourceLayer:'building',id:0}, flag={modelled:on};
      for(var i=0;i<t.count;i++){
        id.id=t.spans.getFloat64(i*20,true);
        if(id.id<0)continue;
        map.setFeatureState(id,flag);
      }
    }
    function plan(matrix,now) {
      var c=map.getCenter(), x=mercatorX(c.lng),y=mercatorY(c.lat);
      var u=1/(2*Math.PI*MERCATOR_EARTH_RADIUS_M*Math.cos(c.lat*Math.PI/180));
      var f=frustum.planes(matrix,1.35,fence), pad=.5/16384+480*u, high=(map.getTerrain()?2400:230)*u;
      wanted.length=0;
      plans.forEach(function(p){
        p.distance=Math.hypot(p.x-x,p.y-y)/u;
        if(p.distance>5700 || (f && !frustum.box(f,p.x-pad,p.y-pad,0,p.x+pad,p.y+pad,high))) return;
        wanted.push(p);
      });
      wanted.sort(function(a,b){return a.distance-b.distance;});
      var budget=limit;
      for(var i=0;i<wanted.length;i++){
        // A decoded tile keeps its size even after eviction. Reserve its space
        // before scheduling uploads so a full view cannot evict and reload forever.
        var p=wanted[i], t=resident.get(p.key);
        if(p.bytes>budget) {wanted.length=i;break;}
        budget-=p.bytes;
        if(t) {t.used=now;t.distance=p.distance;}
      }
      last=now;dirty=false;
    }
    function unavailable(key,e) {
      if(!alive)return;
      retry.set(key,performance.now()+15000); stats.failures++;
      console.warn('City tile unavailable',key,e);
    }
    function request(key) {
      pending.add(key);
      fetchPreparedTile(table[key],'Architecture').then(function(data){
        if(!alive)return;
        var owner=wanted.find(function(p){return p.key===key;});
        if(!owner)return;
        var t0=debug3d.clock();
        var tile=decodeCityTile(data,key);
        owner.bytes=tile.bytes;
        queue.push(tile);
        debug3d.cpu(debug3d.C.QUERY,t0);
      }).catch(function(e){
        unavailable(key,e);
      }).finally(function(){pending.delete(key);if(alive)map.triggerRepaint();});
    }
    function discard(t) {
      if(!paused) mark(t,false);
      gl.deleteBuffer(t.vbo);gl.deleteBuffer(t.ibo);gl.deleteBuffer(t.instances);
      stats.bytes-=t.bytes; stats.buildings-=t.buildingCount; resident.delete(t.key); stats.evictions++;
    }
    function upload(t) {
      while(stats.bytes+t.bytes>limit) {
        var victim=null;
        resident.forEach(function(b){
          if(!victim || b.used<victim.used || b.used===victim.used && b.distance>victim.distance) victim=b;
        });
        if(!victim) return;
        discard(victim);
      }
      function buffer(target,data){
        var b=gl.createBuffer();
        if(!b)throw Error('No GPU buffer');
        try {
          gl.bindBuffer(target,b);gl.bufferData(target,data,gl.STATIC_DRAW);
          return b;
        } catch(e) {gl.deleteBuffer(b);throw e;}
      }
      try {
        cityElevation(t,map); t.dem=dem;
        // Pack a deterministic 7-bit per-span tag (1..127) into the unused upper byte of position.w
        // so coplanar walls/roofs from overlapping OSM building parts never z-fight even when they share design and seed.
        var verts=new Int16Array(t.vertices.buffer,t.vertices.byteOffset,t.vertices.byteLength>>1), totalV=verts.length>>3;
        for(var k=0;k<t.count;k++){
          var v0=t.spans.getUint32(k*20+12,true), v1=k+1<t.count?t.spans.getUint32((k+1)*20+12,true):totalV;
          var tag=(((k*73)%127)+1)<<8;
          for(var vi=v0;vi<v1;vi++) verts[vi*8+3]=(verts[vi*8+3]&255)|tag;
        }
        t.vbo=buffer(gl.ARRAY_BUFFER,t.vertices);t.ibo=buffer(gl.ELEMENT_ARRAY_BUFFER,t.indices);
        t.instances=buffer(gl.ARRAY_BUFFER,t.details);
      } catch(e) {
        if(t.vbo)gl.deleteBuffer(t.vbo);
        if(t.ibo)gl.deleteBuffer(t.ibo);
        unavailable(t.key,e);
        return;
      }
      t.indices=null; // terrain only updates vertices and instances
      t.used=last;
      resident.set(t.key,t); stats.bytes+=t.bytes; stats.buildings+=t.buildingCount; stats.uploads++;
      if(!paused)mark(t,true);
      map.triggerRepaint();
    }
    function tick(matrix,now) {
      if(queue.length || dirty && (now-last>=85 || !map.isMoving()))plan(matrix,now);
      var next=queue.shift(), t0=debug3d.clock();
      if(next) {
        var owner=wanted.find(function(p){return p.key===next.key;});
        if(owner) {next.distance=owner.distance;upload(next);}
      }
      for(var i=0;i<wanted.length;i++){
        var p=wanted[i], t=resident.get(p.key);
        if(t) {
          if(t.dem!==dem && !next) {
            next=t;t.dem=dem;
            if(cityElevation(t,map)){
              shopGround(t,!paused);
              gl.bindBuffer(gl.ARRAY_BUFFER,t.vbo);gl.bufferSubData(gl.ARRAY_BUFFER,0,t.vertices);
              gl.bindBuffer(gl.ARRAY_BUFFER,t.instances);gl.bufferSubData(gl.ARRAY_BUFFER,0,t.details);
            }
            map.triggerRepaint();
          }
        } else if(queue.length+pending.size<3 && !pending.has(p.key) &&
                  !(retry.get(p.key)>now) && !queue.some(function(q){return q.key===p.key;})) request(p.key);
      }
      if(next)debug3d.cpu(debug3d.C.REBUILD,t0);
      stats.loading=pending.size+queue.length;
      if(queue.length)map.triggerRepaint();
    }
    map.on('move',move);map.on('resize',move);map.on('terrain',elevation);map.on('sourcedata',source);
    return {tick:tick,tiles:resident,stats:stats,
      pause:function(off){if(paused===off)return;paused=off;resident.forEach(function(t){mark(t,!off);});},
      destroy:function(){
        alive=false;map.off('move',move);map.off('resize',move);map.off('terrain',elevation);map.off('sourcedata',source);
        resident.forEach(discard); queue.length=0;
      }};
  }
