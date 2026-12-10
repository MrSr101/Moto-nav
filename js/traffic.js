/* traffic.js — trânsito em tempo real (TomTom Routing API, plano grátis: 2 500 pedidos por dia, sem cartão).
   A chave fica em js/keys.js (RC.KEYS.tomtom) e na conta TomTom só aceita pedidos de mrsr101.github.io, por isso
   pode estar no código público. Sem chave, este módulo não faz nada.
   Como funciona: manda à TomTom a NOSSA rota (até 150 pontos, "supportingPoints") e ela devolve o tempo com o
   trânsito de agora e os troços com filas (delayInSeconds). Não muda a rota: diz quanto atrasa e onde.
   - Opções de rota: linha "🚦 Trânsito: +8 min (fila de 1,2 km no IC19)" quando atrasa ≥ 2 min.
   - Navegação: ao arrancar e de 5 em 5 min vê o que falta; pinta as filas a vermelho, soma o atraso à hora
     de chegada (RC.traffic.delayAhead) e avisa por voz uma vez por fila com ≥ 3 min. */
"use strict";
(function (RC) {
  var jams = [], layers = [], said = {}, timer = null, last = 0;

  function key() { return RC.KEYS && RC.KEYS.tomtom; }

  /* pede à TomTom o trânsito numa linha → { delay, jams: [{ from, to, delay, kmh, road }] } (from/to em m) */
  function check(coords) {
    if (!key() || !navigator.onLine || coords.length < 2) return Promise.resolve(null);
    var cum = RC.cumDist(coords), total = cum[cum.length - 1];
    var pts = RC.resample(coords, Math.max(100, total / 148));
    var a = pts[0], b = pts[pts.length - 1];
    var url = "https://api.tomtom.com/routing/1/calculateRoute/" + a[0].toFixed(5) + "," + a[1].toFixed(5) + ":" + b[0].toFixed(5) + "," + b[1].toFixed(5) +
      "/json?key=" + encodeURIComponent(key()) + "&traffic=true&travelMode=motorcycle&sectionType=traffic&routeType=fastest&computeTravelTimeFor=all";
    var body = { supportingPoints: pts.map(function (p) { return { latitude: +p[0].toFixed(5), longitude: +p[1].toFixed(5) }; }) };
    return RC.fetchJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 15000).then(function (d) {
      var r = d && d.routes && d.routes[0];
      if (!r) return null;
      var tp = [].concat.apply([], (r.legs || []).map(function (l) { return l.points || []; })).map(function (p) { return [p.latitude, p.longitude]; });
      // posição (m) de cada ponto da TomTom na nossa linha
      var res = RC.resample(coords, 25), grid = RC.SpatialGrid(res, 120);
      function along(i) { var h = tp[i] && grid.near(tp[i], 300); return h ? h.i * 25 : null; }
      var out = [];
      (r.sections || []).forEach(function (s) {
        if (s.sectionType !== "TRAFFIC" || !(s.delayInSeconds > 0)) return;
        var f = along(s.startPointIndex), t = along(s.endPointIndex);
        if (f == null || t == null || t <= f) return;
        out.push({ from: f, to: t, delay: s.delayInSeconds, kmh: s.effectiveSpeedInKmh, kind: s.simpleCategory, road: null });
      });
      return { delay: r.summary.trafficDelayInSeconds || out.reduce(function (x, j) { return x + j.delay; }, 0), jams: out };
    }).catch(function () { return null; });
  }
  function roadAt(c, along) {
    var name = null;
    (c.roads || []).forEach(function (r) { if (r.along <= along) name = r.ref || r.name; });
    return name ? RC.shortRoad(name) : null;
  }
  function min(s) { return Math.max(1, Math.round(s / 60)); }

  /* linha para a opção de rota */
  function line(c) {
    return check(c.coords).then(function (t) {
      if (!t || t.delay < 120) return null;
      var big = t.jams.slice().sort(function (x, y) { return y.delay - x.delay; })[0], road = big && roadAt(c, big.from);
      return "🚦 Trânsito: +" + min(t.delay) + " min" + (big ? " (fila de " + RC.fmtDist(big.to - big.from) + (road ? " na " + road : "") + ")" : "");
    });
  }

  /* navegação */
  function clearDraw() { layers.forEach(function (l) { RC.map.removeLayer(l); }); layers = []; }
  function refresh() {
    var p = RC.nav.progress();
    if (!p || !key()) return;
    last = Date.now();
    var k = 0; while (k < p.cum.length - 1 && p.cum[k] < p.along) k++;
    var rest = p.coords.slice(k), base = p.cum[k];
    if (rest.length < 2 || p.total - p.along < 1000) return;
    check(rest).then(function (t) {
      var now = RC.nav.progress();
      if (!t || !now || now.coords !== p.coords) return;
      clearDraw();
      jams = t.jams.map(function (j) { return { from: j.from + base, to: j.to + base, delay: j.delay, kmh: j.kmh }; });
      jams.forEach(function (j) {
        var seg = []; for (var i = 0; i < p.coords.length; i++) if (p.cum[i] >= j.from && p.cum[i] <= j.to) seg.push(p.coords[i]);
        if (seg.length > 1) layers.push(L.polyline(seg, { color: "#E5484D", weight: 9, opacity: 0.85, lineCap: "round", interactive: false }).addTo(RC.map));
        var id = Math.round(j.from / 500);
        if (j.delay >= 180 && !said[id] && j.from > now.along) {
          said[id] = true;
          RC.speak("Trânsito daqui a " + RC.sayDist(Math.round((j.from - now.along) / 100) * 100) + ": cerca de " + min(j.delay) + " minutos de atraso.");
        }
      });
    });
  }
  // atraso das filas que ainda estão à frente (segundos) — somado à hora de chegada em nav.js
  function delayAhead(along) {
    return jams.reduce(function (s, j) { return s + (j.to <= along ? 0 : j.from >= along ? j.delay : j.delay * (j.to - along) / Math.max(1, j.to - j.from)); }, 0);
  }
  // nova rota (ou recálculo): as filas antigas já não servem; num recálculo só pergunta outra vez passado 1 min
  function begin(silent) { jams = []; if (!silent) said = {}; clearDraw(); if (!silent || Date.now() - last > 60000) setTimeout(refresh, 3000); }
  function end() { jams = []; clearDraw(); }

  RC.traffic = {
    line: line, check: check, delayAhead: delayAhead, begin: begin, end: end, on: function () { return !!key(); },
    init: function () {
      clearInterval(timer);
      timer = setInterval(function () { if (RC.nav.active() && Date.now() - last > 5 * 60000) refresh(); }, 30000);
    }
  };
})(window.RC);
