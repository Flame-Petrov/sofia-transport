"""Check that the 3D ground-shadow pass leaves MapLibre's tile clipping intact.

MapLibre clips fill and line layers to their tiles with stencil masks, drawn once and reused by the next layer of the
same source. The shadow pass (shadows.js) clears and writes the stencil. This check puts two line layers of one GeoJSON
source directly under and over the tree layer, which casts shadows, and counts the upper line's red pixels with
shadows on and off. They must match.

Usage: python tests/stencil-shadows-browser.py OUTPUT_DIR [--page FILE]
Needs the Python 3.12 venv in old/osm-work (Playwright, Pillow) and Chrome.
"""
import argparse
import io
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright
from browser_support import launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', type=Path)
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
CAMERA = [23.3219, 42.6935, 16.6, 50, 0]
HOOKS = "showReload=()=>{}; window.qaMode=()=>mapMode; window.qaFlat=map; window.qaView=view3d; window.qaShadows=shadows;\n"

def red_pixels(png):
    image = Image.open(io.BytesIO(png)).convert('RGB')
    return sum(1 for r, g, b in image.get_flattened_data() if r > 200 and g < 60 and b < 60)

with sync_playwright() as pw:
    browser = launch(pw)
    page = browser.new_page(viewport={'width': 1100, 'height': 700})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    html = (args.page or root / 'index.html').read_text(encoding='utf-8').replace('m3=vectorMap;', 'm3=window.qaMap=vectorMap;')
    start = '  // ---------- Start ----------'
    html = html.replace(start, HOOKS + start)
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    page.add_init_script("""for (const [k, v] of Object.entries({sofia_3d_help_seen: '1', sofia_3d_building_textures: '1',
        sofia_3d_house_designs: '1', sofia_3d_daylight: '1', sofia_3d_shadows: '1'})) localStorage.setItem(k, v);""")
    page.set_default_timeout(30000)
    page.goto(base + '/?daytime=10:30', wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"', timeout=90000)
    page.evaluate('c => qaFlat.setView([c[1], c[0]], 17, {animate:false})', CAMERA)
    page.evaluate('() => { try { qaView.open(); } catch (e) { console.warn("open threw", e.message); } }')
    page.wait_for_function('window.qaMap && qaMap.getLayer("v3-trees")')
    page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:c[3], bearing:c[4]})', CAMERA)
    page.wait_for_timeout(5000)
    # The style as shipped: a custom layer followed by a tile-clipped layer (fill, line) of the same source as the
    # last clipped layer before it is where release 114 lost pixels.
    exposed = page.evaluate('''() => {
      const order = qaMap.getLayersOrder(), out = [];
      let lastSource = null, custom = null;
      for (const id of order) {
        const l = qaMap.getLayer(id), clipped = l.type === 'fill' || l.type === 'line';
        if (l.type === 'custom') { custom = id; continue; }
        if (!clipped) continue;
        if (custom && l.source === lastSource && qaMap.getLayoutProperty(id, 'visibility') !== 'none') out.push(custom + ' -> ' + id + ' (' + l.source + ')');
        lastSource = l.source; custom = null;
      }
      return out;
    }''')
    print('clipped layers after a custom layer that reuse the previous masks:', exposed or 'none')
    page.evaluate('''() => {
      const c = qaMap.getCanvas(), w = c.clientWidth, h = c.clientHeight, lines = [];
      for (let k = 0; k < 5; k++) { const y = h * (0.35 + 0.1 * k), a = qaMap.unproject([40, y]), b = qaMap.unproject([w - 40, y]);
        lines.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[a.lng, a.lat], [b.lng, b.lat]] } }); }
      qaMap.addSource('qa-clip', { type: 'geojson', data: { type: 'FeatureCollection', features: lines } });
      const order = qaMap.getLayersOrder(), i = order.indexOf('v3-trees');
      qaMap.addLayer({ id: 'qa-under', type: 'line', source: 'qa-clip', paint: { 'line-color': '#2050ff', 'line-width': 2 } }, 'v3-trees');
      qaMap.addLayer({ id: 'qa-over', type: 'line', source: 'qa-clip', paint: { 'line-color': '#ff0000', 'line-width': 5 } }, order[i + 1]);
      window.qaOrder = qaMap.getLayersOrder().slice(i - 1, i + 3);
    }''')
    print('order around the trees:', page.evaluate('qaOrder'))
    page.wait_for_timeout(2500)
    counts = {}
    for state in ('on', 'off', 'on'):
        page.evaluate('on => { qaShadows.setEnabled(on); qaMap.triggerRepaint(); }', state == 'on')
        page.wait_for_timeout(1200)
        strength = page.evaluate('qaShadows.strength(qaMap)')
        shot = page.screenshot()
        counts.setdefault(state, []).append(red_pixels(shot))
        (args.shots / f'shadows-{state}-{len(counts[state])}.png').write_bytes(shot)
        print(f'shadows {state} (strength {strength:.2f}): red pixels of the line over the trees {counts[state][-1]}')
    on, off = min(counts['on']), counts['off'][0]
    assert off > 2000, ('the red line did not draw', off)
    assert on >= off * 0.97, ('the shadow pass clipped the line drawn after it', on, off)
    assert not errors, errors
    print('OK: the line over the shadowing layer keeps its pixels (on %d / off %d)' % (on, off))
    browser.close()
