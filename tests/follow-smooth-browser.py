"""Flat vehicle Follow smoothness: the map canvas, its CSS offset and the overlays must show one camera every frame.

Usage: python tests/follow-smooth-browser.py OUTPUT_DIR [--old]
--old runs HEAD's committed index.html for comparison (no assertions on the new behaviour).

Per displayed frame (read after the frame, from a message posted in requestAnimationFrame) it records the map
canvas's CSS offset, the camera MapLibre last drew against the viewport camera, the number of MapLibre renders,
the camera's step and where the followed bus is on screen. It then forces a 40 m path replan and folds the panel
(a 300+ px inset change), drags the map to end Follow, switches the followed bus and toggles 3D while following.
"""
import sys, subprocess, json
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import SITE, launch, serve, route_fixture_tiles

out = Path(sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('--') else SITE.parent / 'debug images' / 'follow-smooth')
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
hooks = """
showReload = () => {};
window.qa = {
  mode:()=>mapMode, tilted:()=>view3d.on, following:()=>following, selectedKey:()=>selected && selected.d.key,
  init(){
    map.setView([42.698,23.322],18,{animate:false});
    for(let i=0;i<60;i++){
      const key='qa'+i;
      upsert({key,label:key,type:3,line:String(10+i),shown:String(10+i),hasLine:true,
        color:'#dd2222',bearing:90,speed:30,ts:0,lat:42.698+(i%10-5)*.0004,lon:23.322+(Math.floor(i/10)-3)*.0008});
    }
    render(false);
  },
  move(){
    for(let v of Object.values(vehicles)){
      v.mo={kind:'line',a:v.pos.slice(),b:[v.pos[0],v.pos[1]+.005],dur:30000,t0:Date.now()};
      movingVehicles.add(v);
    }
    lastFull=0;
  },
  point:key=>{const p=map.latLngToContainerPoint(vehicles[key].pos);return [p.x,p.y];},
  // a replanned path that starts 40 m ahead of the icon (no teleport)
  jump(){const v=selected;v.mo={kind:'line',a:[v.pos[0],v.pos[1]+.00049],b:[v.pos[0],v.pos[1]+.0055],dur:30000,t0:Date.now()};movingVehicles.add(v);},
  surfaceCss:()=>map.surface.style.transform||'', zoom:()=>map.getZoom(),
  fold(){const p=document.getElementById('panel');setFolded(!p.classList.contains('folded'),true);return followPanelLeftInset;},
  switchTo(key){select(vehicles[key]);},
  stats:{renders:0,moveends:0,refreshes:0,glAt:null,glZ:0},
  hook(){
    const s=qa.stats;
    vectorMap.on('render',()=>{s.renders++;s.glAt=vectorMap.getCenter();s.glZ=vectorMap.getZoom()+1;});
    map.on('moveend',()=>s.moveends++);
    map.on('followrefresh',()=>s.refreshes++);
  },
  record(ms,act){return new Promise(resolve=>{
    const s=qa.stats, rows=[], t0=performance.now(), ch=new MessageChannel();
    let renders=s.renders, moveends=s.moveends, refreshes=s.refreshes, prev=null, last=t0;
    ch.port1.onmessage=()=>{
      const z=map.getZoom(), vp=L.project(map.getCenter(),z);
      const m=/translate3d\\(([-\\d.e]+)px,\\s*([-\\d.e]+)px/.exec(map.surface.style.transform||'');
      const css=m?[+m[1],+m[2]]:[0,0];
      let mis=null;
      if(s.glAt && Math.abs(s.glZ-z)<1e-6){const g=L.project(L.latLng(s.glAt.lat,s.glAt.lng),z);
        mis=Math.hypot(css[0]-(g.x-vp.x),css[1]-(g.y-vp.y));}
      const icon=selected&&selected.pos?map.latLngToContainerPoint(selected.pos):null;
      rows.push({dt:performance.now()-last,css:Math.hypot(css[0],css[1]),mis,renders:s.renders-renders,
        step:prev?Math.hypot(vp.x-prev.x,vp.y-prev.y):0,icon:icon?[icon.x,icon.y]:null});
      last=performance.now();renders=s.renders;prev=vp;
    };
    function frame(t){
      if(act){qa[act]();act=null;}
      ch.port2.postMessage(0);
      if(t-t0<ms)return requestAnimationFrame(frame);
      setTimeout(()=>resolve({rows,moveends:s.moveends-moveends,refreshes:s.refreshes-refreshes}),50);
    }
    requestAnimationFrame(frame);
  })}
};
"""

