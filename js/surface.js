/* surface.js — estradas de terra / gravilha e estradas com portagem.
   Os servidores de rotas gratuitos não dizem o tipo de piso nem (no caso da OSRM) onde há portagens, por
   isso a app usa as suas próprias listas (data/unpaved/ e data/toll/, geradas do OpenStreetMap por
   tools/build_data.py) e compara-as com cada rota. */
"use strict";
(function (RC) {
  var cache = {}, order = [];
  var CELL = 20 / 111320; // células de ~20 m

  // descarrega uma zona e transforma cada estrada em pontos a cada ~10 m, numa grelha
  function loadTile(key, kind) {
    kind = kind || "unpaved";
    var ck = kind + "/" + key;
    if (cache[ck]) return cache[ck];
    var p = RC.fetchJson("data/" + kind + "/" + key + ".json", null, 20000).then(function (d) {
      var grid = {};
      (d.w || []).forEach(function (enc) {
        var pts = [[enc[0] / 1e5, enc[1] / 1e5]], la = enc[0], lo = enc[1];
        for (var i = 2; i + 1 < enc.length; i += 2) { la += enc[i]; lo += enc[i + 1]; pts.push([la / 1e5, lo / 1e5]); }
        RC.resample(pts, 10).forEach(function (q) {
          var k = Math.floor(q[0] / CELL) + ":" + Math.floor(q[1] / CELL);
          (grid[k] || (grid[k] = [])).push(q);
        });
      });
      return grid;
    }).catch(function () { delete cache[ck]; return {}; });
    cache[ck] = p; order.push(ck);
    if (order.length > 80) delete cache[order.shift()];
    return p;
  }

  function nearUnpaved(grid, q) {
    var cy = Math.floor(q[0] / CELL), cx = Math.floor(q[1] / CELL);
    for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
      var list = grid[(cy + dy) + ":" + (cx + dx)];
      if (list) for (var i = 0; i < list.length; i++) if (RC.fastDist(q, list[i]) < 9) return true;
    }
    return false;
  }

  /* Devolve os troços de uma linha que seguem estradas de um tipo ("unpaved" ou "toll"): [{from, to, len}]
     em metros ao longo dela. Só conta a partir de minLen seguidos (cruzar uma estrada, ou passar por baixo
     de uma autoestrada, não conta). */
  function analyse(coords, kind, minLen) {
    kind = kind || "unpaved"; minLen = minLen || 50;
    return RC.poi.index().then(function (idx) {
      if (!idx || !idx[kind] || !coords || coords.length < 2) return [];
      var STEP = 15, P = RC.resample(coords, STEP), size = idx.tile, keys = {};
      P.forEach(function (q) { var k = Math.floor(q[0] / size) + "_" + Math.floor(q[1] / size); if (idx[kind][k]) keys[k] = true; });
      var list = Object.keys(keys);
      if (!list.length) return [];
      return Promise.all(list.map(function (k) { return loadTile(k, kind); })).then(function (grids) {
        var byKey = {};
        list.forEach(function (k, i) { byKey[k] = grids[i]; });
        var runs = [], start = -1, lastHit = -1;
        P.forEach(function (q, i) {
          var k = Math.floor(q[0] / size) + "_" + Math.floor(q[1] / size);
          var hit = byKey[k] ? nearUnpaved(byKey[k], q) : false;
          if (hit) { if (start < 0 || i - lastHit > 3) { if (start >= 0) push(); start = i; } lastHit = i; }
        });
        if (start >= 0) push();
        function push() {
          var len = (lastHit - start) * STEP;
          if (len >= minLen) runs.push({ from: start * STEP, to: lastHit * STEP, len: len });
        }
        return runs;
      });
    });
  }

  function total(runs) { return runs.reduce(function (s, r) { return s + r.len; }, 0); }

  // junta a cada candidato os troços de terra (c.unpaved, c.unpavedM) e de portagem (c.tollRuns, c.toll)
  function annotate(cands) {
    return Promise.all(cands.map(function (c) {
      var a = analyse(c.coords).then(function (runs) { c.unpaved = runs; c.unpavedM = total(runs); })
        .catch(function () { c.unpaved = []; c.unpavedM = 0; });
      var b = analyse(c.coords, "toll", 250).then(function (runs) {
        c.tollRuns = runs;
        var km = Math.max(c.toll ? c.toll.km : 0, total(runs) / 1000);
        c.toll = { km: km, amount: km * 0.08 }; // ~0,08 €/km; motas com Via Verde pagam menos (classe 5)
      }).catch(function () { c.tollRuns = []; });
      return Promise.all([a, b]).then(function () { return c; });
    }));
  }

  // ponto de estrada de terra mais perto de p (até radiusM), para os percursos "Terra" passarem por lá
  function nearestDirt(p, radiusM) {
    return RC.poi.index().then(function (idx) {
      if (!idx || !idx.unpaved) return null;
      var k = Math.floor(p[0] / idx.tile) + "_" + Math.floor(p[1] / idx.tile);
      if (!idx.unpaved[k]) return null;
      return loadTile(k).then(function (grid) {
        // percorre só as células que têm terra (muito mais rápido do que varrer o raio todo)
        var best = null, bd = radiusM, cy = p[0] / CELL, cx = p[1] / CELL, lim = radiusM / 20 + 2;
        Object.keys(grid).forEach(function (key) {
          var ij = key.split(":");
          if (Math.abs(+ij[0] - cy) > lim || Math.abs(+ij[1] - cx) > lim * 1.4) return;
          var list = grid[key];
          for (var i = 0; i < list.length; i++) { var d = RC.fastDist(p, list[i]); if (d < bd) { bd = d; best = list[i]; } }
        });
        return best;
      });
    }).catch(function () { return null; });
  }

  RC.surface = {
    analyse: analyse, annotate: annotate, total: total, nearestDirt: nearestDirt,
    avoid: function () { return RC.settings.surface !== "any"; },
    text: function (m) { return m >= 50 ? " · ⚠ " + RC.fmtDist(m) + " de terra" : ""; }
  };
})(window.RC);
