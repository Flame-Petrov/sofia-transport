"""Check the 3D vehicle frame loop: trams on the drawn rails, labels, selection, hover, the label canvas skipping
unchanged frames, and (with --profile) how much the page allocates while vehicles move.

Usage: python tests/vehicle-frame-browser.py OUTPUT_DIR [--page FILE] [--webgl1] [--profile] [--old]
  --page FILE  the built page to load (default: index.html of this repository)
  --webgl1     hide WebGL 2, so MapLibre and the 3D layers take their WebGL 1 paths
  --profile    sample allocations for 6 s with the vehicles moving and print the largest allocators (no HUD, stops there)
  --old        only the steps an older build supports (the HUD-free release 114 page): rails and profile
Needs the Python 3.12 venv in old/osm-work (Playwright) and Chrome. Writes screenshots to OUTPUT_DIR.
"""
import argparse
import json
from collections import Counter
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', type=Path)
parser.add_argument('--webgl1', action='store_true')
parser.add_argument('--profile', action='store_true')
parser.add_argument('--old', action='store_true')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]
server, base = serve(root)
style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14,
                           'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#eeece6'}},
        {'id': 'road_minor', 'type': 'line', 'source': 'street', 'source-layer': 'transportation'},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height'], 'fill-extrusion-base': ['get', 'render_min_height']}}]}
CAMERA = [23.3219, 42.6935, 17.4, 55, 0]   # Vitosha / Patriarch Evtimiy: tram tracks in the road tiles
HOOKS = """
showReload=()=>{};
window.qaMode=()=>mapMode; window.qaFlat=map; window.qaView=view3d; window.qaStore=roadStore;
window.qaPoses=()=>view3d.numbered ? view3d.numbered() : []; window.qaDrawn=()=>view3d.drawn(); window.qaSelected=()=>selected && selected.d.key; window.qaStill=()=>movingVehicles.clear();
window.qaFleet=(trams)=>{
  for(let i=0;i<24;i++){
    const key='bus'+i;
    upsert({key,label:key,type:3,line:String(100+i),shown:String(100+i),hasLine:true,color:'#1565c0',bearing:90,speed:30,ts:0,
      lat:42.6935+(i%6-3)*.0005,lon:23.3219+(Math.floor(i/6)-2)*.0009});
  }
  trams.forEach((t,i)=>upsert({key:'tram'+i,label:'tram'+i,type:0,line:String(10+i),shown:String(10+i),hasLine:true,color:'#f57c00',
    bearing:t.bearing,speed:20,ts:0,lat:t.a[1],lon:t.a[0]}));
  render(false);
  for(const v of Object.values(vehicles)){
    const t = v.d.key.startsWith('tram') ? trams[+v.d.key.slice(4)] : null;
    v.mo = t ? {kind:'line',a:[t.a[1],t.a[0]],b:[t.b[1],t.b[0]],dur:60000,t0:Date.now()} : {kind:'line',a:v.pos.slice(),b:[v.pos[0],v.pos[1]+.002],dur:90000,t0:Date.now()};
    movingVehicles.add(v);
  }
  lastFull=0;
};
"""

