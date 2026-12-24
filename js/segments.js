/* segments.js — ⭐ troços favoritos (como os segmentos do Strava), sem encher o ecrã:
   - Marcar: no detalhe de uma volta gravada, "⭐ Marcar troço" mostra a volta no mapa; tocas no início e no fim
     do troço que gostas e dás-lhe um nome.
   - Cronometrar: sempre que passares pelo início no sentido do troço, a app conta o tempo até ao fim (sem nada
     no ecrã); ao acabar diz por voz o tempo e o melhor. Se saíres do troço (> 120 m) ou demorar 3× o normal,
     desiste em silêncio.
   - Ver: lista no fundo de "Voltas gravadas" (melhor, último, quantas vezes), com apagar.
   Guardado em localStorage motonav_segments_v1: [{ id, name, pts (25 m), len, best, last, n }]. */
"use strict";
(function (RC) {
  var KEY = "motonav_segments_v1", segs = RC.load(KEY, []), active = null, picking = null;
  var RES = "motonav_segments_res", results = RC.load(RES, []);

  function save() { RC.save(KEY, segs); }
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

  /* ---------- ⏱ cronómetro entre 2 alfinetes (menu ☰ › Percurso ⏱) ----------
     Sem rota: tocas no mapa no alfinete de INÍCIO e no de FIM, dás um nome. Sempre que passares a < 40 m do início
     (com ou sem rota a fazer, por qualquer caminho) começa a contar; ao chegar a < 40 m do fim pára e diz o tempo,
     a média (km feitos pelo GPS ÷ tempo) e guarda a máxima. Passar outra vez no início recomeça. Mais de 4 h: desiste
     em silêncio. Vários pares ao mesmo tempo. Guardados nos troços com kind: "pins" (a: início, b: fim). */
  var PIN_R = 40, PIN_MAX = 4 * 3600e3, pinRun = {}, build = null;
  function buildClear() {
    if (!build) return;
    RC.map.off("click", build.click);
    build.marks.forEach(function (m) { RC.map.removeLayer(m); });
    build = null;
  }
  function newCourse() {
    buildClear();
    if (RC.ui && RC.ui.closeAll) RC.ui.closeAll();
    build = { a: null, marks: [] };
    RC.toast("⏱ Toca no mapa onde COMEÇA o cronómetro.", 6000);
    build.click = function (e) {
      if (!build) return;
      var ll = [+e.latlng.lat.toFixed(5), +e.latlng.lng.toFixed(5)];
      build.marks.push(L.marker(ll, { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [24, 24], html: build.a ? "🏁" : "🟢" }) }).addTo(RC.map));
      if (!build.a) { build.a = ll; RC.toast("Agora toca onde ACABA.", 5000); return; }
      var a = build.a, b = ll;
      RC.map.off("click", build.click);
      if (RC.fastDist(a, b) < 150) { RC.toast("Os dois alfinetes têm de estar a mais de 150 m.", 3000); buildClear(); return; }
      RC.prompt("Nome do cronómetro", "Cronómetro " + (segs.length + 1)).then(function (name) {
        buildClear();
        if (name === null) return;
        name = name.trim() || "Cronómetro";
        segs.push({ id: "s" + Date.now(), kind: "pins", name: name, a: a, b: b, len: Math.round(RC.fastDist(a, b)), best: null, last: null, n: 0 });
        save(); render(); if (layer) showLayer(true);
        RC.toast("⏱ " + name + ": começa ao passar no 🟢 e acaba no 🏁, por qualquer caminho.", 5000);
      });
    };
    setTimeout(function () { if (build) RC.map.on("click", build.click); }, 300);
  }
  function pinFinish(s, r, now) {
    var t = Math.max(1, (now - r.t0) / 1000), prevBest = s.best, avg = Math.round(r.m / t * 3.6), vmax = Math.round(r.vmax);
    s.last = t; s.lastAvg = avg; s.lastMax = vmax; s.lastKm = Math.round(r.m / 100) / 10; s.n = (s.n || 0) + 1; if (!s.best || t < s.best) s.best = t;
    results.push({ id: s.id, name: s.name, at: now, t0: r.t0, secs: Math.round(t), avg: avg, max: vmax, km: s.lastKm, best: !prevBest || t < prevBest });
    if (results.length > 50) results.shift();
    RC.save(RES, results); save();
    RC.speak(s.name + ": " + sayTime(t) + ", média " + avg + "." + (prevBest && t < prevBest ? " Melhor tempo!" : prevBest ? " O melhor é " + sayTime(prevBest) + "." : ""));
    RC.toast("⏱ " + s.name + " · " + mmss(t) + " · média " + avg + " km/h · máx. " + vmax + " km/h", 7000);
  }
  function pinsOnPosition(latlng, kmh, now) {
    segs.forEach(function (s) {
      if (s.kind !== "pins") return;
      var r = pinRun[s.id];
      if (r) {
        if (now - r.t0 > PIN_MAX) { delete pinRun[s.id]; r = null; }
        else {
          r.m += RC.fastDist(r.last, latlng); r.last = latlng;
          if (kmh > r.vmax) r.vmax = kmh;
          if (RC.fastDist(latlng, s.b) < PIN_R) { delete pinRun[s.id]; pinFinish(s, r, now); return; }
        }
      }
      // no alfinete de início: começa (ou recomeça, se voltaste a passar lá); só depois de saíres dele é que conta
      if (RC.fastDist(latlng, s.a) < PIN_R && (!r || r.m > 2 * PIN_R)) pinRun[s.id] = { t0: now, m: 0, vmax: kmh || 0, last: latlng };
    });
  }

  /* ---------- cronometrar ---------- */
  function onPosition(latlng, kmh, heading) {
    var now = Date.now();
    pinsOnPosition(latlng, kmh, now);
    if (active) {
      var s = active.seg, best = Infinity, bi = active.i;
      for (var i = Math.max(0, active.i - 4); i < Math.min(s.pts.length, active.i + 40); i++) {
        var d = RC.fastDist(latlng, s.pts[i]);
        if (d < best) { best = d; bi = i; }
      }
      var tooLong = now - active.t0 > 3 * s.len / 8 * 1000 + 120000; // 3× a 30 km/h, + 2 min
      if (best > 120 || tooLong) { active = null; return; }
      active.i = Math.max(active.i, bi);
      if (kmh > active.vmax) active.vmax = kmh;
      if (active.i >= s.pts.length - 2 && RC.fastDist(latlng, s.pts[s.pts.length - 1]) < 40) {
        var t = Math.max(1, (now - active.t0) / 1000), prevBest = s.best, avg = Math.round(s.len / t * 3.6), vmax = Math.round(active.vmax);
        s.last = t; s.lastAvg = avg; s.lastMax = vmax; s.n = (s.n || 0) + 1; if (!s.best || t < s.best) s.best = t;
        // resultado guardado para o resumo no fim da viagem e para o diário (RC.segments.results)
        results.push({ id: s.id, name: s.name, at: now, t0: active.t0, secs: Math.round(t), avg: avg, max: vmax, best: !prevBest || t < prevBest });
        if (results.length > 50) results.shift();
        RC.save(RES, results);
        save(); active = null;
        RC.speak((s.route ? "" : "Troço ") + s.name + ": " + sayTime(t) + ", média " + avg + "." + (prevBest && t < prevBest ? " Melhor tempo!" : prevBest ? " O melhor é " + sayTime(prevBest) + "." : ""));
        RC.toast("⏱ " + s.name + " · " + mmss(t) + " · média " + avg + " km/h · máx. " + vmax + " km/h" + (s.best ? " · melhor " + mmss(s.best) : ""), 7000);
      }
      return;
    }
    if (kmh < 8 || !segs.length) return;
    segs.forEach(function (s) {
      if (active || s.kind === "pins" || RC.fastDist(latlng, s.pts[0]) > 35) return;
      // no sentido do troço (se o GPS souber o rumo)
      if (heading != null && Math.abs(RC.angleDiff(heading, RC.bearingOf(s.pts[0], s.pts[Math.min(3, s.pts.length - 1)]))) > 70) return;
      active = { seg: s, t0: now, i: 0, vmax: kmh || 0 };
    });
  }

  /* ---------- camada ⏱ Percursos (Camadas): os troços e percursos cronometrados no mapa ---------- */
  var layer = null;
  function showLayer(on) {
    RC.settings.layerCourses = on; RC.saveSettings();
    var bt = RC.$("btn-layer-courses"); if (bt) bt.classList.toggle("active", !!on);
    if (layer) { RC.map.removeLayer(layer); layer = null; }
    if (!on) return;
    layer = L.layerGroup().addTo(RC.map);
    segs.forEach(function (s) {
      if (s.kind === "pins") {
        [[s.a, "🟢"], [s.b, "🏁"]].forEach(function (q) {
          L.marker(q[0], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [22, 22], html: q[1] }) }).addTo(layer);
        });
        L.tooltip({ permanent: true, direction: "top", className: "course-tip", offset: [0, -12] }).setLatLng(s.a).setContent(RC.escHtml(s.name)).addTo(layer);
        return;
      }
      L.polyline(s.pts, { color: s.route ? "#A994FF" : "#FACC15", weight: 5, opacity: 0.85, interactive: false }).addTo(layer);
      L.marker(s.pts[0], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [22, 22], html: s.route ? "⏱" : "⭐" }) }).addTo(layer);
    });
  }

  /* ---------- lista (em Voltas gravadas) ---------- */
  function render() {
    var box = RC.$("segs-box");
    if (!box) return;
    if (!segs.length) { box.innerHTML = ""; return; }
    box.innerHTML = '<div class="near-title">⭐ Troços e rotas cronometradas</div>' + segs.map(function (s, i) {
      return '<div class="bike-row"><div class="bike-name"><span class="near-ic">' + (s.route || s.kind === "pins" ? "⏱" : "⭐") + '</span><span>' + RC.escHtml(s.name) + '<br><small class="bike-sub">' +
        (s.kind === "pins" ? "🟢→🏁 " + RC.fmtDist(s.len) + " em linha reta" : RC.fmtDist(s.len)) + (s.best ? " · melhor " + mmss(s.best) + " · último " + mmss(s.last) + (s.lastAvg ? " (média " + s.lastAvg + ", máx. " + s.lastMax + " km/h)" : "") + " · " + s.n + "×" : " · ainda sem tempo") +
        '</small></span></div><button class="bike-done seg-del" data-i="' + i + '" aria-label="Apagar">🗑</button></div>';
    }).join("");
    box.querySelectorAll(".seg-del").forEach(function (b) {
      b.onclick = function () { RC.confirm("Apagar este troço?", { ok: "Apagar", danger: true }).then(function (ok) { if (ok) { segs.splice(+b.dataset.i, 1); save(); render(); if (layer) showLayer(true); } }); };
    });
  }

  RC.segments = {
    pick: pick, addCourse: addCourse, newCourse: newCourse, _build: function () { return build; }, _pinRun: function () { return pinRun; }, onPosition: onPosition, render: render, list: function () { return segs.slice(); }, mmss: mmss,
    // tempos feitos entre t0 e t1 (ms): para o resumo da chegada e o diário
    results: function (t0, t1) { return results.filter(function (r) { return r.t0 >= t0 && r.at <= (t1 || Infinity); }); },
    _active: function () { return active; },
    init: function () {
      render();
      var b = RC.$("btn-course"); if (b) b.addEventListener("click", newCourse);
      var l = RC.$("btn-layer-courses"); if (l) l.addEventListener("click", function () { showLayer(!RC.settings.layerCourses); });
      if (RC.settings.layerCourses) showLayer(true);
    }
  };
})(window.RC);
