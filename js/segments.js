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

  /* ---------- cronometrar ---------- */
  function onPosition(latlng, kmh, heading) {
    var now = Date.now();
    if (active) {
      var s = active.seg, best = Infinity, bi = active.i;
      for (var i = Math.max(0, active.i - 4); i < Math.min(s.pts.length, active.i + 40); i++) {
        var d = RC.fastDist(latlng, s.pts[i]);
        if (d < best) { best = d; bi = i; }
      }
      var tooLong = now - active.t0 > 3 * s.len / 8 * 1000 + 120000; // 3× a 30 km/h, + 2 min
      if (best > 120 || tooLong) { active = null; return; }
      active.i = Math.max(active.i, bi);
      if (active.i >= s.pts.length - 2 && RC.fastDist(latlng, s.pts[s.pts.length - 1]) < 40) {
        var t = (now - active.t0) / 1000, prevBest = s.best;
        s.last = t; s.n = (s.n || 0) + 1; if (!s.best || t < s.best) s.best = t;
        save(); active = null;
        RC.speak("Troço " + s.name + ": " + sayTime(t) + "." + (prevBest && t < prevBest ? " Melhor tempo!" : prevBest ? " O melhor é " + sayTime(prevBest) + "." : ""));
        RC.toast("⭐ " + s.name + " · " + mmss(t) + (s.best ? " · melhor " + mmss(s.best) : ""), 6000);
      }
      return;
    }
    if (kmh < 8 || !segs.length) return;
    segs.forEach(function (s) {
      if (active || RC.fastDist(latlng, s.pts[0]) > 35) return;
      // no sentido do troço (se o GPS souber o rumo)
      if (heading != null && Math.abs(RC.angleDiff(heading, RC.bearingOf(s.pts[0], s.pts[Math.min(3, s.pts.length - 1)]))) > 70) return;
      active = { seg: s, t0: now, i: 0 };
    });
  }

  /* ---------- lista (em Voltas gravadas) ---------- */
  function render() {
    var box = RC.$("segs-box");
    if (!box) return;
    if (!segs.length) { box.innerHTML = ""; return; }
    box.innerHTML = '<div class="near-title">⭐ Troços</div>' + segs.map(function (s, i) {
      return '<div class="bike-row"><div class="bike-name"><span class="near-ic">⭐</span><span>' + RC.escHtml(s.name) + '<br><small class="bike-sub">' +
        RC.fmtDist(s.len) + (s.best ? " · melhor " + mmss(s.best) + " · último " + mmss(s.last) + " · " + s.n + "×" : " · ainda sem tempo") +
        '</small></span></div><button class="bike-done seg-del" data-i="' + i + '" aria-label="Apagar">🗑</button></div>';
    }).join("");
    box.querySelectorAll(".seg-del").forEach(function (b) {
      b.onclick = function () { RC.confirm("Apagar este troço?", { ok: "Apagar", danger: true }).then(function (ok) { if (ok) { segs.splice(+b.dataset.i, 1); save(); render(); } }); };
    });
  }

  RC.segments = {
    pick: pick, onPosition: onPosition, render: render, list: function () { return segs.slice(); },
    _active: function () { return active; },
    init: function () { render(); }
  };
})(window.RC);
