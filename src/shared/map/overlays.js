  // Overlay records are also read by the tilted route and stop layers.
  (function () {
    const create=L.DomUtil.create, position=L.DomUtil.setPosition;
    class Group {
      constructor(){this.items=new Set();}
      addTo(view){this.view=view;return this;}
      addLayer(l){this.items.add(l);this.view.addLayer(l);return this;}
      removeLayer(l){if(this.items.delete(l)) this.view.removeLayer(l);return this;}
      hasLayer(l){return this.items.has(l);}
      eachLayer(fn){this.items.forEach(fn);}
      clearLayers(){this.items.forEach(l=>this.removeLayer(l));return this;}
    }
    class Overlay extends L.Events {
      constructor(ll,options={}) {super();this.options=options;this._latlng=L.latLng(ll);}
      addTo(parent){parent.addLayer(this);return this;}
      remove(){this._map?.removeLayer(this);return this;}
      getPane(){return map.getPane(this.options.pane || this.options.renderer?.pane || 'markerPane');}
      getElement(){return this.el;}
      getLatLng(){return this._latlng;}
      setLatLng(ll){this._latlng=L.latLng(ll);this.update();return this;}
      setZIndexOffset(n){this.options.zIndexOffset=n;if(this.el)this.el.style.zIndex=n;return this;}
      unmount(){this.el?.remove();this.el=null;}
      update(){if(this.el)position(this.el,map.latLngToLayerPoint(this._latlng));return this;}
    }
    class Tooltip extends Overlay {
      setContent(html){this.content=html;if(this.el)this.el.innerHTML=html;return this;}
      getContent(){return this.content;}
      mount(){
        this.el=create('div','leaflet-tooltip '+this.options.className,map.getPane('popupPane'));
        this.el.innerHTML=this.content;
      }
      update(){if(this.el)position(this.el,map.latLngToLayerPoint(this._latlng).add(this.options.offset || [0,0]));}
    }
    class Popup {
      constructor(owner,content,options){
        this.owner=owner;this.content=content;this.options=Object.assign(Object.create(Popup.prototype.options),options);
      }
      getElement(){return this._container;}
      isOpen(){return map._popup===this;}
      open(){
        map.closePopup();
        map._popup=this;this._map=map;
        const el=this._container=create('div','leaflet-popup '+this.options.className,map.getPane('popupPane'));
        this.body=create('div','leaflet-popup-content',create('div','leaflet-popup-content-wrapper',el));
        create('div','leaflet-popup-tip',create('div','leaflet-popup-tip-container',el));
        this.update();this._adjustPan();
        map.fire('popupopen',{popup:this});this.owner.fire('popupopen',{popup:this});
      }
      update(){
        if(!this.isOpen())return;
        const body=typeof this.content==='function' ? this.content() : this.content;
        if(typeof body==='string')this.body.innerHTML=body;
        else if(this.body.firstChild!==body)this.body.replaceChildren(body);
        this.body.style.width=this.options.maxWidth+'px';
        this._containerWidth=this._container.offsetWidth;
        this.move();
      }
      move(){this._latlng=this.owner.getLatLng();this._updatePosition();}
      _updatePosition(){
        const p=map.latLngToLayerPoint(this._latlng).add(this.options.offset || [0,0]);
        position(this._container,p);
        this._container.style.left=(-this._containerWidth/2)+'px';
        this._container.style.bottom='12px';
      }
      _adjustPan(){
        if(!this.options.autoPan)return;
        const b=this._container.getBoundingClientRect(),size=map.getSize();
        const dx=Math.min(0,b.left-12)+Math.max(0,b.right+12-size.x);
        const dy=Math.min(0,b.top-12)+Math.max(0,b.bottom+12-size.y);
        if(dx||dy) map.panBy([dx,dy]);
      }
      close(){
        map._popup=null;this._map=null;
        const el=this._container;
        if(!reduceMotion && el.classList.contains('vp-below')){
          el.classList.add('vp-into');setTimeout(()=>el.remove(),SHRINK_MS);
        } else el.remove();
        this.owner.fire('popupclose',{popup:this});map.fire('popupclose',{popup:this});
      }
    }
    Popup.prototype.options={autoPan:true,autoPanPadding:[12,12]};
    class Marker extends Overlay {
      bindPopup(fn,o){this.popup=new Popup(this,fn,o);return this;}
      getPopup(){return this.popup;}
      openPopup(){if(this.popup&&!this.isPopupOpen())this.popup.open();return this;}
      closePopup(){if(this.isPopupOpen())this.popup.close();return this;}
      isPopupOpen(){return !!this.popup?.isOpen();}
      bindTooltip(html,o){this.tip=new Tooltip(this._latlng,o).setContent(html);return this;}
      getTooltip(){return this.tip;}
      setIcon(icon){this.options.icon=icon;if(this.el)this.el.innerHTML=icon.options.html;else if(this.vehicle && this._map)flatFleet.changed();return this;}
      mount(){
        if(this.vehicle && this.vehicle!==selected && !routeVeh[this.vehicle.d.key]) {
          flatFleet.add(this);return;
        }
        const {icon,title,draggable,interactive}=this.options;
        const el=this.el=create('div','leaflet-marker-icon '+icon.options.className,this.getPane());
        this.setIcon(icon);this.setZIndexOffset(this.options.zIndexOffset||0);
        if(icon.options.iconSize){
          const [w,h]=icon.options.iconSize;
          Object.assign(el.style,{width:w+'px',height:h+'px',marginLeft:-w/2+'px',marginTop:-h/2+'px'});
        }
        if(title)el.title=title;
        if(this.tip)this.tip.addTo(map);
        if(interactive===false){el.style.pointerEvents='none';return;}
        let moved=false;
        el.onclick=e=>{
          if(moved){moved=false;return;}
          if(this.events?.get('click')?.size)this.fire('click',{originalEvent:e,latlng:this._latlng});
          else if(this.isPopupOpen())this.closePopup();else this.openPopup();
        };
        el.onmouseenter=()=>this.fire('mouseover');el.onmouseleave=()=>this.fire('mouseout');
        if(draggable)el.onpointerdown=e=>{
          el.setPointerCapture(e.pointerId);moved=false;
          el.onpointermove=ev=>{
            if(!moved && Math.hypot(ev.clientX-e.clientX,ev.clientY-e.clientY)<4)return;
            if(!moved)this.fire('dragstart');
            moved=true;this.setLatLng(map.fromScreen([ev.clientX,ev.clientY]));
          };
          el.onpointerup=el.onpointercancel=()=>{el.onpointermove=null;if(moved)this.fire('dragend');};
        };
      }
      update(){
        if(!this._map)return this;
        if(this.vehicle && !this.el)flatFleet.changed();
        else super.update();
        if(this.isPopupOpen())this.popup.move();
        return this;
      }
      unmount(){
        if(this.vehicle)flatFleet.remove(this);
        this.closePopup();this.tip?.remove();super.unmount();
      }
    }
    class Dot extends Marker {
      setStyle(o){Object.assign(this.options,o);return this.update();}
    }
    class Shape extends Overlay {
      mount(){
        const ns='http://www.w3.org/2000/svg';
        this.el=document.createElementNS(ns,'svg');
        this.node=document.createElementNS(ns,this.points?'polyline':'circle');
        this.el.append(this.node);this.getPane().append(this.el);
      }
      setRadius(radius){return this.setStyle({radius});}
      setStyle(o){Object.assign(this.options,o);return this.update();}
      update(){
        if(!this.el)return this;
        const o=this.options,n=this.node;
        if(this.points) n.setAttribute('points',this.points.map(ll=>{
          const p=map.latLngToLayerPoint(ll);return p.x+','+p.y;
        }).join(' '));
        else {
          position(this.el,map.latLngToLayerPoint(this._latlng));
          n.setAttribute('r',this.metres?o.radius/metersPerPixel(this._latlng.lat):o.radius);
        }
        n.setAttribute('stroke',o.color);n.setAttribute('stroke-width',o.weight);
        n.setAttribute('stroke-opacity',o.opacity??1);
        n.setAttribute('fill',o.fillColor||'none');n.setAttribute('fill-opacity',o.fillOpacity??1);
        if(o.dashArray)n.setAttribute('stroke-dasharray',o.dashArray);
        return this;
      }
    }
    class Polyline extends Shape {
      constructor(points,o){super([0,0],{...o});this.setLatLngs(points);}
      setLatLngs(points){this.points=points.map(p=>L.latLng(p));return this.update();}
      getLatLngs(){return this.points;}
    }
    Object.assign(L,{Popup,Polyline,layerGroup:()=>new Group(),marker:(ll,o)=>new Marker(ll,o),
      tooltip:o=>new Tooltip([0,0],o),polyline:(pts,o)=>new Polyline(pts,o),
      circleMarker:(ll,o)=>o.renderer?.pane ? new Shape(ll,o) : new Dot(ll,o),
      circle:(ll,o)=>Object.assign(new Shape(ll,o),{metres:true}),
      rectangle:(b,o)=>new Polyline([[b.getNorth(),b.getWest()],[b.getNorth(),b.getEast()],[b.getSouth(),b.getEast()],
        [b.getSouth(),b.getWest()],[b.getNorth(),b.getWest()]],{...o,fillColor:o.color,pane:'overlayPane'})});
  })();
