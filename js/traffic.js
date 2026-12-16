/* traffic.js — trânsito em tempo real e tudo o que usa a TomTom (plano grátis: 2 500 pedidos por dia, sem cartão).
   A chave fica em js/keys.js (RC.KEYS.tomtom) e na conta TomTom só aceita pedidos de mrsr101.github.io, por isso
   pode estar no código público. Sem chave, este módulo não faz nada.
   Orçamento (RC.tomtom.get): a chave é a mesma para ti e para o teu amigo, por isso cada telemóvel gasta no
   máximo 1 000 pedidos por dia. Se a TomTom disser que chega (403/429), pára esse serviço (rotas, trânsito,
   pesquisa, limites) 2 h (429: 1 min) — os outros continuam (um serviço que a chave ainda não tem só falha esse). Quando não há
   pedidos, tudo o que é TomTom simplesmente não aparece: a navegação continua igual.
   Trânsito: manda à TomTom a NOSSA rota (até 150 pontos, "supportingPoints") e ela devolve o tempo com o
   trânsito de agora e os troços com filas (delayInSeconds). Não muda a rota: diz quanto atrasa e onde.
   - Opções de rota: linha "🚦 Trânsito: +8 min (fila de 1,2 km no IC19)" quando atrasa ≥ 2 min.
   - Navegação: ao arrancar e de 5 em 5 min vê o que falta; pinta as filas a vermelho, soma o atraso à hora
     de chegada (RC.traffic.delayAhead) e avisa por voz uma vez por fila com ≥ 3 min.
   - Caminho mais rápido: com filas à frente que atrasam ≥ 5 min (rotas "rápida" ou "mais curta" com destino),
     pede à TomTom o melhor caminho de agora (sem portagens / só alcatrão se for o caso). Se poupar ≥ 5 min e
     ≥ 10%, pergunta "Há um caminho X min mais rápido. Ir?" (voz e botões). Só muda se disseres que sim. */
