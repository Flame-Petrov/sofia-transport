"""Screenshot the 3D shop fronts on real streets by day and night, check the Shop fronts switch, and time frames.

Usage: python tests/shops-browser.py OUTPUT_DIR [--standalone] [--phone] [--fixture]
Needs the Python 3.12 venv in old/osm-work (Playwright) and Chrome. By default the page loads the real OpenFreeMap
basemap and the live feed (network needed); --fixture uses the offline fixture style of the other checks.
"""
import argparse, json, statistics
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import launch, newest_release, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--standalone', action='store_true', help='Use the numbered release instead of index.html')
parser.add_argument('--phone', action='store_true', help='390 x 844 at device pixel ratio 3')
parser.add_argument('--fixture', action='store_true', help='Offline fixture basemap instead of OpenFreeMap')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]
# name, lng, lat, zoom, pitch, bearing
# Dense clusters of fronts (tools/shop_data.py output); each camera looks against the way the fronts face.
CAMERAS = [('vitosha-blvd', 23.31905, 42.68970, 19.0, 66, 228), ('vitosha-north', 23.31903, 42.69370, 19.0, 66, 355),
    ('graf-ignatiev', 23.32432, 42.69249, 19.0, 66, 286), ('pirotska', 23.32088, 42.69926, 19.0, 66, 79),
    ('kiosk', 23.23835, 42.67670, 19.4, 62, 0), ('centre-street', 23.32300, 42.69500, 17.8, 64, 30),
    ('centre-far', 23.32300, 42.69300, 16.4, 60, 0)]
size = {'width': 390, 'height': 844} if args.phone else {'width': 1280, 'height': 800}
style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14, 'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#e9ebe6'}},
        # Keep a visible vector layer in 2D before the building extrusions turn on.
        {'id': 'road_minor', 'type': 'line', 'source': 'street', 'source-layer': 'transportation'},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height']}}]}

server, base = serve(root)
html = (newest_release() if args.standalone else root / 'index.html').read_text(encoding='utf-8')
html = html.replace('m3=vectorMap;', 'm3=window.qaMap=vectorMap;')
start = '  // ---------- Start ----------'
html = html.replace(start, ('showReload=()=>{};' if args.fixture else '')+'window.qaMode=()=>mapMode; window.qaFlat=map; window.qaShops=shops;\n' + start)
report = {'errors': []}


def open_page(browser, query='', storage=None):
    ctx = browser.new_context(viewport=size, device_scale_factor=3 if args.phone else 1, has_touch=args.phone, is_mobile=args.phone)
    ctx.add_init_script("localStorage.setItem('sofia_3d_help_seen','1')")
    if storage:
        ctx.add_init_script('(' + json.dumps(storage) + ').forEach(([k, v]) => localStorage.setItem(k, v))')
    page = ctx.new_page()
    page.on('pageerror', lambda e: report['errors'].append(str(e)))
    page.on('console', lambda m: report['errors'].append(m.text) if m.type == 'error' and 'api/v1' not in m.text and '503' not in m.text
            and 'Failed to load resource' not in m.text else None)
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.set_default_timeout(30000)
    if args.fixture:
        page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
        route_fixture_tiles(page)
    page.goto(base + '/?' + query, wait_until='domcontentloaded', timeout=90000)
    page.wait_for_function('window.qaMode',timeout=20000)
    print('Fixture map ready' if args.fixture else 'Map ready',page.evaluate('qaMode()'),flush=True)
    page.wait_for_function('qaMode() === "vector map"', timeout=60000)
    page.evaluate('qaFlat.setView([42.6925,23.3193],17,{animate:false})')
    page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
    page.wait_for_function('window.qaMap && qaMap.getLayer("v3-shops")', timeout=60000)
    page.evaluate('() => { document.querySelector("#v3Help button")?.click(); document.querySelector("#v3BuildLevel [data-level=detailed]")?.click(); }')
    page.add_style_tag(content='#loader, #map ~ *, .leaflet-control-container, .maplibregl-control-container { visibility: hidden !important; }')
    return ctx, page


def settle(page, ms=3000):
    page.wait_for_function('qaShops.stats().loading === 0', timeout=30000)
    if args.fixture:
        page.wait_for_function('qaMap.areTilesLoaded()', timeout=20000)
    page.wait_for_timeout(ms)
    assert not report['errors'],report['errors']
    assert page.evaluate('qaShops.stats().failures===0'), 'shop tile failure'


