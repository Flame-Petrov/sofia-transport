"""Check the 3D debug HUD and the 3D lifecycle: repeated 2D <-> 3D round trips must not grow listeners or layers.

Usage: python tests/debug-hud-browser.py OUTPUT_DIR [--page FILE] [--baseline]
  --page FILE   the built page to load (default: index.html of this repository)
  --baseline    only the lifecycle and diagnostics part, for a build without the HUD (for example the previous
                commit's index.html, saved with `git show HEAD:index.html > old.html`)
Needs the Python 3.12 venv in old/osm-work (Playwright) and Chrome. Writes numbered screenshots to OUTPUT_DIR.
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
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]
server, base = serve(root)
style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14,
                           'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#e9ebe6'}},
        {'id': 'city', 'type': 'fill', 'source': 'street', 'source-layer': 'building', 'paint': {'fill-color': 'hsl(40,20%,80%)'}},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height']}}]}
CAMERA = [23.3328, 42.6958, 17.0, 60, 150]   # Alexander Nevsky Cathedral: walls, houses, a landmark, trees
HOOKS = """
showReload=()=>{};   // the fixture feed answers 503: no reload dialog over the map
window.qaMode=()=>mapMode; window.qaFlat=map; window.qaView=view3d; window.qaBudget=renderBudget;
window.qaHud=typeof debug3d!=='undefined'?debug3d:null;
window.qaMaterials=typeof buildingMaterials!=='undefined'?buildingMaterials:null;
window.qaFleet=()=>{
  for(let i=0;i<40;i++){
    const key='qa'+i;
    upsert({key,label:key,type:3,line:String(10+i),shown:String(10+i),hasLine:true,color:'#dd2222',bearing:90,speed:30,ts:0,
      lat:42.6958+(i%8-4)*.0004,lon:23.3328+(Math.floor(i/8)-2)*.0008});
  }
  render(false);
  for(let v of Object.values(vehicles)){
    v.mo={kind:'line',a:v.pos.slice(),b:[v.pos[0],v.pos[1]+.003],dur:120000,t0:Date.now()};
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
    assert start in html
    html = html.replace(start, HOOKS + start)
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    # Detailed buildings, daylight with shadows at 10:30, Diagnostics open (it calls view3d.diagRows on every open)
    page.add_init_script("""for (const [k, v] of Object.entries({sofia_3d_help_seen: '1', sofia_diag_open: '1', sofia_3d_building_textures: '1',
        sofia_3d_house_designs: '1', sofia_3d_daylight: '1', sofia_3d_shadows: '1'})) localStorage.setItem(k, v);""")
    page.set_default_timeout(30000)
    page.goto(base + '/?debug3d=1&daytime=10:30', wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"')
    page.evaluate('qaFlat.setView([42.6958,23.3328],17,{animate:false}); qaFleet()')
    shot_no = [0]

    def shoot(name):
        shot_no[0] += 1
        path = args.shots / f'{shot_no[0]:02d}-{name}.png'
        page.screenshot(path=str(path))
        return path

    def open3d():
        err = page.evaluate('() => { try { qaView.open(); return null; } catch (e) { return String(e); } }')
        if err: errors.append('open: ' + err)
        page.wait_for_function('window.qaMap && qaView.on && qaMap.getLayer("v3-models")')
        page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:c[3], bearing:c[4]})', CAMERA)
        page.wait_for_timeout(3500)

    def close3d():
        page.evaluate('qaView.close("test", true)')
        page.wait_for_function('!qaView.on')
        page.wait_for_timeout(300)

    LIFE = """() => ({
        listeners: Object.values(qaMap._listeners || {}).reduce((n, a) => n + a.length, 0),
        custom: qaMap.getLayersOrder().filter(id => qaMap.getLayer(id).type === 'custom').length,
        landmarkLayers: qaMaterials && qaMaterials.landmarkLayerCount ? qaMaterials.landmarkLayerCount(qaMap) : null })"""

    # ---- lifecycle: five round trips ----
    open3d()
    rows = page.evaluate('() => { try { return qaView.diagRows().map(r => r[0]); } catch (e) { return String(e); } }')
    trips = []
    for i in range(5):
        in3d = page.evaluate(LIFE)
        close3d()
        flat = page.evaluate(LIFE)
        trips.append((in3d, flat))
        print(f'round trip {i + 1}: 3D {in3d} · 2D {flat}', flush=True)
        open3d()
    first, last = trips[0], trips[-1]
    print('diagnostics rows:', rows)
    print('page errors:', errors[:5])
    if args.baseline:
        shoot('baseline-3d')
        raise SystemExit(0)
    assert not errors, errors
    assert '2D map while open' not in rows, rows
    assert last[1]['listeners'] == first[1]['listeners'], ('listeners grow in 2D', trips)
    assert last[0]['listeners'] == first[0]['listeners'], ('listeners grow in 3D', trips)
    assert all(t[0]['landmarkLayers'] == 1 and t[1]['landmarkLayers'] == 0 for t in trips), trips
    assert all(t[1]['custom'] == 0 for t in trips), trips

    # ---- the HUD ----
    page.wait_for_function('document.querySelector(".d3hud") && !document.querySelector(".d3hud").hidden && /GPU/.test(document.querySelector(".d3hud pre").textContent)')
    page.wait_for_timeout(1500)

    def hud():
        text = page.evaluate('document.querySelector(".d3hud pre").textContent')
        passes = {m[1]: (int(m[2]), m[3]) for m in re.finditer(r'^(facades|houses|landmarks|metro-roofs|roads|trees|vehicles|shadows|maplibre)\s+(\d+)\s+(\S+)', text, re.M)}
        cpu = {m[1].strip(): int(m[2]) for m in re.finditer(r'^(advanceVehicles|buildVeh \+ setData|number overlay|building query|building rebuild)\s+\S+\s+(\d+)', text, re.M)}
        caches = re.search(r'custom layers (\d+)', text)
        return text, passes, cpu, int(caches[1])

    text, passes, cpu, live = hud()
    print(text)
    shoot('hud-all-on')
    assert re.search(r'FPS \d', text) and 'WebGL' in text and 'landmark layers 1' in text, text
    assert live == page.evaluate(LIFE)['custom'], (live, page.evaluate(LIFE))
    for p in ('facades', 'houses', 'landmarks', 'roads', 'trees', 'vehicles', 'shadows', 'maplibre'):
        assert passes[p][0] > 0, (p, passes)

    def box(key):
        return f'[...document.querySelectorAll(".d3hud-controls label")].find(l => l.textContent.trim() === {key!r}).querySelector("input")'

    def switch(label, on):
        page.evaluate(f'b => {{ const box = {box(label)}; if (box.checked !== b) box.click(); }}', on)
        page.wait_for_timeout(1200)

    for label, pass_names in [('Textured walls', ['facades']), ('House models', ['houses']), ('Landmarks & metro roofs', ['landmarks']),
                              ('Custom roads', ['roads']), ('Trees', ['trees']), ('3D vehicle models', ['vehicles'])]:
        marks = lambda: [int(x) for x in re.search(r'walled (\d+) · modelled (\d+)', hud()[0]).groups()]
        before = marks()
        switch(label, False)
        text, passes, cpu, _ = hud()
        for p in pass_names:
            assert passes[p][0] == 0, (label, p, passes)
        # a layer that stops drawing gives its buildings their extrusion back, and marks them again when it resumes
        if label in ('Textured walls', 'House models'):
            i = 0 if label == 'Textured walls' else 1
            off = marks()
            print(f'{label}: marked {before[i]} -> off {off[i]}', flush=True)
            assert before[i] > 0 and off[i] == 0, (label, before, off)
        print(f'off: {label} -> ' + ', '.join(f'{k} {v[0]}' for k, v in passes.items()), flush=True)
        if label == 'Textured walls':
            shoot('walls-off')
        switch(label, True)
        if label in ('Textured walls', 'House models'):
            page.wait_for_timeout(1000)
            again = marks()
            assert again[i] > 0, (label, again)

    switch('Base building extrusions', False)
    assert page.evaluate('qaMap.getPaintProperty("blocks-material", "fill-extrusion-opacity")') == 0
    shoot('extrusions-off')
    switch('Base building extrusions', True)
    assert page.evaluate('qaMap.getPaintProperty("blocks-material", "fill-extrusion-opacity")') == 1

    # Vehicles drawn as 3D models skip the v3-veh source: the menu's model switch puts them back on it as labels.
    page.evaluate('document.querySelector("#v3VehicleModels").click()')
    page.evaluate('() => { const s = qaMap.getSource("v3-veh"), set = s.setData.bind(s); window.qaSets = 0; s.setData = d => { qaSets++; return set(d); }; }')
    page.wait_for_timeout(1500)
    on_sets = page.evaluate('qaSets')
    switch('15 Hz vehicle setData', False)
    page.evaluate('qaSets = 0'); page.wait_for_timeout(1500)
    off_sets = page.evaluate('qaSets')
    switch('15 Hz vehicle setData', True)
    page.evaluate('document.querySelector("#v3VehicleModels").click()')
    print('v3-veh setData calls in 1.5 s: on', on_sets, '· off', off_sets)
    assert on_sets > 0 and off_sets == 0, (on_sets, off_sets)

    switch('Line-number overlay', False)
    text, passes, cpu, _ = hud()
    assert cpu['number overlay'] == 0, cpu
    shoot('overlay-off')
    switch('Line-number overlay', True)
    text, passes, cpu, _ = hud()
    assert cpu['number overlay'] > 0, cpu

    switch('Lock DPR at max', True)
    assert page.evaluate('qaBudget.locked'), 'DPR lock'
    switch('Lock DPR at max', False)

    for value, expect in [('max', 'max'), ('1', '1')]:
        page.select_option('.d3hud-controls select', value)
        page.wait_for_timeout(800)
        text = hud()[0]
        m = re.search(r'façade anisotropy (\S+) / max (\d+)', text)
        print('anisotropy', value, '->', m and m.group(0))
        if m:
            assert m[1] == (m[2] if expect == 'max' else expect), m.group(0)
    page.select_option('.d3hud-controls select', '0')
    page.wait_for_timeout(800)
    m = re.search(r'façade anisotropy (\S+) / max (\d+)', hud()[0])
    print('anisotropy default ->', m and m.group(0))
    if m: assert m[1] == str(min(16, int(m[2]))), m.group(0)   # desktop default: up to 16

    # Shift+D: off resets the switches, on again shows the HUD
    switch('Trees', False)
    page.keyboard.press('Shift+D')
    page.wait_for_timeout(400)
    assert page.evaluate('document.querySelector(".d3hud").hidden && !qaHud.active'), 'Shift+D hides'
    assert page.evaluate(box('Trees') + '.checked'), 'switches reset'
    page.keyboard.press('Shift+D')
    page.wait_for_timeout(1500)
    assert page.evaluate('!document.querySelector(".d3hud").hidden && qaHud.active'), 'Shift+D shows'
    shoot('hud-shift-d-again')
    close3d()
    assert page.evaluate('document.querySelector(".d3hud").hidden && !qaHud.active && !qaBudget.locked'), 'closing 3D hides the HUD'
    shoot('flat-after-close')
    assert not errors, errors
    print('OK: debug HUD and 3D lifecycle checks passed')
    browser.close()
