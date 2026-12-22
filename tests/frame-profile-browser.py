"""Repeatable desktop performance smoke test. Use --cpu for WebGL disabled, --baseline [--rev=HEAD] for an older page."""
import sys, subprocess, base64
from playwright.sync_api import sync_playwright
from browser_support import SITE, launch, serve, route_fixture_tiles
style = {
    'version': 8,
    'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14,
                           'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [
        {'id': 'background', 'type': 'background', 'paint': {'background-color': '#eef0f1'}},
        {'id': 'city', 'type': 'fill', 'source': 'street', 'source-layer': 'building'},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building',
         'paint': {'fill-extrusion-height': ['get','render_height']}}
    ]
}
server, base = serve()
cpu = '--cpu' in sys.argv
hooks = """
showReload = () => {};
window.qa = {
  map, testPoint:()=>map.latLngToContainerPoint(vehicles.qa65.pos),info:()=>[selected?.d.key,renderBudget.software,renderBudget.level,vectorMap?.getPixelRatio(),appErrors.count,appErrors.last],
  mode:()=>mapMode, tilted:()=>view3d.on, init(){
    map.setView([42.698,23.322],16,{animate:false});
    for(let i=0;i<120;i++){
      const key='qa'+i;
      upsert({key,label:key,type:3,line:String(10+i),shown:String(10+i),hasLine:true,
        color:'#dd2222',bearing:90,speed:30,ts:0,lat:42.698+(i%10-5)*.0008,lon:23.322+(Math.floor(i/10)-6)*.0015});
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
  measure(){return new Promise(resolve=>{
    let t0=performance.now(), prev=t0,d=[];
    function frame(t){
      if(t>prev)d.push(t-prev);
      prev=t;
      if(t-t0<3200)return requestAnimationFrame(frame);
      d.sort((a,b)=>a-b);
      resolve({fps:Math.round(d.length*1000/(t-t0)),p95:Math.round(d[Math.floor(d.length*.95)]),
        canvases:document.querySelectorAll('canvas.maplibregl-canvas').length,markers:document.querySelectorAll('.leaflet-marker-icon').length})
    }
    requestAnimationFrame(frame)
  })}
};
"""
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome',args=['--disable-webgl']) if cpu else launch(pw)
    page = browser.new_page(viewport={'width':1280,'height':800},ignore_https_errors=True,bypass_csp=True)   # it adds hooks to the app's script
    errors=[]
    page.on('pageerror', lambda e: (errors.append(str(e)),print('ERROR',str(e),flush=True)))
    page.on('console',lambda msg: print(msg.text[:160]) if msg.type=='error' and 'Failed to load' not in msg.text else None)
    start='  // ---------- Start ----------'
    if '--baseline' in sys.argv:
        rev=next((x.split('=',1)[1] for x in sys.argv if x.startswith('--rev=')),'054d15d')   # --rev=HEAD: the last commit
        html=subprocess.check_output(['git','-C',str(SITE),'show',rev+':index.html']).decode()
        hooks=hooks.replace('renderBudget.software,renderBudget.level,vectorMap?.getPixelRatio()', 'null,null,null')
    else:
        html=(SITE/'index.html').read_text(encoding='utf8')
    html=html.replace('m3 = new maplibregl.Map','m3 = window.qaTilt = new maplibregl.Map')
    html=html.replace('m3=vectorMap;', 'm3=window.qaTilt=vectorMap;')
    html=html.replace(start,hooks+start)
    page.route(base+'/',lambda r:r.fulfill(body=html,content_type='text/html; charset=utf-8'))
    page.route('https://tiles.openfreemap.org/styles/liberty',lambda r:r.fulfill(json=style))
    route_fixture_tiles(page)
    if cpu:
        page.route('https://server.arcgisonline.com/**',lambda r:r.fulfill(body=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),content_type='image/png'))
    page.goto(base+'/',wait_until='domcontentloaded')
    page.wait_for_function('window.qa && qa.mode() && !qa.mode().includes("loading")',timeout=22000)
    print(page.evaluate("qa.mode()"))
    if '--baseline' not in sys.argv:
        assert page.evaluate('!window.L')
        if cpu:
            page.wait_for_function('document.querySelector(".images img")?.naturalWidth>0')
        else:
            assert page.evaluate('qa.mode()==="vector map"')
            page.evaluate("window.originalCanvas=document.querySelector('canvas.maplibregl-canvas')")
    page.evaluate('qa.init()')
    session=page.context.new_cdp_session(page)
    session.send('Performance.enable')
    def metrics():
        return {x['name']:x['value'] for x in session.send('Performance.getMetrics')['metrics']}
    def sample(name):
        page.wait_for_timeout(1200)
        session.send('Profiler.enable')
        session.send('Profiler.start')
        a=metrics()
        data=page.evaluate('qa.measure()')
        b=metrics()
        nodes=session.send('Profiler.stop')['profile']['nodes']
        top=sorted([(n.get('hitCount',0),n['callFrame']['functionName']) for n in nodes],reverse=True)[:6]
        if '--baseline' not in sys.argv:
            assert data['canvases']==(0 if cpu else 1)
        print(name,data,page.evaluate('qa.info()'),{k:round((b[k]-a[k])*1000) for k in ['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration']},top,flush=True)
    sample('idle')
    page.evaluate('qa.move()')
    sample('fleet')
    x,y=page.evaluate('()=>{const p=qa.testPoint();return [p.x,p.y]}')
    page.mouse.click(x,y)
    page.wait_for_timeout(1400)
    (SITE.parent/'debug images').mkdir(exist_ok=True)
    page.wait_for_selector('.veh-pop',timeout=3000)
    page.screenshot(path=str(SITE.parent/'debug images'/('cpu-card.png' if cpu else 'gpu-card.png')))
    assert page.evaluate('qa.info()[0]')=='qa65'
    page.locator('#follow').click()
    page.wait_for_function('document.getElementById("follow").classList.contains("on")')
    page.evaluate('qa.move()')
    sample('follow')
    if not cpu:
        page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
        page.wait_for_function('qa.tilted()')
        page.evaluate('document.querySelector("#v3Help button").click()')
        page.wait_for_function('window.qaTilt && qaTilt.getLayer("v3-models") && qaTilt.getPitch() >= 20')
        page.wait_for_timeout(1200)
        print('pitch',page.evaluate('qaTilt.getPitch()'))
        sample('tilt')
        page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
        page.wait_for_function('!qa.tilted()')
        sample('flat again')
        if '--baseline' not in sys.argv:
            assert page.evaluate("originalCanvas===document.querySelector('canvas.maplibregl-canvas')")
    assert page.evaluate('qa.info()[4]')==0, page.evaluate('qa.info()')
    assert not errors,errors
    browser.close()
server.shutdown()
