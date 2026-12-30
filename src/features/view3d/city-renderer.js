  // Static indexed shells and one shared box for the architectural fittings.
  // Shading, the camera and the ground shadow change. The buffers do not.
  var CITY_VERTEX = `#version 300 es
    in vec4 position, info, paint, cube;
    uniform mat4 offsets;
    uniform vec4 anchor;
    uniform vec3 ambient, sunDir, sunColor;
    uniform vec4 uWeather;
    uniform float shadow, px;
    uniform bool fittings;
    uniform vec2 reach;
    out vec2 uv;
    out vec3 shade, surface, vWeather;
    flat out vec4 meta;
    void main() {
      vec3 p=position.xyz/16.;
      vec3 n;
      float ao=1.;
      if(fittings){
        float a=position.w*.0001;
        vec2 outwards=vec2(cos(a),sin(a)), along=vec2(-outwards.y,outwards.x);
        vec3 dim=info.xyz*.01;
        float depth=anchor.w+dot(vec3(offsets[0].w,offsets[1].w,offsets[2].w),p);
        float k=smoothstep(3.6,6.4,px/max(.01,depth));
        if(k==0.) {gl_Position=vec4(2.,2.,2.,1.);return;}
        vec3 q=cube.xyz*.5;
        if(info.w==5. || info.w==6.) {
          // Both car pieces shrink about the centre. Taper the glass towards the roof.
          float taper=info.w==6.?mix(1.,.72,q.z+.5):mix(.92,1.,q.z+.5);
          p.xy+=(along*dim.x*q.x+outwards*dim.y*q.y)*k*taper;
        } else p.xy+=along*dim.x*q.x+outwards*dim.y*(k*(q.y+.5)-.5);
        p.z+=dim.z*(q.z+.5)*(info.w==3.?k:1.);
        if(cube.w<2.) n=vec3(outwards*(1.-2.*cube.w),0.);
        else if(cube.w<4.) n=vec3(along*(5.-2.*cube.w),0.);
        else n=vec3(0.,0.,9.-2.*cube.w);
        uv=vec2(cube.w<2.?q.x:q.y,q.z)+.5;
        meta=vec4(130.+info.w,paint.w,cube.w,0.);
        ao=cube.w==5.?.65:1.;
      } else {
        float spanTag=floor(position.w/256.);
        float design=position.w-spanTag*256.;
        float a=info.w*.0245436926;
        n=vec3(cos(a),sin(a),0.);
        uv=info.xy;
        if(design>=120.){
          n=design==121.?normalize(vec3(n.xy*.65,1.)):vec3(0.,0.,1.);
          uv=p.xy;
        } else if(paint.w==246. || paint.w==239. || (paint.w>=222. && paint.w<=224.) || paint.w==228.) n=vec3(0.,0.,1.);
        else if(paint.w==247.) n=vec3(0.,0.,-1.);
        else ao=mix(.81,1.,min(1.,info.y));
        meta=vec4(design,info.z,paint.w,spanTag);
      }
      surface=paint.rgb/255.;
      float wrap=uWeather.x;
      float diff=max((dot(sunDir,n)+wrap)/(1.+wrap),0.);
      float hemi=mix(1.,mix(.92,1.06,n.z*.5+.5),min(1.,wrap*1.8));
      shade=(ambient*hemi+sunColor*diff)*ao;
      if(shadow>0.){ p.xy-=p.z*reach;p.z=0.; }
      gl_Position=anchor+offsets*vec4(p,0.);
      if(!fittings && shadow==0. && meta.w>0.){
        gl_Position.z+=(meta.w/127.)*.00035*gl_Position.w;
      }
      vWeather=vec3(clamp(1.-exp(-max(gl_Position.w,0.)*uWeather.y),0.,.82),smoothstep(.55,.9,n.z),p.x*.09+p.y*.07);
    }`;
  var CITY_FRAGMENT = `#version 300 es
    precision highp float;
    precision highp sampler2DArray;
    uniform sampler2DArray sheets;
    uniform bool shopSigns;
    uniform float shadow,lit,lamp;
    uniform vec3 uFogColor;
    uniform vec4 uWeather;
    in vec2 uv;
    in vec3 shade,surface,vWeather;
    flat in vec4 meta;
    out vec4 color;
    float noiseAt(vec2 cell) {
      vec3 p=fract(vec3(cell.xyx+meta.y)*vec3(.1031,.1030,.0973));
      p+=dot(p,p.yzx+33.33);
      return fract((p.x+p.y)*p.z);
    }
    void main() {
      if(shadow>0.){color=vec4(0.,0.,0.,shadow);return;}
      vec3 c=surface,light=shade;
      float glow=0.;
      // Parking and station models are opaque, including their stylised glass.
      if(meta.x<120. && meta.z>=218. && meta.z<=229.) {
        vec2 aa=max(fwidth(uv),vec2(.0001));
        float x=fract(uv.x),y=fract(uv.y);
        float edge=min(x,1.-x);
        if(meta.z==218.) {
          if(y<.08 || y>.92)c*=.72;
          else if(edge>.044 && y>.32) {
            c=vec3(.11,.15,.19)+.13*(1.-y);
            if(y<.39 || abs(y-.5)<.013)c=vec3(.42,.49,.53);
            if(y>.82 && y<.85 && edge>.33){c=vec3(.84,.80,.62);glow=lamp;}
          } else if(y<.32)c=mix(c,vec3(.23,.39,.51),.64);
        } else if(meta.z==220. || meta.z==221.) {
          vec2 p=vec2(1.-uv.x,uv.y);
          float ink;
          if(meta.z==220.) {
            float stem=abs(abs(p.x-.5)-.288);
            float vee=abs(.36+1.52*abs(p.x-.5)-p.y)*.55;
            ink=min(stem,p.y>.31?vee:1.);
          } else {
            float stem=abs(p.x-.32);
            vec2 q=vec2(max(0.,p.x-.53),p.y-.65);
            float bowl=abs(length(q)-.178);
            ink=min(stem,p.x>.32?bowl:1.);
          }
          float a=min(.08,max(aa.x,aa.y)*.6);
          float white=1.-smoothstep(.059-a,.059+a,max(ink,abs(p.y-.5)-.329));
          c=mix(c,vec3(1.),white);
          // Public signs stay legible when most residential lights are off.
          light=mix(light,vec3(.82,.89,1.),lamp*(.58+.42*white));
        } else if(meta.z==222.) {
          float fade=1.-smoothstep(.12,.48,aa.x);
          float stripe=1.-smoothstep(.012,.024+aa.x*.5,edge);
          float stop=step(.93,uv.y)*step(uv.y,.953);
          c=mix(c*.87,vec3(.94,.93,.84),max(stripe,stop)*fade);
          light+=vec3(.11)*lamp*max(stripe,stop)*fade;
        } else if(meta.z==223.) {
          c*=1.04;
        } else if(meta.z==224.) {
          float stepEdge=1.-smoothstep(.06,.27,fract(uv.y*15.));
          c=(c+.24*stepEdge)*mix(1.,.18,uv.y);
          if(uv.y<.048)c=vec3(.99,.74,.2);
          light+=vec3(.42,.36,.25)*lamp*(1.-uv.y);
        } else if(meta.z==226.) {
          glow=lamp;
        } else if(meta.z==228.) {
          float rib=abs(fract(uv.y+.5)-.5);
          float seam=abs(fract(uv.y*4.+.5)-.5);
          c=mix(c,vec3(.61,.79,.84),.42);
          c*=1.-.55*(1.-smoothstep(.011,.026+aa.y*.5,rib))*(1.-smoothstep(.1,.45,aa.y));
          c*=1.-.33*(1.-smoothstep(.012,.036+aa.y,seam))*(1.-smoothstep(.023,.1,aa.y));
          c*=1.-.27*(1.-smoothstep(.018,.04+aa.x*.5,edge))*(1.-smoothstep(.1,.46,aa.x));
          light+=vec3(.22,.24,.25)*lamp;
        } else if(meta.z==229.) {
          c=vec3(.10,.13,.16)*(.5+edge);
          if(edge<.064 || y>.84)c=vec3(.68,.69,.67);
          else if(y>.72)c=fract((x+y*.6)*9.)<.48?vec3(.99,.76,.19):vec3(.12);
          else if(y>.31 && y<.38)c=fract(x*6.)<.5?vec3(.87,.86,.81):vec3(.78,.15,.13);
          else if(y>.6 && abs(x-.5)<.055){c=vec3(.31,.86,.52);light+=vec3(.62)*lamp;}
        } else {
          bool door=meta.z==227.;
          c=vec3(.12,.27,.34)+vec3(.23,.29,.31)*uv.y+.09*step(.69,uv.y);
          if(door && edge>.058 && uv.y<.69) {
            c=vec3(.29,.42,.49)+uv.y*.24;
            if(abs(uv.y-.36)<.019)c=vec3(.86,.87,.82);
          }
          if(edge<.039 || abs(y-.69)<.018 || (door && abs(x-.5)<.018))c=vec3(.17,.22,.26);
          else glow=lamp*.32;
        }
      // Grocery halls share the wall pass. Filter narrow seams as the view recedes.
      } else if(meta.x<120. && meta.z>=232. && meta.z<=244.) {
        vec2 aa=max(fwidth(uv),vec2(.0001));
        if(meta.z<238.) {
          float ink=texture(sheets,vec3(1.-uv,meta.z+8.)).a;
          if(!shopSigns) ink=0.;
          vec3 type=meta.z==234.?vec3(.8,.08,.12):meta.z==233.?vec3(1.,.85,.19):vec3(1.);
          c=mix(c,type,ink);
          glow=lit*ink*.68;
        } else if(meta.z==238.) {
          float seam=min(fract(uv.x),1.-fract(uv.x));
          c*=1.-.19*(1.-smoothstep(.004,.012+aa.x,seam))*(1.-smoothstep(.04,.18,aa.x));
          c*=mix(.78,1.,smoothstep(0.,.2,uv.y));
        } else if(meta.z==239.) {
          vec2 n=uv*vec2(8.,3.);
          vec2 seam=abs(fract(n+.5)-.5);
          float fade=1.-smoothstep(.17,.53,max(aa.x*8.,aa.y*3.));
          c+=vec3(.27,.29,.28)*fade*(1.-smoothstep(.012,.05,min(seam.x,seam.y)));
          c+=vec3(.065,.08,.095)*uv.y;
        } else if(meta.z==240. || meta.z==241.) {
          bool door=meta.z==241.;
          float x=uv.x*(door?4.:1.);
          float mullion=abs(fract(x+.5)-.5);
          float glass=smoothstep(.018,.056,mullion)*step(.068,uv.y)*step(uv.y,.95);
          if(abs(uv.y-.72)<.018)glass=0.;
          vec3 pane=vec3(.20,.31,.38)+uv.y*.19+.09*step(.72,uv.y);
          if(door && abs(uv.x-.5)<.24)pane*=.72;
          c=mix(c,pane,glass);
          if(door && abs(uv.y-.35)<.024)c=vec3(.89,.88,.79);
          glow=glass*lit*.65;
        } else if(meta.z==242.) {
          float border=min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y));
          if(border>.062) {
            c=vec3(.62,.67,.68);
            c*=1.-.24*(1.-smoothstep(.0,.11,fract(uv.y*13.)))*(1.-smoothstep(.012,.036,aa.y));
            if(uv.y>.66 && uv.y<.79 && abs(uv.x-.5)<.31)c=vec3(.21,.29,.34);
          }
        } else if(meta.z==243.) {
          c*=1.-.19*(1.-smoothstep(.08,.14,fract(uv.x*24.)))*(1.-smoothstep(.006,.02,aa.x));
        }
      // Recesses keep a closed, neutral shop while business details load.
      } else if(meta.x<120. && meta.z>=246. && meta.z<=253.) {
        float x=abs(uv.x-.5);
        if(meta.z==252. || meta.z==251.) {
          bool lobby=meta.z==251.;
          float y=uv.y;
          c=lobby?vec3(.18,.22,.24):vec3(.14,.20,.23);
          float sash=lobby?.5:abs(fract(uv.x*4.+.5)-.5);
          if(x<.46 && x>.014 && y>.1 && y<.83 && sash>.021) {
            c=vec3(.24,.34,.40)+.095*step(.61,y);
            glow=lobby?lit*.52:lit*.28;
            if(lobby && x>.04 && x<.067 && y>.35 && y<.59)c=vec3(.86);
          }
          if(lobby && y>.88 && y<.924 && x<.24) {c=vec3(.9,.85,.7);glow=lit;}
        } else if(meta.z==250.) {
          c=vec3(.29,.32,.34);
          if(x>.47 || fract(uv.y*13.)<.08)c*=.57;
          if(uv.y>.73 && uv.y<.85 && x<.36)c=vec3(.15,.23,.26);
        } else if(meta.z==253.) {
          c*=1.-.17*smoothstep(.77,1.,uv.y);
          c*=1.-.11*smoothstep(.41,.5,x);
          if(uv.y<.11)c*=.64;
          if(meta.x>=24. && meta.x<30. && fract(uv.y*7.)<.045)c*=.83;
        } else if(meta.z==249.) {
          c*=mix(.67,1.,smoothstep(.0,.35,uv.y));
        } else c*=meta.z==246.?.81:.59;
      } else if(meta.x<120.) {
        float ground=uv.y<1. && meta.z<254.?1.:0.;
        vec2 coord=uv*vec2(.5,-1.);
        vec4 texel=texture(sheets,vec3(coord,meta.x*2.+1.-ground));
        float n=noiseAt(floor(uv)),k=1.-smoothstep(.14,.55,max(fwidth(uv.x),fwidth(uv.y)));
        float glass=(1.-smoothstep(.08,.26,abs(texel.a-.44)))*smoothstep(.035,.12,texel.b-texel.r);
        c=texel.rgb*mix(vec3(1.),surface,smoothstep(.55,1.,texel.a));
        c*=1.+(n-.5)*glass*.46*k;
        glow=glass*mix(lit,step(n,lit),k);
        if(meta.z==255.) {c=surface*.92;glow=0.;}
        // A wider paired door for offices, markets and public buildings.
        if(ground>.5 && meta.z>0. && meta.x<102.) {
          float x=abs(uv.x-meta.z+.5);
          bool lobby=meta.x>=48.;
          float halfWidth=lobby?.44:.22;
          float height=meta.x>=66. && meta.x<78.?.5:.74;
          if(x<halfWidth && uv.y<height){
            vec2 door=vec2(x/halfWidth,uv.y/height);
            c=vec3(.17,.21,.23);glow=0.;
            if(door.x<.88 && door.y>.12 && door.y<.92 && (!lobby || door.x>.032)){
              c=vec3(.27,.38,.43)+.11*step(.62,door.y);
              glow=lit*.42;
              if(door.x<.13 && door.x>.085 && door.y>.32 && door.y<.58)c=vec3(.85);
            }
          }
        }
      } else if(meta.x<130.) {
        vec2 period=meta.x==121.?vec2(1.6,2.8):vec2(.33,.19);
        vec2 tile=uv*period;
        float fade=1.-smoothstep(.16,.55,max(fwidth(tile.x),fwidth(tile.y)));
        vec2 seam=abs(fract(tile+.5)-.5);
        c*=1.-.10*fade*(1.-smoothstep(.0,.052,min(seam.x,seam.y)));
      } else if(meta.z<4.) {
        if(meta.x==131.) {
          if(uv.y>.91 || uv.y<.16)c*=.69;
          else if(mod(meta.y,3.)<1.)c=vec3(.33,.45,.51);
        } else if(meta.x==132.) {
          float line=abs(fract(uv.x*4.+.5)-.5);
          float aa=clamp(2.*fwidth(uv.x),.01,.22);
          if(uv.y>.28 && uv.y<.94){
            float pane=smoothstep(.04-aa,.04+aa,line);
            c=mix(c,vec3(.31,.43,.50)+uv.y*.075,pane);
          }
        } else if(meta.x==133.) {
          c*=.81;
          if(uv.y>.28 && uv.y<.78 && uv.x>.2 && uv.x<.8)c*=.65;
        } else if(meta.x==134. && meta.z<2.) {
          if(uv.y<.09 || uv.y>.91) c=vec3(.9,.89,.83);
          else if(abs(uv.y-.50)<.13 && abs(uv.x-.50)<.22) c=vec3(.93,.92,.89);
        } else if(meta.x==135.) {
          float x=abs(uv.x-.5);
          if(uv.y<.19)c*=.27;
          if(meta.z<2.) {
            if(uv.y>.4 && uv.y<.74 && x>.25)c=meta.z==0.?vec3(.98,.94,.78):vec3(.83,.12,.08);
            if(uv.y>.22 && uv.y<.45 && x<.22)c=vec3(.12,.14,.16);
          } else {
            float r=length(vec2((x-.29)*5.,uv.y-.22));
            if(r<.43)c=r<.21?vec3(.52):vec3(.085);
          }
        } else if(meta.x==136.) {
          float x=abs(uv.x-.5);
          if(uv.y>.09 && uv.y<.91 && x<.452 && (meta.z<2. || x>.025))
            c=vec3(.10,.18,.23)+.14*uv.y;
        }
      }
      float up=vWeather.y,wet=uWeather.z,snow=uWeather.w;
      if(wet>.001){
        c*=1.-wet*(.04+.13*up);
        c+=uFogColor*(.085*wet*up);
      }
      if(snow>.001 && up>.01 && meta.z!=224.){
        float flake=.65+.55*noiseAt(floor(uv*2.5)+floor(vWeather.z));
        float cover=clamp(snow*up*flake,0.,.9);
        c=mix(c,vec3(.93,.96,1.),cover);
      }
      vec3 outCol=mix(c*light,vec3(1.,.79,.49),.91*glow);
      color=vec4(mix(outCol,uFogColor,vWeather.x),1.);
    }`;

  function cityCube() {
    var data=[];
    function side(id,a,b,c,d){[a,b,c,a,c,d].forEach(function(v){data.push(v&1?1:-1,v&2?1:-1,v&4?1:-1,id);});}
    side(0,2,3,7,6);side(1,0,1,5,4);side(2,1,3,7,5);side(3,0,2,6,4);
    side(4,4,5,7,6);side(5,0,1,3,2);
    return new Int8Array(data);
  }

  // Select whole cells in tile order. Adjacent runs share the same draw. The
  // conservative shadow box includes buildings casting onto the visible ground.
  function cityRanges(t,planes,reach,terrain,px,detail) {
    var last=null, parts=null, nf=0, nd=0, seen=0;
    var main=t.main||(t.main=[]), extras=t.extras||(t.extras=[]);
    var m=t.offsets;
    for(var i=0;i<t.cells.length;i++){
      var cell=t.cells[i], b=cell.box;
      var x0=b[0], y0=b[1], x1=b[2], y1=b[3], top=b[4]+(terrain?2200:0);
      if(planes){
        var sx=reach?-reach[0]*top:0,sy=reach?-reach[1]*top:0;
        if(!frustum.box(planes,x0+Math.min(sx,0),y0+Math.min(sy,0),0,x1+Math.max(sx,0),y1+Math.max(sy,0),top)) continue;
      }
      seen++;
      if(last && last.at+last.n===cell.first)last.n+=cell.count;
      else {
        last=main[nf]||(main[nf]={});last.at=cell.first;last.n=cell.count;nf++;
      }
      if(!detail || !cell.size)continue;
      var nearest=t.anchor[3]+Math.min(m[3]*x0,m[3]*x1)+Math.min(m[7]*y0,m[7]*y1)+Math.min(0,m[11]*top);
      if(nearest>px/3.6)continue;
      if(parts && parts.at+parts.n===cell.start)parts.n+=cell.size;
      else {
        parts=extras[nd]||(extras[nd]={});parts.at=cell.start;parts.n=cell.size;nd++;
      }
    }
    t.mainCount=nf;t.extraCount=nd;
    return seen;
  }

  function cityLayer(material,sourceId) {
    var map,gl,program,store,vao,cube,texture,sharp,maxAniso=0,aniso=0,loc={},paused=false;
    var worldPlanes=new Float64Array(24), localPlanes=new Float64Array(24);
    var stats,framePx=0,shadowPass=false;
    function drawTile(t) {
      if(!t.mainCount)return;
      gl.uniform4fv(loc.anchor,t.anchor);gl.uniformMatrix4fv(loc.offsets,false,t.offsets);
      gl.uniform1i(loc.fittings,0);
      gl.bindBuffer(gl.ARRAY_BUFFER,t.vbo);
      gl.vertexAttribPointer(0,4,gl.SHORT,false,16,0);
      gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,false,16,8);
      gl.vertexAttribPointer(2,4,gl.UNSIGNED_BYTE,false,16,12);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,t.ibo);
      var type=t.width===2?gl.UNSIGNED_SHORT:gl.UNSIGNED_INT;
      for(var i=0;i<t.mainCount;i++){
        var r=t.main[i];
        gl.drawElements(gl.TRIANGLES,r.n,type,r.at*t.width);
        if(!shadowPass)stats.triangles+=r.n/3;
      }
      if(!t.extraCount)return;
      if(!shadowPass)debug3d.swap(debug3d.P.FITTINGS);
      gl.uniform1i(loc.fittings,1);
      gl.uniform1f(loc.px,framePx*t.origin.unit);
      gl.bindBuffer(gl.ARRAY_BUFFER,t.instances);
      gl.enableVertexAttribArray(3);
      for(i=0;i<3;i++)gl.vertexAttribDivisor(i,1);
      for(i=0;i<t.extraCount;i++){
        r=t.extras[i];
        gl.vertexAttribPointer(0,4,gl.SHORT,false,20,r.at*20);
        gl.vertexAttribPointer(1,4,gl.UNSIGNED_SHORT,false,20,r.at*20+8);
        gl.vertexAttribPointer(2,4,gl.UNSIGNED_BYTE,false,20,r.at*20+16);
        gl.drawArraysInstanced(gl.TRIANGLES,0,36,r.n);
        if(!shadowPass) stats.parts+=r.n;
      }
      for(i=0;i<3;i++)gl.vertexAttribDivisor(i,0);
      gl.disableVertexAttribArray(3);
      if(!shadowPass)debug3d.swap(debug3d.P.FACADES);
    }
    function render(g,matrix) {
      if(!store || paused || map.getLayoutProperty(material,'visibility')==='none')return;
      var layer=map.getLayer(material);
      if(!layer || map.getZoom()<(layer.minzoom||0)) return;
      var old=gl.getParameter(gl.VERTEX_ARRAY_BINDING);
      gl.bindVertexArray(vao);
      try {
        store.tick(matrix,performance.now());
        var light=daylight.lighting(),strength=shadows.strength(map),reach=strength?shadows.reach():null;
        var terrain=!!map.getTerrain(), planes=frustum.enabled() && frustum.planes(matrix,1.04,worldPlanes);
        var h=map.getCanvas().clientHeight||600;
        framePx=512*Math.pow(2,map.getZoom())*h/(2*Math.tan((map.transform.fov||36.87)*Math.PI/360));
        stats.cells=stats.parts=stats.triangles=0;
        store.tiles.forEach(function(t){
          glAnchor(matrix,t.origin,t.anchor);glOffsets(matrix,t.origin.unit,t.offsets);
          stats.cells+=cityRanges(t,planes && frustum.local(planes,t.origin,localPlanes),reach,terrain,framePx*t.origin.unit,debug3d.detail);
        });
        gl.useProgram(program);
        gl.disable(gl.CULL_FACE);gl.enable(gl.DEPTH_TEST);gl.depthMask(true);
        gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D_ARRAY,texture);
        if(sharp) {
          var next=Math.min(maxAniso,debug3d.anisotropy||4);
          if(next!==aniso){gl.texParameterf(gl.TEXTURE_2D_ARRAY,sharp.TEXTURE_MAX_ANISOTROPY_EXT,next);aniso=next;}
        }
        gl.uniform1i(loc.sheets,0);
        gl.uniform1i(loc.shopSigns,typeof shops!=='undefined' && shops.shown());
        gl.uniform3fv(loc.sunDir,light.dir);gl.uniform3fv(loc.sunColor,light.color);gl.uniform3fv(loc.ambient,light.ambient);
        gl.uniform1f(loc.lit,light.lit);gl.uniform1f(loc.lamp,light.lamp);gl.uniform1f(loc.shadow,0);
        glApplyWeather(gl,loc.uFogColor,loc.uWeather,map,light,1);
        shadowPass=false;
        store.tiles.forEach(drawTile);
        if(strength) {
          gl.uniform1f(loc.shadow,strength);gl.uniform2fv(loc.reach,reach);
          shadows.begin(gl);shadowPass=true;
          try {store.tiles.forEach(drawTile);} finally {shadows.end(gl);}
        }
      } finally {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,null);
        gl.bindVertexArray(old);
      }
    }
    return {
      id:material+'-facades', type:'custom',renderingMode:'3d',
      slots:function(){return store?store.tiles.size:0;},
      modelled:function(){return stats && !paused?stats.buildings:0;},
      cityStats:function(){return stats;},
      anisotropy:function(){return aniso;},anisotropyMax:function(){return maxAniso;},
      pauseMarks:function(off){paused=off;if(store)store.pause(off);},
      onAdd:function(owner,g){
        map=owner;gl=g;
        if(!gl.texStorage3D)return;
        program=glProgram(gl,CITY_VERTEX,CITY_FRAGMENT,['position','info','paint','cube']);
        ['anchor','offsets','px','sunDir','sunColor','ambient','lit','lamp','reach','shadow','sheets','fittings','shopSigns','uFogColor','uWeather'].forEach(function(k){loc[k]=gl.getUniformLocation(program,k);});
        sharp=gl.getExtension('EXT_texture_filter_anisotropic');
        if(sharp)maxAniso=gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
        texture=cityMaterials.upload(gl);
        var old=gl.getParameter(gl.VERTEX_ARRAY_BINDING);
        vao=gl.createVertexArray();gl.bindVertexArray(vao);
        cube=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,cube);
        gl.bufferData(gl.ARRAY_BUFFER,cityCube(),gl.STATIC_DRAW);
        gl.vertexAttribPointer(3,4,gl.BYTE,false,4,0);
        for(var i=0;i<3;i++)gl.enableVertexAttribArray(i);
        gl.bindVertexArray(old);
        store=cityStore(map,gl,sourceId);stats=store.stats;
      },
      render:render,
      onRemove:function(){
        if(store)store.destroy();
        if(vao)gl.deleteVertexArray(vao);
        if(cube)gl.deleteBuffer(cube);
        if(texture)gl.deleteTexture(texture);
        if(program)gl.deleteProgram(program);
        store=null;stats=null;
      }
    };
  }
