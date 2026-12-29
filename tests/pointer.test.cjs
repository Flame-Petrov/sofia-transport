const test = require('node:test');
const assert = require('node:assert/strict');
const { app, noop } = require('./app.cjs');

function makeNode(tag, attrs = {}, parent = null) {
  const classes = new Set((attrs.className || '').split(/\s+/).filter(Boolean));
  const mapAttrs = new Map(Object.entries(attrs.attributes || {}));
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    disabled: !!attrs.disabled,
    control: attrs.control || null,
    parentNode: parent,
    style: {},
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, on) => {
        const next = on === undefined ? !classes.has(c) : !!on;
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
      contains: c => classes.has(c)
    },
    getAttribute: k => (mapAttrs.has(k) ? mapAttrs.get(k) : null),
    hasAttribute: k => mapAttrs.has(k),
    removeAttribute: k => mapAttrs.delete(k),
    matches(sel) {
      return sel.split(',').some(part => matchSingle(this, part.trim()));
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches && cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector: () => null
  };
  return node;
}

function matchSingle(node, sel) {
  if (!sel || !node.tagName) return false;
  if (sel === '[inert]') return node.hasAttribute('inert');
  if (sel === 'a[href]') return node.tagName === 'A' && node.hasAttribute('href');
  if (sel.startsWith('[') && sel.endsWith(']')) {
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (!m) return false;
    return m[2] === undefined ? node.hasAttribute(m[1]) : node.getAttribute(m[1]) === m[2];
  }
  if (sel.startsWith('#')) return node.id === sel.slice(1);
  if (sel === '.leaflet-marker-icon:not(.me-mk):not(.rt-mk)') {
    return node.classList.contains('leaflet-marker-icon') &&
      !node.classList.contains('me-mk') && !node.classList.contains('rt-mk');
  }
  if (sel.startsWith('.')) {
    return sel.slice(1).split('.').every(c => node.classList.contains(c));
  }
  return node.tagName === sel.toUpperCase();
}

function setupPointer(fine = true) {
  const winListeners = new Map(), docListeners = new Map();
  const root = makeNode('html');
  const pointerEl = makeNode('div', { id: 'appPointer', attributes: { popover: 'manual' } });
  let popoverOpen = false;
  pointerEl.showPopover = () => { popoverOpen = true; };
  pointerEl.hidePopover = () => { popoverOpen = false; };
  pointerEl.matches = s => (s === ':popover-open' ? popoverOpen : false);
  const mapEl = makeNode('div', { id: 'map' });
  const surface = makeNode('div', { className: 'map-surface' }, mapEl);
  let atPoint = surface;
  const mq = {
    matches: fine,
    addEventListener: noop
  };
  const win = {
    matchMedia: () => mq,
    addEventListener: (name, fn) => winListeners.set(name, fn)
  };
  const nodes = { appPointer: pointerEl, map: mapEl };
  const document = {
    documentElement: root,
    getElementById: id => nodes[id] || null,
    elementFromPoint: () => atPoint,
    addEventListener: (name, fn) => docListeners.set(name, fn),
    querySelectorAll: () => []
  };
  const ctx = app(['shared/ui/pointer'], {
    document,
    window: win,
    requestAnimationFrame: fn => { fn(); return 1; },
    map: { surface },
    vectorMap: null,
    view3d: { on: false }
  });
  return {
    ctx, root, pointerEl, mapEl, surface, winListeners, docListeners,
    setAtPoint: n => { atPoint = n; },
    isPopoverOpen: () => popoverOpen
  };
}

