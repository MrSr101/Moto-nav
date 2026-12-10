/* curvymap.js — camada "Estradas com curvas" (menu ☰ Viagem → Camadas; desligada por omissão).
   Pinta as estradas mais sinuosas da zona que estás a ver: amarelo, laranja e vermelho (mais curvas).
   Dados em data/curvy/ (gerados por tools/build_data.py). Tocar numa estrada escolhe-a como destino. */
"use strict";
(function (RC) {
  var COLORS = ["", "#FACC15", "#F97316", "#DC2626"];
  var layer = null, on = false, cache = {}, shown = {};

  function load(key) {
    if (!cache[key]) cache[key] = RC.fetchJson("data/curvy/" + key + ".json", null, 20000).then(function (d) {
      return (d.r || []).map(function (enc) {
        var pts = [[enc[1] / 1e5, enc[2] / 1e5]], la = enc[1], lo = enc[2];
        for (var i = 3; i + 1 < enc.length; i += 2) { la += enc[i]; lo += enc[i + 1]; pts.push([la / 1e5, lo / 1e5]); }
        return { level: enc[0], pts: pts };
      });
    }).catch(function () { delete cache[key]; return []; });
    return cache[key];
  }

  function refresh() {
    if (!on) return;
    var hint = RC.$("curvy-hint");
    if (RC.map.getZoom() < 8) { if (hint) hint.textContent = "Aproxima o mapa para ver as estradas com curvas."; return; }
    RC.poi.index().then(function (idx) {
      if (!idx || !idx.curvy) { RC.toast("A camada de estradas com curvas ainda está a ser preparada. Tenta mais logo."); return; }
      var b = RC.map.getBounds(), size = idx.tile;
      for (var y = Math.floor(b.getSouth() / size); y <= Math.floor(b.getNorth() / size); y++)
        for (var x = Math.floor(b.getWest() / size); x <= Math.floor(b.getEast() / size); x++) {
          var key = y + "_" + x;
          if (!idx.curvy[key] || shown[key]) continue;
          shown[key] = true;
          load(key).then(function (secs) {
            if (!on) return;
            secs.forEach(function (s) {
              // com a camada "Por onde já passei": as que já fizeste ficam esbatidas
              var done = RC.layers && RC.layers.doneFraction(s.pts) >= 0.6;
              L.polyline(s.pts, { color: COLORS[s.level], weight: 2 + s.level, opacity: done ? 0.3 : 0.8, dashArray: done ? "4 6" : null, lineCap: "round" })
                .on("click", function (e) {
                  L.DomEvent.stopPropagation(e);
                  RC.ui.chooseDest([e.latlng.lat, e.latlng.lng], "Estrada com curvas");
                })
                .addTo(layer);
            });
          });
        }
    });
  }

  function set(v) {
    on = v; RC.settings.curvyLayer = v; RC.saveSettings();
    if (!layer) layer = L.layerGroup();
    if (v) { layer.addTo(RC.map); refresh(); }
    else { layer.clearLayers(); RC.map.removeLayer(layer); shown = {}; }
    var b = RC.$("btn-curvy"); if (b) b.classList.toggle("active", v);
  }

  RC.curvyMap = {
    redraw: function () { if (!on) return; layer.clearLayers(); shown = {}; refresh(); },
    toggle: function () { set(!on); RC.toast(on ? "Estradas com curvas: amarelo, laranja e vermelho (mais curvas)" : "Camada de curvas escondida", 3500); },
    init: function () { RC.map.on("moveend", refresh); if (RC.settings.curvyLayer) set(true); }
  };
})(window.RC);
