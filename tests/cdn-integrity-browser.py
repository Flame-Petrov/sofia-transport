"""The CDN libraries load with their pinned integrity hashes (refactor step C9, release 111).

src/page.html pins Leaflet, MapLibre (script and styles), the MapLibre-Leaflet bridge, protobuf.js and JSZip to their
exact bytes. The check opens the page over http and as a file:// page (as a phone opens the downloaded release, origin
"null"), and expects every library to be there and no integrity error. As a control it breaks one hash and expects
that library to be blocked. A CDN that changes a file would make this check fail first.

Usage: ../old/osm-work/venv/Scripts/python tests/cdn-integrity-browser.py OUTPUT_DIR [--page FILE]
"""
import argparse
import json
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import SITE, launch, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', type=Path, default=SITE / 'index.html')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
html = args.page.read_text(encoding='utf-8')
assert html.count('integrity="sha384-') == 7, 'expected 7 pinned CDN files'
server, base = serve(SITE)
LIBS = "() => ({ leaflet: !!window.L && !!L.map, maplibre: !!window.maplibregl, bridge: !!(window.L && L.maplibreGL), protobuf: !!window.protobuf, jszip: !!window.JSZip, leafletCss: [...document.styleSheets].some(s => /leaflet\\.css/.test(s.href || '') && s.cssRules.length > 0) })"

results = {}
with sync_playwright() as pw:
    browser = launch(pw)

    def check(label, url, page_html=None):
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
        if page_html is not None:
            ctx.route(url, lambda r: r.fulfill(body=page_html, content_type='text/html; charset=utf-8'))
        page = ctx.new_page()
        console = []
        page.on('console', lambda m: console.append(m.text) if m.type == 'error' else None)
        page.goto(url, wait_until='load', timeout=90000)
        page.wait_for_timeout(1500)
        libs = page.evaluate(LIBS)
        page.screenshot(path=str(args.shots / (label + '.png')))
        ctx.close()
        results[label] = {'libs': libs, 'integrity_errors': [c[:160] for c in console if 'integrity' in c.lower()]}

    check('01-http', base + '/index.html', html if args.page != SITE / 'index.html' else None)
    with tempfile.TemporaryDirectory() as tmp:
        local = Path(tmp) / 'page.html'
        local.write_text(html, encoding='utf-8')
        check('02-file', local.as_uri())
        broken = html.replace('sha384-N6/IbrGcVGxeDavKs7t3aMNadp5sUPWtGF2BMZf9/554yatfJRVfjlwmJER0Vmww', 'sha384-' + 'A' * 64)
        local.write_text(broken, encoding='utf-8')
        check('03-control-broken-hash', local.as_uri())
    browser.close()
server.shutdown()

ok_http = all(results['01-http']['libs'].values()) and not results['01-http']['integrity_errors']
ok_file = all(results['02-file']['libs'].values()) and not results['02-file']['integrity_errors']
control = results['03-control-broken-hash']
ok_control = not control['libs']['protobuf'] and control['libs']['leaflet'] and bool(control['integrity_errors'])
results['pass'] = {'http': ok_http, 'file': ok_file, 'control_blocked': ok_control}
print(json.dumps(results, ensure_ascii=False))
raise SystemExit(0 if all(results['pass'].values()) else 1)
