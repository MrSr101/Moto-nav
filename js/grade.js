/* grade.js — inclinação da estrada (subida/descida em %), pelo relevo.
   Com rota: perfil de altitude ao longo dela, pedido ao começar (de 40 em 40 m; rotas grandes mais espaçado):
   ao Stadia (um pedido para tudo, até 1500 pontos), e se falhar ao Open-Meteo (Copernicus 90 m, 100 de cada vez).
   Sem rota: a altitude 100 m atrás e 100 m à frente no teu rumo, de 15 em 15 s enquanto andas.
   Aparece ao lado da velocidade só quando a estrada inclina 3% ou mais (↗ subida, ↘ descida). Sem voz. */
"use strict";
(function (RC) {
  var API = "https://api.open-meteo.com/v1/elevation?";
  var prof = null, gen = 0, free = { t: 0, busy: false }, shown = 0;

  function elev(pts) {
    return RC.fetchJson(API + "latitude=" + pts.map(function (p) { return p[0].toFixed(5); }).join(",") +
      "&longitude=" + pts.map(function (p) { return p[1].toFixed(5); }).join(","), null, 10000)
      .then(function (d) { return d && d.elevation && d.elevation.length === pts.length ? d.elevation : null; });
  }

  // Stadia: altitudes de muitos pontos num só pedido (5 créditos)
  var stadiaNo = 0; // o plano grátis do Stadia não inclui o relevo: depois de um "não" (401/403), 1 h sem pedir
  function stadia(pts) {
    if (Date.now() < stadiaNo) return Promise.resolve(null);
    return RC.fetchJson("https://api.stadiamaps.com/elevation/v1", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ range: false, shape: pts.map(function (p) { return { lat: +p[0].toFixed(5), lon: +p[1].toFixed(5) }; }) }) }, 15000)
      .then(function (d) {
        var h = d && (d.height || (d.range_height && d.range_height.map(function (x) { return x[1]; })));
        return h && h.length === pts.length && h.every(function (v) { return typeof v === "number" && v > -500; }) ? h : null;
      }, function (e) { if (/HTTP 40[13]/.test(String(e && e.message))) stadiaNo = Date.now() + 3600e3; throw e; });
  }
  // perfil da rota: altitudes de "step" em "step" metros (Stadia de uma vez; se falhar, Open-Meteo 100 de cada vez)
  function setRoute(coords) {
    var my = ++gen;
    prof = null; paint(0);
    if (!coords || coords.length < 2) return;
    // de 40 em 40 m (rotas grandes: até 1500 pontos). Com 100 m as rampas curtas ficavam "alisadas":
    // numa subida de 23% a app dizia 16%
    var total = RC.cumDist(coords)[coords.length - 1], step = Math.max(40, Math.ceil(total / 1500 / 10) * 10);
    var pts = RC.resample(coords, step), out = new Array(pts.length), fails = 0;
    /* Créditos do Stadia só quando fazem falta: primeiro o relevo grátis (Open-Meteo, 100 pontos por pedido,
       3 pedidos de cada vez — uma rota de 60 km fica pronta em ~2 s). Se nada passar de 8% (o relevo de 90 m
       alisa as rampas: 8% aqui pode ser 10% a sério), fica assim. Se houver rampas fortes, pede ao Stadia o
       relevo fino da rota toda (um pedido, 5 créditos) para o número de inclinação estar certo. Sem Open-Meteo,
       vai direto ao Stadia. */
    var chunks = [], next = 0, running = 0, done = 0;
    for (var k = 0; k < pts.length; k += 100) chunks.push(k);
    function finish() {
      if (my !== gen) return;
      prof = { step: step, e: out, src: "open-meteo" };
      if (maxGrade() < 8) return;
      stadia(pts).then(function (h) { if (my === gen && h) prof = { step: step, e: h, src: "stadia" }; }, function () {});
    }
    function pump() {
      while (running < 3 && next < chunks.length) {
        (function (k) {
          running++; next++;
          elev(pts.slice(k, k + 100)).then(function (e) {
            if (!e) throw new Error("sem altitude");
            for (var j = 0; j < e.length; j++) out[k + j] = e[j];
            running--; done++;
            if (my !== gen) return;
            if (done === chunks.length) finish(); else pump();
          }).catch(function () {
            running--;
            if (my !== gen) return;
            // o grátis não responde: vai ao Stadia (e se esse também falhar, tenta o grátis outra vez)
            if (++fails === 1) {
              stadia(pts).then(function (h) { if (my !== gen) return; if (h) { prof = { step: step, e: h, src: "stadia" }; gen++; } else retry(k); }, function () { retry(k); });
            } else retry(k);
          });
        })(chunks[next]);
      }
    }
    function retry(k) { if (my === gen && fails <= 5) setTimeout(function () { if (my !== gen) return; chunks.push(k); pump(); }, 4000); }
    function maxGrade() {
      var w = Math.max(5, Math.round(200 / step)), m = 0;
      for (var a = 0; a + w < out.length; a++) { var g = Math.abs(out[a + w] - out[a]) / (w * step) * 100; if (g > m) m = g; }
      return m;
    }
    pump();
  }
  function at(a) {
    var x = Math.max(0, Math.min(prof.e.length - 1, a / prof.step)), i = Math.floor(x), f = x - i;
    return prof.e[i] + ((prof.e[Math.min(i + 1, prof.e.length - 1)] - prof.e[i]) * f || 0);
  }
  /* inclinação média nos ~200 m à volta de onde estás (um pouco mais à frente: é o que vais subir).
     Calibrado em Bombacias (Estrada do Casal Sequeiro / Rua dos Casais, 23% medidos): com amostras de
     40 m e janela de 200 m dá 24,5% e 21,4%; com 100 m dava 18% (a app dizia 16%); janelas mais curtas
     exageram (30–50%: o relevo de 90 m mistura a estrada com a encosta). */
  function routeGrade(along) {
    if (!prof) return null;
    var w = Math.max(200, prof.step * 3), a0 = along - w * 0.35, a1 = along + w * 0.65;
    return (at(a1) - at(a0)) / (a1 - a0) * 100;
  }

  function paint(g) {
    var el = RC.$("grade-badge"); if (!el) return;
    var a = Math.abs(g || 0);
    // mostra a partir de 3%, esconde abaixo de 2% (para não piscar)
    if (a >= 3 || (shown && a >= 2)) {
      shown = Math.round(g);
      el.textContent = (g > 0 ? "↗ " : "↘ ") + Math.round(a) + "%";
      el.className = "grade-badge show" + (a >= 8 ? " steep" : "");
    } else { shown = 0; el.className = "grade-badge"; }
  }

  function onPosition(latlng, kmh, heading) {
    var p = RC.nav.progress();
    if (p) { var g = routeGrade(p.along); if (g !== null) paint(g); return; }
    if (!(kmh > 10) || heading == null) { if (!(kmh > 3)) paint(0); return; }
    var now = Date.now();
    if (free.busy || now - free.t < 15000) return;
    free.busy = true; free.t = now;
    elev([RC.destPoint(latlng, 0.1, heading + 180), RC.destPoint(latlng, 0.1, heading)]).then(function (e) {
      if (e && !RC.nav.progress()) paint((e[1] - e[0]) / 200 * 100);
    }).catch(function () {}).then(function () { free.busy = false; });
  }

  RC.grade = { setRoute: setRoute, onPosition: onPosition, routeGrade: routeGrade, profile: function () { return prof; } };
})(window.RC);
