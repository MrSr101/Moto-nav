/* police.js — 👮 Polícia: não há dados abertos de operações STOP (o Waze não partilha os avisos dele), por isso
   são os teus e os do teu grupo.
   - Marcar: menu ☰ Viagem → "👮 Polícia aqui" (onde estás, no teu sentido) ou toque longo no mapa → "👮 Polícia".
   - Dura 2 h. Se estiveres num Grupo, vai para os outros (mensagem { k: "a", w: "pol", lat, lon, hd, t }).
   - A andar: quando estiver ~800 m à tua frente (e no teu sentido, se se souber), a voz diz
     "Polícia reportada à frente, a 800 metros." uma vez. No mapa: 👮 pequeno. */
"use strict";
(function (RC) {
  var KEY = "motonav_police_v1", TTL = 2 * 3600e3, list = [], layer = null, said = {};

  function alive() { var now = Date.now(); list = list.filter(function (p) { return now - p.t < TTL; }); return list; }
  function draw() {
    if (layer) layer.clearLayers(); else layer = L.layerGroup().addTo(RC.map);
    alive().forEach(function (p) {
      L.marker([p.lat, p.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [24, 24], html: "👮" }) }).addTo(layer);
    });
  }
  function add(p, fromGroup) {
    if (!p || !isFinite(p.lat) || !isFinite(p.lon) || Date.now() - (p.t || 0) > TTL) return;
    if (alive().some(function (o) { return RC.fastDist([o.lat, o.lon], [p.lat, p.lon]) < 150; })) return;
    list.push({ id: p.id || "p" + Date.now(), lat: p.lat, lon: p.lon, hd: p.hd == null ? null : p.hd, t: p.t || Date.now(), n: p.n || "" });
    RC.save(KEY, list); draw();
    if (fromGroup) RC.toast("👮 " + (p.n || "Alguém do grupo") + " marcou polícia.", 4000);
  }
  function report(latlng, hd) {
    if (!latlng) { RC.toast("Espera pela localização GPS."); return; }
    var p = { id: "p" + Date.now(), lat: +latlng[0].toFixed(5), lon: +latlng[1].toFixed(5), hd: hd == null ? null : Math.round(hd), t: Date.now(), n: RC.settings.riderName || "" };
    add(p);
    var g = RC.group && RC.group.send ? RC.group.send({ k: "a", w: "pol", lat: p.lat, lon: p.lon, hd: p.hd, t: Math.round(p.t / 1000) }) : false;
    RC.toast("👮 Polícia marcada durante 2 h" + (g ? " e enviada ao grupo." : "."), 3500);
  }
  function onPosition(latlng, kmh, heading) {
    if (!list.length || kmh < 15 || heading == null) return;
    alive().forEach(function (p) {
      if (said[p.id]) return;
      var d = RC.fastDist(latlng, [p.lat, p.lon]);
      if (d > 900 || d < 60) return;
      // à frente (±35°) e no mesmo sentido (se quem marcou ia a andar)
      if (Math.abs(RC.angleDiff(heading, RC.bearingOf(latlng, [p.lat, p.lon]))) > 35) return;
      if (p.hd != null && Math.abs(RC.angleDiff(heading, p.hd)) > 60) return;
      said[p.id] = true;
      RC.speak("Polícia reportada à frente, a " + RC.sayDist(Math.round(d / 100) * 100) + ".");
    });
  }

  RC.police = {
    add: add, report: report, onPosition: onPosition, list: function () { return alive().slice(); },
    init: function () {
      list = RC.load(KEY, []); draw();
      RC.$("btn-police").addEventListener("click", function () {
        RC.ui.closeAll();
        var st = RC.state;
        report(st.lastLatLng, (st.lastSpeedKmh || 0) >= 8 ? st.lastGoodHeading : null);
      });
      setInterval(function () { if (layer && list.length) { var n = list.length; alive(); if (list.length !== n) { RC.save(KEY, list); draw(); } } }, 60000);
    }
  };
})(window.RC);
