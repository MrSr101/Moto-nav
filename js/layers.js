/* layers.js — menu ☰ Viagem → "Camadas": o que se pinta por cima do mapa. Cada linha liga/desliga uma camada:
   〰️ Estradas com curvas (curvymap.js), 👣 Por onde já passei (todas as voltas e viagens gravadas, a roxo)
   e 🟤 Estradas de terra (data/unpaved, todo o país, desenhada em quadrados de imagem a partir do zoom 10;
   clara = boa, escura = normal, tracejada = má).
   Com "curvas" e "já passei" ligadas, as estradas com curvas que já fizeste ficam esbatidas: sobressaem as que faltam.
   Escolhas guardadas em settings.layerRidden / settings.layerDirt. */
"use strict";
(function (RC) {
  var S = RC.settings, ridden = null, grid = null, dirt = null, canvas = null;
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

  /* ---------- 📐 As minhas curvas ----------
     As curvas onde mais inclinaste, tiradas de todas as voltas e viagens gravadas (cada ponto gravado tem a
     inclinação daquele momento). Uma curva = pontos seguidos a ≥ 20° para o mesmo lado (a ≥ 20 km/h); fica o
     ponto de maior inclinação. Passagens pela mesma curva (≤ 40 m) juntam-se: fica a melhor e conta-se quantas
     vezes lá passaste. Mostra as 40 melhores, com a cor pela inclinação; tocar dá o lado, a velocidade e o dia. */
  var leanLayer = null;
  function leanColor(l) { return l >= 48 ? "#DC2626" : l >= 40 ? "#F97316" : l >= 30 ? "#EAB308" : "#16A34A"; }
  function bestCurves(list) {
    var ev = [];
    list.forEach(function (t) {
      var run = null;
      (t.pts || []).forEach(function (p) {
        if (p[2] < (S.leanFrom || 0)) return; // antes de "Recomeçar" (ex.: testes de carro)
        var ln = p[4];
        if (ln != null && Math.abs(ln) >= 20 && (p[3] || 0) >= 20) {
          var dir = ln > 0 ? 1 : -1;
          if (run && run.dir !== dir) { ev.push(run); run = null; }
          if (!run) run = { dir: dir, lean: 0 };
          if (Math.abs(ln) > run.lean) { run.lean = Math.abs(ln); run.p = [p[0], p[1]]; run.kmh = p[3]; run.t = p[2]; }
        } else if (run) { ev.push(run); run = null; }
      });
      if (run) ev.push(run);
    });
    ev.sort(function (a, b) { return b.lean - a.lean; });
    var out = [];
    ev.forEach(function (e) {
      var m = null;
      for (var i = 0; i < out.length && !m; i++) if (RC.fastDist(out[i].p, e.p) < 40) m = out[i];
      if (m) m.n++; else { e.n = 1; out.push(e); }
    });
    return out.slice(0, 40);
  }
  function setLean(on) {
    S.layerLean = on; RC.saveSettings(); mark("btn-layer-lean", on);
    if (leanLayer) { RC.map.removeLayer(leanLayer); leanLayer = null; }
    if (!on) return Promise.resolve();
    leanLayer = L.layerGroup().addTo(RC.map);
    return RC.db.all("trips").then(function (list) {
      if (!leanLayer) return;
      var best = bestCurves(list);
      best.forEach(function (c, i) {
        var icon = L.divIcon({ className: "lean-pin", iconSize: null,
          html: '<span style="background:' + leanColor(c.lean) + '">' + Math.round(c.lean) + "°</span>" });
        var d = new Date(c.t * 1000);
        L.marker(c.p, { icon: icon, zIndexOffset: 400 - i }).bindPopup("<b>" + (i + 1) + ".ª · " + Math.round(c.lean) + "° à " + (c.dir > 0 ? "direita" : "esquerda") +
          "</b><br>" + c.kmh + " km/h · " + d.getDate() + "/" + (d.getMonth() + 1) + "/" + d.getFullYear() + (c.n > 1 ? "<br>Passaste aqui " + c.n + " vezes" : "")).addTo(leanLayer);
      });
      if (!best.length) RC.toast("Ainda não há curvas com inclinação gravada (≥ 20°).", 3500);
    }).catch(function () {});
  }

  /* ---------- 🟤 Estradas de terra ----------
     Desenhada em quadrados de imagem (L.GridLayer): cada quadrado do mapa pinta só os caminhos que lhe tocam,
     sem criar um objeto por caminho. Assim aguenta o país à vista desde o zoom 10 (~60 km de largura no
     telemóvel); mais longe seriam dezenas de MB de caminhos e esconde-se. */
  var dataCache = {}, dataOrder = [];
  function loadData(key) {
    if (dataCache[key]) return dataCache[key];
    var p = RC.fetchJson("data/unpaved/" + key + ".json", null, 20000).then(function (d) {
      // descodifica uma vez e já em Mercator ao zoom 0 (0–256): desenhar é só multiplicar por 2^zoom
      return (d.w || []).map(function (enc, wi) {
        var la = enc[0], lo = enc[1], n = enc.length / 2, pts = new Float64Array(n * 2), a0 = la, o0 = lo, a1 = la, o1 = lo;
        for (var i = 0, j = 0; i + 1 < enc.length; i += 2, j += 2) {
          if (i) { la += enc[i]; lo += enc[i + 1]; }
          if (la < a0) a0 = la; if (la > a1) a1 = la; if (lo < o0) o0 = lo; if (lo > o1) o1 = lo;
          var lat = la / 1e5 * Math.PI / 180;
          pts[j] = (lo / 1e5 + 180) / 360 * 256;
          pts[j + 1] = (0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / (2 * Math.PI)) * 256;
        }
        return { b: [a0 / 1e5, o0 / 1e5, a1 / 1e5, o1 / 1e5], q: d.q ? d.q[wi] : 1, p: pts };
      });
    }).catch(function () { delete dataCache[key]; return []; });
    dataCache[key] = p; dataOrder.push(key);
    if (dataOrder.length > 40) delete dataCache[dataOrder.shift()]; // memória: no máximo 40 zonas
    return p;
  }
  var DirtGrid = L.GridLayer.extend({
    createTile: function (c, done) {
      var tile = document.createElement("canvas"), size = this.getTileSize(), r = window.devicePixelRatio || 1, map = this._map;
      tile.width = size.x * r; tile.height = size.y * r;
      var nw = map.unproject(c.scaleBy(size), c.z), se = map.unproject(c.add([1, 1]).scaleBy(size), c.z);
      var s0 = se.lat, n0 = nw.lat, w0 = nw.lng, e0 = se.lng;
      RC.poi.index().then(function (idx) {
        if (!idx || !idx.unpaved) return [];
        var t = idx.tile, keys = [];
        for (var y = Math.floor(s0 / t); y <= Math.floor(n0 / t); y++)
          for (var x = Math.floor(w0 / t); x <= Math.floor(e0 / t); x++) if (idx.unpaved[y + "_" + x]) keys.push(y + "_" + x);
        return Promise.all(keys.map(loadData));
      }).then(function (parts) {
        var ctx = tile.getContext("2d"), origin = c.scaleBy(size), wid = c.z >= 14 ? 3 : c.z >= 12 ? 2.2 : 1.6, k = Math.pow(2, c.z) * size.x / 256;
        ctx.scale(r, r); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.lineWidth = wid;
        [0, 1, 2].forEach(function (q) {
          ctx.strokeStyle = DIRT[q].color; ctx.setLineDash(q === 2 ? [4, 4] : []);
          ctx.beginPath();
          parts.forEach(function (ways) {
            ways.forEach(function (w) {
              if ((w.q == null ? 1 : w.q) !== q || w.b[2] < s0 || w.b[0] > n0 || w.b[3] < w0 || w.b[1] > e0) return;
              for (var i = 0; i < w.p.length; i += 2) {
                var x = w.p[i] * k - origin.x, y = w.p[i + 1] * k - origin.y;
                if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
              }
            });
          });
          ctx.stroke();
        });
        done(null, tile);
      }).catch(function (e) { done(e, tile); });
      return tile;
    }
  });
  var hinted = false;
  function refreshDirt() {
    if (!dirt) return;
    if (RC.map.getZoom() < 10) {
      if (!hinted) { hinted = true; RC.toast("🟤 Aproxima um pouco para ver as estradas de terra.", 3000); }
    } else hinted = false;
  }
  function setDirt(on) {
    S.layerDirt = on; RC.saveSettings(); mark("btn-layer-dirt", on);
    if (dirt) { RC.map.removeLayer(dirt); dirt = null; }
    if (!on) return;
    dirt = new DirtGrid({ minZoom: 10, maxZoom: 20, opacity: 0.9, updateWhenIdle: true, keepBuffer: 1, zIndex: 3 }).addTo(RC.map);
    hinted = false;
    refreshDirt();
  }

  RC.layers = {
    doneFraction: doneFraction, setRidden: setRidden, setDirt: setDirt, setLean: setLean, _best: bestCurves,
    init: function () {
      RC.$("btn-layers").addEventListener("click", function () { RC.ui.open("layers-sheet"); });
      RC.$("btn-layer-ridden").addEventListener("click", function () { setRidden(!S.layerRidden); });
      RC.$("btn-layer-dirt").addEventListener("click", function () { setDirt(!S.layerDirt); });
      RC.$("btn-layer-lean").addEventListener("click", function () { setLean(!S.layerLean); });
      RC.$("btn-lean-reset").addEventListener("click", function () {
        RC.confirm("Apagar as curvas guardadas até agora? As voltas gravadas ficam.", { ok: "Apagar", danger: true }).then(function (ok) {
          if (!ok) return;
          S.leanFrom = Math.round(Date.now() / 1000); RC.saveSettings();
          if (S.layerLean) setLean(true);
          RC.toast("As minhas curvas recomeçam a partir de agora.", 3500);
        });
      });
      RC.map.on("moveend", refreshDirt);
      if (S.layerRidden) setRidden(true);
      if (S.layerDirt) setDirt(true);
      if (S.layerLean) setLean(true);
    }
  };
})(window.RC);
