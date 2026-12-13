"""Search chips stay put between feed updates (refactor step D3, release 111).

The line chips under the search ("Bus 94 · 10 running") were emptied and rebuilt on every feed update, about once a
second, which also took keyboard focus off a chip. Now they are rebuilt only when a line appears, goes or changes its
count. Live feed, real base map, desktop 1280 x 800: the script searches for a line prefix, focuses the first chip,
then counts for SECONDS how often the chip box is rebuilt and whether the same line's chip still has the focus.

Usage: ../old/osm-work/venv/Scripts/python tests/search-chips-browser.py OUTPUT_DIR [--page 110_public-transport.html]
       [--query 9] [--seconds 25]
Prints one JSON line; exits 1 when the chips were rebuilt on most updates or the focus was lost.
"""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_support import workspace_page, WORKSPACE, launch, newest_release, serve

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('shots', type=Path)
parser.add_argument('--page', default=None, help='a page under the workspace (default: the newest numbered release)')
parser.add_argument('--query', default='9')
parser.add_argument('--seconds', type=float, default=25)
args = parser.parse_args()
args.shots.mkdir(parents=True, exist_ok=True)
name = (workspace_page(args.page) if args.page else newest_release()).relative_to(WORKSPACE).as_posix()
server, base = serve(WORKSPACE)

with sync_playwright() as pw:
    browser = launch(pw)
    page = browser.new_page(viewport={'width': 1280, 'height': 800})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '/' + name, wait_until='domcontentloaded', timeout=65000)
    page.wait_for_function("() => /Live|На живо/.test(document.getElementById('statusTxt').textContent)", timeout=90000)
    # line numbers come from the schedule (a 15 MB download), after the first positions: wait for the loading screen
    page.wait_for_function("() => !document.getElementById('loader')", timeout=180000)
    page.fill('#q', args.query)
    try:
        page.wait_for_function("() => document.querySelectorAll('#chips .chip').length > 1", timeout=30000)
    except Exception:
        page.screenshot(path=str(args.shots / '00-no-chips.png'))
        raise
    page.wait_for_timeout(1500)
    page.evaluate("""() => {
        window.qaChips = { rebuilds: 0, renders: 0, focus: [] };
        document.addEventListener('focusin', e => qaChips.focus.push(e.target.tagName + '#' + e.target.id + '.' + e.target.className), true);
        new MutationObserver(rs => { if (rs.some(r => r.type === 'childList')) qaChips.rebuilds++; })
            .observe(document.getElementById('chips'), { childList: true });
        // the vehicle count on the status line is redrawn by every render(): count those too
        new MutationObserver(() => qaChips.renders++).observe(document.getElementById('statusTxt'), { childList: true, characterData: true, subtree: true });
        const chip = document.querySelector('#chips .chip'); chip.focus(); qaChips.line = chip.dataset.line + '|' + chip.dataset.type;
    }""")
    page.screenshot(path=str(args.shots / '01-chips-focused.png'))
    page.wait_for_timeout(args.seconds * 1000)
    result = page.evaluate("""() => ({ chips: document.querySelectorAll('#chips .chip').length, rebuilds: qaChips.rebuilds,
        statusRedraws: qaChips.renders, focusMoves: qaChips.focus.slice(0, 8), focusKept: !!(document.activeElement && document.activeElement.classList.contains('chip') &&
            document.activeElement.dataset.line + '|' + document.activeElement.dataset.type === qaChips.line) })""")
    page.screenshot(path=str(args.shots / '02-after.png'))
    browser.close()
server.shutdown()
result.update(page=name, seconds=args.seconds, errors=errors)
result['pass'] = not errors and result['focusKept'] and result['rebuilds'] <= args.seconds / 5
print(json.dumps(result, ensure_ascii=False))
raise SystemExit(0 if result['pass'] else 1)
