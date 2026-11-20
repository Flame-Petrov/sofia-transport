  // The CORS proxy prefix from the Reload dialog ("Still not loading?") goes in front of every feed address, so only an
  // https prefix, or this computer's own http server, is used; anything else saved earlier is ignored.
  function proxyOk(p) { return !p || /^https:\/\/[^\s/]+\/?\S*$/i.test(p) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/\S*$/i.test(p); }
  var proxy = store('sofia_proxy') || '';
  if (!proxyOk(proxy)) proxy = '';
  function src(u) { return proxy ? proxy + encodeURIComponent(u) : u; }

