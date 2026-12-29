  // One camera for both projections. Vehicle Follow draws the map at the new camera in the same frame as the
  // overlays (live pans). Location Follow translates the last picture with the overlays for up to six pixels, then
  // draws the map in the same task that clears that offset.
  function createViewport(root, initial, initialZoom) {
    const m=new L.Events(), create=L.DomUtil.create, panes={}, items=new Set();
    root.classList.add('leaflet-container');
    const surface=create('div','map-surface',root), overlays=create('div','leaflet-map-pane',root);
    surface.id='map3d';
    const controls=create('div','leaflet-bottom leaflet-right',root);
    const credits=create('div','leaflet-control leaflet-control-attribution',controls), sources=new Set();
    function attribution() { credits.innerHTML=[...sources].join(' &middot; '); }
    let size=L.point(root.clientWidth,root.clientHeight), z=initialZoom, center=L.latLng(initial);
    let origin,shift=L.point(0,0), base, pending=false, syncing=false, dragging=false, animating=false;
    let gl=null, imageDraw=null, slid=false, pressed=false, wheelAt=-Infinity;
    function wheelZoomStep(e) {
      let dy=e.deltaY;
      if(e.deltaMode===1) dy*=40;
      else if(e.deltaMode===2) dy*=800;
      if(!dy || !Number.isFinite(dy)) return 0;
      return Math.max(-1.5,Math.min(1.5,-dy/(e.ctrlKey ? 100 : 300)));
    }
    function lockedFollow() {
      return typeof followingVehicle==='function' ? followingVehicle() : !!(following && selected && selected.pos);
    }
    function onMapCanvas(e) {
      return !(e && e.target && e.target.closest && e.target.closest('.maplibregl-popup,.leaflet-popup,.maplibregl-control-container,.leaflet-control-container'));
    }
    function topLeft() { return L.project(center,z).subtract(size.divideBy(2)); }
    // A reset moves the layer origin under everything in the overlay pane. DOM items update here, and 'originreset'
    // lets the fleet canvas follow in the same task, so no frame shows a picture placed for the old origin.
    function layout(reset) {
      const current=topLeft();
      if(reset) origin=current;
      shift=origin.subtract(current);
      L.DomUtil.setPosition(overlays,shift);
      if(reset) {for(const item of items) item.update();m.fire('originreset');}
      if(imageDraw) imageDraw();
    }
    // Move MapLibre to the viewport's camera and draw it now. jumpTo alone draws at the next animation frame, which
    // would show one frame of the old picture without its CSS offset. redraw() renders synchronously and cancels the
    // queued frame, so the canvas, its offset and the overlays reach the screen together.
    function drawNow() {
      pending=false;
      syncing=true;
      try {
        if(slid) {L.DomUtil.setPosition(surface,L.point(0,0));slid=false;}
        gl.jumpTo({center:[center.lng,center.lat],zoom:z-1});
        gl.redraw();
        base=topLeft();
      } finally { syncing=false; }
    }
    function sync(force) {
      if(!gl || view3d.on || !pending) return;
      const delta=base.subtract(topLeft());
      if(!force && Math.max(Math.abs(delta.x),Math.abs(delta.y))<6) {
        L.DomUtil.setPosition(surface,delta);slid=true;
        return;
      }
      drawNow();
    }
    function attach(g) {
      gl=g; base=topLeft();m.followZoom(following);
      function listen(name,fn) {
        g.on(name,e=>{if(g===gl && !view3d.on && !syncing) fn(e);});
      }
      listen('movestart',()=>{animating=true;m.fire('movestart');});
      listen('zoomstart',()=>m.fire('zoomstart'));
      listen('move',()=>{
        const next=g.getZoom()+1, zoom=next!==z;
        center=L.latLng(g.getCenter()); z=next; base=topLeft(); pending=false;
        if(slid) {L.DomUtil.setPosition(surface,L.point(0,0));slid=false;}
        layout(zoom);
        if(zoom) m.fire('zoom');
        m.fire('move');
      });
      listen('zoomend',()=>m.fire('zoomend'));
      listen('moveend',()=>{animating=false;layout(true);m.fire('moveend');});
      for(const name of ['dragstart','drag','dragend']) listen(name,e=>{
        m.fire(name,e);
      });
      for(const name of ['click','contextmenu','mousemove','mouseout']) listen(name,e=>{
        const ev=e.originalEvent;
        m.input(name,ev ? L.point(ev.clientX,ev.clientY) : size.divideBy(2),ev);
      });
    }
    function move(c,level,options={},fly=false) {
      c=L.latLng(c); level=Math.max(9,Math.min(19,level ?? z));
      if(gl) {
        sync(true);
        const camera={center:[c.lng,c.lat],zoom:level-1,duration:(options.duration || .45)*1000};
        if(reduceMotion || options.animate===false || (!fly && !options.animate)) gl.jumpTo(camera);
        else if(fly) gl.flyTo(camera);
        else gl.easeTo(camera);
      } else {
        const zoom=z!==level;
        m.fire('movestart');
        if(zoom) m.fire('zoomstart');
        center=c; z=level; layout(true);
        if(zoom) m.fire('zoom').fire('zoomend');
        m.fire('move').fire('moveend');
      }
      return m;
    }
    function fit(b,o={},fly=false) {
      b=L.latLngBounds(b);
      if(!b.isValid()) return m;
      const tl=L.point(o.paddingTopLeft || o.padding || [0,0]), br=L.point(o.paddingBottomRight || o.padding || [0,0]);
      const a=L.project(b.getNorthWest(),0), d=L.project(b.getSouthEast(),0), space=size.subtract(tl).subtract(br);
      const zoom=Math.max(9,Math.min(o.maxZoom||19,Math.floor(Math.log2(Math.min(
        Math.max(1,space.x)/(d.x-a.x),Math.max(1,space.y)/(d.y-a.y))))));
      return move(L.unproject(a.add(d).divideBy(2).add(br.subtract(tl).divideBy(2**(zoom+1))),0),zoom,o,fly);
    }
    Object.assign(m,{
      surface,controls,attach,options:{zoomSnap:navigator.maxTouchPoints?0:1},
      attributionControl:{addAttribution(s){sources.add(s);attribution();},removeAttribution(s){sources.delete(s);attribution();}},
      addControl(el){controls.prepend(el);return el;},
      getContainer:()=>root,getSize:()=>size,getZoom:()=>z,getMaxZoom:()=>19,getCenter:()=>center,
      getZoomScale:(a,b)=>2**(a-b),getPixelOrigin:()=>origin,_getMapPanePos:()=>shift,
      getBounds:()=>L.latLngBounds(L.unproject(topLeft(),z),L.unproject(topLeft().add(size),z)),
      project:(ll,level=z)=>L.project(ll,level),unproject:(p,level=z)=>L.unproject(p,level),
      latLngToLayerPoint:ll=>L.project(ll,z).subtract(origin),layerPointToContainerPoint:p=>L.point(p).add(shift),
      containerPointToLayerPoint:p=>L.point(p).subtract(shift),
      latLngToContainerPoint:ll=>L.project(ll,z).subtract(origin).add(shift),
      fromScreen:p=>L.unproject(topLeft().add(p),z),
      setView:move,flyTo:(ll,level,o)=>move(ll,level,o,true),panTo:(ll,o)=>move(ll,z,o),
      panBy:(p,o)=>move(L.unproject(L.project(center,z).add(p),z),z,o),
      fitBounds:fit,flyToBounds:(b,o)=>fit(b,o,true),
      followZoom(on) {
        const locked=!!(on && (typeof selected==='undefined' || (selected && selected.pos)));
        const options=locked ? {around:'center'} : {};
        if(gl) {
          gl.scrollZoom.disable();gl.scrollZoom.enable(options);
          gl.touchZoomRotate.disable();gl.touchZoomRotate.enable(options);
          if(!view3d.on)gl.touchZoomRotate.disableRotation();
          if(locked){gl.doubleClickZoom.disable();gl.boxZoom.disable();}
          else {gl.doubleClickZoom.enable();gl.boxZoom.enable();}
        }
      },
      zoomFollowBy(d) {
        if(!d) return m;
        if(!gl && !view3d.on) return m.setZoomAround(followPoint() || size.divideBy(2),z+d,{animate:false});
        if(typeof followZoomBy==='function') return followZoomBy(d);
        return m.setZoomAround(followPoint() || size.divideBy(2),z+d);
      },
      setZoomAround(p,level,o) {
        p=followPoint() || p;
        level=Math.max(9,Math.min(19,level));
        const ll=m.fromScreen(p);
        return move(L.unproject(L.project(ll,level).subtract(p).add(size.divideBy(2)),level),level,{animate:true,...o});
      },
      zoomIn:(d=1)=>lockedFollow() ? m.zoomFollowBy(d) : view3d.on ? view3d.zoomBy(d) : m.setZoomAround(size.divideBy(2),z+d),
      zoomOut:(d=1)=>lockedFollow() ? m.zoomFollowBy(-d) : view3d.on ? view3d.zoomBy(-d) : m.setZoomAround(size.divideBy(2),z-d),
      dragging:{moving:()=>dragging},
      // A finger, the mouse button or a wheel zoom on the map. jumpTo stops MapLibre's gesture handlers, so a
      // following camera must pause from the first touch, before a drag or pinch has started.
      handsOn:()=>pressed || performance.now()-wheelAt<300,_panAnim:{get _inProgress(){return animating;},stop(){animating=false;gl?.stop();}},
      stop(){animating=false;gl?.stop();},
      _rawZoomTo(c,level) {
        center=L.latLng(c);z=Math.max(9,Math.min(19,level));
        layout(true);pending=true;
        if(gl && !view3d.on) drawNow();
      },
      // live: draw the map at this camera now (vehicle Follow, once per frame). Otherwise slide the last picture.
      _rawPanBy(step,live) {
        center=L.unproject(L.project(center,z).add(step),z);
        layout(false);pending=true;
        if(live && gl && !view3d.on) drawNow();
        else sync(false);
      },
      // The follow camera's light refresh: re-base the overlay origin once it has drifted far.
      rebase() {if(Math.abs(shift.x)+Math.abs(shift.y)>250) layout(true);},
      flush:()=>sync(true),
      restoreFlat() {
        z=gl.getZoom()+1;center=L.latLng(gl.getCenter());pending=animating=dragging=false;
        base=topLeft();layout(true);m.fire('viewreset');
      },
      useImages(draw) {
        gl=null;pending=animating=dragging=zooming=false;imageDraw=draw;slid=false;
        L.DomUtil.setPosition(surface,L.point(0,0));layout(true);
      },
      createPane(name) {
        return panes[name] ||= create('div','leaflet-pane leaflet-'+name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()),overlays);
      },
      getPane:name=>panes[name],
      addLayer(item){if(!items.has(item)){items.add(item);item._map=m;item.mount();item.update();item.fire('add');}return m;},
      removeLayer(item){if(items.delete(item)){item.unmount();item._map=null;item.fire('remove');}return m;},
      hasLayer:item=>items.has(item),
      closePopup(){m._popup?.owner.closePopup();return m;},
      openTooltip:tip=>m.addLayer(tip),closeTooltip:tip=>m.removeLayer(tip),
      input(name,p,originalEvent) {
        if(typeof flatFleet!=='undefined' && flatFleet.input(name,p)) return;
        if(name==='click') m.closePopup();
        m.fire(name,{latlng:m.fromScreen(p),originalEvent});
      }
    });
    m.createPane('markerPane').style.zIndex=600;
    m.createPane('popupPane').style.zIndex=700;
    m.createPane('overlayPane').style.zIndex=400;
    layout(true);
    surface.addEventListener('pointerdown',e=>{if(!onMapCanvas(e)) return;pressed=true;sync(true);},true);
    surface.addEventListener('mousedown',e=>{if(e.shiftKey && lockedFollow() && onMapCanvas(e)) e.stopPropagation();},true);
    surface.addEventListener('wheel',e=>{
      if(!onMapCanvas(e)) return;
      if(lockedFollow()) {
        e.preventDefault();e.stopPropagation();
        const dz=wheelZoomStep(e);
        if(dz) m.zoomFollowBy(dz);
        return;
      }
      wheelAt=performance.now();sync(true);
    },{capture:true,passive:false});
    surface.addEventListener('dblclick',e=>{
      if(lockedFollow() && onMapCanvas(e)) {
        e.preventDefault();e.stopPropagation();
        m.zoomFollowBy(e.shiftKey ? -1 : 1);
      }
    },true);
    surface.addEventListener('keydown',e=>{
      if(!lockedFollow() || !onMapCanvas(e) || e.ctrlKey || e.altKey || e.metaKey) return;
      const d=(e.key==='+' || e.key==='=') ? (e.shiftKey ? 2 : 1) : (e.key==='-' || e.key==='_') ? (e.shiftKey ? -2 : -1) : 0;
      if(d) {e.preventDefault();e.stopPropagation();m.zoomFollowBy(d);}
    },true);
    for(const name of ['pointerup','pointercancel','blur']) window.addEventListener(name,()=>{pressed=false;},true);
    m.on('dragstart',()=>{dragging=true;});
    m.on('dragend',()=>{dragging=false;});
    m.on('moveend',()=>{sync(true);m.rebase();});
    window.addEventListener('resize',()=>{
      size=L.point(root.clientWidth,root.clientHeight);
      if(!view3d.on) {sync(true);layout(true);base=topLeft();}
      m.fire('resize');
    });
    return m;
  }
