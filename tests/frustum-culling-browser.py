"""Measure what the 3D view's custom layers cost per frame, with and without frustum culling.

For each camera the page is held still and repainted every frame while the script records, per custom layer:
GPU time (EXT_disjoint_timer_query_webgl2), CPU time in render(), draw calls and vertex shader runs (vertices x
instances). A second pass times the whole frame on the GPU. Then the camera orbits and pans to show the cost of
moving (rebuilds while the camera turns). Every variant is screenshotted at every camera for a visual check.

Variants: `before` (another build's index.html, --baseline, in its own page) and, in one page of this build,
`off` and `on`: culling switched off and on at run time and measured in turn at each camera (off on on off off on),
so both see the same tiles, the same page and the same GPU clock. The fixture basemap and the bundled building,
road and tree tiles keep the data the same in every run; the live feed answers 503, so there are no vehicles (the
vehicle test is in tests/frustum.test.cjs). Each `off`/`on` pair of screenshots is compared pixel by pixel.

Usage: python tests/frustum-culling-browser.py OUT_DIR [--baseline FILE_OR_REV] [--phone] [--frames 90]
       [--only centre,forest] [--rounds 3] [--no-motion] [--daytime 17:30]
Writes OUT_DIR/report.json, OUT_DIR/<variant>-<camera>.png and OUT_DIR/diff-<camera>.png (off against on, changed
pixels in red). Needs the Playwright venv (old/osm-work) and Chrome.
"""
import argparse, json, statistics, subprocess, time
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright
from browser_support import launch, route_fixture_tiles, serve

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('out', type=Path)
parser.add_argument('--baseline', help='index.html of the build to compare with: a file path or a git revision')
parser.add_argument('--phone', action='store_true', help='390 x 844 at device pixel ratio 3 with an Android user agent')
parser.add_argument('--frames', type=int, default=90, help='frames measured per pass')
parser.add_argument('--only', default='', help='comma-separated camera names')
parser.add_argument('--rounds', type=int, default=3, help='measurements per variant and camera')
parser.add_argument('--no-motion', action='store_true', help='skip the orbit and pan')
parser.add_argument('--daytime', help='HH:MM: turn on the day and night cycle (with shadows) at this Sofia time')
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[1]

# name, lng, lat, MapLibre zoom, pitch, bearing
CAMERAS = [
    ('centre', 23.3215, 42.6965, 16.6, 60, 0),       # Serdika, looking north: buildings, landmarks, trees, roads
    ('diagonal', 23.3260, 42.6935, 16.8, 62, 45),    # the same streets turned 45 degrees
    ('park', 23.3380, 42.6860, 16.2, 60, 135),       # Doctors' Garden toward Borisova: trees and buildings
    ('forest', 23.3455, 42.6745, 15.6, 50, 200),     # the whole wood of Borisova Gradina: more trees than the budget
    ('street', 23.3368, 42.6865, 18.4, 68, 60),      # close to the ground
    ('overview', 23.3220, 42.6950, 14.3, 55, 300),   # zoomed out: only landmarks and monuments stand
]
if args.only: CAMERAS = [c for c in CAMERAS if c[0] in args.only.split(',')]

style = {'version': 8, 'glyphs': 'ofm://fixture.example/fonts/{fontstack}/{range}.pbf',
    'sources': {'street': {'type': 'vector', 'minzoom': 0, 'maxzoom': 14,
                           'tiles': ['ofm://fixture.example/14mock/{z}/{x}/{y}.pbf']}},
    'layers': [{'id': 'background', 'type': 'background', 'paint': {'background-color': '#e9ebe6'}},
        {'id': 'city', 'type': 'fill', 'source': 'street', 'source-layer': 'building', 'paint': {'fill-color': 'hsl(40,20%,80%)'}},
        {'id': 'blocks', 'type': 'fill-extrusion', 'source': 'street', 'source-layer': 'building', 'filter': ['!', ['has', 'hide_3d']],
         'paint': {'fill-extrusion-height': ['get', 'render_height']}}]}

