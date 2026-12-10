/* layers.js — menu ☰ Viagem → "Camadas": o que se pinta por cima do mapa. Cada linha liga/desliga uma camada:
   〰️ Estradas com curvas (curvymap.js), 👣 Por onde já passei (todas as voltas e viagens gravadas, a roxo)
   e 🟤 Estradas de terra (data/unpaved, todo o país, mas só se desenha a zona que estás a ver a partir do zoom 12 —
   mais longe seriam centenas de milhares de caminhos; ao afastar esconde-se para não parecer que só há terra
   num sítio; clara = boa, escura = normal, tracejada = má).
   Com "curvas" e "já passei" ligadas, as estradas com curvas que já fizeste ficam esbatidas: sobressaem as que faltam.
   Escolhas guardadas em settings.layerRidden / settings.layerDirt. */
"use strict";
(function (RC) {
  var S = RC.settings, ridden = null, grid = null, dirt = null, dirtShown = {}, canvas = null;
  var DIRT = [{ color: "#E0A867", dash: null }, { color: "#A0522D", dash: null }, { color: "#6B3E1F", dash: "5 5" }];

  function renderer() { return canvas || (canvas = L.canvas({ padding: 0.4 })); }
  function mark(id, on) { var b = RC.$(id); if (b) b.classList.toggle("active", !!on); }

  /* ---------- 👣 Por onde já passei ---------- */
  function setRidden(on) {
    S.layerRidden = on; RC.saveSettings(); mark("btn-layer-ridden", on);
    if (ridden) { RC.map.removeLayer(ridden); ridden = null; }
    grid = null;
    if (!on) { if (RC.curvyMap) RC.curvyMap.redraw(); return Promise.resolve(); }
    ridden = L.layerGroup().addTo(RC.map);
    return RC.db.all("trips").then(function (list) {
      if (!ridden) return;
      var all = [];
      list.forEach(function (t) {
        var part = [];
        (t.pts || []).forEach(function (p) {
          var q = [p[0], p[1]], prev = part[part.length - 1];
          if (prev && RC.fastDist(prev, q) > 600) { flush(); prev = null; } // buraco do GPS: não liga os dois lados
          if (!prev || RC.fastDist(prev, q) >= 30) part.push(q);
        });
        flush();
        function flush() {
          if (part.length > 1) {
            L.polyline(part, { renderer: renderer(), color: "#A78BFA", weight: 5, opacity: 0.55, lineCap: "round", lineJoin: "round", interactive: false }).addTo(ridden);
            all.push.apply(all, part);
          }
          part = [];
        }
      });
      grid = all.length ? RC.SpatialGrid(all, 60) : null;
      if (RC.curvyMap) RC.curvyMap.redraw();
      if (!all.length) RC.toast("Ainda não há voltas gravadas para mostrar.", 3000);
    }).catch(function () {});
  }
  // fração de uma linha que já fizeste (a menos de 40 m de um ponto gravado); 0 sem a camada ligada
  function doneFraction(pts) {
    if (!grid || pts.length < 2) return 0;
    var res = RC.resample(pts, 60), hit = 0;
    res.forEach(function (p) { if (grid.near(p, 40)) hit++; });
    return hit / res.length;
  }

  /* ---------- 🟤 Estradas de terra ---------- */
  var hinted = false;
  function refreshDirt() {
    if (!dirt) return;
    if (RC.map.getZoom() < 12) {
      if (RC.map.hasLayer(dirt)) RC.map.removeLayer(dirt);
      if (!hinted) { hinted = true; RC.toast("🟤 Aproxima o mapa para ver as estradas de terra dessa zona.", 3500); }
      return;
    }
    hinted = false;
    if (!RC.map.hasLayer(dirt)) dirt.addTo(RC.map);
    RC.poi.index().then(function (idx) {
      if (!idx || !idx.unpaved || !dirt) return;
      var b = RC.map.getBounds(), size = idx.tile, want = {};
      for (var y = Math.floor(b.getSouth() / size); y <= Math.floor(b.getNorth() / size); y++)
        for (var x = Math.floor(b.getWest() / size); x <= Math.floor(b.getEast() / size); x++) want[y + "_" + x] = true;
      // tira as zonas que já não se veem (poupa memória ao andar pelo país)
      Object.keys(dirtShown).forEach(function (k) { if (!want[k] && dirtShown[k] !== true) { dirt.removeLayer(dirtShown[k]); delete dirtShown[k]; } });
      Object.keys(want).forEach(function (key) {
          if (!idx.unpaved[key] || dirtShown[key]) return;
          dirtShown[key] = true;
          RC.fetchJson("data/unpaved/" + key + ".json", null, 20000).then(function (d) {
            if (!dirt || !dirtShown[key]) return;
            var g = L.layerGroup().addTo(dirt);
            dirtShown[key] = g;
            (d.w || []).forEach(function (enc, wi) {
              var pts = [[enc[0] / 1e5, enc[1] / 1e5]], la = enc[0], lo = enc[1], q = d.q ? d.q[wi] : 1, st = DIRT[q] || DIRT[1];
              for (var i = 2; i + 1 < enc.length; i += 2) { la += enc[i]; lo += enc[i + 1]; pts.push([la / 1e5, lo / 1e5]); }
              L.polyline(pts, { renderer: renderer(), color: st.color, weight: 3, opacity: 0.9, dashArray: st.dash, interactive: false }).addTo(g);
            });
          }).catch(function () { delete dirtShown[key]; });
      });
    });
  }
  function setDirt(on) {
    S.layerDirt = on; RC.saveSettings(); mark("btn-layer-dirt", on);
    if (dirt) { RC.map.removeLayer(dirt); dirt = null; dirtShown = {}; }
    if (!on) return;
    dirt = L.layerGroup().addTo(RC.map);
    hinted = false;
    refreshDirt();
  }

  RC.layers = {
    doneFraction: doneFraction, setRidden: setRidden, setDirt: setDirt,
    init: function () {
      RC.$("btn-layers").addEventListener("click", function () { RC.ui.open("layers-sheet"); });
      RC.$("btn-layer-ridden").addEventListener("click", function () { setRidden(!S.layerRidden); });
      RC.$("btn-layer-dirt").addEventListener("click", function () { setDirt(!S.layerDirt); });
      RC.map.on("moveend", refreshDirt);
      if (S.layerRidden) setRidden(true);
      if (S.layerDirt) setDirt(true);
    }
  };
})(window.RC);