"use strict";
(function (RC) {
  var jams = [], layers = [], said = {}, timer = null, last = 0, fasterAsked = 0, ourTime = null;
  var BKEY = "motonav_tomtom_v1", DAY_CAP = 1000;

  function key() { return RC.KEYS && RC.KEYS.tomtom; }
  function today() { var d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
  function budget() { var b = RC.load(BKEY, {}); if (b.day !== today()) b = { day: today(), n: 0, off: b.off }; if (!b.off || typeof b.off !== "object") b.off = {}; return b; }
  function svcOf(url) { return (/api\.tomtom\.com\/([a-zA-Z]+)/.exec(url) || [])[1] || "?"; }
  // pedido à TomTom dentro do orçamento; null se não houver chave, rede, orçamento ou se falhar
  function get(url, opts, ms) {
    if (!key() || !navigator.onLine) return Promise.resolve(null);
    var b = budget(), svc = svcOf(url);
    if (b.n >= DAY_CAP || Date.now() < (b.off[svc] || 0)) return Promise.resolve(null);
    b.n++; RC.save(BKEY, b);
    return RC.fetchJson(url + (url.indexOf("?") < 0 ? "?" : "&") + "key=" + encodeURIComponent(key()), opts, ms || 15000).catch(function (e) {
      var code = +((/HTTP (\d+)/.exec(String(e && e.message)) || [])[1] || 0);
      if (code === 403 || code === 429) { var b2 = budget(); b2.off[svc] = Date.now() + (code === 429 ? 60e3 : 2 * 3600e3); RC.save(BKEY, b2); }
      return null;
    });
  }

  /* pede à TomTom o trânsito numa linha → { delay, jams: [{ from, to, delay, kmh, road }] } (from/to em m) */
  function check(coords) {
    if (!key() || !navigator.onLine || coords.length < 2) return Promise.resolve(null);
    var cum = RC.cumDist(coords), total = cum[cum.length - 1];
    var pts = RC.resample(coords, Math.max(100, total / 148));
    var a = pts[0], b = pts[pts.length - 1];
    var url = "https://api.tomtom.com/routing/1/calculateRoute/" + a[0].toFixed(5) + "," + a[1].toFixed(5) + ":" + b[0].toFixed(5) + "," + b[1].toFixed(5) +
      "/json?traffic=true&travelMode=motorcycle&sectionType=traffic&routeType=fastest&computeTravelTimeFor=all";
    var body = { supportingPoints: pts.map(function (p) { return { latitude: +p[0].toFixed(5), longitude: +p[1].toFixed(5) }; }) };
    return get(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 15000).then(function (d) {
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
      return { delay: r.summary.trafficDelayInSeconds || out.reduce(function (x, j) { return x + j.delay; }, 0), jams: out, time: r.summary.travelTimeInSeconds };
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
      if (!t) return null;
      // de mota (passas entre as filas) e sem contar duas vezes a folga da cidade
      var eff = t.jams.reduce(function (s, j) { return s + effDelay(j, j.from, j.to, c.eta); }, 0);
      if (eff < 90) return null;
      var big = t.jams.slice().sort(function (x, y) { return y.delay - x.delay; })[0], road = big && roadAt(c, big.from);
      return "🚦 Trânsito: +" + min(eff) + " min" + (big ? " (fila de " + RC.fmtDist(big.to - big.from) + (road ? " na " + road : "") + ")" : "");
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
      ourTime = t.time ? { t: t.time, at: Date.now() } : null;
      jams = t.jams.map(function (j) { return { from: j.from + base, to: j.to + base, delay: j.delay, kmh: j.kmh }; });
      jams.forEach(function (j) {
        var seg = []; for (var i = 0; i < p.coords.length; i++) if (p.cum[i] >= j.from && p.cum[i] <= j.to) seg.push(p.coords[i]);
        if (seg.length > 1) layers.push(L.polyline(seg, { color: "#E5484D", weight: 9, opacity: 0.85, lineCap: "round", interactive: false }).addTo(RC.map));
        var id = Math.round(j.from / 500);
        var ed = effDelay(j, j.from, j.to, now.c && now.c.eta); // de mota
        // filas grandes e longe: diz já (para decidires); as perto dizem-se ao chegar (onPosition)
        if (ed >= 120 && !said[id] && j.from - now.along > lead()) {
          said[id] = true;
          RC.speak("Trânsito daqui a " + RC.sayDist(Math.round((j.from - now.along) / 100) * 100) + ": cerca de " + min(ed) + " minutos de atraso.");
        }
      });
      if (delayAhead(now.along, now.c && now.c.eta) >= 300) faster(now);
    });
  }

  /* ---------- aviso ao chegar perto de uma fila ----------
     ~1,5 min antes (no mínimo 1,5 km): "Trânsito daqui a 1 quilómetro: fila parada de 800 metros".
     Avisa mesmo que de mota se perca pouco tempo: carros parados à frente é coisa que se quer saber antes. */
  var near = {};
  function lead() { return Math.max(1500, (RC.state.lastSpeedKmh || 0) / 3.6 * 90); }
  function onPosition() {
    if (!jams.length) return;
    var p = RC.nav.progress();
    if (!p) return;
    jams.forEach(function (j) {
      var d = j.from - p.along, id = Math.round(j.from / 500), len = j.to - j.from;
      if (near[id] || d < 120 || d > lead() || len < 200) return;
      near[id] = true;
      var kind = j.kmh != null && j.kmh < 15 ? "fila parada" : j.kmh != null && j.kmh >= 35 ? "trânsito lento" : "fila";
      var ed = effDelay(j, j.from, j.to, p.c && p.c.eta);
      RC.speak("Trânsito daqui a " + RC.sayDist(Math.round(d / 100) * 100) + ": " + kind + " de " + RC.sayDist(len) +
        (ed >= 90 ? ", perdes uns " + min(ed) + " minutos" : "") + ".", { urgent: true });
    });
  }

  // comando de voz "trânsito": onde começa, quanto tem e quanto te atrasa, e quanto falta para chegar
  function sayAhead() {
    var p = RC.nav.progress();
    if (!p) return "Não há nenhuma rota.";
    var rest = "Faltam " + RC.sayDist(Math.max(0, Math.round((p.total - p.along) / 100) * 100)) + " para chegar.";
    if (!key()) return "Não tenho informação de trânsito. " + rest;
    var ahead = jams.filter(function (j) { return j.to > p.along && j.to - j.from >= 100; });
    if (!ahead.length) return "Sem trânsito no caminho. " + rest;
    var d = ahead[0].from - p.along, len = ahead.reduce(function (s, j) { return s + j.to - Math.max(j.from, p.along); }, 0);
    var ed = delayAhead(p.along, p.c && p.c.eta);
    return (d < 150 ? "Estás no trânsito" : "Trânsito daqui a " + RC.sayDist(Math.round(d / 100) * 100)) + ": " +
      (ahead.length > 1 ? ahead.length + " filas, " + RC.sayDist(Math.round(len / 100) * 100) + " no total" : "fila de " + RC.sayDist(Math.round(len / 100) * 100)) +
      (ed >= 60 ? ", perdes uns " + min(ed) + " minutos. " : ", perdes pouco tempo. ") + rest;
  }

  /* ---------- caminho mais rápido com o trânsito de agora ---------- */
  function faster(p) {
    var t = p.target, here = RC.state.lastLatLng;
    if (!t || !t.dest || !(t.mode === "fast" || t.mode === "shortest") || t.resume || !here || !ourTime) return;
    if (Date.now() - fasterAsked < 15 * 60000) return; // no máximo uma pergunta a cada 15 min
    fasterAsked = Date.now();
    var mine = p.coords, avoid = [];
    if (RC.settings.tollPref === "without") avoid.push("tollRoads");
    if (RC.surface.avoid() && !t.dirtWanted) avoid.push("unpavedRoads");
    var url = "https://api.tomtom.com/routing/1/calculateRoute/" + here[0].toFixed(5) + "," + here[1].toFixed(5) + ":" + t.dest[0].toFixed(5) + "," + t.dest[1].toFixed(5) +
      "/json?traffic=true&travelMode=motorcycle&routeType=fastest&maxAlternatives=1&computeTravelTimeFor=all" + avoid.map(function (a) { return "&avoid=" + a; }).join("");
    get(url, null, 15000).then(function (d) {
      var now = RC.nav.progress();
      if (!d || !d.routes || !d.routes.length || !now || now.coords !== mine) return;
      // o nosso tempo com trânsito, descontado o que já andaste desde que foi medido
      var ours = ourTime.t - (Date.now() - ourTime.at) / 1000;
      var best = d.routes.slice().sort(function (a, b) { return a.summary.travelTimeInSeconds - b.summary.travelTimeInSeconds; })[0];
      var gain = ours - best.summary.travelTimeInSeconds;
      if (gain < 300 || gain < ours * 0.1) return;
      var pts = [].concat.apply([], best.legs.map(function (l) { return l.points; })).map(function (q) { return [q.latitude, q.longitude]; });
      // é mesmo outro caminho? (se for quase o mesmo, não vale a pena perguntar)
      var k = 0; while (k < now.cum.length - 1 && now.cum[k] < now.along) k++;
      if (RC.overlap(pts, mine.slice(k)) > 0.85) return;
      var m = Math.round(gain / 60);
      RC.speak("Há um caminho " + m + " minutos mais rápido por causa do trânsito. Queres ir por lá?", { urgent: true });
      RC.ask("🚦 Caminho " + m + " min mais rápido", [["Ir", function () { take(pts, mine, m); }], ["Não"]], 45000);
    });
  }
  function take(pts, mine, m) {
    RC.toast("A preparar o caminho mais rápido…", 4000);
    RC.followTrack(RC.resample(pts, 30)).then(function (c) {
      var now = RC.nav.progress();
      if (!c || !now || now.coords !== mine) return;
      RC.nav.start(c, now.target, "", "quiet");
      RC.speak("Pronto, vamos pelo caminho mais rápido. Poupas cerca de " + m + " minutos.");
    }).catch(function () { RC.toast("Não consegui preparar esse caminho.", 3000); });
  }
  /* Atraso das filas que ainda estão à frente (segundos), somado à hora de chegada em nav.js.
     O atraso da TomTom é de CARRO: de mota passa-se entre as filas, por isso conta só 40%. E na cidade o
     tempo da app já leva uma folga para semáforos e trânsito (eta.js): essa folga sai do atraso, para não
     contar o mesmo trânsito duas vezes (era isto que dava tempos absurdos na cidade). */
  var MOTO = 0.4;
  function padIn(eta, a, b) {
    if (!eta || !eta.segs) return 0;
    return eta.segs.reduce(function (s, sg) {
      var o = Math.min(b, sg[1]) - Math.max(a, sg[0]);
      return o > 0 && sg[2] > sg[4] ? s + (sg[2] - sg[4]) * o / Math.max(1, sg[1] - sg[0]) : s;
    }, 0);
  }
  function effDelay(j, a, b, eta) { return MOTO * Math.max(0, j.delay * (b - a) / Math.max(1, j.to - j.from) - padIn(eta, a, b)); }
  function delayAhead(along, eta) {
    return jams.reduce(function (s, j) {
      if (j.to <= along) return s;
      var a = Math.max(j.from, along);
      return s + effDelay(j, a, j.to, eta);
    }, 0);
  }
  // nova rota (ou recálculo): as filas antigas já não servem; num recálculo só pergunta outra vez passado 1 min
  function begin(silent) { jams = []; ourTime = null; if (!silent) { said = {}; near = {}; fasterAsked = 0; } clearDraw(); if (!silent || Date.now() - last > 60000) setTimeout(refresh, 3000); }
  function end() { jams = []; clearDraw(); }

  RC.tomtom = { get: get, on: function () { return !!key(); }, used: function () { return budget().n; } };
  RC.traffic = {
    line: line, check: check, delayAhead: delayAhead, begin: begin, end: end, onPosition: onPosition, _jams: function () { return jams; }, sayAhead: sayAhead, on: function () { return !!key(); }, _faster: faster,
    init: function () {
      clearInterval(timer);
      timer = setInterval(function () { if (RC.nav.active() && Date.now() - last > 5 * 60000) refresh(); }, 30000);
    }
  };
})(window.RC);
