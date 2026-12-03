/* surface.js — estradas de terra / gravilha.
   A OSRM não diz o tipo de piso, por isso a app usa a sua própria lista de estradas sem alcatrão
   (data/unpaved/, gerada do OpenStreetMap por tools/build_data.py) e compara-a com cada rota. */
"use strict";
(function (RC) {
  var cache = {}, order = [];
  var CELL = 20 / 111320; // células de ~20 m

  // descarrega uma zona e transforma cada estrada em pontos a cada ~10 m, numa grelha
  function loadTile(key) {
    if (cache[key]) return cache[key];
    var p = RC.fetchJson("data/unpaved/" + key + ".json", null, 20000).then(function (d) {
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
    }).catch(function () { delete cache[key]; return {}; });
    cache[key] = p; order.push(key);
    if (order.length > 60) delete cache[order.shift()];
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

  /* Devolve os troços de terra de uma linha: [{from, to, len}] em metros ao longo dela.
     Só conta se forem pelo menos 50 m seguidos (cruzar uma estrada de terra não conta). */
  function analyse(coords) {
    return RC.poi.index().then(function (idx) {
      if (!idx || !idx.unpaved || !coords || coords.length < 2) return [];
      var STEP = 15, P = RC.resample(coords, STEP), size = idx.tile, keys = {};
      P.forEach(function (q) { var k = Math.floor(q[0] / size) + "_" + Math.floor(q[1] / size); if (idx.unpaved[k]) keys[k] = true; });
      var list = Object.keys(keys);
      if (!list.length) return [];
      return Promise.all(list.map(loadTile)).then(function (grids) {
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
          if (len >= 50) runs.push({ from: start * STEP, to: lastHit * STEP, len: len });
        }
        return runs;
      });
    });
  }

  function total(runs) { return runs.reduce(function (s, r) { return s + r.len; }, 0); }

  // junta a cada candidato os troços de terra (c.unpaved, c.unpavedM)
  function annotate(cands) {
    return Promise.all(cands.map(function (c) {
      return analyse(c.coords).then(function (runs) { c.unpaved = runs; c.unpavedM = total(runs); return c; })
        .catch(function () { c.unpaved = []; c.unpavedM = 0; return c; });
    }));
  }

  // ponto de estrada de terra mais perto de p (até radiusM), para os percursos "Terra" passarem por lá
  function nearestDirt(p, radiusM) {
    return RC.poi.index().then(function (idx) {
      if (!idx || !idx.unpaved) return null;
      var k = Math.floor(p[0] / idx.tile) + "_" + Math.floor(p[1] / idx.tile);
      if (!idx.unpaved[k]) return null;
      return loadTile(k).then(function (grid) {
        var n = Math.ceil(radiusM / 20), cy = Math.floor(p[0] / CELL), cx = Math.floor(p[1] / CELL), best = null, bd = radiusM;
        for (var dy = -n; dy <= n; dy++) for (var dx = -n; dx <= n; dx++) {
          var list = grid[(cy + dy) + ":" + (cx + dx)];
          if (list) for (var i = 0; i < list.length; i++) { var d = RC.fastDist(p, list[i]); if (d < bd) { bd = d; best = list[i]; } }
        }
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