# Installed once 3D is open: wraps every custom layer's render() and the draw calls of the map's WebGL context.
INSTRUMENT = r'''() => {
  const m = qaMap, gl = m.painter.context.gl, timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const B = window.qaBench = { mode: 'layers', current: null, counts: new Map(), cpu: new Map(), gpu: new Map(),
    frameGpu: [], frameCpu: [], frames: 0, pending: [], active: false, timer: !!timer };
  function bump(n) {
    if (!B.active) return;
    const id = B.current || 'maplibre';
    let c = B.counts.get(id); if (!c) B.counts.set(id, c = { calls: 0, verts: 0 });
    c.calls++; c.verts += n;
  }
  const real = {};
  ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced'].forEach(k => { real[k] = gl[k].bind(gl); });
  gl.drawArrays = (mode, first, count) => { bump(count); real.drawArrays(mode, first, count); };
  gl.drawElements = (mode, count, type, offset) => { bump(count); real.drawElements(mode, count, type, offset); };
  gl.drawArraysInstanced = (mode, first, count, n) => { bump(count * n); real.drawArraysInstanced(mode, first, count, n); };
  gl.drawElementsInstanced = (mode, count, type, offset, n) => { bump(count * n); real.drawElementsInstanced(mode, count, type, offset, n); };
  const multi = gl.getExtension('WEBGL_multi_draw');
  if (multi) {
    const md = multi.multiDrawArraysWEBGL.bind(multi);
    multi.multiDrawArraysWEBGL = (mode, firsts, fo, counts, co, n) => {
      if (B.active) { let v = 0; for (let i = 0; i < n; i++) v += counts[co + i]; bump(v);
        const c = B.counts.get(B.current || 'maplibre'); if (c) { c.calls += 0; c.multi = (c.multi || 0) + 1; c.ranges = (c.ranges || 0) + n; } }
      md(mode, firsts, fo, counts, co, n);
    };
  }
  function begin(id) {
    if (!timer || !B.active) return null;
    const q = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, q); return { q, id };
  }
  function end(entry) { if (entry) { gl.endQuery(timer.TIME_ELAPSED_EXT); B.pending.push(entry); } }
  B.poll = () => {
    if (!timer) return;
    const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
    B.pending = B.pending.filter(e => {
      if (!gl.getQueryParameter(e.q, gl.QUERY_RESULT_AVAILABLE)) return true;
      const ns = gl.getQueryParameter(e.q, gl.QUERY_RESULT); gl.deleteQuery(e.q);
      if (!disjoint) {
        if (e.id === '#frame') B.frameGpu.push(ns / 1e6);
        else { let a = B.gpu.get(e.id + '#' + e.frame); B.gpu.set(e.id + '#' + e.frame, (a || 0) + ns / 1e6); }
      }
      return false;
    });
  };
  B.wrap = () => {
    for (const id of m.style._order) {
      const L = m.style._layers[id];
      if (!L || L.type !== 'custom' || L.implementation.__qa) continue;
      const impl = L.implementation, render = impl.render;
      impl.__qa = true;
      impl.render = function () {
        const outer = B.current; B.current = id;
        const t = performance.now(), entry = B.mode === 'layers' ? begin(id) : null;
        if (entry) entry.frame = B.frames;
        try { return render.apply(this, arguments); }
        finally {
          end(entry);
          if (B.active) B.cpu.set(id, (B.cpu.get(id) || 0) + performance.now() - t);
          B.current = outer;
        }
      };
    }
  };
  const paint = m.painter.render.bind(m.painter);
  m.painter.render = function (style, options) {
    const t = performance.now(), entry = B.mode === 'frame' ? begin('#frame') : null;
    try { return paint(style, options); }
    finally { end(entry); if (B.active) { B.frames++; B.frameCpu.push(performance.now() - t); } }
  };
  B.wrap();
  return { timer: B.timer, multiDraw: !!multi, renderer: (() => { const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : ''; })() };
}'''

