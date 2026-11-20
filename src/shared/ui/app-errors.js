  // ---------- The app's own errors ----------
  // A failure inside the app while showing data (drawing a feed update, a stop card, the new schedule's stops) is not
  // a failure of the data: it is logged with where it happened and counted for Report a problem, and the feed keeps its
  // live status (no backoff, no Reload prompt) and a good schedule is kept rather than downloaded again.
  var appErrors = { count: 0, last: '' };
  function reportAppError(where, e) {
    appErrors.count++;
    appErrors.last = where + ': ' + String(e && e.message || e);
    console.error(where + ' failed:', e);
  }
