"""Pan the 3D view across five Sofia districts at 55° and report frame times, GPU time and the building levels of detail.

Usage: python tests/building-lod-browser.py OUTPUT_DIR [--page FILE] [--old]
  --page FILE  the built page to load (default: index.html of this repository)
  --old        a page without the 3D debug HUD (frame times and GPU time only)
  --balconies baked|full|adaptive  choose a renderer during the five pans
  --balconies compare  use three stationary Lyulin views with shadows and all three renderers instead
  --phone      use a 390 by 844 CSS pixel viewport
For each district: a GPU burst at the start (40 back-to-back redraws timed with EXT_disjoint_timer_query_webgl2), then a
6 s pan of about 700 m, recording every frame's interval (p50, p95, max and frames over 50 ms). With the HUD, it prints
the LOD lines. Comparison mode checks both the original and the instanced balconies.
Needs the Python 3.12 venv in old/osm-work (Playwright) and Chrome. Writes a screenshot per district.
"""
import argparse
import re
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', type=Path)
parser.add_argument('--old', action='store_true')
parser.add_argument('--balconies', choices=['baked', 'full', 'adaptive', 'compare'], help='compare balcony rendering paths in the HUD')
parser.add_argument('--phone', action='store_true', help='use a 390 by 844 CSS pixel viewport')
args = parser.parse_args()
compare = args.balconies == 'compare'
if args.old and args.balconies:
    parser.error('balcony checks require the HUD')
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
    page.on('console', lambda m: errors.append(m.text) if 'Using baked balconies' in m.text or 'GL_INVALID' in m.text else None)
    page.on('requestfailed', lambda r: print(r.url, r.failure, flush=True) if r.resource_type == 'script' else None)
    html = (args.page or root / 'index.html').read_text(encoding='utf-8').replace('m3=vectorMap;', 'm3=window.qaMap=vectorMap;')
    start = '  // ---------- Start ----------'
    html = html.replace(start, HOOKS + start)
    if compare:
        # Keep identical building budgets across all three passes, even during GPU timing bursts.
        html = html.replace('step: function () { return step; }', 'step: function () { return 0; }')
        page.add_init_script("localStorage.setItem('sofia_3d_daylight','1')")
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    page.add_init_script("""for (const [k, v] of Object.entries({sofia_3d_help_seen: '1', sofia_3d_building_textures: '1',
        sofia_3d_house_designs: '1'})) localStorage.setItem(k, v);""")
    page.set_default_timeout(60000)
    page.goto(base + '/' + ('' if args.old else '?debug3d=1') + ('&daytime=13:00' if compare else ''), wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"', timeout=90000)
    page.evaluate('d => qaFlat.setView([d[2], d[1]], 17, {animate:false})', DISTRICTS[0])
    if compare:
        page.locator('.leaflet-control-3d a').click()
    else:
        page.evaluate('() => { try { qaView.open(); } catch (e) { console.warn("open threw", e.message); } }')
    page.wait_for_function('window.qaMap && qaMap.getLayer("v3-models")')
    def set_mode(mode):
        page.get_by_label('Instanced balconies', exact=True).set_checked(mode != 'baked', force=True)
        page.get_by_label('Adaptive balconies', exact=True).set_checked(mode == 'adaptive', force=True)
    if args.balconies and not compare:
        set_mode(args.balconies)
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
    results = []
    balcony_count = 0
    if compare:
        DISTRICTS = [DISTRICTS[2], ('medium', 23.2600, 42.7150, 18, -30), ('close', 23.26078, 42.71514, 19.8, -30)]
    for name, lng, lat, zoom, bearing in DISTRICTS:
        page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:55, bearing:c[3]})', [lng, lat, zoom, bearing])
        page.wait_for_timeout(6000)
        if compare:
            for mode in ('baked', 'full', 'adaptive'):
                set_mode(mode)
                page.wait_for_timeout(1400)
                page.evaluate('qaBurst(5)')
                times = [page.evaluate('qaBurst(12)') for _ in range(3)]
                hud = page.locator('.d3hud pre').text_content()
                lines = [l for l in hud.splitlines() if l.startswith(('facades ', 'shadows ', 'Balconies ', 'LOD triangles'))]
                print(name, mode, 'GPU ms', times, *lines, sep='\n  ', flush=True)
                assert ('Balconies baked' in hud) == (mode == 'baked'), hud
                if mode != 'baked':
                    full, slab, rail, texture = map(int, re.search(r'texture (\d+)/(\d+)/(\d+)/(\d+)', hud).groups())
                    if mode == 'full':
                        assert full > 0 and slab + rail + texture == 0
                    else:
                        balcony_count += full
                        assert slab + rail + texture > 0 or name == 'close'
                page.screenshot(path=str(args.shots / f'{name}-{mode}.png'), style='.d3hud { visibility: hidden }')
            results.append((name,))
            continue
        page.evaluate('qaBurst(10)')
        gpu = [page.evaluate('qaBurst(40)') for _ in range(3)]
        gpu = sorted(g for g in gpu if g is not None)
        page.screenshot(path=str(args.shots / f'{name}.png'))
        hud = '' if args.old else page.evaluate('document.querySelector(".d3hud pre").textContent')
        lod = [l for l in hud.split('\n') if l.startswith('LOD')]
        if args.balconies:
            for line in hud.splitlines():
                if line.startswith(('Balcon', 'facades ')):
                    print('   ', line, flush=True)
                if line.startswith('Balconies full'):
                    full, slab, rail, texture = map(int, re.search(r'(\d+)/(\d+)/(\d+)/(\d+)', line).groups())
                    if args.balconies == 'full':
                        assert slab + rail + texture == 0, line
                    balcony_count += full + slab + rail + texture
                if line.startswith('Balconies baked'):
                    assert args.balconies == 'baked', line
        frames = sorted(page.evaluate('qaPan(700, 6000)'))
        n = len(frames)
        p50, p95, worst, long = frames[n // 2], frames[min(n - 1, int(n * 0.95))], frames[-1], sum(1 for f in frames if f > 50)
        g = f'{gpu[len(gpu) // 2]:.2f} ms' if gpu else 'n/a'
        print(f'{name}: GPU {g} a frame · pan {n} frames, p50 {p50:.1f} ms, p95 {p95:.1f} ms, max {worst:.1f} ms, over 50 ms {long}', flush=True)
        for l in lod: print('   ', l)
        results.append((name, p95, worst))
    if compare:
        toggle = page.locator('.leaflet-control-3d a')
        if args.phone:
            # The diagnostic panel covers the 2D button on narrow screens.
            toggle.press('Shift+d')
            page.locator('.d3hud').wait_for(state='hidden')
        toggle.click()
        page.wait_for_function('!qaView.on')
        toggle.click()
        page.wait_for_function('qaView.on && qaMap.getLayer("v3-models")')
        if args.phone:
            toggle.press('Shift+d')
        page.wait_for_function('document.querySelector(".d3hud pre").textContent.includes("Balconies full")')
    assert not errors, errors
    if args.balconies in ('full', 'adaptive', 'compare'):
        assert balcony_count, 'No instanced balconies in the HUD'
    print('OK: compared' if compare else 'OK: panned', ', '.join(r[0] for r in results))
    browser.close()
