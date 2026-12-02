/* radars.js — radares de velocidade.
   No mapa: só os que estão na rota ativa (ou todos, se escolheres "Todos" nas definições) e os teus.
   Voz: avisa sempre a ~200 m, mesmo com os radares escondidos. */
"use strict";
(function (RC) {
  var S = RC.settings;
  var MANUAL_KEY = "motonav_radars_v1", CACHE_KEY = "motonav_osm_radars_v2", TTL = 7 * 24 * 3600 * 1000;
  var manual = RC.load(MANUAL_KEY, []);   // os que marcaste tu: [{id, lat, lon, maxspeed}]
  var osm = [];                            // do OpenStreetMap
  var onRoute = null;                      // ids dos radares na rota ativa (null = sem rota)
  var layer = L.layerGroup().addTo(RC.map), manualLayer = L.layerGroup().addTo(RC.map);
  var warned = {}, buckets = {};
  var CELL = 0.01; // ~1 km

  function bucketKey(lat, lon) { return Math.floor(lat / CELL) + ":" + Math.floor(lon / CELL); }
  function rebuildBuckets() {
    buckets = {};
    osm.concat(manual).forEach(function (r) { var k = bucketKey(r.lat, r.lon); (buckets[k] || (buckets[k] = [])).push(r); });
  }
  function nearby(latlng) {
    var cy = Math.floor(latlng[0] / CELL), cx = Math.floor(latlng[1] / CELL), out = [];
    for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) out = out.concat(buckets[(cy + dy) + ":" + (cx + dx)] || []);
    return out;
  }

  function render() {
    layer.clearLayers();
    var showAll = S.radarShow === "all";
    osm.forEach(function (r) {
      if (!showAll && !(onRoute && onRoute[r.id])) return;
      L.circleMarker([r.lat, r.lon], { radius: 5, color: "#fff", weight: 1, fillColor: "#F59E0B", fillOpacity: 0.9 })
        .bindPopup("Radar" + (r.maxspeed ? " · limite " + r.maxspeed + " km/h" : "")).addTo(layer);
    });
  }
  function renderManual() {
    manualLayer.clearLayers();
    manual.forEach(function (r) {
      var m = L.marker([r.lat, r.lon], { icon: L.divIcon({ className: "", html: '<div class="radar-pin"></div>', iconSize: [17, 17], iconAnchor: [8, 8] }) }).addTo(manualLayer);
      m.on("click", function () {
        if (!window.confirm("Remover este radar?")) return;
        manual = manual.filter(function (x) { return x.id !== r.id; });
        RC.save(MANUAL_KEY, manual); renderManual(); rebuildBuckets();
      });
    });
  }

  // radares a menos de 40 m da rota
  function setRoute(coords) {
    if (!coords) { onRoute = null; render(); return; }
    var grid = RC.SpatialGrid(RC.resample(coords, 20), 50);
    onRoute = {};
    var count = 0;
    osm.forEach(function (r) { if (grid.near([r.lat, r.lon], 40)) { onRoute[r.id] = true; count++; } });
    onRoute._count = count;
    render();
  }

  function check(latlng) {
    var st = RC.state;
    nearby(latlng).forEach(function (r) {
      var isManual = r.id.charAt(0) === "u";
      if (onRoute && !isManual && !onRoute[r.id]) return; // em rota, só os que estão nela
      var d = RC.fastDist(latlng, [r.lat, r.lon]);
      if (d < 200) {
        // só os que estão à frente (não os que já passaste nem os da estrada ao lado)
        if (st.lastGoodHeading !== null && st.lastSpeedKmh >= 10 && d > 25 &&
            Math.abs(RC.angleDiff(st.lastGoodHeading, RC.bearingOf(latlng, [r.lat, r.lon]))) > 60) return;
        if (warned[r.id]) return;
        warned[r.id] = true;
        RC.speak("Atenção, radar de velocidade a 200 metros" + (r.maxspeed ? ", limite de " + r.maxspeed + " quilómetros por hora" : "") + ".");
        RC.toast("📷 Radar a 200 m" + (r.maxspeed ? " · limite " + r.maxspeed + " km/h" : ""));
      } else if (d > 500) warned[r.id] = false;
    });
  }

  function setOsm(list) { osm = list; rebuildBuckets(); if (onRoute) setRoute(RC.nav.coords()); else render(); }

  /* Fonte principal: data/radars.json (gerado todos os meses pelo GitHub, ver tools/build_data.py).
     Reserva: pedido ao Overpass, guardado no telemóvel 7 dias. */
  function loadFromOverpass() {
    var c = RC.load(CACHE_KEY, null);
    if (c && c.list) { setOsm(c.list); if (Date.now() - (c.t || 0) < TTL) return; }
    var q = '[out:json][timeout:60];(node["highway"="speed_camera"](36.8,-9.6,42.2,-6.1);node["enforcement"="maxspeed"](36.8,-9.6,42.2,-6.1););out body;';
    RC.overpass(q, 60000).then(function (data) {
      var list = (data.elements || []).map(function (el) {
        var ms = el.tags && el.tags.maxspeed;
        return { id: "o" + el.id, lat: el.lat, lon: el.lon, maxspeed: ms && /^\d+$/.test(ms) ? +ms : 0 };
      });
      if (!list.length) return;
      setOsm(list);
      RC.save(CACHE_KEY, { t: Date.now(), list: list });
    }).catch(function () {});
  }

  function init() {
    renderManual();
    RC.fetchJson("data/radars.json", null, 15000).then(function (d) {
      var list = (d.r || []).map(function (r, i) { return { id: "d" + i, lat: r[0] / 1e5, lon: r[1] / 1e5, maxspeed: r[2] || 0 }; });
      if (!list.length) throw new Error("vazio");
      setOsm(list);
    }).catch(loadFromOverpass);

    // toque longo no mapa: marcar um radar teu
    RC.map.on("contextmenu", function (e) {
      if (!window.confirm("Marcar um radar aqui?")) return;
      var sp = window.prompt("Limite de velocidade aqui, em km/h (deixa em branco se não souberes):", "");
      manual.push({ id: "u" + Date.now(), lat: e.latlng.lat, lon: e.latlng.lng, maxspeed: sp && /^\d+$/.test(sp.trim()) ? +sp.trim() : 0 });
      RC.save(MANUAL_KEY, manual); renderManual(); rebuildBuckets();
    });
  }

  RC.radars = {
    init: init, check: check, setRoute: setRoute, render: render,
    count: function () { return osm.length; },
    shown: function () { return layer.getLayers().length; }
  };
})(window.RC);
