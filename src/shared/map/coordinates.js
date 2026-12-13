  // Overlay coordinates use [latitude, longitude] and 256px zoom units.
  // MapLibre converts to [longitude, latitude] and 512px zoom at the camera boundary.
  var L = (function () {
    class Point {
      constructor(x,y) { this.x=x; this.y=y; }
      add(p) { p=point(p); return point(this.x+p.x,this.y+p.y); }
      subtract(p) { p=point(p); return point(this.x-p.x,this.y-p.y); }
      multiplyBy(n) { return point(this.x*n,this.y*n); }
      divideBy(n) { return this.multiplyBy(1/n); }
      distanceTo(p) { p=point(p); return Math.hypot(this.x-p.x,this.y-p.y); }
    }
    function point(x,y) { return x instanceof Point ? x : Array.isArray(x) ? new Point(...x) : new Point(x,y); }
    class Coordinate {
      constructor(lat,lng) { this.lat=lat; this.lng=lng; }
      equals(other) { other=latLng(other); return this.lat===other.lat && this.lng===other.lng; }
      distanceTo(other) { other=latLng(other); return distM([this.lat,this.lng],[other.lat,other.lng]); }
    }
    function latLng(a,b) {
      if (a instanceof Coordinate) return a;
      return Array.isArray(a) ? new Coordinate(...a) : typeof a==='object' ? new Coordinate(a.lat,a.lng) : new Coordinate(a,b);
    }
    function bounds(a,b) {
      const min=point(Infinity,Infinity), max=point(-Infinity,-Infinity);
      function extend(p) {
        min.x=Math.min(min.x,p.x); min.y=Math.min(min.y,p.y);
        max.x=Math.max(max.x,p.x); max.y=Math.max(max.y,p.y);
      }
      extend(a); extend(b);
      return {min,max,extend};
    }
    function latLngBounds(a,b) {
      if (a.getWest) return a;
      let s=Infinity,w=Infinity,n=-Infinity,e=-Infinity;
      for (let ll of (b ? [a,b] : a)) {
        ll=latLng(ll);
        s=Math.min(s,ll.lat); n=Math.max(n,ll.lat); w=Math.min(w,ll.lng); e=Math.max(e,ll.lng);
      }
      return {getWest:()=>w,getEast:()=>e,getNorth:()=>n,getSouth:()=>s,
        getNorthWest:()=>latLng(n,w),getSouthEast:()=>latLng(s,e),getCenter:()=>latLng((n+s)/2,(w+e)/2),
        isValid:()=>Number.isFinite(s+w+n+e),
        contains:q=>q.getWest ? q.getWest()>=w && q.getEast()<=e && q.getNorth()<=n && q.getSouth()>=s :
          latLng(q).lat>=s && latLng(q).lat<=n && latLng(q).lng>=w && latLng(q).lng<=e,
        pad:k=>latLngBounds([s-k*(n-s),w-k*(e-w)],[n+k*(n-s),e+k*(e-w)])};
    }
    function project(ll,z) {
      ll=latLng(ll);
      const size=256*Math.pow(2,z), lat=Math.max(-85.051129,Math.min(85.051129,ll.lat));
      return point((ll.lng/360+.5)*size,(.5-Math.asinh(Math.tan(toRad(lat)))/(2*Math.PI))*size);
    }
    function unproject(p,z) {
      p=point(p);
      const size=256*Math.pow(2,z);
      return latLng(Math.atan(Math.sinh(Math.PI*(1-2*p.y/size)))*180/Math.PI,(p.x/size-.5)*360);
    }
    class Events {
      on(names,fn) {
        if (!this.events) this.events=new Map();
        for (const name of names.split(' ')) {
          if (!this.events.has(name)) this.events.set(name,new Set());
          this.events.get(name).add(fn);
        }
        return this;
      }
      off(name,fn) { this.events?.get(name)?.delete(fn); return this; }
      once(name,fn) {
        const run=e=>{this.off(name,run);fn.call(this,e);};
        return this.on(name,run);
      }
      fire(name,data) {
        const listeners=this.events?.get(name);
        if (listeners?.size) for(const fn of [...listeners]) fn.call(this,{type:name,target:this,...data});
        return this;
      }
    }
    const DomUtil={
      create(tag,cls,parent) {
        const el=document.createElement(tag); el.className=cls;
        if(parent) parent.appendChild(el);
        return el;
      },
      setPosition(el,p) {
        if(el.screenPoint?.x===p.x && el.screenPoint.y===p.y) return;
        el.screenPoint=p;
        el.style.transform='translate3d('+p.x+'px,'+p.y+'px,0)';
      },
      getPosition:el=>el.screenPoint, getStyle:(el,k)=>getComputedStyle(el)[k]
    };
    let id=0;
    return {point,latLng,bounds,latLngBounds,project,unproject,Events,DomUtil,extend:Object.assign,
      stamp:o=>o.overlayId || (o.overlayId=++id),divIcon:options=>({options}),svg:options=>options};
  })();
