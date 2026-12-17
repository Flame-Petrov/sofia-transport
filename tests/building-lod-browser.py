"""Replay 3D city camera paths with local Sofia tiles and a fixed sun.
Use --baseline for a pre-city HTML file and --phone for a narrow viewport.
"""
import argparse
import re
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', type=Path)
parser.add_argument('--baseline', action='store_true')
parser.add_argument('--night', action='store_true')
parser.add_argument('--quick', action='store_true')
parser.add_argument('--gallery',action='store_true',help='inspect fitted building types at street scale')
parser.add_argument('--retail',action='store_true',help='inspect the mixed-use Lyulin block and central retail streets')
parser.add_argument('--markets',action='store_true',help='inspect the six dedicated supermarket designs')
parser.add_argument('--transport',action='store_true',help='inspect metro access, stations and parking models')
parser.add_argument('--view',help='run a single named camera')
parser.add_argument('--phone', action='store_true', help='use a 390 by 844 CSS pixel viewport')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]
server, base = serve(root)
style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14, 'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#eeece6'}},
        {'id': 'road_minor', 'type': 'line', 'source': 'street', 'source-layer': 'transportation'},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height'], 'fill-extrusion-base': ['get', 'render_min_height']}}]}
# name, longitude, latitude, zoom, bearing
DISTRICTS = [('center', 23.3219, 42.6960, 16.4, 20), ('lozenets', 23.3200, 42.6790, 16.4, 10),
             ('lyulin', 23.2600, 42.7150, 16.2, -30), ('mladost', 23.3765, 42.6500, 16.2, 40),
             ('iztok', 23.3530, 42.6680, 15.6, 0)]
HOOKS = "showReload=()=>{}; window.qaMode=()=>mapMode; window.qaFlat=map; window.qaView=view3d;\n"