def summary(name, data):
    rows = data['rows']
    mis = [r['mis'] for r in rows if r['mis'] is not None]
    steps = sorted(r['step'] for r in rows)
    icon = [r['icon'] for r in rows if r['icon']]
    wobble = max((abs(b[0]-a[0]) + abs(b[1]-a[1]) for a, b in zip(icon, icon[1:])), default=0)
    res = {
        'frames': len(rows),
        'css_offset_frames': sum(1 for r in rows if r['css'] > 0.01),
        'mismatch_frames': sum(1 for m in mis if m > 0.05),
        'mismatch_max_px': round(max(mis, default=0), 2),
        'multi_render_frames': sum(1 for r in rows if r['renders'] > 1),
        'render_frames': sum(1 for r in rows if r['renders'] > 0),
        'step_max_px': round(steps[-1], 2) if steps else 0,
        'step_median_px': round(steps[len(steps)//2], 3) if steps else 0,
        'icon_wobble_px': round(wobble, 2),
        'moveends': data['moveends'], 'refreshes': data['refreshes'],
    }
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
    assert start in html
    html = html.replace(start, hooks + start)
    page.route(base + '/', lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    page.goto(base + '/', wait_until='domcontentloaded')
    page.wait_for_function('window.qa && qa.mode() && !qa.mode().includes("loading")', timeout=22000)
    assert page.evaluate('qa.mode()') == 'vector map', page.evaluate('qa.mode()')
    page.evaluate('qa.init()')
    page.evaluate('qa.hook()')
    page.evaluate('qa.move()')
    page.wait_for_timeout(800)
    x, y = page.evaluate("qa.point('qa35')")
    page.mouse.click(x, y)
    page.wait_for_selector('.veh-pop', timeout=4000)
    page.locator('#follow').click()
    page.wait_for_function('qa.following()')
    page.wait_for_timeout(2500)   # the flight to the bus and the first glide
    page.screenshot(path=str(out / '01-following.png'))
    results = {'follow': summary('follow', page.evaluate('qa.record(4000)'))}
    results['replan'] = summary('replan', page.evaluate("qa.record(1500,'jump')"))
    results['inset'] = summary('inset', page.evaluate("qa.record(1500,'fold')"))
    page.evaluate('qa.fold()')
    page.wait_for_timeout(1200)
    page.screenshot(path=str(out / '02-after-replan-and-inset.png'))
    # switch the followed bus
    page.evaluate("qa.switchTo('qa12')")
    page.wait_for_timeout(2500)
    results['switch'] = summary('switch', page.evaluate('qa.record(2000)'))
    assert page.evaluate('qa.following() && qa.selectedKey()') == 'qa12'
    page.screenshot(path=str(out / '03-switched.png'))
    # wheel zoom while following: the camera pauses for the gesture and Follow stays on
    z0 = page.evaluate('qa.zoom()')
    page.mouse.move(640, 420)
    for _ in range(3):
        page.mouse.wheel(0, 120)
        page.wait_for_timeout(60)
    page.wait_for_timeout(1500)
    z1 = page.evaluate('qa.zoom()')
    results['wheel_zoom'] = {'before': round(z0, 2), 'after': round(z1, 2), 'following': page.evaluate('qa.following()')}
    print('wheel zoom', results['wheel_zoom'], flush=True)
    results['after_zoom'] = summary('after zoom', page.evaluate('qa.record(1500)'))
    # 3D and back while following
    page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
    page.wait_for_function('qa.tilted()', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=str(out / '04-3d-following.png'))
    assert page.evaluate('qa.following()')
    page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
    page.wait_for_function('!qa.tilted()', timeout=15000)
    page.wait_for_timeout(2500)
    assert page.evaluate('qa.following()')
    results['flat_again'] = summary('flat again', page.evaluate('qa.record(2000)'))
    page.screenshot(path=str(out / '05-flat-again.png'))
    # drag to break Follow
    page.mouse.move(640, 300)
    page.mouse.down()
    for i in range(1, 16):
        page.mouse.move(640 - i * 10, 300 + i * 4)
        page.wait_for_timeout(16)
    page.mouse.up()
    page.wait_for_timeout(800)
    results['drag_ends_follow'] = not page.evaluate('qa.following()')
    print('drag ends follow', results['drag_ends_follow'])
    css_after = page.evaluate("qa.surfaceCss()")
    print('surface transform after drag', css_after)
    page.screenshot(path=str(out / '06-after-drag.png'))
    (out / ('results-old.json' if old else 'results.json')).write_text(json.dumps(results, indent=1))
    if not old:
        for k in ('follow', 'replan', 'inset', 'switch', 'after_zoom', 'flat_again'):
            r = results[k]
            assert r['css_offset_frames'] == 0, (k, r)
            assert r['mismatch_frames'] == 0, (k, r)
            assert r['multi_render_frames'] == 0, (k, r)
        assert results['follow']['moveends'] == 0, results['follow']
        assert results['replan']['step_max_px'] < 8, results['replan']
        assert results['inset']['step_max_px'] < 30, results['inset']
        assert results['drag_ends_follow']
        assert results['wheel_zoom']['after'] < results['wheel_zoom']['before'] - 0.3 and results['wheel_zoom']['following'], results['wheel_zoom']
    assert not errors, errors
    browser.close()
server.shutdown()
print('ok')
