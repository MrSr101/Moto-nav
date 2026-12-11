/* incidents.js — acidentes, estradas cortadas, obras e outros perigos NA TUA ROTA (TomTom Traffic Incidents).
   - Opções de rota: linha "⛔ Estrada cortada no caminho (Rua X)" / "💥 Acidente no caminho" / "🚧 2 obras".
   - Navegação: ao arrancar e de 10 em 10 min vê o que está à frente; marca no mapa e diz por voz ~2 km antes
     ("Acidente à frente, a 2 quilómetros"). Estrada cortada: pergunta se queres outro caminho (o novo foge
     a essa estrada) — só muda se disseres que sim.
   Só conta o que está mesmo em cima da rota e no teu sentido: pelo menos 2 pontos do incidente a ≤ 20 m da
   rota e a avançar com ela (uma rua cortada que só cruza a rota não conta). Filas são do traffic.js.
   Pedidos: um por zona de ~90 × 90 km à volta da rota (RC.tomtom.get, dentro do orçamento diário). */
"use strict";
(function (RC) {
  var KIND = {
    1: ["💥", "Acidente"], 3: ["⚠️", "Perigo na estrada"], 5: ["🧊", "Gelo na estrada"], 7: ["🚧", "Faixa cortada"],
    8: ["⛔", "Estrada cortada"], 9: ["🚧", "Obras"], 11: ["🌊", "Estrada inundada"], 14: ["🚗", "Carro avariado"]
  };
  var FIELDS = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description},from,to,length,roadNumbers}}}";
  var list = [], layers = [], said = {}, last = 0, timer = null, gen = 0;

  // caixas de ~90 km à volta da rota (a TomTom aceita até 10 000 km² por pedido)
  function boxes(coords, maxN) {
    var out = [], cur = null, M = 0.004;
    coords.forEach(function (p) {
      if (cur && (Math.max(cur.n, p[0]) - Math.min(cur.s, p[0]) > 0.8 || Math.max(cur.e, p[1]) - Math.min(cur.w, p[1]) > 1.0)) { out.push(cur); cur = null; }
      if (!cur) cur = { s: p[0], n: p[0], w: p[1], e: p[1] };
      cur.s = Math.min(cur.s, p[0]); cur.n = Math.max(cur.n, p[0]); cur.w = Math.min(cur.w, p[1]); cur.e = Math.max(cur.e, p[1]);
    });
    if (cur) out.push(cur);
    return out.slice(0, maxN || 6).map(function (b) { return [b.w - M, b.s - M, b.e + M, b.n + M].map(function (v) { return v.toFixed(4); }).join(","); });
  }
  function fetchBox(bbox) {
    return RC.tomtom.get("https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=" + bbox + "&fields=" + encodeURIComponent(FIELDS) +
      "&language=pt-PT&timeValidityFilter=present&categoryFilter=1,3,5,7,8,9,11,14", null, 15000)
      .then(function (d) { return (d && d.incidents) || []; });
  }

  /* A TomTom classifica pelo efeito (estrada cortada, faixa cortada…); o porquê, quando o sabe, vem no texto
     do acontecimento ("Estrada fechada devido a acidente"). Junta-o ao nome: "Estrada cortada por acidente". */
  var CAUSES = [[/acident|colis|despiste/i, " por acidente"], [/obra|trabalhos|manuten/i, " por obras"],
    [/evento|manifesta|corrida|prova|desfile|festa|feira/i, " por um evento"], [/inunda|cheia|água/i, " por inundação"],
    [/incêndio|incendio|fogo/i, " por incêndio"], [/queda de|derrocada|árvore|arvore|deslizamento/i, " por obstáculo na estrada"]];
  function causeOf(pr) {
    if (pr.iconCategory === 1 || pr.iconCategory === 9) return ""; // já é "Acidente" / "Obras"
    var txt = (pr.events || []).map(function (e) { return e.description || ""; }).join(" ");
    for (var i = 0; i < CAUSES.length; i++) if (CAUSES[i][0].test(txt)) return CAUSES[i][1];
    return "";
  }

  /* Incidentes em cima da rota → [{ along, cat, icon, name, road, id, p, box }] por ordem.
     Uma rua ao lado (as laterais do IC19, por exemplo, a 15 m) não pode contar como a estrada da rota:
     - pelo menos 60% dos pontos do incidente (e 2 no mínimo) a ≤ 15 m da rota, a avançar com ela;
     - se a rota vai numa estrada com número (A, IC, IP, N, R…) e o incidente diz em que estrada é, têm de ser
       a mesma; se o incidente não diz estrada nenhuma (é uma rua), numa estrada com número não conta.
     roads/base (opcionais): estradas da rota [{along, ref}] e os metros da rota onde "coords" começa. */
  function normRef(r) { return String(r || "").toUpperCase().replace(/[\s-]/g, "").replace(/^EN(\d)/, "N$1").replace(/^ER(\d)/, "R$1"); }
  function refAt(roads, a) { var ref = ""; (roads || []).forEach(function (r) { if (r.along <= a) ref = r.ref || ""; }); return /^(A|IC|IP|N|R|VR|VRI)\d/.test(normRef(ref)) ? normRef(ref) : ""; }
  function onRoute(coords, incs, roads, base) {
    var step = 20, res = RC.resample(coords, step), grid = RC.SpatialGrid(res, 40), out = [], seen = {};
    base = base || 0;
    incs.forEach(function (inc) {
      var pr = inc.properties || {}, k = KIND[pr.iconCategory], g = inc.geometry || {};
      if (!k || seen[pr.id]) return;
      var pts = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : [];
      var hits = pts.map(function (c) { return grid.near([c[1], c[0]], 15); }).filter(Boolean);
      var ok = g.type === "Point" ? hits.length === 1 : hits.length >= Math.max(2, Math.ceil(pts.length * 0.6)) && hits[hits.length - 1].i > hits[0].i;
      if (!ok) return;
      var rr = refAt(roads, base + hits[0].i * step), ir = (pr.roadNumbers || []).map(normRef);
      if (rr && (ir.length ? ir.indexOf(rr) === -1 : true)) return;
      seen[pr.id] = 1;
      var lats = pts.map(function (c) { return c[1]; }), lons = pts.map(function (c) { return c[0]; });
      out.push({
        id: pr.id, cat: pr.iconCategory, icon: k[0], name: k[1] + causeOf(pr), along: hits[0].i * step, p: res[hits[0].i],
        road: (pr.roadNumbers && pr.roadNumbers[0]) || pr.from || "",
        box: { s: Math.min.apply(null, lats), n: Math.max.apply(null, lats), w: Math.min.apply(null, lons), e: Math.max.apply(null, lons) }
      });
    });
    return out.sort(function (a, b) { return a.along - b.along; });
  }
  function forRoute(coords, roads, base) {
    if (!RC.tomtom || !RC.tomtom.on() || !coords || coords.length < 2) return Promise.resolve([]);
    return Promise.all(boxes(coords).map(fetchBox)).then(function (all) { return onRoute(coords, [].concat.apply([], all), roads, base); });
  }

  /* linha da opção de rota (ou null) */
  function line(c) {
    return forRoute(c.coords, c.roads).then(function (l) {
      if (!l.length) return null;
      c.incidents = l;
      var by = {}; l.forEach(function (x) { (by[x.cat] || (by[x.cat] = [])).push(x); });
      var order = [8, 1, 11, 5, 7, 3, 14, 9], parts = [];
      order.forEach(function (cat) {
        var g = by[cat]; if (!g) return;
        var r = g[0].road ? " (" + RC.shortRoad(g[0].road) + ")" : "";
        parts.push(g[0].icon + " " + (g.length > 1 ? g.length + "× " : "") + g[0].name.toLowerCase() + (g.length === 1 ? r : ""));
      });
      var s = parts.slice(0, 3).join(" · ");
      return s.charAt(0) === "⛔" || s.indexOf("💥") === 0 ? s + " no caminho" : "No caminho: " + s;
    }).catch(function () { return null; });
  }

  /* navegação */
  function clearDraw() { layers.forEach(function (l) { RC.map.removeLayer(l); }); layers = []; }
  function refresh() {
    var p = RC.nav.progress();
    if (!p || !RC.tomtom || !RC.tomtom.on()) return;
    last = Date.now();
    var k = 0; while (k < p.cum.length - 1 && p.cum[k] < p.along) k++;
    var rest = p.coords.slice(k), base = p.cum[k], my = ++gen;
    if (rest.length < 2) return;
    forRoute(rest, p.c && p.c.roads, base).then(function (l) {
      if (my !== gen || !RC.nav.progress() || RC.nav.progress().coords !== p.coords) return;
      clearDraw();
      list = l.map(function (x) { x.along += base; return x; });
      list.forEach(function (x) {
        layers.push(L.marker(x.p, { interactive: false, icon: L.divIcon({ className: "map-emoji", iconSize: [28, 28], html: x.icon }) }).addTo(RC.map));
      });
    }).catch(function () {});
  }
  function onPosition() {
    var p = RC.nav.progress();
    if (!p || !list.length) return;
    list.forEach(function (x) {
      var d = x.along - p.along;
      if (said[x.id] || d < 0 || d > 2200) return;
      said[x.id] = true;
      var where = d < 400 ? "logo à frente" : "à frente, a " + RC.sayDist(Math.round(d / 100) * 100);
      RC.speak(x.name + " " + where + (x.road ? ", na " + RC.shortRoad(x.road) : "") + ".", { urgent: true });
      if (x.cat === 8 && p.target && p.target.dest) {
        RC.ask("⛔ Estrada cortada à frente", [["Outro caminho", function () { around(x); }], ["Continuar"]], 60000);
      }
    });
  }
  // outro caminho que foge à estrada cortada (retângulo à volta dela)
  function around(x) {
    var p = RC.nav.progress(), here = RC.state.lastLatLng;
    if (!p || !here) return;
    var mine = p.coords, t = p.target;
    // o Valhalla só aceita zonas pequenas (perímetro somado ≤ 10 km): se a estrada cortada for longa, fica o início
    var b = x.box, big = RC.fastDist([b.s, b.w], [b.n, b.e]) > 2000, e = 0.0006;
    var box = big ? { s: x.p[0] - e, n: x.p[0] + e, w: x.p[1] - e, e: x.p[1] + e } : b;
    var qo = { free: RC.isFreeRoute(p.c), paved: RC.surface.avoid() && !t.dirtWanted && (p.c.unpavedM || 0) < 50, exclude: [box] };
    RC.toast("A procurar outro caminho…", 4000);
    RC.quickRoute([here, t.dest], qo).then(function (c) {
      var now = RC.nav.progress();
      if (!c || !now || now.coords !== mine) { if (!c) RC.toast("Não encontrei outro caminho.", 3000); return; }
      RC.nav.start(c, t, "", "quiet");
      RC.speak("Pronto, vamos por outro caminho.");
    }).catch(function () { RC.toast("Não encontrei outro caminho.", 3000); });
  }
  function begin(silent) { gen++; list = []; clearDraw(); if (!silent) said = {}; if (!silent || Date.now() - last > 60000) setTimeout(refresh, 4000); }
  function end() { gen++; list = []; clearDraw(); }

  RC.incidents = {
    line: line, forRoute: forRoute, onRoute: onRoute, begin: begin, end: end, onPosition: onPosition, _list: function () { return list; },
    init: function () {
      clearInterval(timer);
      timer = setInterval(function () { if (RC.nav.active() && Date.now() - last > 10 * 60000) refresh(); }, 30000);
    }
  };
})(window.RC);
