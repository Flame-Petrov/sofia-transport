  var buildingMaterials = (function () {
    var scheme = 'sofia-buildings', registered = false;
    var facadeLayers = new WeakMap(), landmarkLayers = new WeakMap(), styleHidden = new WeakMap();
    var extrusionsShown = true;   // false only from the 3D debug HUD
    // Roof caps by style and seed: clay tiles and sheet metal on older and smaller buildings,
    // felt, gravel and membrane on flat-roofed blocks. A mapped roof colour wins.
    var tiled = ['#a8644c','#93543f','#b4735a','#8a5a4c','#7d7f82'];
    var flat = ['#77797c','#9a968e','#b3b0a8','#857a70','#8b8e8b'];
    function bySeed(colors) {
      var pick = ['match', ['%', ['coalesce', ['get', 'seed'], ['floor', ['/', ['to-number', ['id'], 0], 10]]], 5]];
      colors.slice(1).forEach(function (color, i) { pick.push(i + 1, color); });
      return pick.concat([colors[0]]);
    }
    var ROOF_COLOR = ['case', ['has', 'roof'], ['to-color', ['get', 'roof'], '#a89d8e'],
      ['match', ['get', 'style'],
        ['plaster', 'brick', 'house', 'church', 'garage'], bySeed(tiled),
        ['panel', 'modern', 'office', 'glass', 'retail', 'industrial', 'public'], bySeed(flat),
        'stone', '#9aa79a',
        '#a89d8e']];

    // Prepared tiles decoded recently. MapLibre asks for the same zoom-14 tile again at
    // every deeper zoom level, so a repeat request skips the download or decompression.
    var decodedTiles = new Map(), DECODED_TILE_LIMIT = 16;
    function preparedTile(key, packed) {
      var ready = decodedTiles.get(key);
      decodedTiles.delete(key);
      if (!ready) {
        if (packed.startsWith('tiles/')) {
          ready = fetch(packed).then(function (response) {
            if (!response.ok) throw new Error('Building tile HTTP ' + response.status);
            return response.arrayBuffer();
          });
        } else {
          var text = atob(packed), bytes = new Uint8Array(text.length);
          for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
          ready = new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
        }
        ready.catch(function () { if (decodedTiles.get(key) === ready) decodedTiles.delete(key); });
      }
      decodedTiles.set(key, ready);   // most recent last
      if (decodedTiles.size > DECODED_TILE_LIMIT) decodedTiles.delete(decodedTiles.keys().next().value);
      return ready;
    }

    async function buildingTile(request, controller) {
      var url = request.url.replace(scheme + '://', 'https://');
      var key = /\/14\/(\d+\/\d+)\.pbf$/.exec(url);
      var packed = key && sofiaBuildingTiles[key[1]];
      if (packed) {
        try {
          // MapLibre hands the buffer to its worker, so each request gets its own copy.
          return { data: (await preparedTile(key[1], packed)).slice(0) };
        } catch (e) {
          if (controller.signal.aborted) throw e;
          // Fall back to the street tile when the prepared geometry is unavailable.
        }
      }
      var original = await getTile(url, controller.signal);
      return { data: original.d.slice(0) };
    }

    // The wall and house layers mark the buildings they draw (feature-state, building-view.js buildingMarks): a
    // building with textured walls keeps only its roof cap here (base raised to the roof), and a footprint a house
    // model replaces has no extrusion at all. Unmarked buildings, and every building without textured walls, stay
    // whole boxes, so a building the walls have not reached yet never shows hollow.
    var MODELLED = ['boolean', ['feature-state', 'modelled'], false], WALLED = ['boolean', ['feature-state', 'walled'], false], ROOF_LIP_M = 0.6;
    function eachZoomOutput(expr, fn) {   // an expression's outputs, or each stop's when it is a zoom curve
      if (Array.isArray(expr) && /^interpolate/.test(expr[0]) && Array.isArray(expr[2]) && expr[2][0] === 'zoom') {
        var curve = expr.slice(0, 3);
        for (var i = 3; i + 1 < expr.length; i += 2) curve.push(expr[i], fn(expr[i + 1]));
        return curve;
      }
      if (Array.isArray(expr) && expr[0] === 'step' && Array.isArray(expr[1]) && expr[1][0] === 'zoom') {
        var steps = ['step', expr[1], fn(expr[2])];
        for (var j = 3; j + 1 < expr.length; j += 2) steps.push(expr[j], fn(expr[j + 1]));
        return steps;
      }
      return fn(expr);
    }
    function markedExtrusion(paint) {
      var height = paint['fill-extrusion-height'], base = paint['fill-extrusion-base'];
      if (height === undefined) height = 0;
      if (base === undefined) base = 0;
      // Legacy style functions cannot be wrapped: those buildings simply stay whole.
      if (typeof height === 'object' && !Array.isArray(height) || typeof base === 'object' && !Array.isArray(base)) return false;
      var flatHeight = height;
      paint['fill-extrusion-height'] = eachZoomOutput(height, function (h) { return ['case', MODELLED, 0, h]; });
      // The roof stays where it was. The walls of a walled building shrink to a band ROOF_LIP_M deep under it: the
      // textured walls draw over that band (polygon offset), and it fills the hairline cracks where they meet the roof.
      paint['fill-extrusion-base'] = Array.isArray(height) && /^(interpolate|step)/.test(height[0])
        ? eachZoomOutput(base, function (b) { return ['case', MODELLED, 0, b]; })   // a zoom curve cannot nest in a case
        : eachZoomOutput(base, function (b) { return ['case', MODELLED, 0, WALLED, ['max', b, ['-', flatHeight, ROOF_LIP_M]], b]; });
      return true;
    }

    function install(map3, layer, source) {
      if (!registered) {
        maplibregl.addProtocol(scheme, buildingTile);
        registered = true;
      }
      var sourceId = 'v3-material-' + layer.source;
      if (!map3.getSource(sourceId)) {
        map3.addSource(sourceId, { type: 'vector', minzoom: 14, maxzoom: 14,
          tiles: source.tiles.map(function (url) { return url.replace(/^ofm:/, scheme + ':'); }) });
      }
      var copy = JSON.parse(JSON.stringify(layer));
      copy.id += '-material';
      copy.metadata = { v3Material: true };
      copy.source = sourceId;
      copy.filter = landmarks.filter(copy.filter);   // landmark and mall models replace these buildings
      copy.paint = copy.paint || {};
      markedExtrusion(copy.paint);
      map3.addLayer(copy, layer.id);
      map3.addLayer(debug3d.tag(bulgarianHouseLayer(copy.id, sourceId, metroCanopies), debug3d.P.METRO), layer.id);
      var models = debug3d.tag(bulgarianHouseLayer(copy.id, sourceId, landmarks), debug3d.P.LANDMARKS);
      map3.addLayer(models, layer.id);
      if (!landmarkLayers.has(map3)) landmarkLayers.set(map3, []);
      landmarkLayers.get(map3).push(models);
      // A lifted landmark (landmark-lift.js) is drawn by this layer at the top of the style, over everything else.
      // landmarks.raise() moves it back to the top when a model lifts off, after later layers were added.
      var lifted = models.id + '-lifted';
      if (!map3.getLayer(lifted)) map3.addLayer(debug3d.tag({ id: lifted, type: 'custom', renderingMode: '3d', render: function (gl, matrix) { models.drawMoving(gl, matrix); } }, debug3d.P.LANDMARKS));
      if (landmarks.liftLayers.indexOf(lifted) < 0) landmarks.liftLayers.push(lifted);

    }

    // `show.buildings` draws the city's buildings (with the metro roofs and malls); `show.landmarks` draws
    // the landmark and monument models, with or without the buildings around them. `prepared` is false
    // where the bundled tiles cannot be read: only the plain extrusions exist there.
    function apply(map3, enabled, houses, show, prepared) {
      var style = map3.getStyle();
      var visibility = show.buildings ? 'visible' : 'none';
      landmarks.setShown(show.landmarks, show.buildings);
      (landmarkLayers.get(map3) || []).forEach(function (models) { models.refresh(); });
      style.layers.forEach(function (layer) {
        if (layer.type !== 'fill-extrusion' || layer['source-layer'] !== 'building') return;
        if (layer.metadata && layer.metadata.v3Material) return;   // our own copy, handled with its original
        var material = layer.id + '-material';
        if (!styleHidden.has(map3)) styleHidden.set(map3, new Map());
        var first = styleHidden.get(map3);
        if (!first.has(layer.id)) first.set(layer.id, !!layer.layout && layer.layout.visibility === 'none');
        if (first.get(layer.id)) return;   // hidden by the style itself: left alone
        var source = style.sources[layer.source];
        if (!prepared || !source.tiles || !source.tiles.every(function (url) { return /^ofm:\/\//.test(url); })) {
          if (!map3.getLayer(material)) map3.setLayoutProperty(layer.id, 'visibility', visibility);
          map3.setPaintProperty(layer.id, 'fill-extrusion-opacity', extrusionsShown ? VIEW3D_BUILDING_OPACITY : 0);
          return;
        }
        if (!map3.getLayer(material)) install(map3, layer, source);
        // The copy draws the buildings from here on. Hidden, the style's own layer costs the tile worker nothing.
        map3.setLayoutProperty(layer.id, 'visibility', 'none');
        map3.setLayoutProperty(material, 'visibility', visibility);
        var wanted = landmarks.filter(layer.filter);
        if (JSON.stringify(map3.getFilter(material)) !== JSON.stringify(wanted)) map3.setFilter(material, wanted);
        var textured = enabled || houses;
        map3.setPaintProperty(material, 'fill-extrusion-opacity', !extrusionsShown ? 0 : textured ? 1 : VIEW3D_BUILDING_OPACITY);
        map3.setPaintProperty(material, 'fill-extrusion-color', enabled ? ROOF_COLOR : houses ? '#a89d8e' : layer.paint['fill-extrusion-color']);
        var facade = material + '-facades';
        if (textured && !map3.getLayer(facade)) {
          var walls = debug3d.tag(solidFacadeLayer(material, 'v3-material-' + layer.source, enabled), debug3d.P.FACADES);
          if (!facadeLayers.has(map3)) facadeLayers.set(map3, new Map());
          facadeLayers.get(map3).set(facade, walls);   // first: a layer whose onAdd throws is still in the style
          try { map3.addLayer(walls, layer.id); } catch (e) { reportAppError('Adding the textured walls', e); }
        } else if (textured) {
          facadeLayers.get(map3).get(facade).setClassified(enabled);
        } else if (map3.getLayer(facade)) {
          map3.removeLayer(facade);
          facadeLayers.get(map3).delete(facade);
        }
        if (houses && !map3.getLayer(material + '-houses')) {
          try { map3.addLayer(debug3d.tag(bulgarianHouseLayer(material, 'v3-material-' + layer.source), debug3d.P.HOUSES), layer.id); }
          catch (e) { reportAppError('Adding the house models', e); }
        } else if (!houses && map3.getLayer(material + '-houses')) {
          map3.removeLayer(material + '-houses');
        }
        map3.setPaintProperty(layer.id, 'fill-extrusion-opacity', 0);
      });
    }
    // 3D closed (view.js releaseTilt): the custom layers have been removed from `map3`. The map itself lives on in
    // 2D, so its entries are dropped here; otherwise each open would add another landmark layer to refresh.
    function release(map3) {
      landmarkLayers.delete(map3);
      facadeLayers.delete(map3);
      styleHidden.delete(map3);
    }
    // The 3D debug HUD (debug-hud.js): hides the building extrusions (opacity 0 skips their draw) while the
    // textured walls, house models and their feature queries keep working. Applied on the next apply().
    function setExtrusionsShown(on) { extrusionsShown = !!on; }
    function landmarkLayerCount(map3) { return (landmarkLayers.get(map3) || []).length; }
    return { apply: apply, release: release, setExtrusionsShown: setExtrusionsShown, landmarkLayerCount: landmarkLayerCount };
  })();
