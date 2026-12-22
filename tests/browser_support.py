"""Shared set-up for the Chrome checks in tests/*-browser.py.

They run with Playwright from the Python 3.12 venv in the workspace's old/osm-work (see docs/feature-tests.md) and use
the installed Chrome, so nothing is downloaded. Import with `from browser_support import ...`: a script run as
`python tests/NAME-browser.py` has this folder on its import path.
"""
import functools
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

SITE = Path(__file__).resolve().parents[1]      # the app repository (index.html, tiles/)
WORKSPACE = SITE.parent                         # holds the numbered releases NN_public-transport.html
CHROME_ARGS = ['--enable-unsafe-swiftshader']   # allow software WebGL when acceleration is unavailable


def workspace_page(name):
    """Resolve a workspace page, falling back to archived numbered releases."""
    path = WORKSPACE / name
    if not path.is_file() and path.name == str(name) and path.name.endswith('_public-transport.html'):
        return WORKSPACE / 'archive' / 'releases' / name
    return path


def newest_release():
    """The newest numbered release in the workspace, by number ("100_" sorts before "85_" as text).
    SOFIA_RELEASE=110 in the environment picks that release instead, for side-by-side runs against an older one."""
    pinned = os.environ.get('SOFIA_RELEASE')
    if pinned:
        return workspace_page(f'{int(pinned)}_public-transport.html')
    return max(WORKSPACE.glob('*_public-transport.html'), key=lambda p: int(p.name.split('_')[0]))


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


class _QuietServer(ThreadingHTTPServer):
    request_queue_size = 64   # Chrome opens many tile connections at once

    def handle_error(self, request, client_address): pass   # Chrome drops connections it no longer needs


def serve(directory=SITE):
    """Serve a folder on a free local port from a background thread. Returns (server, base URL)."""
    server = _QuietServer(('127.0.0.1', 0), lambda *a, **k: _QuietHandler(*a, directory=str(directory), **k))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, 'http://127.0.0.1:' + str(server.server_port)


def launch(pw):
    """Headless Chrome (the installed channel) with software WebGL permitted.

    Its pages ignore the app's Content-Security-Policy: most checks add test hooks to the app's script, and the policy
    runs that script only while its hash is unchanged. tests/resilience-browser.py checks the page with the policy on
    (new_page(bypass_csp=False))."""
    browser = pw.chromium.launch(channel='chrome', headless=True, args=CHROME_ARGS)
    for name in ('new_page', 'new_context'):
        setattr(browser, name, functools.partial(getattr(browser, name), bypass_csp=True))
    return browser


def route_fixture_tiles(target):
    """Feed the fixture basemap (tiles at ofm://fixture.example) from the bundled zoom-14 building tiles and answer
    the live transit feed with 503, so a check runs offline on known data. `target` is a page or browser context."""
    def tile(r):
        u = urlsplit(r.request.url).path.split('/')
        f = SITE / 'tiles/buildings/14' / '/'.join(u[-2:])
        r.fulfill(body=f.read_bytes() if len(u) > 3 and u[-3] == '14' and f.is_file() else b'', content_type='application/octet-stream')
    target.route('https://fixture.example/**', tile)
    target.route('**/api/v1/**', lambda r: r.fulfill(status=503, body='fixture'))
