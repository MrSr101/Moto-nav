/* surface.js — estradas de terra / gravilha e estradas com portagem.
   Os servidores de rotas gratuitos não dizem o tipo de piso nem (no caso da OSRM) onde há portagens, por
   isso a app usa as suas próprias listas (data/unpaved/ e data/toll/, geradas do OpenStreetMap por
   tools/build_data.py) e compara-as com cada rota. */
"use strict";
(function (RC) {
  var cache = {}, order = [];
  var CELL = 50 / 111320; // células de ~50 m com os troços de estrada que lá passam

  /* descarrega uma zona e guarda cada troço de estrada nas células de ~50 m por onde passa
     (guardar troços e não pontos poupa muita memória: só os caminhos de terra são >200 000 km) */
  function loadTile(key, kind) {
    kind = kind || "unpaved";
    var ck = kind + "/" + key;
    if (cache[ck]) return cache[ck];
    var p = RC.fetchJson("data/" + kind + "/" + key + ".json", null, 20000).then(function (d) {
      var grid = {}, refs = d.refs || [];
      (d.w || []).forEach(function (enc, wi) {
        var pts = [[enc[0] / 1e5, enc[1] / 1e5]], la = enc[0], lo = enc[1];
        var ref = d.r ? refs[d.r[wi]] || "" : ""; // portagens: em que autoestrada (A1, A9…) para o preço por km
        var q = d.q ? d.q[wi] : 1; // terra: 0 boa (gravilha, terra batida), 1 normal, 2 má (erva, areia, lama, só 4x4)
        for (var i = 2; i + 1 < enc.length; i += 2) { la += enc[i]; lo += enc[i + 1]; pts.push([la / 1e5, lo / 1e5]); }
        for (var j = 1; j < pts.length; j++) {
          var a = pts[j - 1], b = pts[j], seg = [a, b, ref, q], n = Math.max(1, Math.ceil(RC.fastDist(a, b) / 40)), seen = {};
          for (var t = 0; t <= n; t++) {
            var k = Math.floor((a[0] + (b[0] - a[0]) * t / n) / CELL) + ":" + Math.floor((a[1] + (b[1] - a[1]) * t / n) / CELL);
            if (!seen[k]) { seen[k] = 1; (grid[k] || (grid[k] = [])).push(seg); }
          }
        }
      });
      return grid;
    }).catch(function () { delete cache[ck]; return {}; });
    cache[ck] = p; order.push(ck);
    if (order.length > 80) delete cache[order.shift()];
    return p;
  }

  // h: rumo da rota nesse ponto (graus). Se vier, o troço tem de ir no mesmo sentido (ou no contrário):
  // assim uma rua que passa por baixo ou ao lado de uma autoestrada, ou um nó, não conta como sendo ela
  // devolve o troço encontrado ([a, b, estrada]) ou null
  function nearUnpaved(grid, q, h) {
    var cy = Math.floor(q[0] / CELL), cx = Math.floor(q[1] / CELL);
    for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
      var list = grid[(cy + dy) + ":" + (cx + dx)];
      if (list) for (var i = 0; i < list.length; i++) {
        var a = list[i][0], b = list[i][1];
        var dd = RC.segNear(q, a, b).d;
        if (dd >= 9) continue;
        nearUnpaved.d = dd;
        if (h == null || RC.fastDist(a, b) < 8) return list[i];
        var diff = Math.abs(RC.angleDiff(h, RC.bearingOf(a, b)));
        if (diff < 30 || diff > 150) return list[i];
      }
    }
    return null;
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
        var runs = [], start = -1, lastHit = -1, refs = {}, qs = [0, 0, 0], ds = [];
        P.forEach(function (q, i) {
          var k = Math.floor(q[0] / size) + "_" + Math.floor(q[1] / size);
          // a estrada encontrada tem de ir no mesmo sentido da rota (uma estrada de terra que cruza ou
          // passa ao lado não conta como "a rota vai por terra")
          var h = RC.bearingOf(P[Math.max(0, i - 1)], P[Math.min(P.length - 1, i + 1)]);
          var hit = byKey[k] ? nearUnpaved(byKey[k], q, h) : null;
          if (hit) {
            if (start < 0 || i - lastHit > 3) { if (start >= 0) push(); start = i; refs = {}; qs = [0, 0, 0]; ds = []; }
            lastHit = i;
            ds.push(nearUnpaved.d);
            if (hit[2]) refs[hit[2]] = (refs[hit[2]] || 0) + 1;
            qs[hit[3] != null ? hit[3] : 1]++;
          }
        });
        if (start >= 0) push();
        function push() {
          var len = (lastHit - start) * STEP;
          var ref = Object.keys(refs).sort(function (x, y) { return refs[y] - refs[x]; })[0] || "";
          var nq = qs[0] + qs[1] + qs[2] || 1;
          // distância típica (mediana) da rota à estrada encontrada: a rota e os nossos dados vêm do mesmo mapa,
          // por isso quando a rota vai MESMO por essa estrada fica a 1–4 m; uma estrada ao lado fica mais longe
          var md = ds.slice().sort(function (x, y) { return x - y; })[ds.length >> 1] || 0;
          if (len >= minLen && !(kind === "unpaved" && md > maxMed())) runs.push({ from: start * STEP, to: lastHit * STEP, len: len, ref: ref, good: qs[0] / nq, bad: qs[2] / nq, md: md });
        }
        return runs;
      });
    });
  }

  // m. Verificado com o Valhalla em rotas reais: por cima da estrada de terra a mediana foi 0,2–1,4 m; estradas de
  // terra ao lado da rota 6,4 m (tools/verificar_terra.py mostra-a para cada troço)
  function maxMed() { return window.__rcMaxMed || 4; }
  function total(runs) { return runs.reduce(function (s, r) { return s + r.len; }, 0); }

  /* Praças e pórticos de portagem (data/toll/points.json), só das autoestradas onde hoje se paga (lista
     oficial da Infraestruturas de Portugal). Nas de sistema aberto (A9 CREL, A16, A8 perto de Lisboa…) a
     estrada toda está marcada com portagem, mas entre dois nós sem praça pelo meio não se paga nada. Por
     isso a portagem só conta se a rota passar numa praça ou num pórtico. Cada autoestrada tem o seu preço
     por km (tarifas oficiais) e as pontes do Tejo têm valor fixo (só no sentido sul → norte, onde está a praça). */
  var tollPts = null;
  function tollPoints() {
    if (tollPts) return tollPts;
    tollPts = RC.poi.index().then(function (idx) {
      if (!idx || !idx.tollpts) return null; // dados antigos, sem praças: fica como antes
      return RC.fetchJson("data/toll/points.json", null, 20000).then(function (d) {
        var refs = d.refs || [], pts = (d.p || []).map(function (p) {
          return { p: [p[0] / 1e5, p[1] / 1e5], ref: p[2] >= 0 ? refs[p[2]] || "" : "", bridge: p[3] >= 0 && d.bridges ? d.bridges[p[3]] : null };
        });
        return { grid: RC.SpatialGrid(pts.map(function (x) { return x.p; }), 200), pts: pts, rates: d.rates || {}, rate: d.rate || 0.09 };
      });
    }).catch(function () { tollPts = null; return null; });
    return tollPts;
  }
  // praças e pórticos por onde a linha passa (a menos de 25 m): [{p, ref, bridge}], ou null se não se sabe
  function tollPointsOn(coords) {
    return tollPoints().then(function (T) {
      if (!T) return null;
      var P = RC.resample(coords, 20), seen = {}, out = [];
      for (var i = 0; i < P.length; i++) {
        var h = T.grid.near(P[i], 25);
        if (h && !seen[h.i]) { seen[h.i] = 1; out.push(T.pts[h.i]); }
      }
      out.T = T;
      return out;
    });
  }
  function passesTollPoint(coords) { return tollPointsOn(coords).then(function (l) { return l ? l.length > 0 : null; }); }

  // junta a cada candidato os troços de terra (c.unpaved, c.unpavedM) e de portagem (c.tollRuns, c.toll)
  function annotate(cands) {
    return Promise.all(cands.map(function (c) {
      var a = analyse(c.coords).then(function (runs) {
        c.unpaved = runs; c.unpavedM = total(runs);
        // terra que vale a pena de mota (a má — erva, areia, lama — quase não conta)
        c.dirtValue = runs.reduce(function (t, r) { return t + r.len * (1 - 0.8 * r.bad) * (1 + 0.3 * r.good); }, 0);
        if (RC.eta && RC.eta.dirt) RC.eta.dirt(c); // tempos realistas na terra (o Valhalla põe ~5 km/h)
      }).catch(function () { c.unpaved = []; c.unpavedM = 0; c.dirtValue = 0; });
      var b = Promise.all([analyse(c.coords, "toll", 250), tollPointsOn(c.coords)]).then(function (r) {
        var runs = r[0], pays = r[1], T = pays && pays.T;
        // a Valhalla diz que não há portagem: acredita nela (a nossa comparação pode enganar-se num nó ou numa paralela)
        if (c.tollSure && (!c.toll || c.toll.km < 0.3)) runs = [];
        var km = total(runs) / 1000, bridges = pays ? pays.filter(function (x) { return x.bridge; }) : [];
        if (!T) km = Math.max(c.toll ? c.toll.km : 0, km); // dados antigos: como antes
        // estrada com portagem mas sem passar em praça nem pórtico (e pouco caminho nela): não se paga
        if (pays && !pays.some(function (x) { return !x.bridge; }) && km < 15) { runs = []; km = 0; }
        var amount = T ? runs.reduce(function (s, run) { return s + run.len / 1000 * (T.rates[run.ref] || T.rate); }, 0) : km * 0.09;
        var seenB = {};
        bridges.forEach(function (x) { if (!seenB[x.bridge[0]]) { seenB[x.bridge[0]] = 1; amount += x.bridge[1]; km = Math.max(km, 0.3); } });
        c.tollRuns = runs;
        c.tollPoints = pays || [];
        // classe 1 (a das motas); as pontes do Tejo têm valor fixo
        c.toll = { km: km, amount: amount, bridges: Object.keys(seenB) };
      }).catch(function () { c.tollRuns = []; c.tollPoints = []; });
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
        var best = null, bd = radiusM, cy = p[0] / CELL, cx = p[1] / CELL, lim = radiusM / 50 + 2;
        Object.keys(grid).forEach(function (key) {
          var ij = key.split(":");
          if (Math.abs(+ij[0] - cy) > lim || Math.abs(+ij[1] - cx) > lim * 1.4) return;
          var list = grid[key];
          for (var i = 0; i < list.length; i++) { var r = RC.segNear(p, list[i][0], list[i][1]); if (r.d < bd) { bd = r.d; best = r.p; } }
        });
        return best;
      });
    }).catch(function () { return null; });
  }

  /* Sítio com MUITA terra boa perto de p (até radiusM): em vez do pedacinho de terra mais perto, procura o
     quadrado de ~600 m com mais km de estradas de terra (a boa vale mais, a má quase nada), um pouco
     penalizado pela distância. Devolve um ponto em cima de uma dessas estradas, ou null. */
  function dirtSpot(p, radiusM) {
    return RC.poi.index().then(function (idx) {
      if (!idx || !idx.unpaved) return null;
      var keys = {}, size = idx.tile, dl = radiusM / 111320, dlo = dl / Math.cos(RC.toRad(p[0]));
      [[-dl, -dlo], [-dl, dlo], [dl, -dlo], [dl, dlo], [0, 0]].forEach(function (o) {
        var k = Math.floor((p[0] + o[0]) / size) + "_" + Math.floor((p[1] + o[1]) / size);
        if (idx.unpaved[k]) keys[k] = 1;
      });
      var list = Object.keys(keys);
      if (!list.length) return null;
      return Promise.all(list.map(function (k) { return loadTile(k); })).then(function (grids) {
        var B = 12, blocks = {}, cy = p[0] / CELL, cx = p[1] / CELL, lim = radiusM / 50, k2 = Math.cos(RC.toRad(p[0]));
        grids.forEach(function (grid) {
          Object.keys(grid).forEach(function (key) {
            var ij = key.split(":"), y = +ij[0], x = +ij[1];
            if (Math.abs(y - cy) > lim || Math.abs(x - cx) * k2 > lim) return;
            var bk = Math.floor(y / B) + ":" + Math.floor(x / B), b = blocks[bk] || (blocks[bk] = { v: 0, segs: [] });
            grid[key].forEach(function (sg) {
              var q = sg[3] != null ? sg[3] : 1;
              b.v += Math.min(50, RC.fastDist(sg[0], sg[1])) * (q === 0 ? 1.3 : q === 2 ? 0.15 : 1);
              if (q !== 2) b.segs.push(sg);
            });
          });
        });
        var best = null, bv = 0;
        Object.keys(blocks).forEach(function (bk) {
          var b = blocks[bk];
          if (!b.segs.length) return;
          var ij = bk.split(":"), c = [(+ij[0] + 0.5) * B * CELL, (+ij[1] + 0.5) * B * CELL], d = RC.fastDist(p, c);
          if (d > radiusM) return;
          var v = b.v * (1 - 0.5 * d / radiusM);
          if (v > bv) { bv = v; best = { c: c, segs: b.segs }; }
        });
        if (!best || bv < 400) return null; // menos de ~400 m de terra no quadrado: não vale a pena ir lá
        var pt = null, pd = Infinity;
        best.segs.forEach(function (sg) { var r = RC.segNear(best.c, sg[0], sg[1]); if (r.d < pd) { pd = r.d; pt = r.p; } });
        return pt;
      });
    }).catch(function () { return null; });
  }

  RC.surface = {
    analyse: analyse, annotate: annotate, passesTollPoint: passesTollPoint, tollPointsOn: tollPointsOn, total: total, nearestDirt: nearestDirt, dirtSpot: dirtSpot,
    avoid: function () { return RC.settings.surface !== "any"; },
    text: function (m) { return m >= 50 ? " · ⚠ " + RC.fmtDist(m) + " de terra" : ""; }
  };
})(window.RC);
