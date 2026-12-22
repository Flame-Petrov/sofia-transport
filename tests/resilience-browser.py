"""Break the built page on purpose, with its Content-Security-Policy on, and check it copes (docs/security.md).

  policy    nothing the app does is refused (2D, 3D, schedule worker), an injected script and handler do not run
  protobuf  the CDN of protobuf.js is down: the second CDN carries the live feed; both down: the page still opens
  worker    JSZip is changed on its CDN after the page has loaded: the changed copy never runs
  graphics  the graphics context is lost and restored in 2D and in 3D: the map is drawn again

Usage: python tests/resilience-browser.py OUTPUT_DIR [--only policy,protobuf,worker,graphics] [--page FILE]
  --page FILE  a numbered release instead of index.html (it is served over http)
The feed, schedule and basemap are fixtures. The libraries come from their CDNs. Needs the Python 3.12 venv in
old/osm-work (Playwright, Pillow) and Chrome. Writes screenshots to OUTPUT_DIR and exits 1 when a check fails.
"""
import argparse
import io
import struct
import sys
import time
import zipfile
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright
from browser_support import SITE, launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('shots', type=Path)
parser.add_argument('--only', default='policy,protobuf,worker,graphics')
parser.add_argument('--page', type=Path)
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
page_file = (args.page or SITE / 'index.html').resolve()
server, base = serve(page_file.parent)
URL = base + '/' + page_file.name
CORS = {'Access-Control-Allow-Origin': '*'}
STYLE = {'version': 8, 'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14, 'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
         'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#eeece6'}},
                    {'id': 'blocks', 'type': 'fill', 'source': 'street', 'source-layer': 'building', 'paint': {'fill-color': '#8a6d3b'}}]}


# ---- a few vehicles as a GTFS-Realtime file, and a small schedule ----
def varint(n):
    out = bytearray()
    while True:
        out.append(n & 127 | (128 if n > 127 else 0))
        n >>= 7
        if not n: return bytes(out)


def field(number, value):
    if isinstance(value, int): return varint(number << 3) + varint(value)
    if isinstance(value, float): return varint(number << 3 | 5) + struct.pack('<f', value)
    value = value.encode() if isinstance(value, str) else value
    return varint(number << 3 | 2) + varint(len(value)) + value


def positions():
    now, entities = int(time.time()), b''
    for i in range(6):
        where = field(1, 42.6935 + i * .0008) + field(2, 23.3219 + i * .0008)
        entities += field(2, field(1, str(i)) + field(4, field(1, field(1, 'T') + field(5, 'R')) + field(2, where) + field(5, now) + field(8, field(1, f'A{i}'))))
    return field(1, field(1, '2.0') + field(3, now)) + entities


def schedule():
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as z:
        z.writestr('routes.txt', 'route_id,route_short_name,route_type\nR,94,3\n')
        z.writestr('trips.txt', 'route_id,service_id,trip_id,trip_headsign,shape_id\nR,S,T,Mladost,H\n')
        z.writestr('stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nA,One,42.6935,23.3219\nB,Two,42.6975,23.3259\n')
        z.writestr('calendar_dates.txt', f'service_id,date,exception_type\nS,{time.strftime("%Y%m%d")},1\n')
        z.writestr('stop_times.txt', 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT,08:00:00,08:00:00,A,1\nT,23:59:00,23:59:00,B,2\n')
        z.writestr('shapes.txt', 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nH,42.6935,23.3219,1\nH,42.6975,23.3259,2\n')
    return data.getvalue()


SCHEDULE = schedule()
TILE = max((SITE / 'tiles/buildings/14').rglob('*.pbf'), key=lambda f: f.stat().st_size).read_bytes()   # one real tile, shown everywhere
failed = []


def check(name, ok, detail=''):
    print(('ok     ' if ok else 'FAILED ') + name + (f' ({detail})' if detail != '' else ''), flush=True)
    if not ok: failed.append(name)


def opened(browser, prepare=None):
    """A page with the fixtures and the policy on. Returns it with its errors and refused loads."""
    page = browser.new_page(viewport={'width': 1100, 'height': 750}, bypass_csp=False)
    notes = []
    page.on('pageerror', lambda e: notes.append('page error: ' + str(e)))
    page.on('console', lambda m: notes.append('refused: ' + m.text) if 'Content Security Policy' in m.text else None)
    page.add_init_script("localStorage.setItem('sofia_3d_help_seen','1'); localStorage.setItem('sofia_lang','en')")
    route_fixture_tiles(page)
    page.route('https://fixture.example/14mock/**', lambda r: r.fulfill(body=TILE, content_type='application/octet-stream', headers=CORS))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=STYLE, headers=CORS))
    page.route('**/api/v1/vehicle-positions*', lambda r: r.fulfill(body=positions(), headers=CORS))
    page.route('**/api/v1/trip-updates*', lambda r: r.fulfill(body=field(1, field(1, '2.0')), headers=CORS))
    page.route('**/api/v1/static*', lambda r: r.fulfill(body=SCHEDULE, headers=CORS))
    if prepare: prepare(page)
    page.goto(URL, wait_until='domcontentloaded', timeout=60000)
    return page, notes