with sync_playwright() as pw:
    browser = launch(pw)
    page = browser.new_page(viewport={'width': 390, 'height': 844} if args.phone else {'width': 1280, 'height': 800})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if re.search('City tile unavailable|GL_INVALID|INVALID_OPERATION|WebGL: INVALID|GL_OUT_OF_MEMORY',m.text) else None)
    page.on('requestfailed', lambda r: print(r.url, r.failure, flush=True) if r.resource_type == 'script' else None)
    html = (args.page or root / 'index.html').read_text(encoding='utf-8').replace('m3=vectorMap;', 'm3=window.qaMap=vectorMap;')
    start = '  // ---------- Start ----------'
    html = html.replace(start, HOOKS + start)
    page.add_init_script("localStorage.setItem('sofia_3d_daylight','1')")
    page.on('console', lambda m: print(m.type,m.text[:300],flush=True) if m.type in ('warning','error') and '503' not in m.text else None)
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    page.add_init_script("""for (const [k, v] of Object.entries({sofia_3d_help_seen: '1'})) localStorage.setItem(k, v);""")
    if args.baseline:
        page.add_init_script("localStorage.setItem('sofia_3d_building_textures','1');localStorage.setItem('sofia_3d_house_designs','1')")
    page.set_default_timeout(60000)
    page.goto(base + '/?debug3d=1&daytime=' + ('22:00' if args.night else '13:00'), wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"', timeout=90000)
    page.evaluate('d => qaFlat.setView([d[2], d[1]], 17, {animate:false})', DISTRICTS[0])
    page.locator('.leaflet-control-3d a').click()
    page.wait_for_function('window.qaMap && qaMap.getLayer("v3-models")')
    page.evaluate('''() => {
      const gl = qaMap.painter.context.gl, ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'), px = new Uint8Array(4);
      window.qaBurst = n => new Promise(done => {
        if (!ext) return done(null);
        const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        for (let i = 0; i < n; i++) qaMap.redraw();
        gl.endQuery(ext.TIME_ELAPSED_EXT); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        (function poll() { if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return requestAnimationFrame(poll);
          const ns = gl.getQueryParameter(q, gl.QUERY_RESULT); gl.deleteQuery(q); done(gl.getParameter(ext.GPU_DISJOINT_EXT) ? null : ns / 1e6 / n); })();
      });
      // pan `metres` along the bearing over `ms`, one jump a frame; resolves with every frame interval
      window.qaPan = (metres, ms) => new Promise(done => {
        const c0 = qaMap.getCenter(), b = qaMap.getBearing() * Math.PI / 180, out = [], t0 = performance.now();
        let last = t0;
        (function step(t) {
          out.push(t - last); last = t;
          const k = Math.min(1, (t - t0) / ms), d = metres * k;
          qaMap.jumpTo({ center: [c0.lng + Math.sin(b) * d / (111320 * Math.cos(c0.lat * Math.PI / 180)), c0.lat + Math.cos(b) * d / 111320] });
          if (k < 1) requestAnimationFrame(step); else done(out.slice(1));
        })(t0);
      });
    }''')
    views = [('lyulin',23.26078,42.71514,19.5,-30), ('centre',23.3219,42.696,17.2,20),
             ('estate',23.2600,42.7150,17.2,-30), ('wide',23.3765,42.6500,16.2,40),
             ('lozenets',23.3200,42.6790,17.9,10), ('iztok',23.3530,42.6680,15.6,0)]
    if args.gallery:
        views=[('contemporary',23.342536,42.646641,19.5,145), ('villa',23.28193,42.647436,20,236),
               ('office',23.311848,42.698616,18.75,122), ('market',23.41783,42.661964,19.4,34),
               ('corner-shop',23.333318,42.67393,19.65,235), ('school',23.347092,42.693346,19.3,219)]
    if args.retail:
        views=[('lyulin',23.26078,42.71514,19.5,-30),('storefront',23.260928,42.715286,20.95,-32),
               ('oblique',23.260928,42.715286,20.5,-10), ('vitosha',23.31905,42.6897,19.8,228),
               ('graf',23.32432,42.69249,19.8,286)]
    if args.markets:
        views=[('lidl',23.2529445,42.7215833,19.5,325),('kaufland',23.3792494,42.6459594,19.0,276),
               ('billa',23.3794162,42.6479582,19.3,306),('fantastico',23.3413860,42.6501763,19.4,164),
               ('t-market',23.2699115,42.7132793,19.4,55),('market-hall',23.3005154,42.6607449,19.6,98),
               ('grocery-entrance',23.273293,42.6702288,20.0,46)]
    if args.transport:
        views=[('entrance',23.3357717,42.6915859,21.5,-59),('parking',23.3346766,42.689359,19.65,-19),
               ('garage',23.3758343,42.6268559,19.1,-58),('airport',23.4161749,42.6879804,18.9,-56),
               ('musagenitsa',23.3644139,42.658552,19.4,28),('lift',23.3103341,42.699738,21.45,69),
               ('platform-hall',23.2872798,42.7404834,19.75,-108)]
    if args.view:
        views=[v for v in views if v[0]==args.view]
        assert views, 'unknown camera'
    for name,lng,lat,zoom,bearing in (views[:2] if args.quick else views):
        close=(args.retail and name!='lyulin') or args.markets or args.transport
        if close and args.phone:
            zoom-=1.4
        camera = {'center':[lng,lat], 'zoom':zoom, 'pitch':64 if close else 55, 'bearing':bearing}
        page.evaluate('c=>qaMap.jumpTo(c)',camera)
        page.wait_for_timeout(3300)
        hud=page.locator('.d3hud pre').text_content()
        print(name, [x for x in hud.splitlines() if x.startswith(('City','architecture ', 'fittings ', 'facades ', 'houses ', 'trees ', 'shadows ', 'city '))],flush=True)
        page.screenshot(path=str(args.shots / f'{name}.png'), style='.d3hud, .leaflet-control-container, #map ~ * { visibility: hidden !important }' if args.gallery or close else '.d3hud { visibility: hidden }')
        if not args.baseline:
            assert re.search(r'City [1-9]\d* buildings',hud) and 'failed 0' in hud, hud
            if name in ('lyulin','entrance'):
                assert 'pending 0' in hud
                page.evaluate("""async c => {
                  for (let i=0;i<20;i++) {
                    qaMap.jumpTo({...c, zoom:c.zoom-(i%5)*.05,bearing:c.bearing+i%3});
                    await new Promise(requestAnimationFrame);
                  }
                  qaMap.jumpTo(c);
                }""",camera)
                page.wait_for_timeout(800)
                def resident(text):
                    return re.search(r'City (\d+) buildings',text)[1],re.search(r'uploads (\d+)',text)[1]
                assert resident(page.locator('.d3hud pre').text_content())==resident(hud), 'camera rebuilt resident city tiles'
        if args.retail and name=='storefront':
            page.evaluate("document.querySelector('#v3Shops').click()")
            page.wait_for_timeout(500)
            page.screenshot(path=str(args.shots / 'shops-off.png'),style='.d3hud, .leaflet-control-container, #map ~ * { visibility: hidden !important }')
            page.evaluate("document.querySelector('#v3Shops').click()")
        if args.markets and name=='lidl':
            page.evaluate("document.querySelector('#v3Shops').click()")
            page.wait_for_timeout(500)
            page.screenshot(path=str(args.shots / 'unbranded.png'),style='.d3hud, .leaflet-control-container, #map ~ * { visibility: hidden !important }')
            page.evaluate("document.querySelector('#v3Shops').click()")
        if args.gallery or args.retail or args.markets or args.transport: continue
        times=[page.evaluate('qaBurst(10)') for _ in range(3)]
        frames=sorted(page.evaluate('qaPan(400,3000)'))
        print(name,'GPU',times,'frames',len(frames),'p50/p95/max', [round(frames[i],2) for i in [len(frames)//2,int(.95*len(frames)),-1]],flush=True)
    if not args.baseline:
        toggle=page.locator('.leaflet-control-3d a')
        toggle.press('Shift+d')
        page.locator('.d3hud').wait_for(state='hidden')
        for level in ('simple','off','detailed'):
            page.evaluate("level=>document.querySelector('[data-level='+level+']').click()",level)
            page.wait_for_timeout(450)
            assert page.evaluate('!!qaMap.getLayer("blocks-material-facades")') == (level=='detailed')
        toggle.click()
        page.wait_for_function('!qaView.on')
        toggle.click()
        page.wait_for_function('qaView.on && qaMap.getLayer("v3-models")')
        toggle.press('Shift+d')
        page.wait_for_function('document.querySelector(".d3hud pre").textContent.match(/City [1-9]/)')
    assert not errors, errors
    print('OK')
    browser.close()
