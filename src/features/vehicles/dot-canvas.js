  // DOM markers are reserved for selection, boarding and cluster controls.
  var dotLayer=L.layerGroup().addTo(map), pillLayer=L.layerGroup().addTo(map);
  var flatFleet=(function(){
    const items=new Set(), sprites=new Map(), pane=map.createPane('fleetPane');
    pane.style.zIndex=580;
    let canvas,ctx,batch,dirty=false,due=0,over=null,drawn=null,pointerAt=null,checkedAt=0;
    function software(){
      batch=null;
      canvas?.remove();
      canvas=L.DomUtil.create('canvas','veh-dots',pane);
      ctx=canvas.getContext('2d');
      dirty=true;drawn=null;
    }
    function attach(g){
      if(canvas){if(!g && batch)software();return;}
      if(g){
        canvas=L.DomUtil.create('canvas','veh-dots',pane);
        try {batch=createFleetBatch(canvas,software);} catch(e){console.warn('Fleet canvas fallback',e);}
      }
      if(!batch)software();
      dirty=true;
    }
    function sprite(marker) {
      const v=marker.vehicle,d=v.d,dot=marker===v.dot;
      const shape=dot ? marker.options.shape : 'pill', label=dot?'':d.shown;
      const bearing=!dot && Number.isFinite(d.bearing) ? Math.round(d.bearing/10)*10 : null;
      const key=[shape,label,bearing,d.color,marker===over,ui].join('|');
      let s=sprites.get(key);
      if(s)return s;
      const image=document.createElement('canvas'),g=image.getContext('2d');
      const scale=ui*(marker===over?1.3:1);
      g.font='bold 11px system-ui';
      const w=dot?16:Math.min(300,Math.ceil(g.measureText(label).width+14+(bearing===null?0:12))),h=dot?16:20;
      image.width=Math.ceil((w+4)*scale)*2;image.height=Math.ceil((h+4)*scale)*2;
      g.translate(image.width/2,image.height/2);g.scale(2*scale,2*scale);
      g.strokeStyle='#fff';g.lineWidth=1.6;g.fillStyle=d.color;
      g.beginPath();
      if(!dot)g.roundRect(-w/2,-h/2,w,h,7);
      else if(shape==='square')g.roundRect(-4.5,-4.5,9,9,1);
      else if(shape==='diamond'){g.moveTo(0,-6);g.lineTo(6,0);g.lineTo(0,6);g.lineTo(-6,0);g.closePath();}
      else g.arc(0,0,5,0,Math.PI*2);
      g.fill();g.stroke();
      if(!dot){
        g.fillStyle=lineTones(d.color).ink;g.font='bold 11px system-ui';
        g.textAlign='center';g.textBaseline='middle';g.fillText(label,bearing===null?0:-6,0,w-8);
        if(bearing!==null){
          g.translate(w/2-9,0);g.rotate(toRad(bearing));
          g.beginPath();g.moveTo(0,-5);g.lineTo(4,4);g.lineTo(0,2);g.lineTo(-4,4);g.fill();
        }
      }
      s={image,w:image.width/2,h:image.height/2};
      sprites.set(key,s);
      return s;
    }
    function frame(ts){
      if(!canvas || !dirty || ts<due || view3d.on)return;
      draw(ts);
    }
    function draw(ts){
      dirty=false;due=ts+(renderBudget.slow?66:34);
      // A small margin lets the entire overlay slide on the compositor during a pan.
      const size=map.getSize(),pad=32,w=size.x+2*pad,h=size.y+2*pad;
      const ratio=Math.min(renderBudget.slow?1:2,window.devicePixelRatio || 1);
      if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){
        canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
        canvas.style.width=w+'px';canvas.style.height=h+'px';
      }
      L.DomUtil.setPosition(canvas,map.containerPointToLayerPoint([-pad,-pad]));
      drawn={origin:map.getPixelOrigin(),zoom:map.getZoom()};
      if(batch)batch.begin(w,h);
      else {ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,w,h);}
      const dim=map.getContainer().classList.contains('rt-dim') ? .35 : 1;
      for(const marker of items){
        const p=map.latLngToContainerPoint(marker.getLatLng()), x=p.x+pad, y=p.y+pad;
        if(x<-50||y<-20||x>w+50||y>h+20)continue;
        const s=sprite(marker), alpha=marker.vehicle.parked ? .45*dim : dim;
        if(batch)batch.draw(s,x,y,alpha);
        else {ctx.globalAlpha=alpha;ctx.drawImage(s.image,x-s.w/2,y-s.h/2,s.w,s.h);}
      }
      if(batch)batch.flush();
      if(sprites.size>Math.max(512,items.size*3))sprites.clear();
      if(pointerAt && ts-checkedAt>100){checkedAt=ts;input('mousemove',pointerAt);}
    }
    function input(name,p){
      if(name==='contextmenu')return false;
      if(name==='mouseout')pointerAt=null;
      else if(name==='mousemove'){pointerAt=p;checkedAt=performance.now();}
      let hit=null,best=Infinity;
      if(name!=='mouseout')for(const marker of items){
        const q=map.latLngToContainerPoint(marker.getLatLng()),dx=p.x-q.x,dy=p.y-q.y;
        if(Math.abs(dy)>18||Math.abs(dx)>60)continue;
        const s=sprite(marker),d=dx*dx+dy*dy;
        if(Math.abs(dx)<=s.w/2+2 && Math.abs(dy)<=s.h/2+2 && d<=best){hit=marker;best=d;}
      }
      if(over!==hit){
        over?.fire('mouseout');over=hit;over?.fire('mouseover');dirty=true;
        map.surface.style.cursor=hit?'pointer':'';
        if(typeof appPointer!=='undefined')appPointer.sync();
      }
      if(hit && name==='click'){hit.fire('click',{latlng:hit.getLatLng()});return true;}
      return false;
    }
    // The picture's sprites are placed against the layer origin of its draw. When the viewport resets the origin
    // (end of a pan, each zoom step, Follow's rebase), shift the canvas by the same amount in that task, or one frame
    // shows every icon and number off by the whole pan. A new zoom cannot be shifted, so it is drawn at once.
    map.on('originreset',()=>{
      if(!canvas || !drawn || view3d.on)return;
      if(drawn.zoom!==map.getZoom()){draw(performance.now());return;}
      const o=map.getPixelOrigin(), p=canvas.screenPoint, dx=drawn.origin.x-o.x, dy=drawn.origin.y-o.y;
      if(dx || dy){L.DomUtil.setPosition(canvas,L.point(p.x+dx,p.y+dy));drawn.origin=o;}
    });
    map.on('zoom resize moveend viewreset',()=>{dirty=true;due=0;});
    map.on('move',()=>{
      if(!canvas?.screenPoint)return;
      const p=map.layerPointToContainerPoint(canvas.screenPoint);
      if(Math.abs(p.x+32)>24||Math.abs(p.y+32)>24){dirty=true;due=0;}
    });
    return {attach,frame,input,get accelerated(){return !!batch;},changed(){dirty=true;},add(m){items.add(m);dirty=true;},
      remove(m){if(items.delete(m)){dirty=true;if(over===m)input('mouseout');}},
      reconcile(m,pinned){
        if(!m._map || !!m.el===pinned)return;
        if(pinned){this.remove(m);m.mount();}else{m.el.remove();m.el=null;this.add(m);}
        m.update();
      }};
  })();