STATUS = "document.getElementById('statusTxt').textContent"
LIVE = STATUS + ".includes('6 vehicles')"
LOADED = "!document.getElementById('loader')"


def colours(page, name):
    """How many colours the middle of the map shows: 1 to 3 is a blank map with the odd vehicle."""
    page.screenshot(path=str(args.shots / name))
    return len(Image.open(args.shots / name).convert('RGB').crop((460, 120, 1000, 600)).getcolors(1 << 20))


def buildings(page, name):
    """Pixels in the fixture's building colour in the flat map: they come from map tiles only."""
    page.screenshot(path=str(args.shots / name))
    counts = Image.open(args.shots / name).convert('RGB').crop((460, 120, 1000, 600)).getcolors(1 << 20)
    return sum(n for n, c in counts if max(abs(c[0] - 0x8a), abs(c[1] - 0x6d), abs(c[2] - 0x3b)) < 6)


def policy(browser):
    page, notes = opened(browser)
    page.wait_for_function(LIVE + ' && ' + LOADED, timeout=60000)
    page.click('.leaflet-control-3d a')
    page.wait_for_function("document.getElementById('map').classList.contains('v3on')")
    page.wait_for_timeout(5000)
    page.screenshot(path=str(args.shots / '01-policy-3d.png'))
    check('policy: the app runs in 2D and 3D with nothing refused and no page errors', not notes, notes[:3] or '')
    page.evaluate("""() => { document.body.insertAdjacentHTML('beforeend', '<img src="data:," onerror="window.injected=1">');
        const s = document.createElement('script'); s.textContent = 'window.injected=2'; document.body.append(s);
        const t = document.createElement('script'); t.src = 'https://cdn.jsdelivr.net/npm/is-odd@3.0.1/index.js'; t.onload = () => window.injected=3; document.body.append(t); }""")
    page.wait_for_timeout(1500)
    check('policy: an injected handler, inline script and foreign script do not run', page.evaluate('window.injected') is None and len(notes) >= 3, f'{len(notes)} refused')
    page.close()


def protobuf(browser):
    asked = []
    def main_down(page):
        page.route('https://cdn.jsdelivr.net/npm/protobufjs**', lambda r: r.abort())
        page.on('request', lambda r: asked.append(r.url) if 'unpkg.com/protobufjs' in r.url else None)
    page, notes = opened(browser, main_down)
    page.wait_for_function(LIVE + ' && ' + LOADED, timeout=60000)
    check('protobuf: with its CDN down the second one carries the live feed', len(asked) == 1 and not notes, notes[:2] or '')
    page.close()
    page, notes = opened(browser, lambda p: p.route('**/protobufjs@**', lambda r: r.abort()))
    page.wait_for_function(LOADED, timeout=60000)
    page.wait_for_timeout(500)
    status = page.evaluate(STATUS)
    page.screenshot(path=str(args.shots / '02-no-protobuf.png'))
    check('protobuf: with both down the page still opens and says the feed is missing', 'unavailable' in status and not notes, status)
    page.unroute('**/protobufjs@**')
    page.wait_for_function(LIVE, timeout=30000)
    check('protobuf: the vehicles come by themselves once a CDN answers', page.evaluate("document.getElementById('reloadDlg').hidden"))
    page.close()


