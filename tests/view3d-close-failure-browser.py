"""Closing 3D survives a failure in its own teardown (refactor step C5, release 111).

Before, an exception while closing the 3D view (in finish(), features/view3d/view.js) left the 3D map over the flat one,
the flat map without its handlers, and the "3D is open" mark set, so the next start counted as a 3D crash and hid the
3D button for a day. The test breaks one teardown call (landmarkLift.detach) once, closes 3D, and checks that the 3D
map is gone, the flat map drags again, the open mark is cleared, and after a reload 3D is offered without a red dot
and opens. Fixture basemap, no live feed, desktop 1280 x 800.

Usage: ../old/osm-work/venv/Scripts/python tests/view3d-close-failure-browser.py OUTPUT_DIR [--page FILE]
"""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import SITE, launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', type=Path, default=SITE / 'index.html', help='the built page to test (default: index.html)')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
server, base = serve(SITE)
style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14, 'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#e9ebe6'}},
        {'id': 'city', 'type': 'fill', 'source': 'street', 'source-layer': 'building', 'paint': {'fill-color': 'hsl(40,20%,80%)'}},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height']}}]}
html = args.page.read_text(encoding='utf-8')
for old, new in [('m3=vectorMap;', 'm3=window.qaMap=vectorMap;'),
                 ('landmarkLift.detach();', 'landmarkLift.detach(); if (window.qaBreakClose) { window.qaBreakClose = false; throw new Error("qa: teardown broke"); }'),
                 ('  // ---------- Start ----------', 'window.qaMode=()=>{window.qaMap=vectorMap;return mapMode;}; window.qaFlat=map; window.qa3d=view3d;\n  // ---------- Start ----------')]:
    assert html.count(old) == 1, old
    html = html.replace(old, new)

checks, errors = {}, []
with sync_playwright() as pw:
    browser = launch(pw)
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    ctx.route(base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    ctx.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(ctx)

    def load():
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(base + '/', wait_until='domcontentloaded', timeout=65000)
        page.wait_for_function('window.qaMode && qaMode() === "vector map"', timeout=30000)
        page.wait_for_function('''() => { const l = document.getElementById("loader"); if (!l || l.hidden) return true;
            const s = getComputedStyle(l); return s.display === "none" || s.pointerEvents === "none" || +s.opacity === 0; }''', timeout=30000)
        page.wait_for_timeout(800)
        return page

    def open3d(page):
        page.evaluate('qaFlat.setView([42.698,23.322],17,{animate:false})')
        page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
        page.wait_for_function('window.qaMap && qaMap.getLayer("v3-models") && qa3d.on', timeout=30000)
        page.evaluate('document.querySelector("#v3Help button")?.click()')
        page.wait_for_timeout(1500)

    state = '''() => { const b = document.querySelector(".leaflet-control-3d");
        return { on: qa3d.on, map3d: !!qaMap.getLayer("v3-models"), v3on: document.getElementById("map").classList.contains("v3on"),
                 dragging: qaMap.dragPan.isEnabled(), open: localStorage.getItem("sofia_3d_open"), memo: localStorage.getItem("sofia_3d_memo"),
                 button: !!b && getComputedStyle(b).display !== "none", dot: !!b && b.classList.contains("issue") }; }'''
    page = load()
    open3d(page)
    page.screenshot(path=str(args.shots / '01-3d-open.png'))
    page.evaluate('window.qaBreakClose = true')
    page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
    page.wait_for_timeout(2500)
    checks['after_close'] = page.evaluate(state)
    page.screenshot(path=str(args.shots / '02-closed-after-teardown-failure.png'))
    page.close()
    page = load()
    checks['after_reload'] = page.evaluate(state)
    open3d(page)
    checks['reopened'] = page.evaluate('() => !!(qa3d.on && qaMap && qaMap.getLayer("v3-models"))')
    page.screenshot(path=str(args.shots / '03-reopened.png'))
    browser.close()
server.shutdown()

c, r = checks['after_close'], checks['after_reload']
expected_errors = [e for e in errors if 'qa: teardown broke' in e]
checks['ok'] = {'3d_closed': not c['on'] and not c['map3d'] and not c['v3on'], 'flat_map_drags': c['dragging'],
                'open_mark_cleared': c['open'] is None, 'no_crash_memo': r['memo'] is None and not r['dot'] and r['button'],
                'reopens': checks['reopened'], 'no_other_page_errors': len(errors) == len(expected_errors)}
checks['page'] = str(args.page)
checks['uncaught_teardown_errors'] = len(expected_errors)
print(json.dumps(checks, ensure_ascii=False))
raise SystemExit(0 if all(checks['ok'].values()) else 1)
