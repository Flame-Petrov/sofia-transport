  // ---------- Geo helpers (distances, bearings) shared by the map, vehicles, stops, journeys and 3D ----------
  // These figures are not interchangeable: each keeps the value its callers were tuned with.
  var EARTH_RADIUS_M = 6371000;              // spherical Earth for distances along routes and stop matching
  var M_PER_DEG = 111320;                    // metres per degree of latitude, rounded (a degree of longitude: × cos(latitude))
  var MERCATOR_EARTH_RADIUS_M = 6371008.8;   // MapLibre's Earth radius, for metres in Mercator units
  var MERCATOR_M_PER_PX_Z0 = 156543.03392;   // metres per pixel at zoom 0 on the equator (256 px tiles)

  // toRad and distM also run inside the timetable worker, which receives them as source text with
  // nothing else of the page: they must not use the names above (tests/scope.test.cjs checks this).
  function toRad(x) { return x * Math.PI / 180; }
  function distM(a, b) {   // [lat, lon] pairs, metres (equirectangular, fine at city scale)
    var x = toRad(b[1] - a[1]) * Math.cos(toRad((a[0] + b[0]) / 2)), y = toRad(b[0] - a[0]);
    return Math.sqrt(x * x + y * y) * 6371000;   // EARTH_RADIUS_M
  }
  function bearingDeg(a, b) {
    var y = Math.sin(toRad(b[1] - a[1])) * Math.cos(toRad(b[0]));
    var x = Math.cos(toRad(a[0])) * Math.sin(toRad(b[0])) - Math.sin(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.cos(toRad(b[1] - a[1]));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function angleDiff(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