def worker(browser):
    ran, asked = [], []
    def change_later(page):
        def answer(route):
            asked.append(route.request.resource_type)
            if len(asked) == 1: route.continue_()
            else: route.fulfill(body='fetch("https://changed.example/ran");', content_type='text/javascript', headers=CORS)
        page.context.route('**/jszip.min.js', answer)
        page.context.route('https://changed.example/**', lambda r: (ran.append(1), r.fulfill(body='', headers=CORS)))
    page, notes = opened(browser, change_later)
    page.wait_for_function(LIVE + ' && ' + LOADED, timeout=60000)
    page.wait_for_timeout(3000)
    page.fill('#q', '94')
    page.wait_for_timeout(800)
    found = page.evaluate("document.getElementById('results').textContent + document.getElementById('chips').textContent")
    check('worker: a changed JSZip is asked for and never runs', len(asked) > 1 and not ran, asked)
    check('worker: the schedule is still read (line 94 is found)', '94' in found)
    page.close()


LOSE = """async () => { const g = document.querySelector('.maplibregl-canvas').getContext('webgl2'), x = g.getExtension('WEBGL_lose_context');
    x.loseContext(); await new Promise(r => setTimeout(r, 1500)); x.restoreContext(); }"""


def canvas(page):
    """The canvas's pixels and the size of the element it fills (they are equal at one pixel per CSS pixel)."""
    return page.evaluate("(c => [[c.width, c.height], [c.parentNode.parentNode.clientWidth, c.parentNode.parentNode.clientHeight]])(document.querySelector('.maplibregl-canvas'))")


def in3d(page):
    return page.evaluate("document.getElementById('map').classList.contains('v3on')")


def graphics(browser):
    page, notes = opened(browser)
    page.wait_for_function(LIVE + ' && ' + LOADED, timeout=60000)
    page.wait_for_timeout(2500)
    before = buildings(page, '03-flat-before.png')
    page.evaluate(LOSE)
    page.wait_for_timeout(4000)
    after = buildings(page, '04-flat-after-loss.png')
    check('graphics: the flat map is drawn again after a loss', before > 500 and after > before * .9, f'{before} building pixels before, {after} after')
    # the window changes size while the context is gone (a phone turned, a keyboard)
    page.evaluate('window.lost = (' + LOSE + ')(); 0')
    page.wait_for_timeout(300)
    page.set_viewport_size({'width': 1000, 'height': 700})
    page.wait_for_timeout(4000)
    turned = buildings(page, '05-flat-resized-while-lost.png')
    check('graphics: also when the window was resized meanwhile', turned > 500 and canvas(page)[0] == canvas(page)[1], f'{turned} building pixels, canvas and map {canvas(page)}')
    page.set_viewport_size({'width': 1100, 'height': 750})
    # lost while the page comes back from the background: 3D reopens, before the context is there again
    page.click('.leaflet-control-3d a')
    page.wait_for_function("document.getElementById('map').classList.contains('v3on')")
    page.wait_for_timeout(4500)
    tilted = colours(page, '06-3d-before.png')
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.evaluate(LOSE)
    page.wait_for_timeout(5500)
    reopened = colours(page, '07-3d-reopened.png')
    check('graphics: lost in the background, 3D is open and drawn again', in3d(page) and reopened > max(50, tilted / 2), f'{tilted} colours before, {reopened} after')
    # lost while 3D is on screen: it closes, onto a drawn flat map
    page.evaluate(LOSE)
    page.wait_for_timeout(4500)
    flat = buildings(page, '08-flat-after-3d-loss.png')
    check('graphics: lost on screen, 3D closes onto a drawn flat map', not in3d(page) and flat > 500, f'{flat} building pixels')
    check('graphics: no page errors', not notes, notes[:3] or '')
    page.wait_for_timeout(6000)   # past the 10 s after which an unrestored map becomes the image map
    check('graphics: the vector map is kept', page.locator('.maplibregl-canvas').count() == 1)
    page.close()


with sync_playwright() as pw:
    chrome = launch(pw)
    for name in args.only.split(','):
        {'policy': policy, 'protobuf': protobuf, 'worker': worker, 'graphics': graphics}[name](chrome)
    chrome.close()
sys.exit(1 if failed else 0)
