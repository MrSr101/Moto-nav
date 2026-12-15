/* radars.js — radares de velocidade.
   No mapa: só os que estão na rota ativa (ou todos, se escolheres "Todos" nas definições) e os teus.
   Voz (sempre, mesmo com os radares escondidos): à distância escolhida nas Definições (300 m, 500 m
   ou 1 km) e outra vez a 100 m. Controlos de velocidade média: avisa antes, diz quando começa,
   mostra a tua média ao lado da velocidade e diz a média final quando acaba. */
"use strict";
(function (RC) {
  var S = RC.settings;
  var MANUAL_KEY = "motonav_radars_v1", CACHE_KEY = "motonav_osm_radars_v2", TTL = 7 * 24 * 3600 * 1000;
  var manual = RC.load(MANUAL_KEY, []);   // os que marcaste tu: [{id, lat, lon, maxspeed}]
  var osm = [];                            // do OpenStreetMap
  var onRoute = null;                      // ids dos radares na rota ativa (null = sem rota)
  var layer = L.layerGroup().addTo(RC.map), manualLayer = L.layerGroup().addTo(RC.map), secLayer = L.layerGroup().addTo(RC.map);
  var secOnRoute = [], secPaths = {}; // troços de velocidade média na rota (com o desenho) e desenhos já pedidos
  var warned = {}, buckets = {}, sections = [], secWarned = {}, active = null;
  var CELL = 0.015; // ~1,5 km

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
        .bindPopup((r.kind === 1 ? "Radar de velocidade média" : "Radar") + (r.maxspeed ? " · limite " + r.maxspeed + " km/h" : "")).addTo(layer);
    });
    renderSections();
  }

  /* Controlo de velocidade média desenhado como um troço contínuo (faixa laranja às riscas, do início ao fim),
     não como um ponto. Na rota: o bocado da rota entre o início e o fim. Com "Todos": o caminho pela estrada
     entre o início e o fim (pedido uma vez e guardado). */
  function secLine(path, sec) {
    var label = "Controlo de velocidade média" + (sec.ms ? " · limite " + sec.ms + " km/h" : "");
    L.polyline(path, { color: "#F59E0B", weight: 9, opacity: 0.35, lineCap: "butt", interactive: false }).addTo(secLayer);
    L.polyline(path, { color: "#F59E0B", weight: 4, opacity: 0.95, dashArray: "10 7", lineCap: "butt" }).bindPopup(label).addTo(secLayer);
    [path[0], path[path.length - 1]].forEach(function (p) {
      L.circleMarker(p, { radius: 4, color: "#fff", weight: 1.5, fillColor: "#F59E0B", fillOpacity: 1 }).bindPopup(label).addTo(secLayer);
    });
  }
  function renderSections() {
    secLayer.clearLayers();
    if (onRoute) { secOnRoute.forEach(function (x) { secLine(x.path, x.sec); }); if (S.radarShow !== "all") return; }
    if (S.radarShow !== "all") return;
    sections.forEach(function (sec, i) {
      if (onRoute && secOnRoute.some(function (x) { return x.sec === sec; })) return;
      if (secPaths[i]) { secLine(secPaths[i], sec); return; }
      secPaths[i] = [sec.a, sec.b]; // enquanto não chega o caminho pela estrada
      secLine(secPaths[i], sec);
      if (RC.quickRoute) RC.quickRoute([sec.a, sec.b]).then(function (c) {
        if (c && c.coords && c.distance < RC.fastDist(sec.a, sec.b) * 2 + 500) { secPaths[i] = c.coords; renderSections(); }
      }).catch(function () {});
    });
  }
  function renderManual() {
    manualLayer.clearLayers();
    manual.forEach(function (r) {
      var m = L.marker([r.lat, r.lon], { icon: L.divIcon({ className: "", html: '<div class="radar-pin"></div>', iconSize: [17, 17], iconAnchor: [8, 8] }) }).addTo(manualLayer);
      m.on("click", function () {
        RC.confirm("Remover este radar?", { ok: "Remover", danger: true }).then(function (ok) {
          if (!ok) return;
          manual = manual.filter(function (x) { return x.id !== r.id; });
          RC.save(MANUAL_KEY, manual); renderManual(); rebuildBuckets();
        });
      });
    });
  }

  // radares a menos de 40 m da rota
  function setRoute(coords) {
    if (!coords) { onRoute = null; render(); return; }
    var P = RC.resample(coords, 20), grid = RC.SpatialGrid(P, 50);
    onRoute = {};
    var count = 0;
    osm.forEach(function (r) {
      var q = [r.lat, r.lon], h = grid.near(q, 40);
      if (!h) return;
      // sentido da rota ali e de que lado da rota fica o radar
      var i = h.i, rb = RC.bearingOf(P[Math.max(0, i - 1)], P[Math.min(P.length - 1, i + 1)]);
      if (r.dir >= 0 && Math.abs(RC.angleDiff(rb, r.dir)) > 70) return; // controla o outro sentido
      var side = RC.fastDist(P[i], q) * Math.sin(RC.toRad(RC.bearingOf(P[i], q) - rb));
      if (r.dir < 0 && side < -12) return; // está na faixa do outro lado (à esquerda de quem vai na rota)
      onRoute[r.id] = true; count++;
    });
    secOnRoute = [];
    var cum = RC.cumDist(coords);
    sections.forEach(function (sec) {
      var ha = grid.near(sec.a, 60), hb = grid.near(sec.b, 60);
      if (!ha || !hb || hb.i <= ha.i) return; // o troço não está na rota, ou é do outro sentido
      var from = ha.i * 20, to = hb.i * 20, path = [];
      for (var k = 0; k < coords.length; k++) if (cum[k] >= from && cum[k] <= to) path.push(coords[k]);
      path.unshift(sec.a); path.push(sec.b);
      secOnRoute.push({ sec: sec, path: path });
    });
    onRoute._count = count;
    render();
  }

  function ahead(latlng, p, d) {
    var st = RC.state;
    // só o que está à frente (não o que já passaste nem o da estrada ao lado)
    return st.lastGoodHeading === null || st.lastSpeedKmh < 10 || d < 40 ||
      Math.abs(RC.angleDiff(st.lastGoodHeading, RC.bearingOf(latlng, p))) <= 45;
  }
  function round50(d) { return d < 150 ? Math.round(d / 10) * 10 : Math.round(d / 50) * 50; }

  /* Radar do outro sentido? Muitos radares estão aos pares (um em cada faixa, a 10–25 m um do outro).
     Se o OpenStreetMap disser o sentido ("direction"), usa-o. Senão, de cada par fica só o que está do teu
     lado (à direita de quem circula, em Portugal). */
  function otherDirection(latlng, r, list) {
    var st = RC.state, h = st.lastGoodHeading;
    if (h === null || st.lastSpeedKmh < 10) return false;
    if (r.dir >= 0) return Math.abs(RC.angleDiff(h, r.dir)) > 70;
    var side = function (x) { var d = RC.fastDist(latlng, [x.lat, x.lon]); return d * Math.sin(RC.toRad(RC.bearingOf(latlng, [x.lat, x.lon]) - h)); };
    var twins = list.filter(function (x) { return x !== r && x.kind === r.kind && RC.fastDist([x.lat, x.lon], [r.lat, r.lon]) < 60; });
    if (!twins.length) return false;
    var mine = side(r);
    return twins.some(function (x) { return side(x) > mine + 4; }); // há outro mais à direita: este é o do outro sentido
  }

  function check(latlng) {
    var far = S.radarWarn || 500, near = nearby(latlng);
    near.forEach(function (r) {
      var isManual = r.id.charAt(0) === "u";
      if (onRoute && !isManual && !onRoute[r.id]) return; // em rota, só os que estão nela
      if (!isManual && otherDirection(latlng, r, near)) return;
      var p = [r.lat, r.lon], d = RC.fastDist(latlng, p), w = warned[r.id] || (warned[r.id] = {});
      if (d > far + 300) { w.far = w.near = w.farSaid = false; return; }
      if (!ahead(latlng, p, d)) return;
      var what = r.kind === 1 ? "Radar de velocidade média" : "Radar", lim = r.maxspeed ? ", limite " + r.maxspeed : "";
      if (!w.far && d <= far && d > 160) {
        w.far = true;
        RC.speak(what + " a " + RC.sayDist(round50(d)) + lim + ".", { urgent: true });
        RC.toast("📷 " + what + " a " + RC.fmtDist(round50(d)) + (r.maxspeed ? " · " + r.maxspeed + " km/h" : ""), 5000);
      } else if (!w.near && d <= 120) {
        w.near = w.far = true;
        RC.speak(what + " a " + RC.sayDist(round50(d)) + lim + ".", { urgent: true }); // diz sempre o limite do radar
      }
      if (w.far) w.farSaid = true;
    });
    checkSections(latlng);
  }

  /* ---------- Controlo de velocidade média ---------- */
  function checkSections(latlng) {
    var st = RC.state, now = Date.now(), far = S.radarWarn || 500;
    if (active) {
      var step = RC.fastDist(active.last, latlng);
      if (step < 500) active.dist += step;
      active.last = latlng;
      var secs = (now - active.t0) / 1000, avg = secs > 5 ? active.dist / secs * 3.6 : st.lastSpeedKmh;
      st.sectionAvg = avg; st.sectionLimit = active.sec.ms;
      var dEnd = RC.fastDist(latlng, active.sec.b);
      if (dEnd < 60) {
        RC.speak("Fim do controlo de velocidade média. A tua média foi de " + Math.round(avg) + (active.sec.ms && avg > active.sec.ms ? ", acima do limite." : "."), { urgent: true });
        end();
      } else if (active.dist > active.len * 1.8 + 2000 || secs > 7200) end(); // saíste do troço
      return;
    }
    sections.forEach(function (sec, i) {
      var dA = RC.fastDist(latlng, sec.a), w = secWarned[i] || (secWarned[i] = {});
      if (dA > far + 300) { w.far = false; return; }
      // a ir no sentido do controlo (do início para o fim)
      var h = st.lastGoodHeading, toward = h === null || Math.abs(RC.angleDiff(h, RC.bearingOf(sec.a, sec.b))) < 70;
      if (!toward) return;
      if (!w.far && dA <= far && dA > 80 && ahead(latlng, sec.a, dA)) {
        w.far = true;
        RC.speak("Controlo de velocidade média a " + RC.sayDist(round50(dA)) + (sec.ms ? ", limite " + sec.ms : "") + ".", { urgent: true });
      }
      if (dA < 50) {
        active = { sec: sec, t0: now, dist: 0, last: latlng, len: RC.fastDist(sec.a, sec.b) };
        RC.speak("Início do controlo de velocidade média" + (sec.ms ? ", limite " + sec.ms : "") + ".", { urgent: true });
      }
    });
  }
  function end() { active = null; RC.state.sectionAvg = null; RC.state.sectionLimit = null; }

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
      var list = (d.r || []).map(function (r, i) { return { id: "d" + i, lat: r[0] / 1e5, lon: r[1] / 1e5, maxspeed: r[2] || 0, kind: r[3] || 0, dir: r[4] == null ? -1 : r[4] }; });
      sections = (d.s || []).map(function (x) { return { a: [x[0] / 1e5, x[1] / 1e5], b: [x[2] / 1e5, x[3] / 1e5], ms: x[4] || 0 }; });
      if (!list.length) throw new Error("vazio");
      setOsm(list);
    }).catch(loadFromOverpass);

    // toque longo no mapa: marcar um radar ou uma bomba que faltem nos dados
    RC.map.on("contextmenu", function (e) {
      var ll = [e.latlng.lat, e.latlng.lng];
      RC.ask("Marcar aqui:", [["📷 Radar", function () {
        RC.prompt("Limite de velocidade no radar (km/h)", "", { type: "number", placeholder: "Em branco se não souberes" }).then(function (sp) {
          if (sp === null) return;
          manual.push({ id: "u" + Date.now(), lat: ll[0], lon: ll[1], maxspeed: sp && /^\d+$/.test(sp.trim()) ? +sp.trim() : 0 });
          RC.save(MANUAL_KEY, manual); renderManual(); rebuildBuckets();
        });
      }], ["⛽ Bomba", function () {
        RC.prompt("Nome da bomba", "", { placeholder: "Ex.: Intermarché" }).then(function (nm) {
          if (nm === null) return;
          RC.poi.addMine("amenity=fuel", ll, nm.trim() || "Bomba");
          RC.toast("⛽ Bomba guardada: conta para a autonomia e as pesquisas.", 3500);
        });
      }], ["👮 Polícia", function () { if (RC.police) RC.police.report(ll, null); }], ["✕"]], 15000);
    });
  }

  RC.radars = {
    init: init, check: check, setRoute: setRoute, render: render,
    count: function () { return osm.length; },
    sections: function () { return sections.length; },
    shown: function () { return layer.getLayers().length; }
  };
})(window.RC);
