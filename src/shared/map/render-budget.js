  // Back off after sustained frame pressure. Keep text/controls at native scale
  // and leave all of the rider's feature switches untouched.
  // Levels: 0 full resolution (up to MAP_DPR_MAX), 1 pixel ratio 1, 2 pixel ratio 0.75. A desktop GPU never goes
  // below 1. Level 2 is for software WebGL, or a phone in an emergency (under about 20 frames a second).
  // A step down needs two slow 1.8 s windows in a row. A step up needs RECOVER windows at 60 frames a second;
  // a step down soon after a step up doubles that wait, so the resolution does not see-saw.
  // In 2D a change waits while a camera moves the map (cameraBusy in follow-camera.js): setPixelRatio resizes and
  // clears the canvas. It applies once the camera rests, and the map is drawn again in the same task.
  var renderBudget=(function(){
    const WINDOW_MS=1800, SLOW_MS=34, EMERGENCY_MS=50, FAST_MS=20, RECOVER=3, RECOVER_MAX=24;
    let g=null,software=false,phone=false,level=0,last=0,elapsed=0,samples=0,fast=0,slow=0,locked=false;
    let recover=RECOVER,raisedAt=-Infinity,loweredAt=-Infinity,waiting=false;
    const changed=[];
    function softwareRenderer(ctx){
      const ext=ctx && ctx.getExtension('WEBGL_debug_renderer_info');
      return !!ext && /swiftshader|llvmpipe|software|basic render/i.test(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    }
    function ratioFor(lv){ return Math.min(mapPixelRatio(),lv===2 ? .75 : lv===1 ? 1 : 2); }
    function apply(){
      if(!g)return;
      const lv=locked?0:level;   // the 3D debug HUD's "Lock DPR at max" keeps the full resolution
      const ratio=ratioFor(lv);
      waiting=false;
      if(g.setPixelRatio && g.getPixelRatio()!==ratio){
        const flat=!view3d.on;
        if(flat && typeof cameraBusy==='function' && cameraBusy()){waiting=true;return;}
        g.setPixelRatio(ratio);
        for(let i=0;i<changed.length;i++)changed[i](ratio);
        if(flat && g.redraw)g.redraw();
      }
    }
    function attach(mapGL){
      g=mapGL;
      last=elapsed=samples=fast=slow=0;recover=RECOVER;raisedAt=loweredAt=-Infinity;
      if(!g){software=true;level=1;return;}
      const ctx=g.getCanvas().getContext('webgl2') || g.getCanvas().getContext('webgl');
      software=softwareRenderer(ctx);
      phone=typeof isPhone==='function' && isPhone();
      level=software?1:0;
      apply();
    }
    function floor(){ return software?1:0; }
    function lowest(average){ return software || (phone && average>EMERGENCY_MS) ? 2 : 1; }
    function sample(ts){
      const dt=ts-last;last=ts;
      if(!g)return;
      if(waiting && !(!view3d.on && cameraBusy()))apply();
      if(document.hidden || dt<=0 || dt>300){elapsed=samples=0;return;}
      elapsed+=dt;samples++;
      if(elapsed<WINDOW_MS)return;
      const average=elapsed/samples, before=level, now=ts;
      elapsed=samples=0;
      if(average>SLOW_MS){
        fast=0;
        if(++slow>=2){
          slow=0;
          const next=Math.min(lowest(average),level+1);
          if(next>level){
            level=next;loweredAt=now;
            if(now-raisedAt<20000)recover=Math.min(RECOVER_MAX,recover*2);   // it was raised too soon
          }
        }
      } else if(average<FAST_MS){
        slow=0;
        if(level>floor() && ++fast>=recover){level--;fast=0;raisedAt=now;}
      } else {slow=0;fast=0;}
      if(now-loweredAt>60000)recover=RECOVER;
      if(before!==level)apply();
    }
    function lock(on){locked=!!on;apply();}
    // fn(ratio) runs after the map's pixel ratio changed (overlays drawn at the map's resolution follow it).
    function onChange(fn){changed.push(fn);}
    return {attach,sample,lock,onChange,softwareRenderer,ratioFor,
      get software(){return software;},get slow(){return level>0;},get level(){return level;},get locked(){return locked;},
      get recover(){return recover;},get waiting(){return waiting;}};
  })();
