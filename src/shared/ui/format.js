  // ---------- Helpers ----------
  // Text of an element, written only when it changed (no needless layout or screen-reader announcement)
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }
  function setStatus(level, s) {
    var el = document.getElementById('status');
    if (el.className !== level) el.className = level;
    setText(document.getElementById('statusTxt'), s);
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  // A clock time (HH:MM) as the rider's own device shows it: its time zone and language, 24-hour.
  function deviceClock(t) { return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); }
  // Whole minutes until something: "now" once it is due.
  function minsText(min) { return min <= 0 ? t('now') : t('{n} min', { n: min }); }

  function fmtM(m) {
    if (m < 1000) return t('{n} m', { n: Math.round(m / 10) * 10 });
    var km = (m / 1000).toFixed(m >= 10000 ? 0 : 1);
    return t('{n} km', { n: LANG === 'bg' ? km.replace('.', ',') : km });   // Bulgarian writes 1,5 км
  }
