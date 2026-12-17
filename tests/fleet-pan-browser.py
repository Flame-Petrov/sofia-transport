"""2D pan and zoom: the vehicle icons and numbers (the fleet canvas) must stay on their vehicles in every frame.

Usage: python tests/fleet-pan-browser.py OUTPUT_DIR [--old]
--old runs HEAD's committed index.html for comparison (no assertions on the new behaviour).

The fleet canvas (dot-canvas.js) sits in the overlay pane, so its picture stays right only while the canvas moves
exactly as far as the camera. Per displayed frame (read after the frame, from a message posted in
requestAnimationFrame) this compares the canvas's real on-screen move since its last picture with the camera's move:
the difference is how far every icon and number shows from its vehicle. A picture at another zoom counts as a stale
zoom frame. The test drags the map with the mouse, wheel-zooms and follows a bus long enough to re-base the overlays.
Screenshots 02 and 03 pan the map with the fleet's frame loop paused: the release before the fix leaves the icons
behind, as in its one stale frame, and the fix keeps them on their vehicles.
"""
import sys, subprocess, json
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import SITE, launch, serve, route_fixture_tiles

out = Path(sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('--') else SITE.parent / 'debug images' / 'fleet-pan')
out.mkdir(parents=True, exist_ok=True)
old = '--old' in sys.argv
style = {
    'version': 8,
    'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14,
                           'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [
        {'id': 'background', 'type': 'background', 'paint': {'background-color': '#eef0f1'}},
        {'id': 'city', 'type': 'fill', 'source': 'street', 'source-layer': 'building', 'paint': {'fill-color': '#c9ccd2'}},
    ]
}
# Test instrument: remember the camera (projected centre) and zoom each fleet picture was drawn at.
DRAW = 'L.DomUtil.setPosition(canvas,map.containerPointToLayerPoint([-pad,-pad]));'
DRAW_HOOK = DRAW + 'canvas.qaTL=L.project(map.getCenter(),map.getZoom());canvas.qaZoom=map.getZoom();'
hooks = """
showReload = () => {};
window.qa = {
  mode:()=>mapMode, following:()=>following, zoomTo:z=>map.setView(map.getCenter(),z,{animate:false}), unfollow:()=>setFollow(false),
  init(){
    map.setView([42.698,23.322],17,{animate:false});
    for(let i=0;i<60;i++){
      const key='qa'+i;
      upsert({key,label:key,type:3,line:String(10+i),shown:String(10+i),hasLine:true,
        color:'#dd2222',bearing:90,speed:30,ts:0,lat:42.698+(i%10-5)*.0006,lon:23.322+(Math.floor(i/10)-3)*.0012});
    }
    render(false);
  },
  move(){
    for(let v of Object.values(vehicles)){
      v.mo={kind:'line',a:v.pos.slice(),b:[v.pos[0],v.pos[1]+.02],dur:60000,t0:Date.now()};
      movingVehicles.add(v);
    }
    lastFull=0;
  },
  point:key=>{const p=map.latLngToContainerPoint(vehicles[key].pos);return [p.x,p.y];},
  canvas:()=>document.querySelector('.veh-dots'),
  // The distance every fleet sprite shows from its vehicle, in CSS px (null: no picture yet). Measured from the
  // canvas's real on-screen position: since its picture, it must have moved exactly as far as the camera.
  error(){
    const c=qa.canvas();
    if(!c||!c.qaTL)return null;
    const z=map.getZoom();
    if(Math.abs(c.qaZoom-z)>1e-9)return {zoom:true,px:Infinity};
    const r=c.getBoundingClientRect(), box=map.getContainer().getBoundingClientRect(), now=L.project(map.getCenter(),z);
    const ex=(r.left-box.left+32)-(c.qaTL.x-now.x), ey=(r.top-box.top+32)-(c.qaTL.y-now.y);
    return {zoom:false,px:Math.hypot(ex,ey)};
  },
  stats:{moveends:0,rebases:0},
  hook(){map.on('moveend',()=>qa.stats.moveends++);map.on('followrefresh',()=>qa.stats.rebases++);},
  record(ms){return new Promise(resolve=>{
    const rows=[], t0=performance.now(), ch=new MessageChannel(), m0=qa.stats.moveends, r0=qa.stats.rebases;
    ch.port1.onmessage=()=>{const e=qa.error();rows.push(e?(e.zoom?-1:e.px):0);};
    function frame(t){
      ch.port2.postMessage(0);
      if(t-t0<ms)return requestAnimationFrame(frame);
      setTimeout(()=>resolve({rows,moveends:qa.stats.moveends-m0,refreshes:qa.stats.rebases-r0}),50);
    }
    requestAnimationFrame(frame);
  })},
  // Illustration: pause the fleet redraw, as in the stale frame, and pan the map by p pixels.
  freezeAndPan(p){qa.frame=flatFleet.frame;flatFleet.frame=()=>{};map.panBy(p,{animate:false});},
  thaw(){flatFleet.frame=qa.frame;flatFleet.changed();}
};
"""

