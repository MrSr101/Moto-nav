/* segments.js — ⭐ troços favoritos (como os segmentos do Strava), sem encher o ecrã:
   - Marcar: no detalhe de uma volta gravada, "⭐ Marcar troço" mostra a volta no mapa; tocas no início e no fim
     do troço que gostas e dás-lhe um nome.
   - Cronometrar: sempre que passares pelo início no sentido do troço, a app conta o tempo até ao fim (sem nada
     no ecrã); ao acabar diz por voz o tempo e o melhor. Se saíres do troço (> 120 m) ou demorar 3× o normal,
     desiste em silêncio.
   - Ida e volta: o mesmo percurso feito ao contrário conta à parte (tempos próprios, "· volta").
   - Ver: lista no fundo de "Voltas gravadas"; tocar abre o histórico (seg-sheet): cada passagem e a evolução do
     tempo, da média, da máxima e do ângulo, para a ida e para a volta.
   Guardado em localStorage motonav_segments_v1: [{ id, name, pts (25 m), len, best, last, n, rev: { best, last, n… },
   path (por onde passaste no melhor tempo, para o desenhar no mapa) }] e motonav_segments_res (uma linha por passagem:
   { id, name, dir "r" = volta, at, t0, secs, avg, max, leanL, leanR, km, best }). */