# Draw `frames` frames back to back (map.redraw(), synchronous) in one mode and summarise. Back to back keeps the GPU
# busy, so its clock stays up: at 60 frames a second a laptop GPU slows down and every layer looks slower than it is.
# `wallMs` is the time per frame for the whole burst until the GPU has finished it (a 1-pixel readPixels waits for it).
MEASURE = r'''async ({ frames, mode }) => {
  const B = qaBench, m = qaMap, gl = m.painter.context.gl, raf = () => new Promise(r => requestAnimationFrame(r));
  B.wrap();
  m.redraw(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));   // warm up, empty the queue
  B.counts = new Map(); B.cpu = new Map(); B.gpu = new Map(); B.frameGpu = []; B.frameCpu = []; B.frames = 0; B.mode = mode;
  B.active = true;
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) m.redraw();
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  const wallMs = (performance.now() - t0) / frames;
  B.active = false;
  for (let i = 0; i < 30 && B.pending.length; i++) { await raf(); B.poll(); }
  const n = Math.max(1, B.frames), med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
  const layers = {};
  const gpuBy = new Map();
  B.gpu.forEach((ms, key) => { const id = key.slice(0, key.lastIndexOf('#')); (gpuBy.get(id) || gpuBy.set(id, []).get(id)).push(ms); });
  new Set([...B.counts.keys(), ...B.cpu.keys(), ...gpuBy.keys()]).forEach(id => {
    const c = B.counts.get(id) || { calls: 0, verts: 0 };
    layers[id] = { calls: +(c.calls / n).toFixed(1), verts: Math.round(c.verts / n), ranges: c.ranges ? +(c.ranges / n).toFixed(1) : undefined,
      cpuMs: +((B.cpu.get(id) || 0) / n).toFixed(3), gpuMs: gpuBy.has(id) ? +med(gpuBy.get(id)).toFixed(3) : null };
  });
  return { frames: B.frames, layers, frameGpuMs: B.frameGpu.length ? +med(B.frameGpu).toFixed(3) : null,
           frameCpuMs: B.frameCpu.length ? +med(B.frameCpu).toFixed(3) : null, wallMs: +wallMs.toFixed(3) };
}'''

# Orbit 90 degrees and pan 300 m over 4 s each, timing every rendered frame (CPU) and the slowest frames.
MOTION = r'''async ({ frames }) => {
  const B = qaBench, m = qaMap, raf = () => new Promise(r => requestAnimationFrame(r));
  const start = { center: m.getCenter(), bearing: m.getBearing() };
  const out = {};
  for (const kind of ['orbit', 'pan']) {
    B.wrap();
    B.counts = new Map(); B.cpu = new Map(); B.gpu = new Map(); B.frameGpu = []; B.frameCpu = []; B.frames = 0; B.mode = 'frame';
    B.active = true;
    const gaps = []; let last = performance.now();
    for (let i = 1; i <= frames; i++) {
      if (kind === 'orbit') m.jumpTo({ bearing: start.bearing + 90 * i / frames });
      else m.jumpTo({ center: [start.center.lng + 0.0037 * i / frames, start.center.lat + 0.0009 * i / frames] });
      await raf(); B.poll();
      const now = performance.now(); gaps.push(now - last); last = now;
    }
    B.active = false;
    for (let i = 0; i < 20 && B.pending.length; i++) { await raf(); B.poll(); }
    const s = [...B.frameCpu].sort((x, y) => x - y), g = [...B.frameGpu].sort((x, y) => x - y);
    const pct = (a, p) => a.length ? +a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(2) : null;
    out[kind] = { frames: B.frames, cpuMedianMs: pct(s, 0.5), cpuP95Ms: pct(s, 0.95), cpuMaxMs: pct(s, 1),
                  gpuMedianMs: pct(g, 0.5), gpuP95Ms: pct(g, 0.95), slowFrames: gaps.filter(x => x > 34).length };
    m.jumpTo({ center: start.center, bearing: start.bearing });
    await new Promise(r => setTimeout(r, 1500));
  }
  return out;
}'''


def page_html(variant):
    if variant == 'before':
        p = Path(args.baseline)
        html = p.read_text(encoding='utf-8') if p.is_file() else subprocess.check_output(
            ['git', '-C', str(root), 'show', args.baseline + ':index.html']).decode('utf-8')
    else:
        html = (root / 'index.html').read_text(encoding='utf-8')
    html = html.replace('m3 = new maplibregl.Map', 'm3 = window.qaMap = new maplibregl.Map')
    start = '  // ---------- Start ----------'
    assert start in html
    return html.replace(start, 'window.qaMode=()=>mapMode; window.qaFlat=map; window.qaTrees=trees; window.qaRoads=roadStore; window.qaDay=daylight;'
                        ' window.qaCull=(typeof frustum!=="undefined"?frustum:null);\n' + start)


def settle(page, short=False):
    page.wait_for_function('qaTrees.stats().loading === 0 && qaMap.areTilesLoaded()', timeout=30000)
    page.wait_for_timeout(400 if short else 1200)
    page.wait_for_function('qaTrees.stats().loading === 0 && qaMap.areTilesLoaded() && !qaMap.isMoving()', timeout=30000)
    page.wait_for_timeout(900 if short else 1800)   # buildings and trees rebuild at most every 200 ms; give the last one time


