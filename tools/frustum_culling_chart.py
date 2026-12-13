"""Draw docs/frustum-culling.svg from the report.json of tests/frustum-culling-browser.py.

Two bar charts, one per measure (no shared axis): the GPU time of a whole frame, and the vertex shader runs of the
3D view's custom layers in a frame, for each camera, before (the baseline build) and with frustum culling.
Usage: python tools/frustum_culling_chart.py REPORT_JSON [OUT_SVG] [--title TEXT]
"""
import argparse, json, re
from html import escape
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('report', type=Path)
parser.add_argument('out', type=Path, nargs='?', default=Path(__file__).resolve().parents[1] / 'docs' / 'frustum-culling.svg')
parser.add_argument('--title', default='')
args = parser.parse_args()
report = json.loads(args.report.read_text(encoding='utf-8'))
res = report['results']
before_key = 'before' if 'before' in res else 'off'
LABELS = {'centre': 'Centre, north', 'diagonal': 'Centre, turned 45°', 'park': 'Park', 'forest': 'Whole wood',
          'street': 'Street level', 'overview': 'Zoomed out'}
cams = [c for c in report['cameras'] if c in res[before_key] and c in res['on']]


def custom_verts(entry):
    return sum(v['verts'] or 0 for k, v in entry['layers'].items() if k != 'maplibre')


panels = [
    ('GPU time per frame', 'ms', lambda e: e['frameGpuMs'], lambda v: f'{v:.1f} ms', 1),
    ('Vertices the 3D layers process per frame', 'million', lambda e: custom_verts(e) / 1e6, lambda v: f'{v:.2f} M', 0.5),
]
W, LEFT, RIGHT, BAR, GAP, ROW = 760, 150, 92, 12, 2, 40
plot_w = W - LEFT - RIGHT
parts, y = [], 0
title = args.title or f'Frustum culling, {report["viewport"]}'
parts.append(f'<text x="24" y="34" class="t1">{escape(title)}</text>')
renderer = next(iter(report['gpu'].values())).get('renderer', '')
# "ANGLE (Intel, Intel(R) UHD Graphics (0x00009A78) Direct3D11 vs_5_0 ps_5_0, D3D11)" -> "Intel UHD Graphics, Direct3D 11"
gpu = re.sub(r'\(R\)|\(TM\)', '', renderer.split(', ', 1)[-1])
gpu = re.sub(r'\s*\(0x[0-9A-Fa-f]+\).*$', '', gpu).strip() + (', Direct3D 11' if 'D3D11' in renderer else '')
parts.append(f'<text x="24" y="56" class="t2">Chrome on {escape(gpu)} · median of {report["rounds"]} bursts of {report["frames"]} frames drawn back to back</text>')
# legend
parts.append('<rect x="24" y="72" width="12" height="12" rx="2" class="s2"/><text x="42" y="82" class="t2">Before</text>'
             '<rect x="110" y="72" width="12" height="12" rx="2" class="s1"/><text x="128" y="82" class="t2">With frustum culling</text>')
y = 110
for name, unit, get, fmt, step in panels:
    vals = [(get(res[before_key][c]), get(res['on'][c])) for c in cams]
    top = max(max(v) for v in vals)
    nice = step
    while nice * 6 < top: nice *= 2
    axis_max = nice * int(top / nice + 1)
    sx = lambda v: LEFT + plot_w * v / axis_max
    parts.append(f'<text x="24" y="{y}" class="t3">{escape(name)}</text>')
    y += 14
    h = ROW * len(cams)
    t = 0.0
    while t <= axis_max + 1e-9:
        x = sx(t)
        parts.append(f'<line x1="{x:.1f}" y1="{y}" x2="{x:.1f}" y2="{y + h}" class="grid"/>')
        parts.append(f'<text x="{x:.1f}" y="{y + h + 14}" class="t2" text-anchor="middle">{t:g}</text>')
        t += nice
    parts.append(f'<text x="{LEFT + plot_w:.0f}" y="{y + h + 28}" class="t2" text-anchor="end">{unit}</text>')
    for i, (c, (b, a)) in enumerate(zip(cams, vals)):
        row = y + i * ROW + (ROW - 2 * BAR - GAP) / 2
        parts.append(f'<text x="{LEFT - 10}" y="{row + BAR + 4}" class="t2" text-anchor="end">{escape(LABELS.get(c, c))}</text>')
        for k, (v, cls) in enumerate(((b, 's2'), (a, 's1'))):
            yy = row + k * (BAR + GAP)
            w = max(1.0, sx(v) - LEFT)
            # square at the baseline, 4 px round at the data end
            r = min(4, w / 2, BAR / 2)
            parts.append(f'<path d="M{LEFT},{yy:.1f} h{w - r:.1f} a{r},{r} 0 0 1 {r},{r} v{BAR - 2 * r:.1f} a{r},{r} 0 0 1 {-r},{r} h{-(w - r):.1f} z" class="{cls}">'
                         f'<title>{escape(LABELS.get(c, c))}: {"before" if k == 0 else "with culling"} {fmt(v)}</title></path>')
            parts.append(f'<text x="{LEFT + w + 6:.1f}" y="{yy + BAR - 2:.1f}" class="t4">{fmt(v)}</text>')
        change = (a - b) / b * 100 if b else 0
        parts.append(f'<text x="{W - 24}" y="{row + BAR + 4}" class="t5" text-anchor="end">{f'{change:+.0f}'.replace('-', '−')} %</text>')
    parts.append(f'<line x1="{LEFT}" y1="{y}" x2="{LEFT}" y2="{y + h}" class="axis"/>')
    y += h + 56

H = y - 18
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif" role="img" aria-label="{escape(title)}">
<style>
.bg{{fill:#ffffff}} .t1{{font-size:18px;font-weight:600;fill:#191919}} .t2{{font-size:12px;fill:#666666}} .t3{{font-size:14px;font-weight:600;fill:#191919}}
.t4{{font-size:11px;fill:#191919}} .t5{{font-size:12px;font-weight:600;fill:#191919}} .grid{{stroke:#ececec;stroke-width:1}} .axis{{stroke:#c8c8c8;stroke-width:1}}
.s1{{fill:#257de0}} .s2{{fill:#f47230}}
@media (prefers-color-scheme: dark) {{
.bg{{fill:#191919}} .t1,.t3,.t4,.t5{{fill:#efefef}} .t2{{fill:#9c9c9c}} .grid{{stroke:#2c2c2c}} .axis{{stroke:#4a4a4a}}
.s1{{fill:#338ced}} .s2{{fill:#e76624}} }}
</style>
<rect class="bg" width="{W}" height="{H}" rx="10"/>
{chr(10).join(parts)}
</svg>
'''
args.out.write_text(svg, encoding='utf-8')
print('wrote', args.out)
for c in cams:
    b, a = res[before_key][c], res['on'][c]
    print(f'{c:9} GPU {b["frameGpuMs"]:6.2f} -> {a["frameGpuMs"]:6.2f} ms ({(a["frameGpuMs"] - b["frameGpuMs"]) / b["frameGpuMs"] * 100:+.0f} %), '
          f'verts {custom_verts(b) / 1e6:5.2f} -> {custom_verts(a) / 1e6:5.2f} M')
