  // ---------- Prepared 3D tiles (roads, trees): fetched by the hosted page, embedded in the numbered release ----------
  // `packed` is a path under tiles/ (the hosted page fetches it) or the gzipped tile itself in base64 (the standalone
  // release). Resolves to the unpacked tile; `label` names its kind in an HTTP error ("Road tile HTTP 404").
  function fetchPreparedTile(packed, label) {
    if (packed.indexOf('tiles/') === 0) {
      return fetch(packed).then(function (response) {
        if (!response.ok) throw new Error(label + ' HTTP ' + response.status);
        return response.arrayBuffer();
      }).then(function (data) { return gunzipTile(new Uint8Array(data)); });
    }
    var text = atob(packed), bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return gunzipTile(bytes);
  }
  function gunzipTile(bytes) {
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return Promise.resolve(bytes.buffer);   // the server already unpacked it
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