# What each culled layer chose in its last selection (frustum.js stats), for the report.
CULL_STATS = """() => {
  const out = {};
  for (const id of qaMap.style._order) {
    const L = qaMap.style._layers[id];
    const c = L && L.type === 'custom' && L.implementation.culling;
    if (c) out[id] = JSON.parse(JSON.stringify(c, (k, v) => (v instanceof Int32Array ? undefined : v)));
  }
  return out;
}"""

OPEN_3D = """() => { document.querySelector("#v3Help button")?.click();
  document.querySelector("#v3Textures").click(); document.querySelector("#v3HouseDesigns").click(); }"""


def open_page(browser, variant):
    size = {'width': 390, 'height': 844} if args.phone else {'width': 1280, 'height': 800}
    extra = dict(device_scale_factor=3, has_touch=True, is_mobile=True,
                 user_agent='Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36') if args.phone else {}
    ctx = browser.new_context(viewport=size, **extra)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'api/v1' not in m.text and '503' not in m.text else None)
    html = page_html(variant)
    server_port = int(urlsplit(base).port)
    page.route(lambda u: urlsplit(u).path == '/' and urlsplit(u).port == server_port, lambda r: r.fulfill(body=html, content_type='text/html; charset=utf-8'))
    page.set_default_timeout(30000)
    page.route('https://tiles.openfreemap.org/styles/liberty', lambda r: r.fulfill(json=style))
    route_fixture_tiles(page)
    page.goto(base + '/?season=summer', wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function('window.qaMode && qaMode() === "vector map"', timeout=30000)
    page.evaluate('qaFlat.setView([42.6965,23.3215],17,{animate:false})')
    page.wait_for_timeout(500)
    page.evaluate('document.querySelector(".leaflet-control-3d a").click()')
    page.wait_for_function('window.qaMap && qaMap.getLayer("v3-trees") && qaMap.getLayer("v3-roads")', timeout=30000)
    # Buildings: Detailed (textured walls and house designs). Trees, roads and landmarks are on by default.
    page.evaluate(OPEN_3D)
    if args.daytime:   # low sun, long shadows: a building just off screen throws its shadow on screen
        h, mins = args.daytime.split(':')
        page.evaluate('m => { document.querySelector("#v3Daylight").click(); qaDay.preview(m); }', int(h) * 60 + int(mins))
        assert page.evaluate('qaDay.enabled() && document.querySelector("#v3Shadows").checked'), 'cycle and shadows on'
    page.add_style_tag(content='#map ~ *, .leaflet-control-container, .maplibregl-control-container { visibility: hidden !important; }')
    page.wait_for_timeout(1500)
    info = page.evaluate(INSTRUMENT)
    # The road layer shortens its draw distance after a second of slow frames (roadStore.governor): held at full
    # detail, roads cost the same in every variant and the pictures stay comparable.
    page.evaluate('qaRoads.governor.enable(false)')
    return ctx, page, errors, info


def measure(page):
    layers = page.evaluate(MEASURE, {'frames': args.frames, 'mode': 'layers'})
    frame = page.evaluate(MEASURE, {'frames': args.frames, 'mode': 'frame'})
    return {'layers': layers['layers'], 'frames': layers['frames'], 'frameGpuMs': frame['frameGpuMs'], 'frameCpuMs': frame['frameCpuMs'],
            'wallMs': frame['wallMs'], 'trees': page.evaluate('qaTrees.stats().view'), 'culling': page.evaluate(CULL_STATS)}


def report_line(variant, name, e):
    verts = sum(v['verts'] for k, v in e['layers'].items() if k != 'maplibre')
    print(f'  {variant:6} {name:9} GPU {e["frameGpuMs"]} ms, back to back {e["wallMs"]} ms, CPU {e["frameCpuMs"]} ms, '
          f'custom verts {verts:,}, trees {e["trees"] and e["trees"].get("drawn")}', flush=True)


def set_culling(page, on):
    page.evaluate(f'qaCull.setEnabled({str(on).lower()}); qaMap.triggerRepaint()')
    page.wait_for_timeout(300)
    settle(page, short=True)


server, base = serve(root)
results, infos, all_errors, shots = {}, {}, {}, {}
t0 = time.time()
ORDER = ['off', 'on', 'on', 'off', 'off', 'on', 'on', 'off']
with sync_playwright() as pw:
    browser = launch(pw)
    for which in (['before'] if args.baseline else []) + ['new']:
        ctx, page, errors, info = open_page(browser, which)
        infos[which] = info
        print(which, info, flush=True)
        for name, lng, lat, zoom, pitch, bearing in CAMERAS:
            page.evaluate('c => qaMap.jumpTo({center:[c[0],c[1]], zoom:c[2], pitch:c[3], bearing:c[4]})', [lng, lat, zoom, pitch, bearing])
            current = 'before' if which == 'before' else ORDER[0]
            if which == 'new':
                page.evaluate(f'qaCull.setEnabled({str(current == "on").lower()})')
            settle(page)
            page.wait_for_timeout(3000)   # far tiles and the building query settle a little after the map says it is idle
            for variant in (['before'] * args.rounds if which == 'before' else ORDER[:2 * args.rounds]):
                if variant != current:
                    set_culling(page, variant == 'on')
                    current = variant
                e = measure(page)
                # The last shot of each variant is kept, so both pictures of a pair come from the settled map.
                shots[(variant, name)] = args.out / f'{variant}-{name}.png'
                page.screenshot(path=str(shots[(variant, name)]))
                results.setdefault(variant, {}).setdefault(name, []).append(e)
                report_line(variant, name, e)
            if not args.no_motion and name in ('diagonal', 'park'):
                for variant in (['before'] if which == 'before' else ['off', 'on']):
                    if which == 'new':
                        set_culling(page, variant == 'on')
                    motion = page.evaluate(MOTION, {'frames': 240})
                    results[variant][name][-1]['motion'] = motion
                    print(f'  {variant:6} {name:9} motion {motion}', flush=True)
                    settle(page)
        all_errors[which] = errors
        ctx.close()
    browser.close()
server.shutdown()


def merge(entries):
    """Median over the measurements of every number in the entries."""
    out = {'wallMs': statistics.median([e['wallMs'] for e in entries]),
           'frameGpuMs': statistics.median([e['frameGpuMs'] for e in entries if e['frameGpuMs'] is not None] or [0]),
           'frameCpuMs': statistics.median([e['frameCpuMs'] for e in entries if e['frameCpuMs'] is not None] or [0]),
           'trees': entries[-1]['trees'], 'culling': entries[-1]['culling'], 'layers': {}}
    for id in entries[0]['layers']:
        rows = [e['layers'].get(id) for e in entries if e['layers'].get(id)]
        out['layers'][id] = {k: statistics.median([r[k] for r in rows if r.get(k) is not None]) if any(r.get(k) is not None for r in rows) else None
                             for k in ('calls', 'verts', 'cpuMs', 'gpuMs', 'ranges')}
    motions = [e['motion'] for e in entries if 'motion' in e]
    if motions:
        out['motion'] = motions[-1]
    return out


# Pixel comparison of the culled and unculled pictures, and of the old build against culling off.
diffs = {}
try:
    from PIL import Image, ImageChops
    for name in [c[0] for c in CAMERAS]:
        for a, b in (('off', 'on'), ('before', 'off')):
            if (a, name) not in shots or (b, name) not in shots:
                continue
            ia, ib = Image.open(shots[(a, name)]).convert('RGB'), Image.open(shots[(b, name)]).convert('RGB')
            d = ImageChops.difference(ia, ib).convert('L').point(lambda v: 255 if v > 24 else 0)
            changed = sum(1 for v in d.getdata() if v)
            diffs[f'{a}-{b}-{name}'] = round(100 * changed / (ia.width * ia.height), 3)
            if a == 'off':
                red = Image.new('RGB', ia.size, (230, 30, 30))
                Image.composite(red, ia.point(lambda v: v // 3 + 150), d).save(args.out / f'diff-{name}.png')
except ImportError:
    print('PIL not available: no pixel comparison')

report = {'viewport': 'phone 390x844 DPR 3' if args.phone else 'desktop 1280x800', 'frames': args.frames, 'rounds': args.rounds, 'daytime': args.daytime,
          'baseline': args.baseline, 'gpu': infos, 'errors': {k: v[:5] for k, v in all_errors.items()},
          'seconds': round(time.time() - t0), 'cameras': [c[0] for c in CAMERAS], 'pixelsChangedPercent': diffs,
          'results': {v: {cam: merge(entries) for cam, entries in cams.items()} for v, cams in results.items()},
          'raw': results}
(args.out / 'report.json').write_text(json.dumps(report, indent=1), encoding='utf-8')
print('pixels changed (%)', diffs)
print('errors', report['errors'])
print('wrote', args.out / 'report.json', 'in', report['seconds'], 's')
assert not any(all_errors.values()), 'page errors'