def summary(name, data):
    rows = data['rows']
    off = [r for r in rows if r > 0.5]
    res = {'frames': len(rows), 'stale_frames': len(off),
           'stale_zoom_frames': sum(1 for r in rows if r < 0),
           'max_offset_px': round(max(off, default=0), 1),
           'moveends': data['moveends'], 'refreshes': data['refreshes']}
    print(name, json.dumps(res), flush=True)
    return res

server, base = serve()
with sync_playwright() as pw:
    browser = launch(pw)
    page = browser.new_page(viewport={'width': 1280, 'height': 800}, ignore_https_errors=True)
    errors = []
    page.on('pageerror', lambda e: (errors.append(str(e)), print('ERROR', str(e), flush=True)))
    start = '  // ---------- Start ----------'
    html = subprocess.check_output(['git', '-C', str(SITE), 'show', 'HEAD:index.html']).decode('utf8') if old \
        else (SITE / 'index.html').read_text(encoding='utf8')
    assert start in html and html.count(DRAW) == 1
    html = html.replace(start, hooks + start).replace(DRAW, DRAW_HOOK)
    page.route(base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    page.goto(base + '/', wait_until='domcontentloaded')
    page.wait_for_function('window.qa && qa.mode() && !qa.mode().includes("loading")', timeout=22000)
    assert page.evaluate('qa.mode()') == 'vector map', page.evaluate('qa.mode()')
    page.add_style_tag(content='#loader { display: none !important; }')
    page.evaluate('qa.init()')
    page.evaluate('qa.hook()')
    page.wait_for_timeout(1200)
    page.screenshot(path=str(out / '01-start.png'))
    assert page.evaluate('qa.canvas() && qa.canvas().qaTL') is not None, 'no fleet picture drawn'
    # Illustration of one stale frame: the map moved 260 px, the fleet picture did not.
    page.evaluate('qa.freezeAndPan([260,-90])')
    page.wait_for_timeout(400)
    page.screenshot(path=str(out / '02-pan-with-frame-loop-paused.png'))
    page.evaluate('qa.thaw()')
    page.wait_for_timeout(400)
    page.screenshot(path=str(out / '03-redrawn.png'))

    def drag(dx, dy, steps=24):
        page.mouse.move(640, 400)
        page.mouse.down()
        for i in range(1, steps + 1):
            page.mouse.move(640 + dx * i / steps, 400 + dy * i / steps)
            page.wait_for_timeout(16)
        page.mouse.up()

    results = {}
    # 1. Mouse drags with parked vehicles: only the pan moves the fleet.
    page.evaluate('window.qaRec = qa.record(2600), 0')
    drag(-360, 140)
    page.wait_for_timeout(300)
    drag(300, -240)
    results['drag_parked'] = summary('drag (parked buses)', page.evaluate('qaRec'))
    # 2. The same with moving vehicles, which redraw the fleet on their own.
    page.evaluate('qa.move()')
    page.wait_for_timeout(600)
    page.evaluate('window.qaRec = qa.record(2600), 0')
    drag(-420, -160)
    page.wait_for_timeout(300)
    drag(380, 200)
    results['drag_moving'] = summary('drag (moving buses)', page.evaluate('qaRec'))
    # 3. Wheel zoom: a stale zoom frame scales nothing, so the sprites show at the old zoom's places.
    page.evaluate('window.qaRec = qa.record(1800), 0')
    page.mouse.move(500, 300)
    for _ in range(3):
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(80)
    results['wheel_zoom'] = summary('wheel zoom', page.evaluate('qaRec'))
    page.wait_for_timeout(800)
    # 4. Follow a moving bus long enough for followrefresh to re-base the overlays (every 250+ px of pan).
    x, y = page.evaluate("qa.point('qa35')")
    page.mouse.click(x, y)
    page.wait_for_selector('.veh-pop', timeout=4000)
    page.locator('#follow').click()
    page.wait_for_function('qa.following()')
    page.wait_for_timeout(2500)
    page.evaluate('qa.zoomTo(19)')
    page.wait_for_timeout(1500)
    results['follow'] = summary('follow', page.evaluate('qa.record(6000)'))
    page.evaluate('qa.unfollow()')
    page.wait_for_timeout(800)
    page.screenshot(path=str(out / '04-after-tests.png'))
    (out / ('results-old.json' if old else 'results.json')).write_text(json.dumps(results, indent=1))
    if not old:
        for k, r in results.items():
            assert r['stale_frames'] == 0 and r['stale_zoom_frames'] == 0, (k, r)
    assert not errors, errors
    browser.close()
server.shutdown()
print('ok')