"use strict";
(function (RC) {
  var KEY = "motonav_segments_v1", segs = RC.load(KEY, []), picking = null;
  var RES = "motonav_segments_res", results = RC.load(RES, []), RES_MAX = 1500;

  function save() { RC.save(KEY, segs); }
  var quiet = null; // a refazer uma volta gravada com a app fechada (replay): sem voz; junta aqui os tempos
  function mmss(s) { s = Math.round(s); return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); }
  function sayTime(s) { s = Math.round(s); var m = Math.floor(s / 60), r = s % 60; return (m ? m + (m === 1 ? " minuto" : " minutos") + (r ? " e " : "") : "") + (r || !m ? r + " segundos" : ""); }

  /* ---------- marcar ---------- */
  function pick(trackPts) {
    var line = trackPts.map(function (p) { return [p[0], p[1]]; }), a = null, mkA = null;
    var grid = RC.SpatialGrid(line, 80);
    if (picking) RC.map.off("click", picking);
    RC.toast("⭐ Toca no INÍCIO do troço, em cima da linha roxa.", 6000);
    picking = function (e) {
      var h = grid.near([e.latlng.lat, e.latlng.lng], 80);
      if (!h) { RC.toast("Toca mais perto da linha roxa.", 2500); return; }
      if (a == null) {
        a = h.i;
        mkA = L.marker(line[a], { interactive: false, icon: L.divIcon({ className: "map-emoji", iconSize: [24, 24], html: "🟢" }) }).addTo(RC.map);
        RC.toast("Agora toca no FIM do troço.", 6000);
        return;
      }
      var b = h.i;
      RC.map.off("click", picking); picking = null;
      if (mkA) RC.map.removeLayer(mkA);
      if (b === a) return;
      var part = a < b ? line.slice(a, b + 1) : line.slice(b, a + 1).reverse();
      var pts = RC.resample(part, 25), len = RC.cumDist(pts).pop();
      if (len < 300) { RC.toast("O troço tem de ter pelo menos 300 m.", 3000); return; }
      RC.prompt("Nome do troço", "Troço " + (segs.length + 1)).then(function (name) {
        if (name === null) return;
        name = name.trim() || "Troço";
        segs.push({ id: "s" + Date.now(), name: name, pts: pts.map(function (p) { return [+p[0].toFixed(5), +p[1].toFixed(5)]; }), len: Math.round(len), best: null, last: null, n: 0 });
        save();
        RC.toast("⭐ " + name + " (" + RC.fmtDist(len) + "): a partir de agora conto o teu tempo sempre que lá passares.", 5000);
      });
    };
    setTimeout(function () { RC.map.on("click", picking); }, 300);
  }

  // a volta/viagem toda como percurso cronometrado ("rota pré-definida"): conta do início ao fim sempre que a fizeres
  function addCourse(trackPts, name) {
    var line = trackPts.map(function (p) { return [p[0], p[1]]; });
    var pts = RC.resample(line, 25), len = RC.cumDist(pts).pop();
    if (len < 300) { RC.toast("A volta tem de ter pelo menos 300 m.", 3000); return null; }
    var sg = { id: "s" + Date.now(), name: name, route: true, pts: pts.map(function (p) { return [+p[0].toFixed(5), +p[1].toFixed(5)]; }), len: Math.round(len), best: null, last: null, n: 0 };
    segs.push(sg); save(); render(); if (layer) showLayer(true);
    RC.toast("⏱ " + name + " (" + RC.fmtDist(len) + "): sempre que a fizeres do início ao fim, conto o tempo, a média e a máxima.", 5000);
    return sg;
  }

  /* ---------- ⏱ percurso por pontos, sem rota ----------
     Tocas num sítio do mapa (o painel do destino abre) → "⏱ Começar percurso"; tocas noutro → "Continuar percurso"
     (ponto por onde tem de passar) ou "Acabar percurso" (fim, dás um nome). Enquanto o crias vês os pontos; depois
     ficam escondidos e a app conta sozinha: começa a < 40 m do 1.º ponto (com ou sem rota a fazer, por qualquer
     caminho), passa pelos do meio por ordem e acaba a < 40 m do último. Diz o tempo e a média; guarda tempo, média,
     máxima e km (GPS). Repassar no 1.º recomeça; mais de 4 h desiste. Vários percursos ao mesmo tempo.
     Guardado nos troços com kind: "pins", pts: [início, …, fim]. */
  var PIN_R = 40, PIN_MAX = 4 * 3600e3, pinRun = {}, build = null;
  function pinPts(s) { return s.pts && s.pts.length >= 2 ? s.pts : [s.a, s.b]; }
  function buildClear() {
    if (!build) return;
    build.marks.forEach(function (m) { RC.map.removeLayer(m); });
    if (build.line) RC.map.removeLayer(build.line);
    build = null;
  }
  function buildMark(ll, html) {
    build.marks.push(L.marker(ll, { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [24, 24], html: html }) }).addTo(RC.map));
    if (build.line) RC.map.removeLayer(build.line);
    // só um fio a tracejado entre os pontos, para veres a ordem (não é uma rota)
    build.line = build.pts.length > 1 ? L.polyline(build.pts, { color: "#A994FF", weight: 2, dashArray: "4 8", opacity: 0.8, interactive: false }).addTo(RC.map) : null;
  }
  function start(ll) {
    buildClear();
    build = { pts: [ll], marks: [], line: null };
    buildMark(ll, "🟢");
    RC.toast("⏱ Percurso começado. Toca no próximo sítio do mapa.", 5000);
  }
  function addPoint(ll) {
    if (!build) return;
    build.pts.push(ll); buildMark(ll, "📍");
    RC.toast("📍 Ponto " + (build.pts.length - 1) + ". Toca no próximo sítio.", 4000);
  }
  function finishBuild(ll) {
    if (!build) return;
    var pts = build.pts.concat([ll]);
    if (RC.fastDist(pts[0], ll) < 150 && pts.length === 2) { RC.toast("O fim tem de ficar a mais de 150 m do início.", 3000); return; }
    buildMark(ll, "🏁");
    var len = 0; for (var i = 1; i < pts.length; i++) len += RC.fastDist(pts[i - 1], pts[i]);
    RC.prompt("Nome do percurso", "Percurso " + (segs.length + 1)).then(function (name) {
      buildClear();
      if (name === null) return;
      name = name.trim() || "Percurso";
      segs.push({ id: "s" + Date.now(), kind: "pins", name: name, pts: pts.map(function (p) { return [+p[0].toFixed(5), +p[1].toFixed(5)]; }), len: Math.round(len), best: null, last: null, n: 0 });
      save(); render(); if (layer) showLayer(true);
      RC.toast("⏱ " + name + ": conto o tempo sempre que o fizeres, por qualquer caminho.", 5000);
    });
  }
  // botões no painel do destino (ui.js chooseDest): começar, ou continuar/acabar o que está a ser criado
  function paintSheet(ll) {
    var box = RC.$("course-btns"); if (!box) return;
    box.innerHTML = build
      ? '<button class="btn-secondary" data-c="more">📍 Continuar percurso</button><button class="btn-secondary" data-c="end">🏁 Acabar percurso</button><button class="btn-secondary" data-c="x" aria-label="Cancelar percurso">✕</button>'
      : '<button class="btn-secondary" data-c="start">⏱ Começar percurso</button>';
    box.onclick = function (e) {
      var bt = e.target.closest("button"); if (!bt) return;
      RC.ui.closeAll();
      var c = bt.dataset.c;
      if (c === "start") start(ll); else if (c === "more") addPoint(ll); else if (c === "end") finishBuild(ll);
      else { buildClear(); RC.toast("Percurso cancelado.", 2500); }
    };
  }
  /* ---------- uma passagem (ida ou volta) ---------- */
  function newRun(s, rev, latlng, kmh, now) {
    return { seg: s, rev: rev, t0: now, m: 0, i: 0, vmax: kmh || 0, leanL: 0, leanR: 0, last: latlng, path: [latlng], step: 20 };
  }
  function feed(r, latlng, kmh) {
    r.m += RC.fastDist(r.last, latlng); r.last = latlng;
    if (kmh > r.vmax) r.vmax = kmh;
    var ln = !quiet && RC.lean && RC.lean.value ? RC.lean.value() : null;
    if (ln !== null && kmh > 15) { r.leanR = Math.max(r.leanR, ln); r.leanL = Math.max(r.leanL, -ln); }
    // por onde passaste (para desenhar no mapa): no máximo 200 pontos, mais espaçados nos percursos longos
    if (RC.fastDist(r.path[r.path.length - 1], latlng) >= r.step) r.path.push(latlng);
    if (r.path.length > 200) { r.path = r.path.filter(function (p, k) { return k % 2 === 0; }); r.step *= 2; }
  }
  function finish(r, latlng, now, len) {
    var s = r.seg, b = r.rev ? s.rev || (s.rev = { best: null, last: null, n: 0 }) : s;
    var t = Math.max(1, (now - r.t0) / 1000), prev = b.best, avg = Math.round(len / t * 3.6), vmax = Math.round(r.vmax);
    b.last = t; b.lastAvg = avg; b.lastMax = vmax; b.lastKm = Math.round(r.m / 100) / 10; b.n = (b.n || 0) + 1;
    if (!prev || t < prev) b.best = t;
    if (s.kind === "pins" && (!s.path || !prev || t < prev)) s.path = r.path.concat([latlng]).map(function (p) { return [+p[0].toFixed(5), +p[1].toFixed(5)]; });
    // resultado guardado para o histórico, o resumo no fim da viagem e o diário (RC.segments.results)
    var o = { id: s.id, name: s.name + (r.rev ? " · volta" : ""), at: now, t0: r.t0, secs: Math.round(t), avg: avg, max: vmax, km: b.lastKm, best: !prev || t < prev };
    if (r.rev) o.dir = "r";
    if (r.leanL || r.leanR) { o.leanL = Math.round(r.leanL); o.leanR = Math.round(r.leanR); }
    results.push(o);
    if (results.length > RES_MAX) results.shift();
    if (quiet) { quiet.push(o); return; }
    RC.save(RES, results); save();
    RC.speak((s.route || s.kind === "pins" ? "" : "Troço ") + s.name + (r.rev ? ", volta" : "") + ": " + sayTime(t) + ", média " + avg + "." + (prev && t < prev ? " Melhor tempo!" : prev ? " O melhor é " + sayTime(prev) + "." : ""));
    RC.toast("⏱ " + o.name + " · " + mmss(t) + " · média " + avg + " km/h · máx. " + vmax + " km/h", 7000);
  }

  function pinsOnPosition(latlng, kmh, now) {
    segs.forEach(function (s) {
      if (s.kind !== "pins") return;
      var F = pinPts(s);
      // início e fim no mesmo sítio e só um ponto no meio: não dá para saber o sentido, conta só como ida
      var both = F.length > 3 || RC.fastDist(F[0], F[F.length - 1]) > 2 * PIN_R;
      [false, true].forEach(function (rev) {
        if (rev && !both) return;
        var P = rev ? F.slice().reverse() : F, k = s.id + (rev ? "r" : ""), r = pinRun[k];
        if (r && now - r.t0 > PIN_MAX) { delete pinRun[k]; r = null; }
        var atStart = RC.fastDist(latlng, P[0]) < PIN_R;
        // parado ainda no 1.º ponto (café antes da volta, fotografia): o tempo só começa quando arrancas
        // (still: parado muito tempo o GPS abranda e a posição seguinte já vem a andar; também recomeça nessa)
        if (r && atStart && r.i === 1 && (kmh < 5 || r.still)) { pinRun[k] = r = newRun(s, rev, latlng, kmh, now); r.i = 1; r.still = kmh < 5; return; }
        if (r) {
          feed(r, latlng, kmh);
          // pontos do meio por ordem; o último acaba
          while (r.i < P.length && RC.fastDist(latlng, P[r.i]) < PIN_R) r.i++;
          if (r.i >= P.length) { delete pinRun[k]; finish(r, latlng, now, r.m); return; }
        }
        // no 1.º ponto: começa (ou recomeça, se voltaste a passar lá depois de sair dele)
        if (atStart && (!r || r.m > 2 * PIN_R)) { pinRun[k] = newRun(s, rev, latlng, kmh, now); pinRun[k].i = 1; }
      });
    });
  }

  /* ---------- cronometrar ----------
     Vários ao mesmo tempo (um troço dentro de uma rota conta para os dois), cada um nos dois sentidos. */
  var runs = {};
  function onPosition(latlng, kmh, heading, at) {
    var now = at || Date.now();
    pinsOnPosition(latlng, kmh, now);
    segs.forEach(function (s) {
      if (s.kind === "pins") return;
      var L = s.pts.length;
      [false, true].forEach(function (rev) {
        var k = s.id + (rev ? "r" : ""), r = runs[k], at = function (i) { return s.pts[rev ? L - 1 - i : i]; };
        if (r) {
          feed(r, latlng, kmh);
          var best = Infinity, bi = r.i;
          for (var i = Math.max(0, r.i - 4); i < Math.min(L, r.i + 40); i++) {
            var d = RC.fastDist(latlng, at(i));
            if (d < best) { best = d; bi = i; }
          }
          var tooLong = now - r.t0 > 3 * s.len / 8 * 1000 + 120000; // 3× a 30 km/h, + 2 min
          if (best > 120 || tooLong) { delete runs[k]; return; }
          r.i = Math.max(r.i, bi);
          if (r.i >= L - 2 && RC.fastDist(latlng, at(L - 1)) < 40) { delete runs[k]; finish(r, latlng, now, s.len); }
          return;
        }
        if (kmh < 8 || RC.fastDist(latlng, at(0)) > 35) return;
        // no sentido certo (se o GPS souber o rumo); numa volta que acaba onde começa, sem rumo só conta a ida
        if (heading != null) { if (Math.abs(RC.angleDiff(heading, RC.bearingOf(at(0), at(Math.min(3, L - 1))))) > 70) return; }
        else if (rev && RC.fastDist(at(0), at(L - 1)) < 80) return;
        runs[k] = newRun(s, rev, latlng, kmh, now);
      });
    });
  }

  /* volta gravada com a app fechada (trips.js): passa os pontos [lat, lon, ms, km/h] pelo mesmo cronómetro, com as horas
     em que lá passaste, sem mexer no que estiver a contar agora. Devolve os tempos feitos */
  function replay(pts) {
    var keep = [runs, pinRun], prev = null, head = null, got = [];
    runs = {}; pinRun = {}; quiet = got;
    try {
      pts.forEach(function (p) {
        var ll = [p[0], p[1]];
        if (!prev) prev = ll;
        else if (RC.fastDist(prev, ll) > 8) { head = RC.bearingOf(prev, ll); prev = ll; }
        onPosition(ll, p[3], head, p[2]);
      });
    } finally { runs = keep[0]; pinRun = keep[1]; quiet = null; }
    if (got.length) {
      results.sort(function (a, b) { return a.at - b.at; });
      RC.save(RES, results); save(); render(); if (layer) showLayer(true);
    }
    return got;
  }

  /* ---------- camada ⏱ Percursos (Camadas): os troços e percursos cronometrados no mapa ---------- */
  var layer = null;
  function emoji(ll, html, g) { L.marker(ll, { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji course-pin", iconSize: [30, 30], html: html }) }).addTo(g); }
  // linha grossa com contorno claro, para se ver em qualquer mapa; tocar nela abre o histórico
  function draw(s, g) {
    var pins = s.kind === "pins", P = pins ? pinPts(s) : s.pts, line = pins ? s.path || P : P;
    var real = !pins || !!s.path; // ainda sem passagens: só um tracejado entre os pontos
    var col = s.route || pins ? "#7C5CFF" : "#FACC15";
    var tap = function (e) {
      if (build || picking) { RC.map.fire("click", { latlng: e.latlng }); return; }
      history(s.id);
    };
    if (real) L.polyline(line, { color: "#fff", weight: 13, opacity: 0.95, interactive: false }).addTo(g);
    L.polyline(line, { color: col, weight: real ? 8 : 5, opacity: 1, dashArray: real ? null : "4 12", interactive: false }).addTo(g);
    L.polyline(line, { color: col, weight: 34, opacity: 0, bubblingMouseEvents: false }).on("click", tap).addTo(g); // zona de toque (luvas)
    if (pins) P.forEach(function (q, k) { emoji(q, k === 0 ? "🟢" : k === P.length - 1 ? "🏁" : "📍", g); });
    else { emoji(P[0], s.route ? "⏱" : "⭐", g); emoji(P[P.length - 1], "🏁", g); }
    var tip = L.tooltip({ permanent: true, interactive: true, bubblingMouseEvents: false, direction: "top", className: "course-tip", offset: [0, -16] }).setLatLng(P[0])
      .setContent(RC.escHtml(s.name) + (s.best ? " <b>" + mmss(s.best) + "</b>" : ""));
    tip.on("click", tap); tip.addTo(g);
    return L.latLngBounds(line.concat(P));
  }
  function showLayer(on) {
    RC.settings.layerCourses = on; RC.saveSettings();
    var bt = RC.$("btn-layer-courses"); if (bt) bt.classList.toggle("active", !!on);
    if (layer) { RC.map.removeLayer(layer); layer = null; }
    if (!on) return;
    layer = L.layerGroup().addTo(RC.map);
    segs.forEach(function (s) { draw(s, layer); });
    if (segs.some(function (s) { return s.kind === "pins" && !s.path && s.best; })) fillPaths().then(function (n) { if (n && layer) showLayer(true); });
  }
  // percursos feitos antes de se guardar o caminho: vai buscá-lo à volta gravada nesse dia
  function fillPaths() {
    return RC.db.all("trips").then(function (ts) {
      var n = 0;
      segs.forEach(function (s) {
        if (s.kind !== "pins" || s.path) return;
        results.filter(function (r) { return r.id === s.id && !r.dir; }).sort(function (a, b) { return a.secs - b.secs; }).some(function (r) {
          return ts.some(function (t) {
            if (!t.pts || t.start > r.t0 + 60000 || t.end < r.at - 60000) return false;
            var P = t.pts.filter(function (p) { return p[2] * 1000 >= r.t0 - 3000 && p[2] * 1000 <= r.at + 3000; });
            if (P.length < 4) return false;
            var st = Math.ceil(P.length / 200);
            s.path = P.filter(function (p, k) { return k % st === 0 || k === P.length - 1; }).map(function (p) { return [p[0], p[1]]; });
            n++; return true;
          });
        });
      });
      if (n) save();
      return n;
    }).catch(function () { return 0; });
  }
  // só este percurso, no mapa todo ("‹ Voltar" volta ao histórico)
  function showOne(s) {
    var g = L.layerGroup(), gone = false, before = RC.holdView();
    RC.ui.viewOnMap("seg-sheet", s.name, function () { gone = true; RC.map.removeLayer(g); if (RC.settings.layerCourses) showLayer(true); RC.backToView(before); });
    if (layer) { RC.map.removeLayer(layer); layer = null; }
    fillPaths().then(function () { if (!gone) { g.addTo(RC.map); RC.fitTemporarily(draw(s, g), { padding: [60, 90] }); } });
  }

  /* ---------- histórico e evolução de um percurso (seg-sheet) ---------- */
  var METRICS = {
    secs: { name: "Tempo", get: function (r) { return r.secs; }, fmt: mmss, low: true },
    avg: { name: "Média", get: function (r) { return r.avg; }, fmt: function (v) { return Math.round(v) + " km/h"; } },
    max: { name: "Máxima", get: function (r) { return r.max; }, fmt: function (v) { return Math.round(v) + " km/h"; } },
    lean: { name: "Ângulo", get: function (r) { return r.leanL == null ? null : Math.max(r.leanL, r.leanR); }, fmt: function (v) { return Math.round(v) + "°"; } }
  };
  var hist = { id: null, rev: false, m: "secs" };
  function when(t) { var d = new Date(t); return d.toLocaleDateString("pt-PT", { day: "numeric", month: "short" }) + (d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : "") + ", " + d.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }); }
  function passes(id, rev) { return results.filter(function (r) { return r.id === id && (r.dir === "r") === rev; }).sort(function (a, b) { return a.at - b.at; }); }
  function history(id) {
    var s = segs.filter(function (x) { return x.id === id; })[0]; if (!s) return;
    hist.id = id; hist.m = "secs";
    hist.rev = !passes(id, false).length && !!passes(id, true).length;
    paintHist(s);
    RC.ui.open("seg-sheet"); RC.$("seg-sheet").scrollTop = 0;
  }
  function paintHist(s) {
    var L0 = passes(s.id, hist.rev), M = METRICS[hist.m], n = [passes(s.id, false).length, passes(s.id, true).length];
    RC.$("seg-title").textContent = "⏱ " + s.name;
    RC.$("seg-dir").innerHTML = ["Ida", "Volta"].map(function (t, k) { return '<button data-r="' + k + '" class="' + (hist.rev === !!k ? "active" : "") + '">' + t + " · " + n[k] + "×</button>"; }).join("");
    var top = function (k) { var v = L0.map(METRICS[k].get).filter(function (x) { return x != null; }); return v.length ? METRICS[k].fmt(Math[METRICS[k].low ? "min" : "max"].apply(null, v)) : "—"; };
    var lastR = L0[L0.length - 1], cells = L0.length ? [["Melhor tempo", top("secs")], ["Último", mmss(lastR.secs)], ["Melhor média", top("avg")], ["Máxima", top("max")], ["Ângulo máx.", top("lean"), "wide"]] : [];
    RC.$("seg-body").innerHTML = cells.map(function (c) { return '<div class="' + (c[2] || "") + '"><span>' + c[0] + "</span><b>" + c[1] + "</b></div>"; }).join("");
    RC.$("seg-metric").style.display = L0.length ? "" : "none";
    RC.$("seg-metric").innerHTML = Object.keys(METRICS).map(function (k) { return '<button data-m="' + k + '" class="' + (hist.m === k ? "active" : "") + '">' + METRICS[k].name + "</button>"; }).join("");
    chart(L0.filter(function (r) { return M.get(r) != null; }).slice(-30), M, L0.length);
    var bestT = L0.length ? Math.min.apply(null, L0.map(function (r) { return r.secs; })) : 0;
    RC.$("seg-list").innerHTML = L0.length ? L0.slice().reverse().map(function (r) {
      return '<div class="seg-pass"><b class="hud-num">' + mmss(r.secs) + "</b><span>" + when(r.at) + (r.secs === bestT ? " 🏆" : " · +" + mmss(r.secs - bestT)) + "<small>média " + r.avg + " · máx. " + r.max + " km/h" +
        (r.leanL == null ? "" : " · " + r.leanL + "° esq · " + r.leanR + "° dir") + "</small></span></div>";
    }).join("") : '<div class="search-hint">Ainda sem tempos ' + (hist.rev ? "na volta" : "na ida") + ".</div>";
  }
  // uma linha, um eixo: cada ponto é uma passagem; tocar num ponto diz a data e o valor
  function chart(P, M, total) {
    var box = RC.$("seg-chart");
    if (P.length < 2) { box.innerHTML = total ? '<div class="search-hint">' + (P.length ? "A evolução aparece à 2.ª passagem." : "Sem este dado nas passagens guardadas.") + "</div>" : ""; return; }
    var W = 340, H = 150, x0 = 12, x1 = W - 12, y0 = 26, y1 = H - 22, v = P.map(M.get), lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    var pad = (hi - lo) * 0.1 || 1, X = function (i) { return x0 + (x1 - x0) * i / (P.length - 1); }, Y = function (a) { return y1 - (a - lo + pad) / (hi - lo + 2 * pad) * (y1 - y0); };
    var bi = v.indexOf(M.low ? lo : hi), day = function (r) { return new Date(r.at).toLocaleDateString("pt-PT", { day: "numeric", month: "short" }); };
    box.innerHTML = '<div class="seg-read"><b class="hud-num"></b><span></span></div><svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Evolução: ' + M.name + '">' +
      '<line class="g" x1="' + x0 + '" x2="' + x1 + '" y1="' + Y(v[bi]).toFixed(1) + '" y2="' + Y(v[bi]).toFixed(1) + '"/><line class="c" y1="' + y0 + '" y2="' + y1 + '"/>' +
      '<path class="v" d="' + P.map(function (r, i) { return (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(v[i]).toFixed(1); }).join("") + '"/>' +
      P.map(function (r, i) { return '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(v[i]).toFixed(1) + '" r="4.5"/>'; }).join("") +
      '<text x="' + x0 + '" y="15">melhor ' + M.fmt(v[bi]) + '</text><text x="' + x0 + '" y="' + (H - 5) + '">' + day(P[0]) + '</text><text x="' + x1 + '" y="' + (H - 5) + '" text-anchor="end">' + day(P[P.length - 1]) + "</text></svg>";
    var svg = box.querySelector("svg"), cs = svg.querySelectorAll("circle"), cur = svg.querySelector(".c");
    function sel(i) {
      cs.forEach(function (c, k) { c.classList.toggle("on", k === i); c.setAttribute("r", k === i ? 7 : 4.5); });
      cur.setAttribute("x1", X(i)); cur.setAttribute("x2", X(i));
      box.querySelector(".seg-read b").textContent = M.fmt(v[i]);
      box.querySelector(".seg-read span").textContent = when(P[i].at) + (i === bi ? " · o melhor" : "");
    }
    function at(e) { var b = svg.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * W; sel(Math.max(0, Math.min(P.length - 1, Math.round((x - x0) / (x1 - x0) * (P.length - 1))))); }
    svg.addEventListener("pointerdown", at); svg.addEventListener("pointermove", at);
    sel(P.length - 1);
  }

  /* ---------- lista (em Voltas gravadas) ---------- */
  function render() {
    var box = RC.$("segs-box");
    if (!box) return;
    if (!segs.length) { box.innerHTML = ""; return; }
    box.innerHTML = '<div class="near-title">⭐ Troços e rotas cronometradas</div>' + segs.map(function (s, i) {
      return '<div class="bike-row"><button class="bike-name seg-open" data-id="' + s.id + '"><span class="near-ic">' + (s.route || s.kind === "pins" ? "⏱" : "⭐") + '</span><span>' + RC.escHtml(s.name) + '<br><small class="bike-sub">' +
        (s.kind === "pins" ? pinPts(s).length + " pontos" : RC.fmtDist(s.len)) + (s.best ? " · ida " + mmss(s.best) + " (" + s.n + "×)" : "") + (s.rev && s.rev.best ? " · volta " + mmss(s.rev.best) + " (" + s.rev.n + "×)" : "") + (s.best || s.rev && s.rev.best ? "" : " · ainda sem tempo") +
        '</small></span></button><button class="bike-done seg-del" data-i="' + i + '" aria-label="Apagar">🗑</button></div>';
    }).join("");
    box.querySelectorAll(".seg-open").forEach(function (b) { b.onclick = function () { history(b.dataset.id); }; });
    box.querySelectorAll(".seg-del").forEach(function (b) {
      b.onclick = function () { RC.confirm("Apagar este troço?", { ok: "Apagar", danger: true }).then(function (ok) { if (ok) { segs.splice(+b.dataset.i, 1); save(); render(); if (layer) showLayer(true); } }); };
    });
  }

  RC.segments = {
    pick: pick, addCourse: addCourse, paintSheet: paintSheet, building: function () { return !!build; }, _build: function () { return build; }, _pinRun: function () { return pinRun; }, onPosition: onPosition, replay: replay, render: render, list: function () { return segs.slice(); }, mmss: mmss,
    // tempos feitos entre t0 e t1 (ms): para o resumo da chegada e o diário
    results: function (t0, t1) { return results.filter(function (r) { return r.t0 >= t0 && r.at <= (t1 || Infinity); }); },
    history: history,
    // a conta trouxe dados de outro aparelho (conta.js): esta cópia na memória não os pode apagar ao guardar
    reload: function () { segs = RC.load(KEY, []); results = RC.load(RES, []); runs = {}; pinRun = {}; render(); if (layer) showLayer(true); },
    _runs: function () { return runs; },
    init: function () {
      render();
      function again() { var s = segs.filter(function (x) { return x.id === hist.id; })[0]; if (s) paintHist(s); return s; }
      RC.$("seg-dir").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) { hist.rev = b.dataset.r === "1"; again(); } });
      RC.$("seg-metric").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) { hist.m = b.dataset.m; again(); } });
      RC.$("btn-seg-map").addEventListener("click", function () { var s = again(); if (s) showOne(s); });
      RC.$("btn-seg-close").addEventListener("click", function () { RC.ui.close("seg-sheet"); });
      var l = RC.$("btn-layer-courses"); if (l) l.addEventListener("click", function () { showLayer(!RC.settings.layerCourses); });
      if (RC.settings.layerCourses) showLayer(true);
    }
  };
})(window.RC);
