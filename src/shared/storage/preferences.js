  // ---------- Storage (best effort) ----------
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  // Names every plain object already has ("constructor", "__proto__"): as a record's id they would read as a record
  // that is not there. Ids from the feed and from device storage are checked before they become keys.
  function reservedKey(id) { return id in Object.prototype; }
