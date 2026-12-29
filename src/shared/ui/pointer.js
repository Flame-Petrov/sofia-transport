  // ---------- Desktop dot pointer: enlarges smoothly over clickable controls and map items ----------
  var appPointer = (function () {
    var CLICKABLE = [
      'button', 'a[href]', 'input', 'select', 'textarea', 'summary', 'label',
      '[role="button"]', '[role="switch"]', '[role="radio"]', '[role="tab"]', '[role="menuitem"]', '[role="option"]',
      '#stopProg', '.sbox', '.vp-pick', '[data-veh]', '[data-vp-stop]', '[data-sp-more]', '[data-pin-act]',
      '.leaflet-marker-icon:not(.me-mk):not(.rt-mk)', '.v3-mk.veh', '.v3-mk.stop-mk', '.v3-mk.pin-mk'
    ].join(',');
    var MAP_UI = '#panel,#sheet,#routeDock,.leaflet-control-container,.leaflet-popup,.v3-pop,#cityCard,#follow,#stopProg,#placeBar,#secBar,#pinDlg,dialog';
    var el = document.getElementById('appPointer');
    var root = document.documentElement;
    var mq = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)');
    var active = false, visible = false, clickable = false, down = false, downClickable = false, touching = false;
    var lastX = -100, lastY = -100, syncRaf = 0;

    function isDisabled(node) {
      if (node.disabled || node.getAttribute('aria-disabled') === 'true' || node.classList.contains('leaflet-disabled')) return true;
      if (node.tagName === 'LABEL') {
        var ctrl = node.control || (node.querySelector && node.querySelector('input,select,textarea'));
        if (ctrl && ctrl.disabled) return true;
      }
      return false;
    }

    function mapSurfaceClickable(target) {
      var mapBox = document.getElementById('map');
      if (!mapBox || !target.closest('#map') || target.closest(MAP_UI)) return false;
      if (mapBox.classList.contains('placing')) return true;
      if (typeof view3d !== 'undefined' && view3d.on) {
        var g = typeof vectorMap !== 'undefined' ? vectorMap : null;
        var cv = g && g.getCanvas && g.getCanvas();
        var cont = g && g.getCanvasContainer && g.getCanvasContainer();
        return !!((cv && cv.style.cursor === 'pointer') || (cont && cont.style.cursor === 'pointer'));
      }
      return !!(typeof map !== 'undefined' && map && map.surface && map.surface.style.cursor === 'pointer');
    }

    function canClick(target) {
      if (!target || typeof target.closest !== 'function' || target.closest('[inert]')) return false;
      var hit = target.closest(CLICKABLE);
      if (hit) return !isDisabled(hit);
      return mapSurfaceClickable(target);
    }

    function promoteTopLayer() {
      if (!el || !active) return;
      if (typeof el.showPopover === 'function') {
        try {
          if (el.matches && el.matches(':popover-open')) el.hidePopover();
          el.showPopover();
        } catch (e) {}
      } else if (el.hasAttribute && el.hasAttribute('popover')) {
        el.removeAttribute('popover');
      }
    }

    function setClickable(next) {
      next = !!next;
      if (clickable === next) return;
      clickable = next;
      if (el) el.classList.toggle('clickable', next);
    }

    function setVisible(next) {
      next = !!next;
      if (visible === next) return;
      visible = next;
      if (el) el.classList.toggle('on', next);
    }

    function setDown(next) {
      next = !!next;
      if (down === next) return;
      down = next;
      if (el) el.classList.toggle('down', next);
    }

    function place(x, y) {
      lastX = x; lastY = y;
      if (el) el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }

    function evaluateAt(target) {
      if (!active || touching || !visible) return;
      if (down && !downClickable) { setClickable(false); return; }
      var node = target;
      if ((!node || typeof node.closest !== 'function') && document.elementFromPoint && lastX >= 0 && lastY >= 0) {
        node = document.elementFromPoint(lastX, lastY);
      }
      setClickable(canClick(node));
    }

    function sync() {
      if (!active || touching || !visible || !document.elementFromPoint || lastX < 0 || lastY < 0) return;
      evaluateAt(document.elementFromPoint(lastX, lastY));
    }

    function queueSync() {
      if (!active || syncRaf) return;
      syncRaf = requestAnimationFrame(function () {
        syncRaf = 0;
        sync();
      });
    }

    function onPointerMove(e) {
      if (!active) return;
      if (e.pointerType === 'touch') {
        touching = true;
        if (root && root.classList) root.classList.remove('custom-pointer');
        setVisible(false); setDown(false);
        return;
      }
      if (touching) {
        touching = false;
        if (root && root.classList) root.classList.add('custom-pointer');
      }
      place(e.clientX, e.clientY);
      setVisible(true);
      evaluateAt(e.target);
    }

    function onMouseMove(e) {
      if (!active || touching) return;
      place(e.clientX, e.clientY);
      setVisible(true);
      evaluateAt(e.target);
    }

    function onPointerDown(e) {
      if (!active) return;
      if (e.pointerType === 'touch') {
        touching = true;
        if (root && root.classList) root.classList.remove('custom-pointer');
        setVisible(false); setDown(false);
        return;
      }
      place(e.clientX, e.clientY);
      setVisible(true);
      var hit = canClick(e.target);
      setClickable(hit);
      downClickable = hit;
      setDown(true);
    }

    function onPointerUp(e) {
      if (!active || e.pointerType === 'touch') return;
      setDown(false);
      downClickable = false;
      if (typeof e.clientX === 'number') place(e.clientX, e.clientY);
      evaluateAt(e.target);
      queueSync();
    }

    function onLeaveWindow(e) {
      if (!e || !e.relatedTarget) {
        setVisible(false);
        setDown(false);
      }
    }

    function applyMode() {
      var want = !!(el && mq && mq.matches);
      if (want === active) return;
      active = want;
      touching = false;
      if (root && root.classList) root.classList.toggle('custom-pointer', active);
      if (active) {
        promoteTopLayer();
      } else {
        setVisible(false); setClickable(false); setDown(false);
        if (el && typeof el.hidePopover === 'function') {
          try { if (el.matches && el.matches(':popover-open')) el.hidePopover(); } catch (e) {}
        }
      }
    }

    if (el && window.addEventListener) {
      window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
      window.addEventListener('mousemove', onMouseMove, { passive: true });
      window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
      window.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
      window.addEventListener('pointercancel', onPointerUp, { capture: true, passive: true });
      window.addEventListener('click', queueSync, { capture: true, passive: true });
      window.addEventListener('blur', function () { setVisible(false); setDown(false); });
      document.addEventListener('mouseout', onLeaveWindow, { passive: true });
      if (typeof MutationObserver === 'function' && document.querySelectorAll) {
        var obs = new MutationObserver(function () { if (active) promoteTopLayer(); });
        document.querySelectorAll('dialog').forEach(function (dlg) {
          obs.observe(dlg, { attributes: true, attributeFilter: ['open'] });
        });
      }
      if (mq) {
        if (mq.addEventListener) mq.addEventListener('change', applyMode);
        else if (mq.addListener) mq.addListener(applyMode);
      }
      applyMode();
    }

    return {
      sync: sync,
      canClick: canClick,
      state: function () {
        return { active: active, visible: visible, clickable: clickable, down: down, x: lastX, y: lastY };
      }
    };
  })();