def look(page, cam):
    page.evaluate('c => qaMap.jumpTo({center:[c[1],c[2]], zoom:c[3], pitch:c[4], bearing:c[5]})', list(cam))
    settle(page)


def frames(page, seconds=3):
    """Frame intervals (ms) while the camera turns steadily, as a rider swiping round."""
    return page.evaluate('''s => new Promise(done => {
        const t = [], b0 = qaMap.getBearing(), t0 = performance.now();
        function step(now) { t.push(now); qaMap.setBearing(b0 + (now - t0) * 0.02);
          if (now - t0 < s * 1000) requestAnimationFrame(step); else done(t.slice(1).map((v, i) => v - t[i])); }
        requestAnimationFrame(step); })''', seconds)


def summary(intervals):
    xs = sorted(intervals)
    return {'frames': len(xs), 'median_ms': round(statistics.median(xs), 1), 'p95_ms': round(xs[int(len(xs) * .95)], 1), 'worst_ms': round(xs[-1], 1)}


with sync_playwright() as pw:
    browser = launch(pw)
    ctx, page = open_page(browser, 'daytime=15:00')
    assert page.evaluate('document.querySelector("#v3Shops").checked'), 'Shop fronts switch should start on'
    for cam in CAMERAS:
        look(page, cam)
        page.screenshot(path=str(args.shots / f'{cam[0]}.png'))
        report[cam[0]] = page.evaluate('qaShops.stats().view')
        print(cam[0], report[cam[0]], flush=True)
    # Frame times at a busy close view: fronts on, then off.
    look(page, CAMERAS[0])
    frames(page, 2)   # warm up: every model and tile in reach is loaded and uploaded
    report['frames'] = {}
    for run in (1, 2):   # on and off twice, so warm-up does not count against either
        report['frames'][f'on {run}'] = summary(frames(page))
        page.evaluate('qaShops.setShown(false)')
        report['frames'][f'off {run}'] = summary(frames(page))
        page.evaluate('qaShops.setShown(true)')
    page.evaluate('document.querySelector("#v3Shops").click()')
    page.wait_for_timeout(1500)
    page.screenshot(path=str(args.shots / 'vitosha-blvd-switch-off.png'))
    report['switch'] = {'saved': page.evaluate('localStorage.getItem("sofia_3d_shops")'), 'shown': page.evaluate('qaShops.shown()')}
    page.evaluate('document.querySelector("#v3Shops").click()')
    page.evaluate('document.querySelector("#v3BuildLevel [data-level=off]").click()')
    page.wait_for_timeout(1500)
    report['buildings off'] = {'shown': page.evaluate('qaShops.shown()')}
    page.screenshot(path=str(args.shots / 'vitosha-blvd-buildings-off.png'))
    page.evaluate('document.querySelector("#v3BuildLevel [data-level=detailed]").click()')
    report['buildings back'] = {'shown': page.evaluate('qaShops.shown()')}
    page.evaluate('document.querySelector("#v3Shops").click()')   # off, then reload: it must stay off
    ctx.close()
    ctx, page = open_page(browser, 'daytime=15:00', [['sofia_3d_shops', '0']])
    report['after reload'] = {'checked': page.evaluate('document.querySelector("#v3Shops").checked'), 'shown': page.evaluate('qaShops.shown()')}
    ctx.close()
    # Night: the day and night cycle on, Sofia at 22:00.
    ctx, page = open_page(browser, 'daytime=22:00', [['sofia_3d_daylight', '1'], ['sofia_3d_shops', '1']])
    for cam in (CAMERAS[0], CAMERAS[2]):
        look(page, cam)
        page.screenshot(path=str(args.shots / f'night-{cam[0]}.png'))
    ctx.close()
    browser.close()
server.shutdown()
print(json.dumps({k: v for k, v in report.items() if k not in CAMERAS}, indent=1, default=str))
assert not report['errors'], report['errors'][:5]
assert report['switch'] == {'saved': '0', 'shown': False}, report['switch']
assert report['buildings off'] == {'shown': False} and report['buildings back'] == {'shown': True}
assert report['after reload'] == {'checked': False, 'shown': False}, report['after reload']
for cam in CAMERAS[:5]:
    v = report[cam[0]]
    assert v and v['near'] > 0, cam[0] + ' has no near fronts: ' + str(v)
