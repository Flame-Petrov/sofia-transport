  // ---------- Map ----------
  var sofiaCenter = [42.6977, 23.3219], overviewZoom = 13;
  var map = createViewport(document.getElementById('map'),sofiaCenter,overviewZoom);
  var vectorMap = null;
  var zoomBox = map.addControl(L.DomUtil.create('div','leaflet-control leaflet-bar leaflet-control-zoom'));
  ['in','out'].forEach(function (key,i) {
    var a=L.DomUtil.create('a','leaflet-control-zoom-'+key,zoomBox);
    a.href='#';a.setAttribute('role','button');a.textContent=i?'\u2212':'+';
    a.title=t(i?'Zoom out':'Zoom in');a.setAttribute('aria-label',a.title);
    a.onclick=function(e){e.preventDefault();if(i)map.zoomOut();else map.zoomIn();};
  });
  var locBox = (function () {
    var box = L.DomUtil.create('div', 'leaflet-bar leaflet-control leaflet-control-locate');
    var a = L.DomUtil.create('a', '', box);
    a.href = '#'; a.setAttribute('role', 'button');
    a.title = t('Show my location'); a.setAttribute('aria-label', t('Show my location'));
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/>' +
      '<path d="M12 1.5V5M12 19v3.5M1.5 12H5M19 12h3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
      '<circle class="lc-in" cx="12" cy="12" r="3.2" fill="currentColor"/></svg>';
    a.addEventListener('click', function (e) { e.preventDefault(); locButton(); });
    return map.addControl(box);
  })();
  // v100: above it, the compass needle (only while 3D is open: tap = north up) and the 3D / 2D button (only on
  // the vector map). New controls stack above the previous ones.
  function roundButton(cls, title, html, onTap) {
    var box = L.DomUtil.create('div', 'leaflet-control ' + cls);
    var bar = box;
    if (cls === 'leaflet-control-north') {
      box.inert = true;
      bar = L.DomUtil.create('div', 'leaflet-bar', box);
    } else {
      box.classList.add('leaflet-bar');
      box.hidden = cls === 'leaflet-control-3d';
    }
    var a = L.DomUtil.create('a', '', bar);
    a.href = '#'; a.setAttribute('role', 'button'); a.title = t(title); a.setAttribute('aria-label', t(title));
    a.innerHTML = html;
    a.addEventListener('click', function (e) { e.preventDefault(); onTap(); });
    return map.addControl(box);
  }
  var recenterBox = roundButton('leaflet-control-recenter', 'Recenter map on Sofia',
    '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/><circle cx="12" cy="12" r="2"/></svg>',
    function () {
      if (following) setFollow(false);
      setLocFollow(false);
      map.stop();
      map.setView(sofiaCenter, overviewZoom, { animate: false });
    });
  var northBox = roundButton('leaflet-control-north', 'North up',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><g class="nd"><path d="M12 3l3.6 9h-7.2z" fill="#E5221B"/><path d="M12 21l-3.6-9h7.2z" fill="#8e8e93"/></g></svg>',
    function () { if (view3d.north) view3d.north(); });
  var box3d = roundButton('leaflet-control-3d', 'Show the city in 3D', '3D', function () { if (view3d.toggle) view3d.toggle(); });
  // release 109: on phones the map credits fold behind an (i) button next to them, so their small links need no precise
  // tapping and they don't cover the map; a tap shows them, another tap (or a tap on the map) hides them again.
  (function () {
        var box = L.DomUtil.create('div', 'leaflet-control leaflet-control-credits');
        var b = L.DomUtil.create('button', '', box);
        b.type = 'button'; b.textContent = 'i';
        b.title = t('Map credits'); b.setAttribute('aria-label', t('Map credits')); b.setAttribute('aria-expanded', 'false');
        b.addEventListener('click', function () {
          var on = !map.getContainer().classList.contains('credits-open');
          map.getContainer().classList.toggle('credits-open', on);
          b.setAttribute('aria-expanded', on ? 'true' : 'false');
          layoutRightEdge();
        });
        map.on('click', function () {
          if (!map.getContainer().classList.contains('credits-open')) return;
          map.getContainer().classList.remove('credits-open'); b.setAttribute('aria-expanded', 'false'); layoutRightEdge();
        });
        map.addControl(box);
    // the credits control sits first in the bottom-right corner, under the buttons: keep it the last child (lowest)
    var corner = map.getContainer().querySelector('.leaflet-bottom.leaflet-right'), cr = corner && corner.querySelector('.leaflet-control-credits');
    if (cr) corner.appendChild(cr);
  })();
  var zooming = false;
  map.on('zoomstart', function () { zooming = true; });
  map.on('zoomend', function () { zooming = false; });
  // A popup pans the map once when it opens (so it isn't cut off), but not afterwards:
  // otherwise a tracked vehicle's popup, which moves with the bus, keeps pulling the map back
  // and you can't drag away from it.
  map.on('popupopen', function (e) { e.popup.options.autoPan = false; });
  // Selected things live on their own top layer: open stop > tracked vehicle > "your stop" > the rest
  map.createPane('selPane').style.zIndex = 645;
  function raise(mk, on) {
    var el = mk && mk.getElement && mk.getElement();
    if (!el) return;
    var target = on ? map.getPane('selPane') : mk.getPane();
    if (el.parentNode !== target) target.appendChild(el);
  }
  map.on('popupclose', function (e) { e.popup.options.autoPan = true; });
  var vectorCredits = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; OpenStreetMap contributors &middot; Data: Sofia Traffic GTFS';
  var ESRI = { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
               attribution: 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors' };
  // OpenStreetMap's own tile servers block pages opened from a local file (the "Access blocked"
  // tiles), and their volunteer-run servers aren't meant for this kind of use, so the image map is Esri's.
  function tileImage(url) {
      var img = document.createElement('img');
      img.alt='';
      img.onload=function(){setProgress('map',1,'Map');};
      img.onerror=function(){img.style.visibility='hidden';setProgress('map',1,'Map unavailable');};
      // Whatever happens first wins: the saved/downloaded copy, or (on any failure or after 8 s)
      // the plain image address, so a tile can never stay blank waiting on storage or a download.
      var set = false;
      function direct() { if (!set) { set = true; img.src = url; } }
      var slow = setTimeout(direct, 8000);
      function show(buf) {
        clearTimeout(slow);
        if (set) return;
        set = true;
        var u = URL.createObjectURL(new Blob([buf]));
        function release(){ URL.revokeObjectURL(u); }
        img.addEventListener('load',release,{once:true});
        img.addEventListener('error',release,{once:true});
        img.src = u;
      }
      idb.get('tiles', url).then(function (hit) {
        if (hit && hit.d) { tileHits++; show(hit.d); return; }
        return fetchWithin(url, TILE_TIMEOUT_MS, 'arrayBuffer').then(function (buf) {   // a hung tile falls back to the plain image
          idb.put('tiles', null, { url: url, d: buf, t: Date.now() });
          show(buf);
        });
      }).catch(direct);
      return img;
  }
  // With WebGL unavailable the same viewport projects image tiles, paths and
  // markers. No second mapping library, WebGL context or background vector map.
  function useTiles() {
    var surface=map.surface, tiles=new Map(), pointers=new Map(), start, gap, moved;
    renderBudget.attach(null);
    setTimeout(function(){flatFleet.attach(null);},0);
    surface.replaceChildren();
    surface.className='map-surface images';
    map.attributionControl.removeAttribution(vectorCredits);
    map.attributionControl.addAttribution(ESRI.attribution+' &middot; Data: Sofia Traffic GTFS');
    var grid=L.DomUtil.create('div','leaflet-tile-pane',surface), anchor, lastZ, lastSize;
    map.useImages(function(){
      var z=Math.min(18,Math.floor(map.getZoom())), span=256*2**(map.getZoom()-z);
      var origin=map.project(map.getCenter()).subtract(map.getSize().divideBy(2));
      if(anchor && lastZ===map.getZoom() && lastSize===map.getSize() && origin.distanceTo(anchor)<128){
        L.DomUtil.setPosition(grid,anchor.subtract(origin));
        return;
      }
      var keep=new Set();
      anchor=origin;lastZ=map.getZoom();lastSize=map.getSize();
      L.DomUtil.setPosition(grid,L.point(0,0));
      for(var y=Math.floor(origin.y/span)-1;y<=(origin.y+map.getSize().y)/span+1;y++){
        for(var x=Math.floor(origin.x/span)-1;x<=(origin.x+map.getSize().x)/span+1;x++){
          var key=z+'/'+y+'/'+x,img=tiles.get(key);
          if(!img) {
            img=tileImage(ESRI.url.replace('{z}',z).replace('{x}',x).replace('{y}',y));
            tiles.set(key,img);grid.appendChild(img);
          }
          keep.add(key);
          img.width=img.height=Math.ceil(span);
          L.DomUtil.setPosition(img,L.point(span*x-origin.x,span*y-origin.y));
        }
      }
      tiles.forEach(function(img,key){if(!keep.has(key)){img.remove();tiles.delete(key);}});
    });
    function point(e){return L.point(e.clientX,e.clientY);}
    function pinch(){var p=Array.from(pointers.values());return p[0].distanceTo(p[1]);}
    surface.tabIndex=0;
    surface.onkeydown=function(e){
      if(e.altKey || e.ctrlKey || e.metaKey)return;
      const delta={ArrowLeft:[-80,0],ArrowRight:[80,0],ArrowUp:[0,-80],ArrowDown:[0,80]}[e.key];
      if(delta)map.panBy(delta);
      else if(e.key==='+' || e.key==='=')map.zoomIn();
      else if(e.key==='-')map.zoomOut();
      else return;
      e.preventDefault();
    };
    surface.onpointerdown=function(e){
      if(e.button!==0)return;
      surface.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId,point(e));
      if(pointers.size===1){start=point(e);moved=false;}
      if(pointers.size===2)gap=pinch();
    };
    surface.onpointermove=function(e){
      var last=pointers.get(e.pointerId), p=point(e);
      if(!last){map.input('mousemove',p,e);return;}
      if(!moved && p.distanceTo(start)<3)return;
      if(!moved)map.fire('movestart').fire('dragstart');
      moved=true;pointers.set(e.pointerId,p);
      if(pointers.size===2){
        var next=pinch();
        if(gap && next)map.setZoomAround(map.getSize().divideBy(2),map.getZoom()+Math.log2(next/gap));
        gap=next;
      } else {
        map._rawPanBy(last.subtract(p));map.fire('move').fire('drag');
      }
    };
    surface.onpointerup=surface.onpointercancel=function(e){
      if(!pointers.delete(e.pointerId) || pointers.size)return;
      if(moved)map.fire('dragend').fire('moveend');
      else if(e.type==='pointerup')map.input('click',point(e),e);
    };
    surface.oncontextmenu=function(e){e.preventDefault();map.input('contextmenu',point(e),e);};
    surface.onwheel=function(e){e.preventDefault();map.setZoomAround(point(e),map.getZoom()-Math.sign(e.deltaY));};
    surface.ondblclick=function(e){map.setZoomAround(point(e),map.getZoom()+1);};
  }
  function mapPixelRatio() {
    return Math.min(window.devicePixelRatio || 1, isPhone() ? 1.5 : MAP_DPR_MAX);
  }
  // Multisample anti-aliasing smooths the edges of buildings, roads and vehicles. It is chosen when the WebGL
  // context is made, so a throwaway context asks for the renderer first. Off for software WebGL and for devices
  // that report little memory or few cores, where it costs most, and when the map draws at pixel ratio 2: those
  // pixels are already small, and 4x MSAA on four times the pixels costs most (2.3 ms a frame at ratio 1 on an Intel
  // UHD laptop GPU, docs/rendering-performance.md). ?msaa=1 or ?msaa=0 forces it (measurements).
  function mapAntialias() {
    var forced = /[?&]msaa=([01])/.exec(location.search || '');
    if (forced) return forced[1] === '1';
    if (navigator.deviceMemory && navigator.deviceMemory < 4) return false;
    if (navigator.hardwareConcurrency && navigator.hardwareConcurrency < 4) return false;
    if (mapPixelRatio() >= 2) return false;
    try {
      var probe = document.createElement('canvas'), gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (!gl) return false;
      var soft = renderBudget.softwareRenderer(gl), lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return !soft;
    } catch (e) { return false; }
  }
  var OFM_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
  var OFM_TILEJSON = 'https://tiles.openfreemap.org/planet';   // the style's vector source
  var tileReq = 0, tileDone = 0, tileHits = 0, tileOk = 0, mapIdle = false, mapMode = '', builtStyle = null;
  function ofm(u) { return u.replace(/^https:\/\//, 'ofm://'); }

  // Map tiles and fonts go through "ofm://": served from the phone's storage when saved,
  // otherwise downloaded and saved. Tile addresses carry a version, so saved tiles never go stale.
  // The map, the preload (below), the offline areas and the walking paths share one download per tile. It stops when
  // everyone who asked for it has given up: the map drops a tile that leaves the view while an offline area still
  // needs it, and that used to fail the area's tile too.
  var tileInflight = {};   // url -> { done, waiting, ac }
  // v85: one map version for a month. The tile list (TileJSON) names OpenFreeMap's current build
  // (".../planet/20261101_080013_pt/{z}/{x}/{y}.pbf") and a new build changes every tile address, so
  // re-reading it every 2 days (v84) threw the saved map away each time OpenFreeMap published. It is now
  // kept 30 days: the saved map is used for a month, then the next build is downloaded once.
  var MAP_VERSION_DAYS = 30;
  var mapVer = '', mapVerAt = 0, tjFetch = null, verSwap = null;   // verSwap: { from, to } once a build is gone
  function tileVer(url) { var m = /\/planet\/([^/]+)\//.exec(url); return m ? m[1] : ''; }
  // tiles of an offline area (and the map fonts, which never change) are saved as kept
  var keepUrls = {};
  function keepTileT(url) { return keepUrls[url] || /\/fonts\//.test(url) ? KEEP_T + Date.now() : Date.now(); }
  function fetchTile(url, signal, requireSaved) {
    var job = tileInflight[url];
    function finished() { if (tileInflight[url] === job) delete tileInflight[url]; }
    if (!job) {
      job = tileInflight[url] = { waiting: 0, ac: new AbortController() };
      job.done = fetchWithin(url, TILE_TIMEOUT_MS, 'arrayBuffer', job.ac.signal)
        .then(function (buf) {
          finished();
          return { buf: buf, saved: idb.put('tiles', null, { url: url, d: buf, t: keepTileT(url) }) };
        }, function (e) { finished(); throw e; });
    }
    job.waiting++;
    return new Promise(function (resolve, reject) {
      function giveUp() {
        reject(new DOMException('The tile is no longer needed', 'AbortError'));
        if (--job.waiting === 0) { finished(); job.ac.abort(); }   // (a later request starts a fresh download)
      }
      job.done.then(resolve, reject).then(function () { if (signal) signal.removeEventListener('abort', giveUp); });
      if (signal && signal.aborted) giveUp();
      else if (signal) signal.addEventListener('abort', giveUp, { once: true });
    }).then(function (tile) {
      if (!requireSaved) return tile.buf;
      return tile.saved.then(function (key) {
        if (key !== url) throw new Error('Offline tile was not saved');
        return tile.buf;
      });
    });
  }
  // A month-old build can be taken off OpenFreeMap's servers. A tile that is missing there (404) asks
  // for the current tile list once; if the build changed, every address of the old one is read from
  // the new build from then on (saved tiles of the old build still show until the monthly refresh).
  function newerBuild() {
    if (!tjFetch) {
      tjFetch = fetchWithin(OFM_TILEJSON, JSON_TIMEOUT_MS, 'json')
        .then(function (tj) {
          var v = tileVer((tj.tiles || [])[0] || '');
          if (!v || v === mapVer) return null;
          idb.put('files', 'tilejson:' + OFM_TILEJSON, { d: tj, t: Date.now() });   // the next opening starts on it
          verSwap = { from: mapVer, to: v };
          mapVer = v; mapVerAt = Date.now();
          return verSwap;
        }).catch(function () { return null; });
    }
    return tjFetch;
  }
  function swapVer(url) { return verSwap && url.indexOf('/planet/' + verSwap.from + '/') >= 0 ? url.replace('/planet/' + verSwap.from + '/', '/planet/' + verSwap.to + '/') : url; }
  function getTile(url, signal) {
    return idb.get('tiles', url).then(function (hit) {
      if (hit && hit.d) return { d: hit.d, saved: true };
      var live = swapVer(url);
      if (live !== url) return getTile(live, signal);
      return fetchTile(url, signal).then(function (buf) { return { d: buf, saved: false }; }, function (e) {
        if (e.status !== 404 || !tileVer(url)) throw e;
        return newerBuild().then(function (sw) {
          if (!sw || swapVer(url) === url) throw e;
          return getTile(swapVer(url), signal);
        });
      });
    });
  }
  function registerCacheProtocol() {
    maplibregl.addProtocol('ofm', function (params, abortController) {
      var url = 'https://' + params.url.slice(6);
      tileReq++;
      return getTile(url, abortController.signal).then(function (r) {
        if (r.saved) tileHits++;
        return r.d;
      }).then(function (buf) {
        tileDone++;
        if (!/\/fonts\//.test(url)) tileOk++;   // a real map tile arrived
        mapProgress();
        // v100: a copy. MapLibre hands the buffer to its worker, which detaches it; one download shared by two
        // requests (two maps, or a map asking twice for a tile it shows at two zoom levels) failed the second
        // one with "ArrayBuffer at index 0 is already detached" (seen with the 3D map open).
        return { data: buf.slice(0) };
      }, function (e) {
        tileDone++; mapProgress();
        throw e;
      });
    });
  }
  function mapProgress() {
    if (!mapIdle) setProgress('map', Math.min(0.95, 0.15 + 0.8 * tileDone / Math.max(tileReq, 8)), 'Map');
  }

  // The style with every tile source and font rewritten to "ofm://"
  // v76: a light, muted palette for OpenFreeMap's "liberty" style, so the map stays readable without
  // competing with the glass controls and the vehicle dots: warm off-white land and streets, soft green
  // parks, pale blue water, subtle road outlines, quieter buildings and points of interest. Layers are
  // matched by id (a layer that isn't there is simply skipped).
  var MAP_TONE = {
    'background': { 'background-color': '#F6F3EE' },
    'park': { 'fill-color': '#DDEBCF', 'fill-opacity': 0.9 },
    'park_outline': { 'line-color': 'rgba(205,224,188,.6)' },
    'landuse_residential': { 'fill-color': 'rgba(239,233,224,.45)' },
    'landcover_wood': { 'fill-color': 'rgba(196,222,176,.55)' },
    'landcover_grass': { 'fill-color': 'rgba(214,232,196,.85)' },
    'landuse_pitch': { 'fill-color': '#E3EBD6' }, 'landuse_track': { 'fill-color': '#E3EBD6' },
    'landuse_cemetery': { 'fill-color': '#DCE6CF' }, 'landuse_hospital': { 'fill-color': '#F7E6E6' },
    'landuse_school': { 'fill-color': '#F1EDDB' }, 'landcover_sand': { 'fill-color': '#F3ECD6' },
    'water': { 'fill-color': '#C3DDF1' },
    'waterway_river': { 'line-color': '#B2D3EE' }, 'waterway_other': { 'line-color': '#B2D3EE' }, 'waterway_tunnel': { 'line-color': '#B2D3EE' },
    'aeroway_fill': { 'fill-color': '#ECE9E3' },
    'building': { 'fill-color': '#ECE7E0', 'fill-outline-color': '#E2DCD3' },
    'building-3d': { 'fill-extrusion-color': '#ECE7E0', 'fill-extrusion-opacity': 0.55 },
    'boundary_3': { 'line-color': 'rgba(150,140,130,.35)' }
  };
  // v82: OpenFreeMap's style compares feature properties as numbers (POI "rank", road-shield
  // "ref_length", 3D-building heights). Where a feature lacks one, MapLibre's map worker logged
  // "Expected value to be of type number, but found null instead." (seen since the 3D buildings; same
  // in v75, so not from the v76 colours). A missing number is now handled explicitly, with the result
  // MapLibre already used: a comparison is false (the feature isn't drawn by that layer), a height is 0.
  var CMP_OPS = { '<': 1, '<=': 1, '>': 1, '>=': 1 };
  function isGet(e) { return Array.isArray(e) && e[0] === 'get' && e.length === 2 && typeof e[1] === 'string'; }
  function guardNumbers(e) {
    if (!Array.isArray(e)) return e;
    var out = e.map(guardNumbers);
    if (CMP_OPS[out[0]] && out.length === 3) {
      var gets = out.slice(1).filter(isGet);
      if (gets.length) {
        var ok = gets.map(function (g) { return ['==', ['typeof', g], 'number']; });
        return ['case', ok.length === 1 ? ok[0] : ['all'].concat(ok), out, false];
      }
    }
    return out;
  }
  function guardStyleNumbers(l) {
    // only comparisons on ["get", …] change: old-style filters (["<", "rank", 20]) never contain it and stay as they are
    if (Array.isArray(l.filter)) l.filter = guardNumbers(l.filter);
    ['fill-extrusion-height', 'fill-extrusion-base'].forEach(function (k) {
      if (l.paint && isGet(l.paint[k])) l.paint[k] = ['coalesce', l.paint[k], 0];
    });
  }
  function restyleMap(style) {
    (style.layers || []).forEach(function (l) {
      guardStyleNumbers(l);
      var id = l.id, p = MAP_TONE[id], set = function (k, v) { l.paint = l.paint || {}; l.paint[k] = v; };
      if (p) Object.keys(p).forEach(function (k) { set(k, p[k]); });
      if (l.type === 'line' && /^(road|bridge|tunnel)_/.test(id)) {
        var casing = /_casing$/.test(id), major = /motorway|trunk|primary|secondary|tertiary|link/.test(id);
        if (/rail/.test(id)) set('line-color', '#D3CEC6');
        else if (/path_pedestrian/.test(id)) set('line-color', casing ? 'rgba(200,192,180,.5)' : '#FBF9F6');
        else if (casing) set('line-color', major ? '#E9DDBF' : '#E4DED4');   // subtle outlines
        else if (/motorway/.test(id)) set('line-color', '#F6D99E');
        else if (major) set('line-color', '#FAEDC2');                        // warm pale yellow main roads
        else set('line-color', '#FFFFFF');                                   // warm off-white side streets
      }
      if (l.type === 'symbol' && /^poi_/.test(id) && id !== 'poi_transit') {   // shops, cafés…: quieter
        set('icon-opacity', 0.5); set('text-opacity', 0.65);
      }
      if (l.type === 'symbol' && /^highway-name/.test(id)) set('text-color', '#7A746B');
      // release 109: place and street names in the app's language only (the style shows Latin and Cyrillic together)
      if (l.type === 'symbol' && l.layout && JSON.stringify(l.layout['text-field'] || '').indexOf('name:nonlatin') >= 0) {
        l.layout['text-field'] = LANG === 'bg'
          ? ['coalesce', ['get', 'name:bg'], ['get', 'name:nonlatin'], ['get', 'name']]
          : ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];   // (name_en falls back to the Cyrillic name)
      }
    });
  }
  function buildStyle() {
    return cachedJSON('ofm-style', OFM_STYLE, 7 * 864e5).then(function (style) {
      style = JSON.parse(JSON.stringify(style));
      // 3D buildings only from BUILDING_3D_ZOOM; below it the flat building layer carries on, so there is
      // no zoom without buildings. The vector map runs one zoom level below the UI (512 px tiles).
      var z3d = BUILDING_3D_ZOOM - 1;
      (style.layers || []).forEach(function (l) {
        if (l.type === 'fill-extrusion') l.minzoom = Math.max(l.minzoom || 0, z3d);
        else if (l.type === 'fill' && l['source-layer'] === 'building' && typeof l.maxzoom === 'number' && l.maxzoom < z3d) l.maxzoom = z3d;
      });
      restyleMap(style);
      // for the performance overlay: where the style's 3D buildings start (style zoom units)
      (style.layers || []).forEach(function (l) {
        if (l.type === 'fill-extrusion' && (buildingMinZoom === null || (l.minzoom || 0) < buildingMinZoom)) buildingMinZoom = l.minzoom || 0;
      });
      var jobs = Object.keys(style.sources || {}).map(function (name) {
        var srcDef = style.sources[name];
        if (srcDef.type !== 'vector' || !srcDef.url || !/^https:\/\/tiles\.openfreemap\.org/.test(srcDef.url)) return null;
        return cachedJSON('tilejson:' + srcDef.url, srcDef.url, MAP_VERSION_DAYS * 864e5).then(function (tj) {
          if (srcDef.url === OFM_TILEJSON) {
            mapVer = tileVer((tj.tiles || [])[0] || '');
            idb.get('files', 'tilejson:' + srcDef.url).then(function (c) { if (c && c.t) mapVerAt = c.t; });
          }
          style.sources[name] = {
            type: 'vector', tiles: (tj.tiles || []).map(ofm),
            minzoom: tj.minzoom || 0, maxzoom: tj.maxzoom || 14, attribution: tj.attribution || ''
          };
        });
      });
      if (style.glyphs) style.glyphs = ofm(style.glyphs);
      return Promise.all(jobs).then(function () { return style; });
    });
  }

  // Preferred base map: OpenFreeMap — OpenStreetMap roads (the same map Sofia's route shapes are traced on),
  // drawn as vector graphics so it's sharp at every zoom, free, no key, and allowed from a file opened from disk.
  // Falls back to the image tiles above if WebGL or OpenFreeMap isn't available.
  function flatInteractions(g) {
    g.dragRotate.disable();g.touchPitch.disable();g.touchZoomRotate.disableRotation();
    g.keyboard.disableRotation();g.setMaxZoom(18);
  }
  function useVectorMap() {
    var ok = false;
    try { ok = !!(window.maplibregl && window.WebGLRenderingContext); } catch (e) {}
    // this device couldn't show the vector map recently: go straight to the image map (faster),
    // and try the vector map again after a day
    var memo = null;
    try { memo = JSON.parse(store('sofia_map_mode') || 'null'); } catch (e) {}
    if (memo && memo.mode === 'image' && Date.now() - memo.t < 864e5) { ok = false; mapMode = 'image map (vector failed: ' + (memo.why || '?') + ')'; }
    if (!ok) { mapMode = mapMode || 'image map'; useTiles(); return; }
    var settled = false;
    function fallback(why, lostMap) {
      if (settled && (!lostMap || vectorMap!==lostMap)) return;
      settled = true;
      console.warn('Vector map unavailable, using image tiles:', why);
      store('sofia_map_mode', JSON.stringify({ mode: 'image', t: Date.now(), why: String(why) }));
      mapMode = 'image map (vector failed: ' + why + ')';
      if (view3d.on) { view3d.close('image map', true); toast('3D view closed: the map switched to the image map.', 5000); }   // v100
      if (view3d.refresh) view3d.refresh();
      setTimeout(function () { offline.render(); }, 0);
      if (vectorMap) { vectorMap.remove(); vectorMap=null; }
      useTiles();
    }
    function works() {
      if (settled) return;
      settled = true;
      mapMode = 'vector map';
      store('sofia_map_mode', JSON.stringify({ mode: 'vector', t: Date.now() }));
      if (view3d.refresh) view3d.refresh();   // v100: the 3D button appears
      // the view first (what you're looking at), then the offline areas (v85)
      afterLoad(function () { if (/^vector/.test(mapMode)) preloadMap(builtStyle).then(function () { offline.sync(); }); });
    }
    setProgress('map', 0.05, 'Map');
    registerCacheProtocol();
    buildStyle().then(function (style) {
      if (settled) return;
      builtStyle = style;
      setProgress('map', 0.15, 'Map');
      var c=map.getCenter();
      var glMap=vectorMap=new maplibregl.Map({
        container:map.surface,style:style,center:[c.lng,c.lat],zoom:map.getZoom()-1,
        minZoom:8,maxZoom:18,maxPitch:VIEW3D_MAX_PITCH,renderWorldCopies:false,
        pixelRatio:mapPixelRatio(),antialias:mapAntialias(),fadeDuration:0,maxTileCacheZoomLevels:4,attributionControl:false
      });
      // Give a suspended tab time to restore its context before dropping to tiles.
      var lostTimer;
      function giveUpLater() {
        clearTimeout(lostTimer);
        function check() {
          if (glMap!==vectorMap) return;
          if (document.hidden) { lostTimer=setTimeout(check,5000); return; }
          fallback('graphics context lost',glMap);
        }
        lostTimer=setTimeout(check,10000);
      }
      glMap.on('webglcontextlost', giveUpLater);
      // MapLibre 4.7 draws again after the context is restored, but with the tiles, icons and glyphs that died with the
      // old one: the map stayed blank until a reload. Loading the style again makes them anew. Until it has loaded the
      // image map stays the way out.
      glMap.on('webglcontextrestored', function () {
        if (glMap!==vectorMap) return;
        giveUpLater();
        glMap.once('style.load', function () { clearTimeout(lostTimer); });
        // A resize while the context was gone (3D closing, the phone turned) measured a canvas of 1 x 0 pixels, and
        // MapLibre keeps that as its limit. Back to its default: resize() measures again.
        glMap._maxCanvasSize=[4096,4096];
        glMap.resize();
        if (view3d.on) view3d.restart(); else glMap.setStyle(builtStyle,{diff:false});
      });
      map.attach(glMap);
      renderBudget.attach(glMap);
      flatInteractions(glMap);
      map.attributionControl.addAttribution(vectorCredits);
      flatFleet.attach(renderBudget.software ? null : glMap);
      // the style alone loading isn't enough: wait for real tiles, or switch to the image map
      var watch = setInterval(function () {
        if (settled) { clearInterval(watch); return; }
        if (tileOk > 0) { clearInterval(watch); works(); }
      }, 200);
      setTimeout(function () { if (!settled && tileOk === 0) fallback('no tiles arrived'); }, 9000);
      function mapReady() {
        if (mapIdle || tileOk === 0) return;
        mapIdle = true;
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { setTimeout(function () { setProgress('map', 1, 'Map'); }, 250); });
        });
      }
      glMap.on('idle', mapReady);
      var poll = setInterval(function () {
        try {
          if (mapIdle || glMap!==vectorMap) { clearInterval(poll); return; }
          if (glMap.isStyleLoaded() && glMap.areTilesLoaded()) { clearInterval(poll); mapReady(); }
        } catch (e) {}
      }, 300);
      glMap.on('error', function (e) { if (!settled) fallback(e && e.error ? e.error.message : 'error'); });
    }).catch(function (e) { fallback(e.message); });
    setTimeout(function () { fallback('timeout'); }, 15000);
  }

