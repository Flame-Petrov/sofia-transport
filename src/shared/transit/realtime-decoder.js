  // ---------- GTFS-Realtime decoder (minimal schema) ----------
  var PROTO = [
    'syntax = "proto2"; package transit_realtime;',
    'message FeedMessage { optional FeedHeader header = 1; repeated FeedEntity entity = 2; }',
    'message FeedHeader { optional string gtfs_realtime_version = 1; optional uint64 timestamp = 3; }',
    'message FeedEntity { optional string id = 1; optional bool is_deleted = 2; optional TripUpdate trip_update = 3; optional VehiclePosition vehicle = 4; }',
    'message TripUpdate { optional TripDescriptor trip = 1; repeated StopTimeUpdate stop_time_update = 2;',
    '  optional VehicleDescriptor vehicle = 3; optional uint64 timestamp = 4; optional int32 delay = 5; }',
    'message StopTimeUpdate { optional uint32 stop_sequence = 1; optional StopTimeEvent arrival = 2;',
    '  optional StopTimeEvent departure = 3; optional string stop_id = 4; optional int32 schedule_relationship = 5; }',
    'message StopTimeEvent { optional int32 delay = 1; optional int64 time = 2; optional int32 uncertainty = 3; }',
    'message VehiclePosition { optional TripDescriptor trip = 1; optional Position position = 2;',
    '  optional uint32 current_stop_sequence = 3; optional uint64 timestamp = 5; optional string stop_id = 7;',
    '  optional VehicleDescriptor vehicle = 8; }',
    'message TripDescriptor { optional string trip_id = 1; optional string start_time = 2; optional string start_date = 3;',
    '  optional string route_id = 5; optional uint32 direction_id = 6; }',
    'message VehicleDescriptor { optional string id = 1; optional string label = 2; optional string license_plate = 3; }',
    'message Position { optional float latitude = 1; optional float longitude = 2; optional float bearing = 3;',
    '  optional double odometer = 4; optional float speed = 5; }'
  ].join('\n');
  // protobuf.js comes from a CDN. When the page's copy did not load, the same file (same hash) is asked for from the
  // CDN MapLibre comes from, at each feed check until it is there. Before, one missing file stopped the whole page on
  // its loading screen.
  var PROTOBUF_BACKUP = 'https://unpkg.com/protobufjs@7.2.6/dist/protobuf.min.js';
  var FeedMessage = null, protobufLoading = null;
  function protobufReady() {
    if (typeof protobuf !== 'undefined') return Promise.resolve();
    if (!protobufLoading) {
      protobufLoading = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.crossOrigin = 'anonymous';
        s.integrity = document.getElementById('protobufLibrary').integrity;
        s.onload = function () { resolve(); };
        s.onerror = function () { protobufLoading = null; s.remove(); reject(new Error('the live data reader did not load')); };
        s.src = PROTOBUF_BACKUP;
        document.head.appendChild(s);
      });
    }
    return protobufLoading;
  }
  function decode(buf) {
    if (!FeedMessage) FeedMessage = protobuf.parse(PROTO, { keepCase: true }).root.lookupType('transit_realtime.FeedMessage');
    var msg = FeedMessage.toObject(FeedMessage.decode(new Uint8Array(buf)), { longs: Number });
    // every feed file has a header: an empty answer is a failed check, not a city without vehicles
    if (!msg.header) throw new Error('the feed file is empty');
    return dropReservedIds(msg);
  }
  // Feed ids become keys of plain objects, where a name every object already has reads as an existing record
  // (reservedKey, shared/storage/preferences.js): one such vehicle kept all the later ones from moving.
  function dropReservedIds(msg) {
    function bad(trip, vehicle) {
      return !!trip && (reservedKey(trip.trip_id) || reservedKey(trip.route_id)) ||
        !!vehicle && (reservedKey(vehicle.id) || reservedKey(vehicle.label) || reservedKey(vehicle.license_plate));
    }
    msg.entity = (msg.entity || []).filter(function (e) {
      var v = e.vehicle, tu = e.trip_update;
      if (reservedKey(e.id) || v && bad(v.trip, v.vehicle) || tu && bad(tu.trip, tu.vehicle)) return false;
      if (tu && tu.stop_time_update) tu.stop_time_update = tu.stop_time_update.filter(function (u) { return !reservedKey(u.stop_id); });
      return true;
    });
    return msg;
  }

