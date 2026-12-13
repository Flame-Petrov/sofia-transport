  // Back off after sustained frame pressure. Keep text/controls at native scale
  // and leave all of the rider's feature switches untouched.
  var renderBudget=(function(){
    let g=null,software=false,level=0,last=0,elapsed=0,samples=0,fast=0;
    function apply(){
      if(!g)return;
      const ratio=Math.min(mapPixelRatio(),level===2 ? .75 :level===1?1:2);
      if(g.setPixelRatio && g.getPixelRatio()!==ratio)g.setPixelRatio(ratio);
    }
    function attach(mapGL){
      g=mapGL;
      last=elapsed=samples=fast=0;
      if(!g){software=true;level=1;return;}
      const ctx=g.getCanvas().getContext('webgl2') || g.getCanvas().getContext('webgl');
      const ext=ctx?.getExtension('WEBGL_debug_renderer_info');
      software=!!ext && /swiftshader|llvmpipe|software|basic render/i.test(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      level=software?1:0;
      apply();
    }
    function sample(ts){
      const dt=ts-last;last=ts;
      if(!g)return;
      if(document.hidden || dt<=0 || dt>300){elapsed=samples=fast=0;return;}
      elapsed+=dt;samples++;
      if(elapsed<1800)return;
      const average=elapsed/samples, before=level;
      elapsed=samples=0;
      if(average>34){level=Math.min(2,level+1);fast=0;}
      else if(average<20 && (g.isMoving() || following || loc.follow)){
        if(++fast>=4){level=Math.max(software?1:0,level-1);fast=0;}
      } else fast=0;
      if(before!==level)apply();
    }
    return {attach,sample,get software(){return software;},get slow(){return level>0;},get level(){return level;}};
  })();
