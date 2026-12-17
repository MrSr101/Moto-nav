/* roadfx.js — avisos da estrada na rota: lombas, passagens de nível, túneis, pontes, piso de paralelo e de
   grelha metálica, e carris de elétrico (só da primeira vez em cada viagem) (ideia do Roads/Rods,
   pedida pelo David em dez. 2026). Só com rota marcada e só ao chegar perto (nada no início da viagem).
   Os dados vêm do OpenStreetMap (Overpass), pedidos aos bocados de ~12 km ao longo da rota: o primeiro ao
   arrancar e o seguinte quando faltam 6 km para o fim do anterior.
   Uma ponte ou um túnel só conta se a rota passa MESMO por ele (≥ 60% do comprimento, no mesmo sentido):
   uma ponte que passa por cima da tua estrada não se diz. Pontes pequenas (< 60 m, ribeiros) não se dizem.
   Desliga-se em Definições › Na viagem › Avisos da estrada (settings.roadFx === false). */
"use strict";
(function (RC) {
  var S = RC.settings, STEP = 4;      // a rota em pontos de 4 em 4 m, para encontrar onde fica cada coisa
  var feats = {}, plan = null, events = [], warned = {};

  var BUMP = /^(bump|hump|table|cushion|yes)$/;
  var SETT = /^(sett|cobblestone|unhewn_cobblestone)$/, METAL = /^(metal|metal_grid)$/;

  function query(poly) {
    var a = "(around:15," + poly.map(function (p) { return p[0].toFixed(5) + "," + p[1].toFixed(5); }).join(",") + ")";
    return "[out:json][timeout:25];(node[traffic_calming]" + a + ";way[highway][bridge][bridge!=no]" + a +
      ";way[highway][tunnel][tunnel!=no][tunnel!=building_passage]" + a + ";way[highway][surface~\"^(sett|cobblestone|unhewn_cobblestone|metal|metal_grid)$\"]" + a +
      ";node[railway=level_crossing]" + a + ";way[railway=tram]" + a + ";node[railway=tram_level_crossing]" + a + ";);out geom;";
  }
  function keep(el) {
    var t = el.tags || {};
    if (el.type === "node") {
      if (BUMP.test(t.traffic_calming || "")) feats["n" + el.id] = { kind: "bump", ll: [el.lat, el.lon] };
      else if (t.railway === "level_crossing") feats["n" + el.id] = { kind: "rail", ll: [el.lat, el.lon] };
      else if (t.railway === "tram_level_crossing") feats["n" + el.id] = { kind: "tram", ll: [el.lat, el.lon] };
      return;
    }
    if (!el.geometry || el.geometry.length < 2) return;
    var geom = el.geometry.map(function (g) { return [g.lat, g.lon]; });
    var kind = t.railway === "tram" ? "tram" : t.tunnel && t.tunnel !== "no" ? "tunnel" : t.bridge && t.bridge !== "no" ? "bridge" : SETT.test(t.surface || "") ? "sett" : null;
    if (kind) feats["w" + el.id] = { kind: kind, geom: geom };
    // piso de grelha metálica (como o tabuleiro da Ponte 25 de Abril): numa ponte, junta-se ao aviso da ponte
    if (METAL.test(t.surface || "")) feats["m" + el.id] = { kind: "metal", geom: geom };
  }

  /* onde fica cada coisa na rota (metros desde o início): lista ordenada { id, kind, from, to } */
  function match() {
    if (!plan) return;
    var pts = plan.pts, grid = plan.grid, out = [];
    Object.keys(feats).forEach(function (id) {
      var f = feats[id];
      if (f.ll) {
        var h = grid.near(f.ll, 8);
        if (h) out.push({ id: id, kind: f.kind, from: h.i * STEP, to: h.i * STEP });
        return;
      }
      // a rota tem de seguir a via (no mesmo sentido, ou ao contrário) e não só cruzá-la
      var g = RC.resample(f.geom, 5), len = (g.length - 1) * 5, hits = [];
      for (var k = 0; k < g.length; k++) {
        var hk = grid.near(g[k], 8);
        if (!hk) continue;
        var a = g[Math.max(0, k - 1)], b = g[Math.min(g.length - 1, k + 1)], ra = pts[Math.max(0, hk.i - 2)], rb = pts[Math.min(pts.length - 1, hk.i + 2)];
        var dAng = Math.abs(RC.angleDiff(RC.bearingOf(a, b), RC.bearingOf(ra, rb)));
        if (dAng < 30 || dAng > 150) hits.push(hk.i * STEP);
      }
      if (hits.length * 5 < Math.max(10, len * 0.6)) return;
      var from = Math.min.apply(null, hits), to = Math.max.apply(null, hits);
      if (to - from > len + 40) return; // pedaços longe uns dos outros: não é a mesma passagem
      out.push({ id: id, kind: f.kind, from: from, to: to });
    });
    out.sort(function (x, y) { return x.from - y.from; });
    // juntar: troços de paralelo seguidos (≤ 40 m entre eles) e túneis/pontes partidos em várias vias
    var merged = [];
    out.forEach(function (e) {
      var last = merged[merged.length - 1];
      if (last && last.kind === e.kind && e.kind !== "bump" && e.kind !== "rail" && e.from - last.to <= 40) { last.to = Math.max(last.to, e.to); last.ids.push(e.id); return; }
      merged.push({ kind: e.kind, from: e.from, to: e.to, ids: [e.id] });
    });
    // grelha metálica em cima de uma ponte: um só aviso ("Ponte com piso de grelha…"), mesmo numa ponte pequena
    merged.forEach(function (e) {
      if (e.kind !== "metal") return;
      merged.forEach(function (b) {
        if (b.kind === "bridge" && Math.min(b.to, e.to) - Math.max(b.from, e.from) >= Math.min(20, (e.to - e.from) * 0.5)) { b.grid = true; e.drop = true; }
      });
    });
    events = merged.filter(function (e) {
      var len = e.to - e.from;
      if (e.drop) return false;
      return e.kind === "bump" || e.kind === "rail" || (e.kind === "bridge" && (len >= 60 || e.grid)) || (e.kind === "tunnel" && len >= 20) ||
        (e.kind === "sett" && len >= 50) || (e.kind === "metal" && len >= 10) || e.kind === "tram";
    });
  }

  function loadChunk() {
    if (!plan || plan.loading || plan.next >= plan.chunks.length) return;
    var my = plan, c = plan.chunks[plan.next];
    plan.loading = true;
    RC.overpass(query(c.poly), 30000).then(function (d) {
      (d.elements || []).forEach(keep);
    }).catch(function () {}).then(function () {
      if (plan !== my) return;
      my.loading = false; my.next++; my.upTo = c.to;
      match();
    });
  }

  /* rota nova (ou recalculada): prepara os bocados a pedir. O que já se descarregou fica (recálculos). */
  function begin(coords) {
    events = [];
    if (S.roadFx === false || !coords || coords.length < 2) { plan = null; return; }
    var pts = RC.resample(coords, STEP), total = (pts.length - 1) * STEP;
    var q = RC.resample(coords, 30), chunks = [], per = 400;
    for (var i = 0; i < q.length - 1; i += per - 1) chunks.push({ poly: q.slice(i, i + per), to: Math.min(total, (i + per - 1) * 30) });
    plan = { pts: pts, grid: RC.SpatialGrid(pts, 10), chunks: chunks, next: 0, upTo: 0, loading: false };
    if (Object.keys(feats).length) match();
    loadChunk();
  }
  function clear() { plan = null; events = []; warned = {}; }

  function say(e, ahead) {
    var at = RC.sayDist(Math.max(50, Math.round(ahead / 50) * 50)), len = e.to - e.from;
    if (e.kind === "bump") {
      var n = 1;
      for (var i = events.indexOf(e) + 1; i < events.length && events[i].kind === "bump" && events[i].from - e.from <= 400; i++) n++;
      return { text: n > 1 ? n + " lombas, a primeira a " + at + "." : "Lomba a " + at + ".", n: n };
    }
    var dur = len >= 150 ? ", durante " + RC.sayDist(Math.round(len / 50) * 50) : "";
    if (e.kind === "tunnel") return { text: "Túnel a " + at + dur + ".", n: 1 };
    if (e.kind === "bridge") return { text: (e.grid ? "Ponte com piso de grelha a " : "Ponte a ") + at + (len >= 400 || e.grid ? dur : "") + ".", n: 1 };
    if (e.kind === "tram") return { text: "Carris de elétrico a " + at + ".", n: 1 };
    if (e.kind === "rail") return { text: "Passagem de nível a " + at + ".", n: 1 };
    if (e.kind === "metal") return { text: "Piso de grelha metálica a " + at + dur + ".", n: 1 };
    return { text: "Piso de paralelo a " + at + dur + ".", n: 1 };
  }

  function onPosition() {
    if (!plan || S.roadFx === false || !RC.nav.active()) return;
    var pr = RC.nav.progress(), along = pr ? pr.along : 0;
    if (plan.upTo - along < 6000) loadChunk();
    var v = (RC.state.lastSpeedKmh || 0) / 3.6;
    for (var i = 0; i < events.length; i++) {
      var e = events[i], ahead = e.from - along;
      if (ahead < -10) continue;
      // lombas ~8 s antes (100–250 m), o resto (passagens de nível incluídas) ~12 s antes (250–500 m)
      var lim = e.kind === "bump" ? Math.min(250, Math.max(100, v * 8)) : Math.min(500, Math.max(250, v * 12));
      if (ahead > lim) break;
      var key = e.ids.join("|");
      if (warned[key] || (e.kind === "tram" && warned.tram)) continue;
      if (ahead < 30) { warned[key] = true; continue; } // já lá estás: dizer agora só baralhava
      var s = say(e, ahead);
      for (var j = 0; j < s.n; j++) warned[events[i + j].ids.join("|")] = true;
      if (e.kind === "tram") warned.tram = true; // os carris de elétrico só se dizem da primeira vez em cada viagem
      RC.speak(s.text);
      break; // um aviso de cada vez
    }
  }

  RC.roadfx = { begin: begin, clear: clear, onPosition: onPosition, events: function () { return events; }, _feats: feats, _match: match };
})(window.RC);