test('desktop dot pointer activates on fine pointers, stays off on touch-only screens, and hides during touch input', () => {
  const touchOnly = setupPointer(false);
  assert.equal(touchOnly.ctx.appPointer.state().active, false);
  assert.equal(touchOnly.root.classList.contains('custom-pointer'), false);

  const desktop = setupPointer(true);
  assert.equal(desktop.ctx.appPointer.state().active, true);
  assert.equal(desktop.root.classList.contains('custom-pointer'), true);
  assert.equal(desktop.isPopoverOpen(), true);

  const btn = makeNode('button');
  desktop.winListeners.get('pointermove')({ pointerType: 'mouse', clientX: 240, clientY: 180, target: btn });
  let st = desktop.ctx.appPointer.state();
  assert.equal(st.visible, true);
  assert.equal(st.clickable, true);
  assert.equal(desktop.pointerEl.style.transform, 'translate3d(240px,180px,0)');
  assert.equal(desktop.pointerEl.classList.contains('clickable'), true);

  // Hybrid touchscreen tap hides the dot and restores native touch; mouse movement brings it back
  desktop.winListeners.get('pointerdown')({ pointerType: 'touch', clientX: 100, clientY: 100, target: btn });
  assert.equal(desktop.ctx.appPointer.state().visible, false);
  assert.equal(desktop.root.classList.contains('custom-pointer'), false);

  desktop.winListeners.get('pointermove')({ pointerType: 'mouse', clientX: 300, clientY: 220, target: desktop.surface });
  st = desktop.ctx.appPointer.state();
  assert.equal(st.visible, true);
  assert.equal(st.clickable, false);
  assert.equal(desktop.root.classList.contains('custom-pointer'), true);
});

test('desktop dot pointer enlarges only for clickable controls, markers and map targets, not disabled, inert or dragged map', () => {
  const { ctx, mapEl, surface, winListeners, setAtPoint } = setupPointer(true);
  const { appPointer } = ctx;

  // Interactive controls
  assert.equal(appPointer.canClick(makeNode('button')), true);
  assert.equal(appPointer.canClick(makeNode('button', { disabled: true })), false);
  assert.equal(appPointer.canClick(makeNode('a', { attributes: { href: '#' } })), true);
  assert.equal(appPointer.canClick(makeNode('a', { className: 'leaflet-disabled', attributes: { href: '#' } })), false);
  assert.equal(appPointer.canClick(makeNode('div', { attributes: { role: 'button' } })), true);
  assert.equal(appPointer.canClick(makeNode('div', { id: 'stopProg' })), true);

  // Inert section inside folded panel
  const inertWrap = makeNode('div', { attributes: { inert: '' } });
  const inertBtn = makeNode('button', {}, inertWrap);
  assert.equal(appPointer.canClick(inertBtn), false);

  // Map markers: vehicles, stops, pins enlarge; GPS blue dot (.me-mk) does not
  assert.equal(appPointer.canClick(makeNode('div', { className: 'leaflet-marker-icon veh' }, mapEl)), true);
  assert.equal(appPointer.canClick(makeNode('div', { className: 'leaflet-marker-icon me-mk' }, mapEl)), false);
  assert.equal(appPointer.canClick(makeNode('div', { className: 'v3-mk stop-mk' }, mapEl)), true);

  // Empty map vs 2D fleet canvas hover vs pin placement mode
  assert.equal(appPointer.canClick(surface), false);
  surface.style.cursor = 'pointer';
  assert.equal(appPointer.canClick(surface), true);
  surface.style.cursor = '';
  mapEl.classList.add('placing');
  assert.equal(appPointer.canClick(surface), true);
  mapEl.classList.remove('placing');

  // Dragging empty map keeps the dot compact even when passing over a button
  const btn = makeNode('button');
  winListeners.get('pointermove')({ pointerType: 'mouse', clientX: 500, clientY: 400, target: surface });
  winListeners.get('pointerdown')({ pointerType: 'mouse', clientX: 500, clientY: 400, target: surface });
  assert.equal(appPointer.state().down, true);
  assert.equal(appPointer.state().clickable, false);
  winListeners.get('pointermove')({ pointerType: 'mouse', clientX: 520, clientY: 410, target: btn });
  assert.equal(appPointer.state().clickable, false);
  setAtPoint(btn);
  winListeners.get('pointerup')({ pointerType: 'mouse', clientX: 520, clientY: 410, target: btn });
  assert.equal(appPointer.state().down, false);
  assert.equal(appPointer.state().clickable, true);
});