with sync_playwright() as pw:
    browser = launch(pw)
    page = browser.new_page(viewport={'width': 1280, 'height': 800})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'api/v1' not in m.text and '503' not in m.text else None)
    html = (args.page or root / 'index.html').read_text(encoding='utf-8')
    html = html.replace('m3=vectorMap;', 'm3=window.qaMap=vectorMap;')
    start = '  // ---------- Start ----------'
    html = html.replace(start, HOOKS + start)
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    if args.webgl1:
        page.add_init_script("""const real = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (kind, o) { return kind === 'webgl2' ? null : real.call(this, kind, o); };
          delete window.WebGL2RenderingContext;""")
    page.add_init_script("for (const [k,v] of Object.entries({sofia_3d_help_seen:'1',sofia_3d_building_textures:'1',sofia_3d_house_designs:'1'})) localStorage.setItem(k,v);")
    page.set_default_timeout(30000)
    page.goto(base + '/' + ('' if args.old or args.profile else '?debug3d=1'), wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"')
    page.evaluate('c => qaFlat.setView([c[1], c[0]], 18, {animate:false})', CAMERA)
    page.evaluate('() => { try { qaView.open(); } catch (e) { console.warn("open threw", e.message); } }')
    page.wait_for_function('window.qaMap && qaView.on && qaMap.getLayer("v3-models")')
    page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:c[3], bearing:c[4]})', CAMERA)
    page.wait_for_function('qaStore.centrelines().lines.some(l => l.kind === 0)', timeout=30000)
    page.wait_for_timeout(1500)
    # Six trams on the longest tram centrelines in view, driving along them.
    trams = page.evaluate('''() => {
      const c = qaMap.getCenter(), lines = qaStore.centrelines().lines.filter(l => l.kind === 0 && l.points.length > 1);
      const near = lines.map(l => ({ l, d: Math.min(...l.points.map(p => Math.hypot(p[0] - c.lng, p[1] - c.lat))) })).sort((a, b) => a.d - b.d).slice(0, 6);
      return near.map(({ l }) => { const k = Math.floor(l.points.length / 2), a = l.points[Math.max(0, k - 1)], b = l.points[k];
        return { a, b, bearing: (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360 }; });
    }''')
    assert len(trams) >= 3, trams
    page.evaluate('t => qaFleet(t)', trams)
    page.wait_for_timeout(3000)

    # ---- trams ride the drawn rails ----
    rails = page.evaluate('''() => {
      const lines = qaStore.centrelines().lines.filter(l => l.kind === 0), m = 111320;
      const off = c => { let best = Infinity; for (const l of lines) for (let i = 1; i < l.points.length; i++) {
        const a = l.points[i - 1], b = l.points[i], e = m * Math.cos(c[1] * Math.PI / 180);
        const ax = (a[0] - c[0]) * e, ay = (a[1] - c[1]) * m, dx = (b[0] - a[0]) * e, dy = (b[1] - a[1]) * m, L = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)); best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy)); } return best; };
      return qaDrawn().filter(p => p.type === 0).map(p => ({ k: p.k, model: p.model, off: off(p.c), sections: p.sections ? Array.from(p.sections) : null }));
    }''')
    print('trams', json.dumps(rails))
    modelled = [r for r in rails if r['model']]
    assert len(modelled) >= 3 and all(r['off'] < 0.05 for r in modelled), rails
    assert all(r['sections'] and all(abs(h) <= 360 for h in r['sections']) for r in modelled), rails
    page.screenshot(path=str(args.shots / '01-trams-on-rails.png'))

    if args.profile:
        cdp = page.context.new_cdp_session(page)
        cdp.send('HeapProfiler.enable')
        def sample(label, script):
            page.wait_for_timeout(1500)
            cdp.send('HeapProfiler.collectGarbage')
            cdp.send('HeapProfiler.startSampling', {'samplingInterval': 256, 'includeObjectsCollectedByMajorGC': True, 'includeObjectsCollectedByMinorGC': True})
            frames = page.evaluate(script)
            prof = cdp.send('HeapProfiler.stopSampling')['profile']
            by, total, mine = Counter(), [0], [0]
            def walk(n):
                f = n['callFrame']; size = n['selfSize']; total[0] += size
                app = f['url'].split('?')[0] == base + '/'   # the page's own script, not MapLibre or the browser
                if app: mine[0] += size
                if size and app: by[(f['functionName'] or '(anonymous)') + ':' + str(f['lineNumber'] + 1)] += size
                for c in n.get('children', []): walk(c)
            walk(prof['head'])
            print(f'{label}: {total[0] / 1048576:.1f} MB in 6 s over {frames} frames = {total[0] / max(1, frames) / 1024:.1f} KB a frame, '
                  f'the app {mine[0] / max(1, frames) / 1024:.1f} KB a frame')
            for name, size in by.most_common(8): print(f'  {size / max(1, frames) / 1024:7.2f} KB a frame  {name}')
        # still camera, vehicles moving: only the per-frame loops run (MapLibre repaints, the layers draw)
        sample('still camera', '''() => new Promise(done => { const t0 = performance.now(); let n = 0;
          (function step(t) { n++; qaMap.triggerRepaint(); if (t - t0 < 6000) requestAnimationFrame(step); else done(n); })(t0); })''')
        # the camera turns slowly as well: the building queries and MapLibre's tile work join in
        sample('turning camera', '''() => new Promise(done => { const t0 = performance.now(), b0 = qaMap.getBearing(); let n = 0;
          (function step(t) { n++; qaMap.setBearing(b0 + (t - t0) / 200); if (t - t0 < 6000) requestAnimationFrame(step); else done(n); })(t0); })''')
    if args.old or args.profile:   # the remaining steps read the debug HUD
        print('errors', errors[:5]); browser.close(); raise SystemExit(0)

    # ---- labels: the pixel-matrix projection equals map.project ----
    worst = page.evaluate('''() => { const tr = qaMap.transform, pm = tr.pixelMatrix, w = tr.worldSize; let worst = 0;
      for (const p of qaPoses()) { const c = p.c, q = qaMap.project(c);
        const mx = (180 + c[0]) / 360 * w, my = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + c[1] * Math.PI / 360))) / 360 * w;
        const W = pm[3] * mx + pm[7] * my + pm[15]; worst = Math.max(worst, Math.abs((pm[0] * mx + pm[4] * my + pm[12]) / W - q.x), Math.abs((pm[1] * mx + pm[5] * my + pm[13]) / W - q.y)); }
      return worst; }''')
    print('label projection: worst difference', worst, 'px')
    assert worst < 0.01, worst

    # ---- the label canvas redraws only when a label moves ----
    page.evaluate('''() => { const cv = document.querySelector('.v3-vehicle-numbers'), g = cv.getContext('2d'), clear = g.clearRect.bind(g);
      window.qaClears = 0; g.clearRect = (...a) => { qaClears++; return clear(...a); }; }''')
    page.evaluate('qaStill()')
    page.wait_for_timeout(800)
    still = page.evaluate('''() => new Promise(done => { qaClears = 0; let n = 0;
      (function step() { qaMap.triggerRepaint(); if (++n < 40) requestAnimationFrame(step); else setTimeout(() => done(qaClears), 100); })(); })''')
    panned = page.evaluate('''() => new Promise(done => { qaClears = 0; qaMap.panBy([1, 0], {animate:false}); setTimeout(() => done(qaClears), 300); })''')
    print('label canvas clears: 40 unchanged frames', still, '· after a 1 px pan', panned)
    assert still == 0 and panned >= 1, (still, panned)

    # ---- hover and selection on a bus label ----
    target = page.evaluate('''() => { const r = qaMap.getCanvas().getBoundingClientRect(), cx = r.width / 2, cy = r.height / 2;
      const at = p => { const q = qaMap.project(p.c); return { p, x: q.x, y: q.y - (p.model ? LABEL_LIFT : 0) }; };
      const LABEL_LIFT = 0, best = qaPoses().filter(p => p.k.startsWith('bus')).map(at).sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
      return { k: best.p.k, model: best.p.model, x: r.left + best.x, y: r.top + best.y }; }''')
    page.mouse.move(target['x'], target['y'])
    page.wait_for_timeout(400)
    cursor = page.evaluate('qaMap.getCanvas().style.cursor')
    page.mouse.click(target['x'], target['y'])
    page.wait_for_timeout(1200)
    chosen = page.evaluate('qaSelected()')
    print('hover cursor', repr(cursor), '· clicked', target['k'], '-> selected', chosen)
    assert cursor == 'pointer' and chosen == target['k'], (cursor, chosen, target)
    page.screenshot(path=str(args.shots / '02-selected.png'))
    hud = page.evaluate('document.querySelector(".d3hud pre").textContent')
    print('\n'.join(l for l in hud.split('\n') if l.startswith(('WebGL', 'facades', 'houses', 'vehicles', 'maplibre', 'advanceVehicles', 'buildVeh', 'number overlay'))))
    if args.webgl1:
        assert 'WebGL 1' in hud, hud
        assert page.evaluate("qaMap.getLayer('blocks-material-facades') ? 'yes' : 'no'") in ('yes', 'no')
    assert not errors, errors
    print('OK: vehicle frame checks passed' + (' (WebGL 1)' if args.webgl1 else ''))
    browser.close()
