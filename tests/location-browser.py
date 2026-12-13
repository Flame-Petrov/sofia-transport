"""Turn on "Show my location" with a simulated GPS and check that the dot, the button state and the camera
follow, in 2D and in 3D, on the phone layout (Android user agent).

Usage: python tests/location-browser.py OUTPUT_DIR [--hosted URL] [--desktop]
Needs the Python 3.12 venv in old/osm-work (Playwright) and Chrome. Uses the live network (tiles, feed).
"""
import argparse, json, threading
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--hosted', default='', help='Test this URL instead of the numbered release')
parser.add_argument('--index', action='store_true', help='Serve index.html instead of the numbered release')
parser.add_argument('--desktop', action='store_true')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]
RELEASE = max(root.parent.glob('*_public-transport.html'), key=lambda p: int(p.name.split('_')[0]))
ME = {'latitude': 42.6977, 'longitude': 23.3219, 'accuracy': 12}   # near Serdika

class Quiet(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=str(root.parent if not args.index else root), **k)
    def log_message(self, *a): pass

if args.hosted:
    url = args.hosted
else:
    server = ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = 'http://127.0.0.1:%d/%s' % (server.server_port, 'index.html' if args.index else RELEASE.name)

ANDROID = ('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) '
           'Chrome/130.0.0.0 Mobile Safari/537.36')
report = {'url': url, 'steps': []}
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome', headless=True, args=['--enable-unsafe-swiftshader'])
    if args.desktop:
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    else:
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=3.5, is_mobile=True,
                                  has_touch=True, user_agent=ANDROID)
    origin = '/'.join(url.split('/')[:3])
    ctx.grant_permissions(['geolocation'], origin=origin)
    ctx.set_geolocation(ME)
    page = ctx.new_page()
    errors, logs = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: logs.append(m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
    page.set_default_timeout(30000)
    page.goto(url, wait_until='domcontentloaded', timeout=90000)
    page.wait_for_function('''() => { const l = document.getElementById("loader");
        return !l || l.hidden || getComputedStyle(l).display === "none" || getComputedStyle(l).pointerEvents === "none"; }''', timeout=90000)
    page.wait_for_timeout(1500)

    def state(name):
        s = page.evaluate('''() => {
            const box = document.querySelector('.leaflet-control-locate');
            const a = box && box.querySelector('a');
            const r = a && a.getBoundingClientRect();
            const top = r && document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
            const dot = document.querySelector('.me-mk');
            const toast = document.getElementById('toast'), sec = document.getElementById('secBar');
            return { boxClass: box && box.className, title: a && a.title, rect: r && [r.x, r.y, r.width, r.height].map(Math.round),
                     topAtButton: top && (top.className || top.tagName) + '', insideButton: !!(top && box && box.contains(top)),
                     dot: !!dot, dotRect: dot && (r => [r.x, r.y].map(Math.round))(dot.getBoundingClientRect()),
                     toast: toast && !toast.hidden ? toast.textContent : '', secBar: sec && !sec.hidden ? sec.textContent : '',
                     secure: window.isSecureContext, bg: a && getComputedStyle(a).backgroundColor, color: a && getComputedStyle(a).color,
                     hover: a && a.matches(':hover'), focus: a && a.matches(':focus') };
        }''')
        s['name'] = name
        report['steps'].append(s)
        page.screenshot(path=str(args.shots / ('%02d-%s.png' % (len(report['steps']), name))))
        print(json.dumps(s))
        return s

    s = state('before')
    # tap the button the way a rider does: a real click at its centre
    if s['rect']:
        x, y, w, h = s['rect']
        if args.desktop: page.mouse.click(x + w / 2, y + h / 2)
        else: page.touchscreen.tap(x + w / 2, y + h / 2)
    page.wait_for_timeout(4000)
    state('after-tap')
    # move 200 m north-east: the dot should follow
    ctx.set_geolocation({'latitude': ME['latitude'] + 0.0015, 'longitude': ME['longitude'] + 0.0015, 'accuracy': 10})
    if args.desktop: page.mouse.move(600, 300)   # pointer off the button: no :hover help
    page.wait_for_timeout(3000)
    state('after-move')
    # 3D
    b3 = page.query_selector('.leaflet-control-3d a')
    if b3:
        b3.click()
        page.wait_for_timeout(6000)
        page.evaluate('() => document.querySelector("#v3Help button")?.click()')
        page.wait_for_timeout(1000)
        state('3d')
    report['errors'] = errors
    report['console'] = logs[-30:]
    (args.shots / 'report.json').write_text(json.dumps(report, indent=1), encoding='utf-8')
    print('errors', errors)
    print('\n'.join(logs[-30:]))
    browser.close()
