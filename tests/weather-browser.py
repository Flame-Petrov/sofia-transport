"""Check Live weather soft shaders, precipitation layer order, HUD pass and 3D lifecycle in Chrome.

Usage: python tests/weather-browser.py OUTPUT_DIR [--standalone] [--phone]
Needs the Python 3.12 venv in old/osm-work (Playwright) and Chrome.
"""
import argparse
import re
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import launch, newest_release, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--standalone', action='store_true', help='Use the numbered release instead of index.html')
parser.add_argument('--phone', action='store_true', help='390 x 844 at device pixel ratio 3')
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]
CAMERA = [23.3328, 42.6958, 17.0, 60, 150]   # Alexander Nevsky Cathedral: city shells, roads, trees, landmark, vehicles

server, base = serve(root)
style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14,
                           'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#e9ebe6'}},
        {'id': 'city', 'type': 'fill', 'source': 'street', 'source-layer': 'building', 'paint': {'fill-color': 'hsl(40,20%,80%)'}},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height']}}]}

HOOKS = """
showReload=()=>{};
window.qaMode=()=>mapMode; window.qaFlat=map; window.qaView=view3d;
window.qaWeather=weather; window.qaDay=daylight; window.qaParticles=weatherParticles;
window.qaFleet=()=>{
  for(let i=0;i<16;i++){
    const key='qa'+i;
    upsert({key,label:key,type:i%3===0?0:3,line:String(10+i),shown:String(10+i),hasLine:true,color:i%2?'#dd2222':'#1a73e8',
      bearing:120,speed:24,ts:0,lat:42.6958+(i%4-1.5)*.00045,lon:23.3328+(Math.floor(i/4)-1.5)*.00075});
  }
  render(false);
};
"""

with sync_playwright() as pw:
    browser = launch(pw)
    size = {'width': 390, 'height': 844} if args.phone else {'width': 1280, 'height': 800}
    ctx = browser.new_context(viewport=size, device_scale_factor=3 if args.phone else 1, has_touch=args.phone, is_mobile=args.phone)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'api/v1' not in m.text and '503' not in m.text else None)
    source_page = newest_release() if args.standalone else root / 'index.html'
    html = source_page.read_text(encoding='utf-8')
    html = html.replace('m3=vectorMap;', 'm3=window.qaMap=vectorMap;')
    start = '  // ---------- Start ----------'
    assert start in html
    html = html.replace(start, HOOKS + start)
    page.route(lambda url: url.split('?')[0] == base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    page.route('https://api.open-meteo.com/**', lambda r: r.fulfill(json={
        'current_units': {'wind_speed_10m': 'ms'},
        'current': {'weather_code': 61, 'cloud_cover': 88, 'precipitation': 0.8, 'rain': 0.8, 'snowfall': 0,
                    'visibility': 6200, 'wind_speed_10m': 3.1, 'wind_direction_10m': 280, 'temperature_2m': 8.4, 'relative_humidity_2m': 84}
    }))
    route_fixture_tiles(page)
    page.add_init_script("""for (const [k, v] of Object.entries({sofia_3d_help_seen: '1', sofia_3d_building_textures: '1',
        sofia_3d_house_designs: '1'})) localStorage.setItem(k, v);""")
    page.set_default_timeout(30000)
    page.goto(base + '/?debug3d=1', wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"')
    page.evaluate('qaFlat.setView([42.6958,23.3328],17,{animate:false}); qaFleet()')

    # Live weather is off by default and persists when switched on
    assert page.evaluate('!qaWeather.enabled() && !document.querySelector("#v3Weather").checked')
    page.evaluate('qaView.open()')
    page.wait_for_function('window.qaMap && qaView.on && qaMap.getLayer("v3-weather") && qaMap.getLayer("v3-stops")')
    page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:c[3], bearing:c[4]})', CAMERA)
    page.wait_for_timeout(3000)

    # Layer ordering: precipitation sits above 3D vehicle models and strictly below transit stop icons & line badges
    order = page.evaluate('qaMap.getLayersOrder()')
    assert order.index('v3-models') < order.index('v3-weather') < order.index('v3-stops'), order
    assert page.evaluate('!!document.querySelector(".v3-vehicle-numbers")')

    # Toggle menu switch on -> reads mocked Open-Meteo Sofia weather and saves sofia_3d_weather = '1'
    page.evaluate('document.querySelector("#v3Weather").click()')
    page.wait_for_function('qaWeather.enabled() && /8°C/.test(document.querySelector("#v3WeatherStatus").textContent)')
    assert page.evaluate('localStorage.getItem("sofia_3d_weather") === "1"')

    def hud_weather_draws():
        page.wait_for_timeout(700)
        text = page.evaluate('document.querySelector(".d3hud pre").textContent')
        m = re.search(r'^weather\s+(\d+)', text, re.M)
        return int(m[1]) if m else -1

    # Capture screenshots and verify particle pass sleep/wake across presets
    for preset, expect_particles in [('clear', False), ('overcast', False), ('fog', False), ('rain', True), ('snow', True)]:
        page.evaluate('k => { qaDay.setEnabled(false); qaWeather.preview(k); qaMap.triggerRepaint(); }', preset)
        page.wait_for_timeout(1200)
        draws = hud_weather_draws()
        print(f'preset {preset}: weather draws={draws}, summary={page.evaluate("qaWeather.summary()")}', flush=True)
        assert (draws > 0) == expect_particles, (preset, draws)
        page.screenshot(path=str(args.shots / f'weather-{preset}.png'))

    # Combined rain + night (21:00 Sofia time): wet street lamp sheen + lit windows + subtle night rain
    page.evaluate('() => { qaDay.setEnabled(true); qaDay.preview(21 * 60); qaWeather.preview("rain"); qaMap.triggerRepaint(); }')
    page.wait_for_timeout(1200)
    assert hud_weather_draws() > 0
    page.screenshot(path=str(args.shots / 'weather-rain-night-2100.png'))

    # 3D -> 2D -> 3D lifecycle teardown check: no custom layers or listeners leak
    for _ in range(2):
        page.evaluate('qaView.close("test", true)')
        page.wait_for_function('!qaView.on')
        assert page.evaluate('qaMap.getLayersOrder().filter(id => qaMap.getLayer(id).type === "custom").length') == 0
        page.evaluate('qaView.open()')
        page.wait_for_function('qaView.on && qaMap.getLayer("v3-weather")')
        page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:c[3], bearing:c[4]})', CAMERA)
        page.wait_for_timeout(1000)

    assert not errors, errors
    print('OK: Live weather shaders, layer ordering and 3D lifecycle verified')
    browser.close()
server.shutdown()
