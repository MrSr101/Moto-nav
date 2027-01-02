/* nav.js — navegação ativa: desenha a rota, segue a tua posição nela, avisa curvas por voz,
   avisa "ida e volta" que não deu para corrigir, e recalcula se saíres da rota. */
"use strict";
(function (RC) {
  var R = null; // rota ativa: { c (candidato), target, coords, meta, announced, ... }
  var terraAuto = false; // o mapa "Terra" foi posto pela viagem de terra (volta ao normal no fim)
  var R0 = { autoSave: null };
  // como está a correr a viagem (não se perde quando a rota é recalculada): para o resumo da chegada
  var ride = null;
  var layers = [], passedLayer = null, passedFrom = 0;
  /* parte da rota já feita (cinzenta), em pedaços de ~150 pontos: cada posição do GPS só redesenha o último
     pedaço (redesenhar a linha toda a cada segundo pesava cada vez mais ao longo de uma viagem comprida) */
  var PASSED_CHUNK = 150;
  function drawPassed(idx) {
    if (!R || !idx) return;
    if (!passedLayer) { passedFrom = 0; passedLayer = line([], { color: "#6B7378", weight: 8, opacity: 0.85, lineCap: "round" }); layers.push(passedLayer); }
    while (idx - passedFrom > PASSED_CHUNK) {
      passedLayer.setLatLngs(R.coords.slice(passedFrom, passedFrom + PASSED_CHUNK + 1));
      passedFrom += PASSED_CHUNK;
      passedLayer = line([], { color: "#6B7378", weight: 8, opacity: 0.85, lineCap: "round" }); layers.push(passedLayer);
    }
    passedLayer.setLatLngs(R.coords.slice(passedFrom, idx + 1));
  }

  /* ---------- caixa da próxima viragem (barra de cima) ----------
     seta desenhada (não o carácter), distância grande e o nome curto da estrada; sem viragem à frente
     mostra a bandeira e o que falta até ao destino. Só mexe no ecrã quando muda alguma coisa. */
  var ARROWS = {
    "↱": '<path d="M6 21v-8.5A4.5 4.5 0 0 1 10.5 8H19"/><path d="M15 4l4 4-4 4"/>',
    "↰": '<path d="M18 21v-8.5A4.5 4.5 0 0 0 13.5 8H5"/><path d="M9 4L5 8l4 4"/>',
    "↗": '<path d="M8 21v-6.5L17.5 5"/><path d="M11 5h6.5v6.5"/>',
    "↖": '<path d="M16 21v-6.5L6.5 5"/><path d="M13 5H6.5v6.5"/>',
    "↑": '<path d="M12 21V4"/><path d="M6 10l6-6 6 6"/>',
    "↶": '<path d="M16 21V10a5 5 0 0 0-10 0v5"/><path d="M3 12l3 3 3-3"/>',
    flag: '<path d="M6 21V4"/><path d="M6 4h11l-2.5 4L17 12H6"/>'
  };
  // rotunda desenhada com a saída que vais apanhar: entras por baixo, dás a volta (sentido contrário aos ponteiros,
  // como em Portugal) e sais para o lado certo, com o n.º da saída no meio
  function roundSvg(n, ang) {
    var cx = 12, cy = 11, r = 5, rad = Math.PI / 180;
    // volta para trás (dá a volta toda à rotunda): a rotunda inteira e uma seta a descer pela mesma linha (como no esboço do David)
    if (Math.abs(ang) >= 150) return '<circle cx="12" cy="8" r="5"/><path d="M12 13V23"/><path d="M8.4 17.6 12 21.2 15.6 17.6"/>' +
      '<text x="12" y="10.5" text-anchor="middle" stroke="none" fill="currentColor" font-size="7" font-weight="700">' + n + "</text>";
    var th = Math.max(-149, Math.min(149, ang));
    function P(t, rr) { return [(cx + rr * Math.sin(t * rad)).toFixed(2), (cy - rr * Math.cos(t * rad)).toFixed(2)]; }
    var s = P(180, r), e = P(th, r), o = P(th, r + 6.5), span = 180 - th;
    var ux = Math.sin(th * rad), uy = -Math.cos(th * rad), px = Math.cos(th * rad), py = Math.sin(th * rad);
    var h1 = [(+o[0] - 3.4 * ux + 2.8 * px).toFixed(2), (+o[1] - 3.4 * uy + 2.8 * py).toFixed(2)], h2 = [(+o[0] - 3.4 * ux - 2.8 * px).toFixed(2), (+o[1] - 3.4 * uy - 2.8 * py).toFixed(2)];
    return '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" stroke-width="1.4" opacity=".4"/>' +
      '<path d="M12 23V' + s[1] + "A" + r + " " + r + " 0 " + (span > 180 ? 1 : 0) + " 0 " + e[0] + " " + e[1] + "L" + o[0] + " " + o[1] + '"/>' +
      '<path d="M' + h1[0] + " " + h1[1] + "L" + o[0] + " " + o[1] + "L" + h2[0] + " " + h2[1] + '"/>' +
      '<text x="' + cx + '" y="' + (cy + 2.6) + '" text-anchor="middle" stroke="none" fill="currentColor" font-size="7" font-weight="700">' + n + "</text>";
  }
  function turnSvg(icon, ang) {
    var m = /^⟳(\d+)/.exec(icon || "");
    if (m && ang != null) return roundSvg(m[1], ang);
    if (m) return '<circle cx="10.5" cy="12.5" r="5.5"/><path d="M10.5 22v-4M14.5 8.5 19 4M14.5 4H19v4.5"/><text x="10.5" y="15.6" text-anchor="middle" stroke="none" fill="currentColor" font-size="8.5" font-weight="700">' + m[1] + "</text>";
    return ARROWS[icon] || ARROWS["↑"];
  }
  function turnBox(next, alongNow) {
    var icon, dist, name;
    if (next) { icon = next.tn.icon + (next.tn.ang != null ? "@" + next.tn.ang : ""); dist = Math.max(0, next.ahead); name = RC.shortRoad ? RC.shortRoad(next.tn.name || "") : (next.tn.name || ""); }
    else { icon = "flag"; dist = Math.max(0, R.meta.total - (alongNow || 0)); name = R.target.label || ""; }
    var key = icon + "|" + RC.fmtDist(dist) + "|" + name;
    var box = RC.$("turn-box");
    if (!box || box._key === key) return;
    box._key = key;
    if (box._icon !== icon) { box._icon = icon; RC.$("turn-ic").innerHTML = turnSvg(icon.split("@")[0], next && next.tn.ang); }
    RC.$("turn-dist").innerHTML = units(RC.fmtDist(dist));
    RC.setText(RC.$("turn-name"), name || (next && next.tn.exit ? "Saída" : ""));
  }

  /* ---------- desenho da próxima curva (coluna da esquerda, deitado) ----------
     a forma da estrada com a cor da gravidade (a mesma do mapa), virada para o sentido em que vais e
     com 120 m antes e depois; só as curvas que se dizem em voz alta, até 1,5 km à frente.
     Redesenha de 10 em 10 m. */
  function curveBox(along) {
    var box = RC.$("curve-box");
    if (!box) return;
    var ev = R.meta.events, cum = R.meta.cum, c = R.coords, e = null;
    for (var i = 0; i < ev.length; i++) {
      if (ev[i].distAlong < along + 5) continue; // a curva em que já estás sai: interessa a que vem a seguir
      if (ev[i].distAlong - along > 1500) break;
      if (RC.curveBand(ev[i].angle) === RC.CURVE_BANDS[0]) continue;
      e = ev[i]; break;
    }
    if (!e) { if (box._key) { box._key = ""; box.classList.remove("show"); } return; }
    var ahead = Math.max(0, e.distAlong - along), key = e.startIdx + "|" + Math.round(ahead / 10);
    if (box._key === key) return;
    var first = !box._key || box._key.split("|")[0] !== String(e.startIdx);
    box._key = key;
    RC.$("curve-dist").innerHTML = units(RC.fmtDist(Math.max(10, ahead)));
    var gEl = RC.$("curve-grade");
    if (gEl) { RC.setText(gEl, RC.curveNumbers() ? String(RC.curveGrade(e.angle)) : ""); gEl.style.color = RC.curveBand(e.angle).color; }
    box.classList.add("show");
    if (!first && ahead > 120) return; // longe da curva o desenho é sempre o mesmo: só muda a distância
    var d0 = Math.max(along, e.distAlong - 120), d1 = Math.min(cum[cum.length - 1], cum[e.endIdx] + 120);
    var lat0 = c[e.startIdx][0], kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540, lng0 = c[e.startIdx][1];
    var pts = [], k;
    for (k = 0; k < c.length && cum[k] < d0; k++);
    k = Math.max(0, k - 1);
    for (; k < c.length && cum[k] <= d1 + 1; k++) pts.push({ x: (c[k][1] - lng0) * kx, y: (c[k][0] - lat0) * ky, d: cum[k], i: k });
    if (pts.length < 3) { box.classList.remove("show"); box._key = ""; return; }
    // o sentido em que se chega à curva fica para cima
    var p0 = pts[0], pa = pts[pts.length - 1];
    for (var q = 1; q < pts.length; q++) if (pts[q].d - p0.d >= 40 || pts[q].i >= e.startIdx) { pa = pts[q]; break; }
    var th = Math.atan2(pa.x - p0.x, pa.y - p0.y), co = Math.cos(th), si = Math.sin(th);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(function (p) {
      var x = p.x * co - p.y * si, y = -(p.x * si + p.y * co);
      p.sx = x; p.sy = y;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    });
    var w = Math.max(maxX - minX, 60), h = Math.max(maxY - minY, 60), pad = Math.max(w, h) * 0.12;
    var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    function path(list) { return list.map(function (p, n) { return (n ? "L" : "M") + p.sx.toFixed(1) + " " + p.sy.toFixed(1); }).join(""); }
    var core = pts.filter(function (p) { return p.i >= e.startIdx - 1 && p.i <= e.endIdx + 1; });
    var band = RC.curveBand(e.angle), last = band === RC.CURVE_BANDS[RC.CURVE_BANDS.length - 1];
    var svg = RC.$("curve-svg");
    svg.setAttribute("viewBox", (cx - w / 2 - pad).toFixed(1) + " " + (cy - h / 2 - pad).toFixed(1) + " " + (w + 2 * pad).toFixed(1) + " " + (h + 2 * pad).toFixed(1));
    svg.innerHTML = '<path class="cv-road" d="' + path(pts) + '"/>' +
      (last ? '<path class="cv-edge" d="' + path(core) + '"/>' : "") +
      '<path class="cv-curve" style="stroke:' + band.color + '" d="' + path(core) + '"/>' +
      (d0 === along ? '<circle class="cv-you" cx="' + p0.sx.toFixed(1) + '" cy="' + p0.sy.toFixed(1) + '" r="' + ((Math.max(w, h) + 2 * pad) * 0.045).toFixed(1) + '"/>' : "");
  }

  function setChip(label, sub) {
    RC.$("search-chip").classList.toggle("has-route", !!R);
    document.body.classList.toggle("routing", !!R);
    RC.$("search-label").textContent = label;
    RC.$("search-sub").textContent = sub || "";
  }
  function resetStatus() {
    RC.$("status-pod").classList.remove("three"); RC.$("status-pod")._html = null;
    RC.$("status-pod").innerHTML = '<div class="gps-dot' + (RC.state.lastLatLng ? " ok" : "") + '" id="gps-dot"></div><div class="status-text" id="status-text">' + (RC.state.lastLatLng ? "GPS ativo" : "A localizar…") + "</div>";
  }

  /* ---------- Desenho ----------
     Base branca (nunca se confunde com as cores das curvas) e troços de curva por cima.
     Troços seguidos da mesma cor são uma só linha: muito mais leve no telemóvel. */
  /* A rota é desenhada numa camada própria entre o mapa e os marcadores, "misturada" com o mapa
     (multiply no tema claro, screen no escuro): as ruas, a textura e os nomes do mapa continuam a ver-se
     através dela, e a largura acompanha o zoom como uma estrada a sério — parece pintada no mapa. */
  var pane = null, renderer = null;
  function routePane() {
    if (!pane) {
      // tem de ficar dentro da camada que roda e se desloca com o mapa (leaflet-rotate): fora dela a linha
      // ficava parada no ecrã, longe da estrada, e parecia que não havia rota
      pane = RC.map.createPane("routePane", RC.map.getPane("rotatePane") || undefined);
      pane.style.zIndex = 350;
      pane.classList.add("route-pane");
      renderer = L.svg({ pane: "routePane", padding: 0.6 });
    }
    return renderer;
  }
  function zoomFactor() { return Math.max(0.5, Math.min(1.7, Math.pow(1.3, RC.map.getZoom() - 16))); }
  function line(pts, o) {
    o.renderer = routePane(); o.pane = "routePane"; o.interactive = false; o.lineJoin = "round";
    o.baseWeight = o.weight; o.weight = o.weight * zoomFactor();
    return L.polyline(pts, o).addTo(RC.map);
  }
  function rescale() {
    var f = zoomFactor();
    layers.forEach(function (l) { if (l.options.baseWeight) l.setStyle({ weight: l.options.baseWeight * f }); });
  }
  function draw(silent) {
    layers.forEach(function (l) { RC.map.removeLayer(l); }); layers = [];
    var light = document.documentElement.getAttribute("data-theme") === "light";
    var coords = R.coords, nSeg = Math.max(0, coords.length - 1);
    // troços sem curva: escuros no tema claro (nada de azul: confunde-se com as cores das curvas), claros no
    // escuro; por baixo de tudo um contorno (branco no claro, escuro no escuro) para a rota se destacar do mapa
    var color = new Array(nSeg).fill(light ? "#1F2933" : "#F2F5F4"), extreme = new Array(nSeg).fill(false);
    layers.push(line(coords, { color: light ? "#FFFFFF" : "#0B1215", weight: 10, opacity: light ? 0.95 : 0.7, lineCap: "round" }));
    var last = RC.CURVE_BANDS[RC.CURVE_BANDS.length - 1];
    R.meta.events.forEach(function (ev) {
      var band = RC.curveBand(ev.angle);
      // as curvas leves não se dizem em voz alta, por isso também não se pintam: o que tem cor é o que ouves
      if (band === RC.CURVE_BANDS[0]) return;
      for (var k = Math.max(0, ev.startIdx - 1); k < Math.min(nSeg, ev.endIdx + 1); k++) { color[k] = band.color; extreme[k] = band === last; }
    });
    var i = 0;
    while (i < nSeg) {
      var j = i;
      while (j + 1 < nSeg && color[j + 1] === color[i] && extreme[j + 1] === extreme[i]) j++;
      var part = coords.slice(i, j + 2);
      if (extreme[i]) layers.push(line(part, { color: "#000", weight: 9, opacity: 0.8, lineCap: "round" }));
      layers.push(line(part, { color: color[i], weight: 6, opacity: 0.9, lineCap: "round" }));
      i = j + 1;
    }
    // troços de terra: tracejado castanho por cima
    (R.c.unpaved || []).forEach(function (run) {
      var part = coords.filter(function (p, k) { return R.meta.cum[k] >= run.from - 5 && R.meta.cum[k] <= run.to + 5; });
      if (part.length > 1) layers.push(line(part, { color: "#8B5A2B", weight: 6, opacity: 0.95, dashArray: "10 8", lineCap: "butt" }));
      if (run.mud && part.length) layers.push(L.marker(part[0], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [22, 22], html: "💧" }) }).addTo(RC.map));
    });
    // bomba onde abastecer (quando o depósito não chega ao fim)
    if (R.c.fuelStop) layers.push(L.marker([R.c.fuelStop.lat, R.c.fuelStop.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [26, 26], html: "⛽" }) }).addTo(RC.map));
    // locais bonitos por onde a rota passa MESMO (≤ 40 m) e que valem a pena (castelos, miradouros, cascatas,
    // atrações): pequenos, para os veres a chegar. Os que ficam fora da rota não aparecem (só se disseres "Sim")
    (R.c.sights || []).filter(function (s) { return s.named && s.score >= 3 && !s.detour; }).slice(0, 12).forEach(function (s) {
      layers.push(L.marker([s.lat, s.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji sight-pin", iconSize: [22, 22], html: s.emoji }) }).addTo(RC.map));
    });
    passedLayer = null; passedFrom = 0;
    drawPassed(R.passedIdx || 0);
    // volta: setas pequenas com o sentido
    if (R.target.mode === "loop" && RC.directionArrows) RC.directionArrows(coords, light ? "#334155" : "#F2F5F4", 14).forEach(function (m) { m.addTo(RC.map); layers.push(m); });
    // nomes das estradas da rota (A1, IC8…) por cima da linha
    if (RC.roadLabels) RC.roadLabels({ roads: R.roads, meta: R.meta, coords: R.coords }, null, 4).forEach(function (m) { m.addTo(RC.map); layers.push(m); });
    if (silent) return; // recálculo em viagem: não afasta o mapa
    RC.fitTemporarily(L.latLngBounds(coords));
    RC.resumeFollowSoon(3000);
  }

  /* ---------- Começar uma rota ---------- */
  function start(c, target, intro, silent) {
    RC.clearPreview();
    RC.eta.begin(c); // aprende com esta viagem quanto tempo demoras de facto em cada tipo de estrada
    R = {
      c: c, target: target, coords: c.coords, meta: c.meta, info: { distance: c.distance, duration: c.duration },
      turns: c.turns || [], roads: c.roads || [], turnFar: {}, turnNear: {},
      announced: {}, spikes: c.remaining || [], spikeWarned: {}, dirt: c.unpaved || [], dirtWarned: {}, passedIdx: 0, lastIdx: 0,
      arrived: false, offStrikes: 0, rerouting: false
    };
    draw(silent);
    if (!silent) RC.headingChanged(); // em viagem o mapa vira-se para a frente
    R.subDefault = RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration) + RC.tollText(c.toll, c.ferry) + RC.surface.text(c.unpavedM || 0);
    setChip(target.label, R.subDefault);
    var t0 = R.turns && R.turns[0];
    turnBox(t0 ? { tn: t0, ahead: t0.along } : null, 0);
    if (RC.radars) RC.radars.setRoute(c.coords);
    if (RC.roadfx) RC.roadfx.begin(c.coords);
    if (RC.grade && !silent) RC.grade.setRoute(c.coords);
    if (RC.plancheck && !silent) RC.plancheck.begin(c);
    if (RC.traffic) RC.traffic.begin(silent);
    if (RC.incidents) RC.incidents.begin(silent);
    if (RC.weather.rainBegin) RC.weather.rainBegin(silent);
    if (RC.speedLimit && RC.speedLimit.setRoute) setTimeout(function () { if (R && R.c === c) RC.speedLimit.setRoute(c.coords); }, silent ? 8000 : 2500);
    if (RC.diag) { if (!silent) RC.diag.begin(c, target); else RC.diag.ev(target.resume ? "desvio" : "recalculo", { label: target.label, km: Math.round(c.distance / 100) / 10 }); }
    if (RC.manut && !silent) RC.manut.begin(c, target);
    if (RC.sights && !silent) RC.sights.begin(c);
    // viagem de terra (fora de estrada ou volta de terra): mapa "Terra" (Stadia Outdoors) sozinho, com os caminhos
    // de terra e trilhos bem marcados; no fim volta ao teu mapa. Não mexe em Satélite nem no mapa sem rede.
    if (!silent) {
      var ms = RC.settings.mapStyle || "esri";
      terraAuto = !!(target.dirtWanted && navigator.onLine && ms !== "sat" && ms !== "pt" && ms !== "outdoors");
      if (terraAuto) RC.setMapStyle("outdoors");
    }
    else if (RC.grade) setTimeout(function () { if (R && R.c === c) RC.grade.setRoute(c.coords); }, 3000);
    if (RC.state.lastLatLng) hud(project(RC.state.lastLatLng).along);
    // guarda o mapa ao longo da rota, para a navegação continuar se a rede falhar (Definições → Guardar a rota)
    // (só ao começar: num recálculo a rota nova é quase toda a mesma, e voltar a pedir milhares de quadrados gasta bateria)
    if (!silent) { clearTimeout(R0.autoSave); R0.autoSave = setTimeout(function () { if (R && RC.offline) RC.offline.auto(); }, 6000); }
    if (silent) { if (ride && silent !== "quiet") ride.reroutes = (ride.reroutes || 0) + 1; saveTrip(); if (silent !== "quiet") RC.speak("Pronto, rota recalculada."); return; }
    ride = { t0: Date.now(), km: 0, vmax: 0, leanL: 0, leanR: 0, last: null, pts: [], plan: c.duration, planKm: c.distance / 1000, label: target.label, loop: target.mode === "loop",
      from: RC.state.lastLatLng || c.coords[0], routeF: c.routeF || 1, stopped: 0, stopAt: 0 };
    saveTrip();
    var msg = (intro ? intro + " " : "") + (target.mode === "loop" ? "Percurso circular de " : "Vamos lá. São ") +
      RC.sayDist(c.distance) + ", mais ou menos " + RC.sayDur(c.duration) + ".";
    if (R.spikes.length) msg += " Há um sítio em que a rota volta para trás. Aviso-te quando lá chegares.";
    if (c.unpavedM >= 50) msg += RC.surface.avoid() && !target.dirtWanted
      ? " Não deu para evitar " + RC.sayDist(c.unpavedM) + " de estrada de terra. Aviso-te antes."
      : " Tem " + RC.sayDist(c.unpavedM) + " de estrada de terra.";
    var hasToll = c.toll && c.toll.km >= 0.3 && c.toll.amount >= 0.05;
    if ((hasToll || c.ferry) && RC.settings.tollPref === "without" && !c.chosenPaid) msg += " Não deu para evitar todas as portagens.";
    if (hasToll) msg += " A portagem deve rondar os " + c.toll.amount.toFixed(2).replace(".", ",") + " euros.";
    if (c.ferry) msg += " Inclui ferry, mais ou menos " + Math.round(c.ferry.amount) + " euros.";
    RC.speak(msg);
    askNotify();
    // meteorologia ao longo do caminho, dita a seguir ao resumo da rota
    RC.weather.forRoute(R.coords, R.meta.cum, R.meta.total, c.duration, target.label, target.mode === "loop", true);
  }

  /* ---------- Viagem guardada (a app foi fechada à força a meio) ----------
     O Android pode fechar a página (falta de memória, a app morta em segundo plano). A viagem fica guardada
     (rota, destino, km feitos) de minuto a minuto e, se a página voltar a abrir até 20 min depois, continua
     sozinha onde estavas. Terminar ou cancelar a viagem apaga-a. */
  var TRIP_KEY = "motonav_viagem", restoreTried = false;
  function saveTrip() {
    if (!R || R.arrived) return;
    R0.savedAt = Date.now();
    try {
      var r = ride ? JSON.parse(JSON.stringify(ride)) : null;
      if (r) r.pts = r.pts.slice(-1500); // o gráfico da velocidade fica com a última parte
      localStorage.setItem(TRIP_KEY, JSON.stringify({ at: Date.now(), c: R.c, target: R.target, ride: r }));
    } catch (e) { /* sem espaço: fica sem cópia */ }
  }
  function restoreTrip() {
    if (restoreTried || R) return false;
    restoreTried = true;
    var s = null;
    try { s = JSON.parse(localStorage.getItem(TRIP_KEY) || "null"); } catch (e) { s = null; }
    if (!s || !s.c || !s.target || Date.now() - s.at > 20 * 60000) { try { localStorage.removeItem(TRIP_KEY); } catch (e) { /* nada */ } return false; }
    start(s.c, s.target, "", "quiet");
    if (s.ride) { ride = s.ride; ride.last = null; ride.stopAt = 0; }
    RC.headingChanged();
    RC.speak("Continuamos a viagem para " + (s.target.label || "o destino") + ".");
    return true;
  }

  /* ---------- Sair da app a meio da viagem (chamada, sem querer) ----------
     A voz continua (não se cala ao sair), fica uma notificação "toca para voltar ao mapa" e, ao voltar,
     o mapa volta a seguir-te e a app diz a próxima indicação. */
  var hiddenAt = 0;
  function askNotify() {
    if (RC.native || !("Notification" in window) || Notification.permission !== "default" || RC.load("motonav_notify_asked", false)) return;
    RC.save("motonav_notify_asked", true);
    RC.ask("🔔 Se saíres da app a andar (uma chamada, por exemplo), deixo uma notificação para voltares ao mapa com um toque?", [
      ["Sim", function () { try { Notification.requestPermission(); } catch (e) {} }], ["Não"]], 30000);
  }
  function notifText() {
    if (!R) return "A gravar a volta" + (RC.trips && RC.trips.current() ? " · " + RC.trips.current().km.toFixed(1).replace(".", ",") + " km" : "");
    var sub = RC.$("search-sub").textContent;
    return (R.target.label ? "Para " + R.target.label + " · " : "") + sub;
  }
  // a andar (a navegar, a gravar uma volta, ou em movimento): ao sair da app fica a notificação para voltar
  function riding() { return !!R || !!(RC.trips && RC.trips.current()) || (RC.state.lastSpeedKmh || 0) > 8; }
  function showNotif() {
    if (RC.native || !riding() || !("Notification" in window) || Notification.permission !== "granted" || !navigator.serviceWorker) return; // na app Android a notificação é a fixa
    navigator.serviceWorker.getRegistration().then(function (reg) {
      // "keep": se a afastares sem querer, o sw.js volta a pô-la enquanto a app estiver em segundo plano
      if (reg) reg.showNotification(R ? "🏍️ Rota Curva — a navegar" : "🏍️ Rota Curva", {
        body: notifText() + "\nToca para voltar ao mapa.", tag: "nav", renotify: false, silent: true,
        requireInteraction: true, icon: "icon-192.png", badge: "icon-192.png",
        actions: [{ action: "open", title: "Voltar ao mapa" }],
        data: { url: location.href.split("#")[0], keep: true }
      });
    }).catch(function () {});
  }
  function hideNotif() {
    if (!navigator.serviceWorker) return;
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (reg && reg.getNotifications) reg.getNotifications({ tag: "nav" }).then(function (l) { l.forEach(function (n) { n.close(); }); });
    }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      if (riding()) { hiddenAt = Date.now(); showNotif(); }
      return;
    }
    hideNotif();
    var away = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = 0;
    if (!R) return;
    // de volta ao mapa ao fim de um bocado: segue-te outra vez e diz por onde vais (uma saída rápida não mexe no que
    // estavas a ver)
    if (away > 30000) RC.follow.on = true;
    if (RC.follow.on && RC.state.lastLatLng) RC.followLatLng(RC.state.lastLatLng);
    if (away > 10000) {
      var n = R.next;
      if (n && n.ahead < 3000) RC.speak("Continuamos. Daqui a " + RC.sayDist(Math.max(20, Math.round(n.ahead / 50) * 50)) + ", " + n.tn.say.charAt(0).toLowerCase() + n.tn.say.slice(1) + ".", { urgent: true });
      else RC.speak("Continuamos. Faltam " + RC.sayDist(Math.max(0, R.meta.total - (R.lastAlong || 0))) + ".", { urgent: true });
    }
  });
  RC.navBackground = { showNotif: showNotif, hideNotif: hideNotif, askNotify: askNotify, riding: riding, text: notifText }; // testes, voltas e app Android

  function clear(keepVoice) {
    var cb = RC.$("curve-box");
    if (cb) { cb._key = ""; cb.classList.remove("show"); }
    hideNotif();
    if (RC.diag) RC.diag.end();
    RC.eta.end();
    if (RC.traffic) RC.traffic.end();
    if (RC.incidents) RC.incidents.end();
    if (RC.sights && RC.sights.end) RC.sights.end();
    if (terraAuto) { terraAuto = false; RC.setMapStyle(RC.settings.mapStyle || "esri"); }
    clearTimeout(R0.autoSave);
    try { localStorage.removeItem(TRIP_KEY); } catch (e) { /* nada */ }
    if (!keepVoice) RC.stopSpeech(); // cancelaste: cala logo o que estava a dizer
    layers.forEach(function (l) { RC.map.removeLayer(l); }); layers = []; passedLayer = null;
    R = null; ride = null; RC.northLock = false; // sem viagem: norte para cima (RC.recenter, no fim)
    // portagens escolhidas só para esta viagem (pedido por voz): volta o que tens nas Definições
    if (RC.tollAfterTrip) { RC.settings.tollPref = RC.tollAfterTrip; RC.tollAfterTrip = null; RC.saveSettings(); }
    signKey = null; rv.t = 0; rv.at = null;
    var rs = RC.$("road-sign"); if (rs) rs.classList.remove("show");
    RC.clearPreview();
    if (RC.radars) RC.radars.setRoute(null);
    if (RC.roadfx) RC.roadfx.clear();
    RC.weather.clear();
    if (RC.grade) RC.grade.setRoute(null);
    setChip("Para onde vamos?", "");
    resetStatus();
    RC.settleView();
  }

  /* ---------- Posição na rota ----------
     Projeta no troço mais próximo; procura primeiro perto de onde estavas (num percurso circular a
     rota passa duas vezes perto do mesmo sítio). */
  /* Onde estás na rota. Procura perto de onde estavas (300 m para trás, 2 km para a frente) e, entre troços à
     mesma distância, fica o mais perto de onde ias. Só a mais de 80 m da rota procura nela toda.
     Numa volta o início e o fim são o mesmo sítio: sem isto, ao arrancar podia "saltar" para o fim
     (faltavam 0 m, chegada = agora e a rota toda pintada como já feita). */
  function project(latlng) {
    var coords = R.coords, cum = R.meta.cum, n = coords.length, cosLat = Math.cos(RC.toRad(latlng[0])), a0 = R.lastAlong || 0;
    function search(from, to) {
      var best = { d: Infinity, idx: 0, along: 0, s: Infinity };
      for (var i = Math.max(0, from); i < Math.min(n - 1, to); i++) {
        var a = coords[i], b = coords[i + 1];
        var ax = (a[1] - latlng[1]) * cosLat, ay = a[0] - latlng[0], bx = (b[1] - latlng[1]) * cosLat, by = b[0] - latlng[0];
        var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        var t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        var px = ax + dx * t, py = ay + dy * t, d = Math.sqrt(px * px + py * py) * 111320;
        // 1 m de distância vale 20 m ao longo da rota: com dois troços à mesma distância fica o de onde vinhas
        var along = cum[i] + (cum[i + 1] - cum[i]) * t, s = d + 0.05 * Math.abs(along - a0);
        if (s < best.s) best = { d: d, idx: i, along: along, s: s };
      }
      return best;
    }
    var i0 = Math.min(R.lastIdx, n - 1), i1 = i0;
    while (i0 > 0 && cum[i0] > a0 - 300) i0--;
    while (i1 < n - 1 && cum[i1] < a0 + 2000) i1++;
    var res = search(i0, i1 + 1);
    // fora da rota (> 80 m) só passa para outra parte dela se estiveres mesmo em cima (< 50 m): senão, ao sair
    // da rota, a posição "saltava" para um troço que passava ali perto (simulador de estrada, Mafra → Ericeira)
    // e só se essa parte da rota for no sentido em que vais (a andar ao contrário pela mesma estrada que a rota
    // usa mais à frente, a posição saltava 3 km para a frente — simulador, Mafra → Ericeira depois do recálculo)
    if (res.d > 80) {
      var g = search(0, n - 1), st = RC.state, hd = (st.lastSpeedKmh || 0) >= 10 ? st.lastGoodHeading : null;
      var sameWay = hd == null || Math.abs(RC.angleDiff(hd, RC.bearingOf(coords[g.idx], coords[Math.min(n - 1, g.idx + 1)]))) < 90;
      if (g.d < Math.min(res.d - 30, 50) && sameWay) res = g;
    }
    // ponto disparatado do GPS (a saltar mais ao longo da rota do que dá para andar desde o último ponto,
    // mesmo que caia em cima de outra parte da rota que passa ali perto): ignora-o até 2 vezes seguidas; se
    // continuar, é a sério (GPS recomposto depois de um túnel, por exemplo). Simulador: Mafra → Ericeira.
    var now = Date.now(), dt = R.lastProjT ? (now - R.lastProjT) / 1000 : 1, maxMove = 150 + 70 * Math.min(dt, 60);
    if (R.lastAlong != null && Math.abs(res.along - a0) > maxMove && (R.outliers || 0) < 2) {
      R.outliers = (R.outliers || 0) + 1;
      return { d: res.d, idx: R.lastIdx, along: a0, outlier: true };
    }
    R.outliers = 0; R.lastProjT = now;
    R.lastIdx = res.idx;
    return res;
  }

  /* Estrada em que vais agora (A1, IC19, N2…), numa placa em cima, ao centro. A navegar vem dos passos da
     rota; sem rota (ou se a rota não disser), pergunta ao Nominatim que estrada é esta (no máximo de 10 em
     10 s e só depois de andares 100 m). */
  var signKey = null, rv = { at: null, t: 0, busy: false };
  function paintSign(ref, name) {
    var el = RC.$("road-sign"); if (!el) return;
    ref = (ref || "").split(";")[0].trim().replace(/^([A-Z]+)\s+(\d)/, "$1$2").replace(/^EN(\d)/, "N$1");
    // pequena: com número da estrada (N247, A1…) só o número; sem ele, o nome em curto (sem concelho)
    name = ref ? "" : RC.shortRoad(name);
    if (!ref && /^[ANMR]\d|^I[PC]\d|^IC\d/.test(name)) { ref = name; name = ""; }
    var key = ref + "|" + name;
    if (key === signKey) return;
    signKey = key;
    if (!ref && !name) { el.classList.remove("show"); return; }
    var cls = /^A\d/.test(ref) ? "a" : /^I[PC]\d/.test(ref) ? "ic" : /^N\d|^R\d/.test(ref) ? "n" : "m";
    el.innerHTML = (ref ? '<b class="' + cls + '">' + RC.escHtml(ref) + "</b>" : "") + (name ? "<span>" + RC.escHtml(name) + "</span>" : "");
    el.classList.add("show");
  }
  function reverseRoad(latlng) {
    var now = Date.now();
    if (rv.busy || now - rv.t < 10000 || (rv.at && RC.fastDist(rv.at, latlng) < 100)) return;
    rv.busy = true; rv.t = now; rv.at = latlng;
    RC.fetchJson("https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&namedetails=1&accept-language=pt&lat=" +
      latlng[0].toFixed(5) + "&lon=" + latlng[1].toFixed(5), null, 8000).then(function (d) {
      if (!d) return;
      var isRoad = d.category === "highway", nd = d.namedetails || {};
      paintSign(isRoad ? nd.ref || "" : "", isRoad ? d.name || (d.address && d.address.road) : d.address && d.address.road);
    }).catch(function () {}).then(function () { rv.busy = false; });
  }
  function roadSign(alongNow) {
    var cur = null;
    for (var i = 0; i < R.roads.length && R.roads[i].along <= alongNow + 15; i++) if (R.roads[i].ref || R.roads[i].name) cur = R.roads[i];
    if (cur) paintSign(cur.ref, cur.name);
    else if (RC.state.lastLatLng) reverseRoad(RC.state.lastLatLng);
  }
  // sem rota: a placa continua a dizer em que estrada estás (chamado pelo GPS)
  function idleRoad(latlng, kmh) {
    if (R) return;
    if (kmh > 4 || !signKey) reverseRoad(latlng);
  }

  // "2,2 km" → número grande, unidade pequena (os três números cabem numa linha, mesmo com o telemóvel em pé)
  // a unidade do fim leva "tu" e repete-se na etiqueta (.lu): o CSS mostra só a da etiqueta ("RESTAM km"),
  // para o número poder ser maior
  function metric(t, label, cls) {
    var u = (/\d\s*([a-zµ]+)$/i.exec(t) || [])[1];
    return '<div class="route-metric' + (cls || "") + '"><div class="n hud-num">' + (u ? units(t).replace(/<small>([^<]*)<\/small>$/, '<small class="tu">$1</small>') : units(t)) +
      '</div><div class="u"><span class="lw">' + label + "</span>" + (u ? ' <b class="lu">' + u + "</b>" : "") + "</div></div>";
  }
  function units(t) { return RC.escHtml(t).replace(/\s*([a-zµ]+)/gi, "<small>$1</small>"); }
  // "5h 35min" → "5h35" (cabe melhor); abaixo de 1 hora fica "35 min"
  function shortDur(sec) {
    var m = Math.round(sec / 60);
    return m < 60 ? m + " min" : Math.floor(m / 60) + "h" + ("0" + (m % 60)).slice(-2);
  }
  // se os três números não couberem ao lado da velocidade, encolhe a letra até caberem (nunca abaixo de 22 px)
  function fitPod(pod) {
    pod.style.removeProperty("--pod-fs");
    var n = pod.querySelector(".n");
    if (!n) return;
    var fs = parseFloat(getComputedStyle(n).fontSize);
    while (pod.scrollWidth > pod.clientWidth + 1 && fs > 22) { fs -= 2; pod.style.setProperty("--pod-fs", fs + "px"); }
    pod._fs = pod.style.getPropertyValue("--pod-fs") || null;
  }
  function hud(alongNow) {
    roadSign(alongNow);
    var remain = Math.max(0, R.meta.total - alongNow);
    var remainDur = RC.eta.remaining(R.c, alongNow);
    if (remainDur == null) remainDur = R.info.duration * (remain / Math.max(1, R.meta.total));
    if (RC.traffic) remainDur += RC.traffic.delayAhead(alongNow, R.c.eta); // filas à frente (TomTom, de mota)
    R.remainDur = remainDur;
    // hora de chegada como terceiro número, do mesmo tamanho (a etiqueta pequena não se lia no guiador)
    var at = new Date(Date.now() + remainDur * 1000), hhmm = ("0" + at.getHours()).slice(-2) + ":" + ("0" + at.getMinutes()).slice(-2);
    var pod = RC.$("status-pod");
    pod.classList.add("three");
    var html =
      metric(RC.fmtDist(remain), "RESTAM") +
      '<div class="route-divider"></div>' +
      metric(shortDur(remainDur), "FALTAM") +
      '<div class="route-divider"></div>' +
      metric(hhmm, "CHEGADA", " eta");
    // parado aparece o ☰ ao lado (menos espaço): conta como mudança de tamanho
    var halted = document.body.classList.contains("halted");
    // bateria: só mexe no ecrã quando os números mudam, e só volta a medir se o tamanho do texto mudou
    // (medir obriga o navegador a recalcular a página: era 60% do trabalho de cada posição do GPS)
    if (html === pod._html && halted === pod._halted) return;
    var shape = html.replace(/\d/g, "0");
    pod._html = html; pod.innerHTML = html;
    if (shape !== pod._shape || pod._w !== window.innerWidth || pod._halted !== halted) { pod._halted = halted; pod._shape = shape; pod._w = window.innerWidth; fitPod(pod); }
    else if (pod._fs) pod.style.setProperty("--pod-fs", pod._fs);
  }

  /* ---------- Fora da rota ----------
     Rota para um destino: novo caminho até lá. Percurso circular ou sinuoso: volta a juntar-se à rota
     original um pouco mais à frente, para não perderes o percurso que escolheste.
     Se saíste de propósito, a app não insiste:
     - o caminho novo sai no sentido em que vais (rumo do GPS) e parte de onde vais estar daqui a ~3 s;
     - a estrada que recusaste (o troço da rota logo a seguir a onde a deixaste) fica proibida nesta viagem
       (até 4 sítios), para não voltar a mandar-te lá;
     - se o que recusaste era autoestrada/via rápida, os recálculos seguintes fogem delas;
     - num percurso circular/sinuoso, se recusas a volta à rota, a junção seguinte é bem mais à frente.
     Mas nada disto é proibição a sério: calcula também o caminho normal (sem estas regras) e, se fugir ao que
     recusaste custar mais de 25% ou 15 min, vai pelo normal (desviaste de uma fila ou de uma estrada de que
     não gostas, não querias uma volta de mais 1 hora). */
  function pickRoute(points, qo) {
    var soft = (qo.exclude && qo.exclude.length) || qo.noHighways;
    if (!soft) return RC.quickRoute(points, qo);
    var plain = Object.assign({}, qo, { exclude: null, noHighways: false });
    return Promise.all([RC.quickRoute(points, qo).catch(function () { return null; }), RC.quickRoute(points, plain).catch(function () { return null; })]).then(function (r) {
      var a = r[0], b = r[1];
      if (!a || !b) return a || b;
      return a.duration <= b.duration * 1.25 && a.duration <= b.duration + 900 ? a : b;
    });
  }
  function reroute(latlng, alongNow) {
    R.rerouting = true; R.offStrikes = 0;
    RC.toast("Fora da rota — a recalcular…", 4000);
    var mine = R, t = R.target, job, st = RC.state;
    var kmh = st.lastSpeedKmh || 0, hd = kmh >= 12 ? st.lastGoodHeading : null;
    var from = hd != null ? RC.destPoint(latlng, kmh / 3.6 * 3 / 1000, hd) : latlng; // km
    // o troço que recusaste: ~120 m depois do último ponto onde ainda ias na rota
    var left = R.onAlong != null ? R.onAlong : alongNow, cum = R.meta.cum, k = 0;
    while (k < cum.length - 1 && cum[k] < left + 120) k++;
    var no = R.coords[k], decl = (t.declined || []).slice(-3);
    if (no && RC.fastDist(no, latlng) > 50) {
      decl.push({ s: no[0], n: no[0], w: no[1], e: no[1] });
      var ref = "";
      (R.roads || []).forEach(function (r) { if (r.along <= cum[k]) ref = r.ref || ""; });
      if (/^(A|IC|IP)\s?\d/i.test(ref)) t.noHighways = true;
    }
    t.declined = decl;
    t.rejoinPush = (t.rejoinPush || 0) + 1;
    // o novo caminho respeita o que escolheste: se não pagava, continua sem pagar; se era só alcatrão, também
    var qo = { free: RC.isFreeRoute(R.c), paved: RC.surface.avoid() && !t.dirtWanted && (R.c.unpavedM || 0) < 50,
      heading: hd, exclude: decl, noHighways: !!t.noHighways };
    if ((t.mode === "fast" || t.mode === "shortest") && t.dest) {
      job = pickRoute([from, t.dest], qo);
    } else {
      // a cada recusa seguida, junta-se à rota mais à frente (800 m, depois 2,5 km, depois 5 km…)
      var push = [800, 2500, 5000, 9000][Math.min(3, t.rejoinPush - 1)];
      job = rejoin(from, mine, Math.min(R.meta.total, alongNow + Math.max(push, 0.08 * (R.meta.total - alongNow))), qo);
    }
    job.then(function (c) {
      if (R !== mine) return; // entretanto cancelaste ou mudaste de rota
      if (!c) { R.rerouting = false; return; }
      start(c, t, "", true);
    }).catch(function () { if (R === mine) R.rerouting = false; });
  }
  /* Caminho novo até um ponto da rota `src` (o R de uma navegação) a joinAlong metros do início, e daí em
     diante a rota original tal e qual (viragens, estradas e tempos incluídos). */
  function rejoin(latlng, src, joinAlong, qo) {
    var mine = src, cum = src.meta.cum;
    var k = 0; while (k < cum.length - 1 && cum[k] < joinAlong) k++;
    var rest = src.coords.slice(k), restLen = src.meta.total - cum[k];
    var restDur = src.c.eta ? RC.eta.remaining({ eta: src.c.eta }, cum[k]) : src.info.duration * restLen / Math.max(1, src.meta.total);
    // troços que faltam da rota original, a seguir ao caminho novo
    var restSegs = src.c.eta ? src.c.eta.segs.filter(function (sg) { return sg[1] > cum[k]; }) : null;
    return pickRoute([latlng, src.coords[k]], qo || {}).then(function (c) {
      if (!c) return null;
      var coords = c.coords.concat(rest.slice(1));
      var meta = RC.analyseCurves(coords, c.raw);
      var newLen = meta.total - restLen, oldTurns = mine.turns.filter(function (tn) { return tn.along > cum[k] + 5; })
        .map(function (tn) { return { along: tn.along - cum[k] + newLen, say: tn.say, icon: tn.icon, name: tn.name, exit: tn.exit }; });
      var oldRoads = (mine.roads || []).filter(function (r) { return r.along > cum[k] + 5; })
        .map(function (r) { return { along: r.along - cum[k] + newLen, ref: r.ref, name: r.name }; });
      var eta = c.eta && restSegs ? { engine: c.eta.engine, segs: c.eta.segs.concat(restSegs.map(function (sg) {
        var a0 = Math.max(sg[0], cum[k]), f = (sg[1] - a0) / Math.max(1, sg[1] - sg[0]);
        return [a0 - cum[k] + newLen, sg[1] - cum[k] + newLen, sg[2] * f, sg[3], sg[4] * f];
      })) } : null;
      return RC.surface.annotate([{ coords: coords, meta: meta, distance: c.distance + restLen, duration: c.duration + restDur, toll: c.toll, ferry: c.ferry, fixed: 0, remaining: [],
        turns: (c.turns || []).concat(oldTurns), roads: (c.roads || []).concat(oldRoads), raw: c.raw, eta: eta }])
        .then(function (l) { return l[0]; });
    });
  }

  /* ---------- Desvio: ir a um sítio (castelo, café, bomba…) SEM perder a rota ----------
     A rota original fica guardada em target.resume. Ao chegar ao sítio pergunta "Continuar a rota"; também
     continua sozinho quando te afastas 200 m. A continuação volta à rota original no ponto mais próximo
     à frente de onde a deixaste (mesmo percurso, mesmas viragens). Sem navegação: vai lá e pronto. */
  function detour(point, name) {
    var at = RC.state.lastLatLng;
    if (!at) { RC.toast("Espera pela localização GPS."); return; }
    var orig = R && !R.target.resume ? { c: R.c, coords: R.coords, meta: R.meta, turns: R.turns, roads: R.roads, info: R.info, target: R.target, along: R.lastAlong || 0 } :
      R ? R.target.resume : null;
    RC.toast("A calcular o caminho para " + name + "…", 3000);
    RC.quickRoute([at, point], {}).then(function (c) {
      if (!c) { RC.toast("Não consegui calcular o caminho."); return; }
      var t = { dest: point, label: name, mode: "fast", resume: orig };
      if (R) { start(c, t, "", "quiet"); RC.speak("A caminho de " + name + "." + (orig ? " Depois continuas a rota." : "")); }
      else start(c, t);
    });
  }
  function resume() {
    var o = R && R.target.resume, at = RC.state.lastLatLng;
    if (!o || !at || R.resuming) return;
    R.resuming = true;
    // o ponto da rota original mais perto daqui, a partir de onde a deixaste (até 30 km à frente)
    var cum = o.meta.cum, best = -1, bd = Infinity;
    for (var i = 0; i < o.coords.length; i++) {
      if (cum[i] < o.along - 200) continue;
      if (cum[i] > o.along + 30000) break;
      var d = RC.fastDist(at, o.coords[i]);
      if (d < bd) { bd = d; best = i; }
    }
    var joinAlong = best < 0 ? o.along : Math.min(o.meta.total, cum[best] + 300), mine = R;
    rejoin(at, o, joinAlong, {}).then(function (c) {
      if (R !== mine) return;
      if (!c) { R.resuming = false; RC.toast("Não consegui voltar à rota."); return; }
      start(c, o.target, "", "quiet");
      RC.speak("A voltar à rota para " + o.target.label + ".");
    }).catch(function () { if (R === mine) R.resuming = false; });
  }

  /* ---------- Chegada: como correu a viagem ---------- */
  // partial: terminaste a viagem antes de chegar (✕ longe do destino), mas já tinhas andado ≥ 1 km
  function arrived(partial) {
    RC.state.lastArrival = Date.now(); // a conta não recarrega a app logo a seguir (o resumo ficava sem nada)
    if (RC.diag) RC.diag.ev(partial ? "terminada" : "chegada", Math.round(R.lastAlong || 0));
    if (RC.trips) RC.trips.tag(R.target.label);
    if (!ride) { RC.speak("Chegaste ao destino."); RC.toast("🏁 Chegaste"); return; }
    var secs = (Date.now() - ride.t0) / 1000, avg = secs > 30 ? ride.km / (secs / 3600) : 0, diff = Math.round((secs - ride.plan) / 60);
    // o tempo que fizeste neste percurso fica a contar para a próxima vez (sem paragens longas)
    if (!partial && !ride.loop && R.target.dest) {
      var stops = ride.stopped + (ride.stopAt && Date.now() - ride.stopAt > 180000 ? Date.now() - ride.stopAt : 0);
      RC.eta.recordRoute(ride.from, R.target.dest, ride.plan / (ride.routeF || 1), secs - stops / 1000);
    }
    var vs = Math.abs(diff) < 2 ? "mesmo à hora prevista" : diff < 0 ? (-diff) + " min antes do previsto" : diff + " min depois do previsto";
    var left = Math.max(0, R.meta.total - (R.lastAlong || 0));
    var said = (partial ? "Viagem terminada. " : ride.loop ? "Percurso concluído. " : "Chegaste ao destino. ") + "Foram " + RC.sayDist(ride.km * 1000) + " em " + RC.sayDur(secs) +
      (avg ? ", média de " + Math.round(avg) + " à hora" : "") + "." +
      (partial ? "" : " " + (Math.abs(diff) < 2 ? "Mesmo à hora prevista." : diff < 0 ? "Chegaste " + RC.sayDur(-diff * 60) + " antes do previsto." : "Chegaste " + RC.sayDur(diff * 60) + " depois do previsto."));
    RC.speak(said);
    RC.$("arrival-title").textContent = "🏁 " + (partial ? "Viagem para " + ride.label + " (terminada antes)" : ride.loop ? "Volta concluída" : "Chegaste a " + ride.label);
    // fica guardada na pasta Viagens (menu ☰ Viagem), onde também se pode apagar
    if (RC.trips && RC.trips.saveNav) RC.trips.saveNav({ id: "n" + ride.t0, kind: "nav", start: ride.t0, end: Date.now(), dest: ride.label, loop: ride.loop,
      done: !partial, km: ride.km, moving: secs, stopped: ride.stopped + (ride.stopAt && Date.now() - ride.stopAt > 180000 ? Date.now() - ride.stopAt : 0), vmax: ride.vmax, leanL: ride.leanL, leanR: ride.leanR, plan: ride.plan, left: partial ? left : 0, pts: ride.pts.slice() });
    var cells = [
      ["Distância", ride.km.toFixed(1).replace(".", ",") + " km"],
      ["Tempo", RC.fmtDur(secs)],
      ["Média", avg ? Math.round(avg) + " km/h" : "—"],
      ["Máxima", Math.round(ride.vmax) + " km/h"]
    ];
    if (ride.leanL || ride.leanR) cells.push(["Ângulo máx.", Math.round(ride.leanL) + "° esq · " + Math.round(ride.leanR) + "° dir", "wide"]);
    if (ride.curves) {
      var tot = 0, chips = "";
      for (var g = 1; g <= 6; g++) {
        tot += ride.curves[g];
        if (ride.curves[g]) chips += '<i class="cg" style="background:' + RC.curveBand(g === 6 ? 170 : g === 5 ? 100 : g >= 3 ? 60 : 30).color + '">' + g + "</i>" + ride.curves[g] + " ";
      }
      cells.push(["Curvas", tot + " &nbsp;" + chips, "wide"]);
      var tc = RC.curveCall(ride.top);
      cells.push(["Mais fechada", tc.charAt(0).toUpperCase() + tc.slice(1), "wide"]);
    }
    // pontos do LOCK Down que esta viagem dá (só com a ligação ligada nas Definições)
    var ldp = RC.trips && RC.trips.ldPoints ? RC.trips.ldPoints({ start: ride.t0, end: Date.now(), moving: secs,
      stopped: ride.stopped + (ride.stopAt && Date.now() - ride.stopAt > 180000 ? Date.now() - ride.stopAt : 0) }) : 0;
    // ⏱ troços / rotas cronometradas feitos nesta viagem: tempo, média e máxima
    if (RC.segments && RC.segments.results) RC.segments.results(ride.t0).forEach(function (r) {
      cells.push(["⏱ " + RC.escHtml(r.name), RC.segments.mmss(r.secs) + " · média " + r.avg + " · máx. " + r.max + " km/h" + (r.best ? " 🏆" : ""), "wide" + (r.best ? " good" : "")]);
    });
    if (ldp) cells.push(["LOCK Down", "+" + ldp + " pontos", "wide good"]);
    if (partial) cells.push(["Faltavam", RC.fmtDist(left), "wide"]);
    else cells.push(["Previsto: " + RC.fmtDur(ride.plan), vs, "wide " + (diff <= 1 ? "good" : "late")]);
    RC.$("arrival-body").innerHTML = cells.map(function (c) { return '<div class="' + (c[2] || "") + '"><span>' + c[0] + "</span><b>" + c[1] + "</b></div>"; }).join("");
    var pts = ride.pts.slice(), title = RC.$("arrival-title").textContent, label = ride.label, dest = R.target.dest;
    if (RC.myRoutes) RC.myRoutes.park(RC.state.lastLatLng);
    // 💬 Cheguei bem (só se quiseres: prepara a mensagem, tu escolhes a quem)
    var ok = RC.$("btn-arrival-ok");
    ok.style.display = partial || ride.loop ? "none" : "";
    ok.onclick = function () {
      var text = "Cheguei bem a " + label + " 🏍️ (" + RC.sun.hhmm(Date.now()) + ")";
      if (navigator.share) navigator.share({ text: text }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { RC.toast("Mensagem copiada.", 2500); }, function () { RC.toast(text, 6000); });
    };
    // ⭐ chegaste por outro caminho (recalculou): guardar como opção para a próxima vez
    var sv = RC.$("btn-arrival-save");
    sv.style.display = !partial && !ride.loop && dest && ride.reroutes && RC.myRoutes ? "" : "none";
    sv.onclick = function () {
      if (RC.myRoutes.save(label, dest, pts)) { RC.toast("⭐ Guardado: da próxima vez para " + label + " aparece como opção.", 4000); sv.style.display = "none"; }
    };
    RC.$("btn-arrival-map").onclick = function () { if (pts.length > 1) RC.trips.showLine(pts, title, "arrival-sheet"); };
    RC.$("btn-arrival-close").onclick = function () { RC.ui.close("arrival-sheet"); };
    RC.ui.open("arrival-sheet");
  }

  /* ✕ a meio da rota: perto do fim (< 400 m do destino ou do fim da rota) conta como chegada — mostra o
     resumo como se tivesses chegado. Longe, cancela. */
  function stop(all) {
    if (!R) return;
    // num desvio (castelo, café…), o ✕ cancela só o desvio: volta à rota que estavas a fazer ("Terminar" acaba tudo)
    if (R.target.resume && all !== true) { RC.toast("Desvio cancelado — de volta à rota.", 3000); resume(); return; }
    if (!R.arrived && RC.state.lastLatLng) {
      var ll = RC.state.lastLatLng, end = R.coords[R.coords.length - 1], dest = R.target.dest;
      var remain = R.meta.total - (R.lastAlong || 0);
      var near = RC.fastDist(ll, end) < 400 || (dest && RC.fastDist(ll, dest) < 400) || remain < 400;
      var loopOk = !ride || !ride.loop || (R.lastAlong || 0) > R.meta.total * 0.6;
      if (near && loopOk) { R.arrived = true; arrived(); clear(true); return; }
      // longe, mas já andaste pelo menos 1 km: conta como viagem (resumo e pasta Viagens)
      if (ride && ride.km >= 1) { R.arrived = true; arrived(true); clear(true); return; }
    }
    clear();
  }

  /* ---------- A cada posição do GPS ---------- */
  function onPosition(latlng) {
    if (!R) return;
    var p = project(latlng), along = p.along, st = RC.state;
    if (RC.diag && R.lastAlong != null && Math.abs(along - R.lastAlong) > 1500) RC.diag.ev("salto", [Math.round(R.lastAlong), Math.round(along), Math.round(p.d)]);
    R.lastAlong = along;
    RC.eta.tick(along, st.lastSpeedKmh || 0);
    // curvas por onde já passaste, por número, e a mais fechada (para o resumo no fim)
    if (ride) {
      var evp = R.meta.events;
      R.passCurve = R.passCurve || 0;
      while (R.passCurve < evp.length && evp[R.passCurve].distAlong <= along) {
        var ep = evp[R.passCurve++], gp = RC.curveGrade(ep.angle);
        if (!gp) continue;
        (ride.curves || (ride.curves = [0, 0, 0, 0, 0, 0, 0]))[gp]++;
        if (!ride.top || ep.angle > ride.top.angle) ride.top = ep;
      }
    }

    // estatísticas da viagem
    if (ride && !R.arrived && st.lastAccuracy < 40) {
      if (ride.last) { var dd = RC.fastDist(ride.last, latlng); if (dd < 800) ride.km += dd / 1000; }
      ride.last = latlng;
      // [lat, lon, segundos, km/h]: dá para o gráfico da velocidade na pasta Viagens
      if (!ride.pts.length || RC.fastDist(ride.pts[ride.pts.length - 1], latlng) > 25) ride.pts.push([+latlng[0].toFixed(6), +latlng[1].toFixed(6), Math.round(Date.now() / 1000), Math.round(st.lastSpeedKmh || 0)]);
      ride.vmax = Math.max(ride.vmax, st.lastSpeedKmh || 0);
      // paragens de mais de 3 min (café, bomba): não contam para o "tempo que costumas fazer"
      if ((st.lastSpeedKmh || 0) < 3) { if (!ride.stopAt) ride.stopAt = Date.now(); }
      else if (ride.stopAt) { var sd = Date.now() - ride.stopAt; if (sd > 180000) ride.stopped += sd; ride.stopAt = 0; }
      var ln = RC.lean.value();
      if (ln !== null && (st.lastSpeedKmh || 0) > 15) { ride.leanR = Math.max(ride.leanR, ln); ride.leanL = Math.max(ride.leanL, -ln); }
      if (Date.now() - (R0.savedAt || 0) > 60000) saveTrip();
    }
    /* Chegada — qualquer uma destas chega:
       a) faltam menos de 40 m da rota e estás nela;  b) estás a menos de 50 m do fim (ou do sítio escolhido);
       c) parado 8 s a menos de 150 m do fim ou 120 m do sítio escolhido (estacionaste ao lado).
       Num percurso circular só conta depois de teres feito mais de metade da volta. */
    if (R.target.resume) {
      // desvio: chegaste ao sítio → pergunta; afastaste-te 200 m depois de lá chegar → continua a rota
      var dSpot = RC.fastDist(latlng, R.target.dest);
      if (!R.detourHere && (dSpot < 60 || (dSpot < 150 && (st.lastSpeedKmh || 0) < 5))) {
        R.detourHere = true;
        RC.speak("Chegaste a " + R.target.label + ".");
        RC.ask("📍 " + R.target.label, [["Continuar a rota", resume], ["Terminar", function () { stop(true); }]], 600000);
      } else if (R.detourHere && dSpot > 200) resume();
      if (R.detourHere) return;
    }
    if (!R.arrived) {
      var end = R.coords[R.coords.length - 1], dest = R.target.dest, remain = R.meta.total - along;
      var dEnd = RC.fastDist(latlng, end), dDest = dest ? RC.fastDist(latlng, dest) : Infinity;
      var slow = (st.lastSpeedKmh || 0) < 5;
      R.stopSince = slow ? (R.stopSince || Date.now()) : 0;
      var parked = R.stopSince && Date.now() - R.stopSince > 8000;
      var loopOk = !ride || !ride.loop || (ride.km > 0.5 && along > R.meta.total * 0.6);
      if (loopOk && ((remain < 40 && p.d < 60) || dEnd < 50 || dDest < 50 || (parked && (remain < 150 || dEnd < 150 || dDest < 120)))) {
        R.arrived = true;
        arrived();
        // navegação terminada: tira a rota do mapa uns segundos depois (o resumo fica aberto)
        var mine = R;
        setTimeout(function () { if (R === mine) clear(true); }, 5000); // deixa acabar o resumo falado
        return;
      }
    }
    // a andar no sentido contrário da rota (deste meia-volta sem querer): avisa uma vez a cada 2 min
    if (along > (R.maxAlong || 0)) R.maxAlong = along;
    if (R.maxAlong - along > 250 && (st.lastSpeedKmh || 0) > 10 && p.d < 40 && Date.now() - (R.wrongWay || 0) > 120000) {
      R.wrongWay = Date.now();
      RC.speak("Vais no sentido contrário da rota. Quando puderes, inverte a marcha.", { urgent: true });
      if (RC.diag) RC.diag.ev("contrario", Math.round(along));
    }
    if (!R.arrived && !R.rerouting && p.d > 60 && st.lastAccuracy < 50) {
      if (++R.offStrikes >= (p.d > 120 ? 2 : 3)) { reroute(latlng, along); return; }
    } else if (p.d <= 40) {
      R.offStrikes = 0; R.onAlong = along;
      // 2 km seguidos na rota: aceitaste-a, as recusas deixam de empurrar a junção para a frente
      if (R.target.rejoinPush && along - (R.firstOn == null ? (R.firstOn = along) : R.firstOn) > 2000) R.target.rejoinPush = 0;
    }

    // ~10 segundos antes (mínimo 180 m), para saberes da curva ANTES dela. As curvas leves não se anunciam.
    var warnDist = Math.max(180, (st.lastSpeedKmh || 0) / 3.6 * 10);
    var spoken = false;
    R.spikes.forEach(function (s, i) {
      var ahead = s.from - along;
      if (!R.spikeWarned[i] && ahead > -20 && ahead < warnDist) {
        R.spikeWarned[i] = true; spoken = true;
        RC.speak((ahead > 40 ? "Daqui a " + RC.sayDist(Math.round(ahead / 10) * 10) + ", a" : "Aqui, a") + " rota volta para trás pelo mesmo caminho.", { urgent: true });
      }
    });
    R.dirt.forEach(function (d, i) {
      var ahead = d.from - along;
      if (!spoken && !R.dirtWarned[i] && ahead > -20 && ahead < Math.max(300, warnDist)) {
        R.dirtWarned[i] = true; spoken = true;
        RC.speak((ahead > 60 ? "Daqui a " + RC.sayDist(Math.round(ahead / 50) * 50) + ", a" : "A") + " estrada passa a ser de terra durante " + RC.sayDist(d.len) + "." +
          (d.mud === 2 ? " Choveu nos últimos dias, deve ter lama." : d.mud === 1 ? " Pode ter lama." : "") + " Vai com calma.", { urgent: true });
      }
    });
    // indicações de direção: uma vez mais cedo ("daqui a 400 metros…") e outra mesmo antes
    var farDist = Math.max(350, (st.lastSpeedKmh || 0) / 3.6 * 20), nearDist = Math.max(70, (st.lastSpeedKmh || 0) / 3.6 * 5);
    // saídas de autoestrada / bifurcações a andar depressa (≥ 70 km/h): mais um aviso, cedo, a ~2 km
    var earlyDist = (st.lastSpeedKmh || 0) >= 70 ? 2000 : 0;
    R.turnEarly = R.turnEarly || {};
    var next = null;
    for (var t = 0; t < R.turns.length; t++) {
      var tn = R.turns[t], ta = tn.along - along;
      if (ta < -15) { R.turnNear[t] = R.turnFar[t] = true; continue; }
      if (!next) next = { tn: tn, ahead: ta };
      if (spoken) break;
      if (!R.turnNear[t] && ta <= nearDist) {
        R.turnNear[t] = R.turnFar[t] = true; spoken = true;
        var txt = tn.say, nx2 = R.turns[t + 1];
        if (nx2 && nx2.along - tn.along < 150) { txt += ", e logo a seguir, " + nx2.say.charAt(0).toLowerCase() + nx2.say.slice(1); R.turnFar[t + 1] = true; }
        RC.speak(txt + ".", { urgent: true });
        // as curvas no próprio cruzamento já não se anunciam
        R.meta.events.forEach(function (e, k2) { if (Math.abs(e.distAlong - tn.along) < 60) R.announced[k2] = true; });
      } else if (tn.exit && earlyDist && !R.turnEarly[t] && !R.turnFar[t] && ta <= earlyDist + 150 && ta > farDist + 400) {
        R.turnEarly[t] = true; spoken = true;
        RC.speak("Daqui a " + RC.sayDist(Math.round(ta / 500) * 500) + ", " + tn.say.charAt(0).toLowerCase() + tn.say.slice(1) + ".");
      } else if (!R.turnFar[t] && ta <= farDist && ta > nearDist * 2) {
        R.turnFar[t] = true; spoken = true;
        RC.speak("Daqui a " + RC.sayDist(Math.round(ta / 50) * 50) + ", " + tn.say.charAt(0).toLowerCase() + tn.say.slice(1) + ".");
      }
      break;
    }
    // próxima indicação no ecrã, na linha por baixo do destino
    R.next = next;
    turnBox(next, along);
    curveBox(along);
    RC.setText(RC.$("search-sub"), next && next.ahead < 5000
      ? next.tn.icon + " " + RC.fmtDist(Math.max(0, next.ahead)) + (next.tn.name ? " · " + next.tn.name : "")
      : R.subDefault);
    var ev = R.meta.events;
    for (var i = 0; i < ev.length && !spoken; i++) {
      if (R.announced[i]) continue;
      var ahead = ev[i].distAlong - along;
      if (ahead < 20) { R.announced[i] = true; continue; } // já lá estás: dizer agora só baralhava
      if (ahead > warnDist) break;
      R.announced[i] = true;
      if (RC.curveBand(ev[i].angle) === RC.CURVE_BANDS[0]) continue;
      var call = RC.curveSay(ev[i], ev[i + 1]);
      if (call.both) R.announced[i + 1] = true;
      RC.speak(call.text + ".", { urgent: true });
      break; // um aviso de cada vez
    }
    if (p.idx > R.passedIdx) { R.passedIdx = p.idx; if (!(RC.power && RC.power.hidden())) drawPassed(p.idx); }
    hud(along);
  }

  RC.map.on("zoomend", rescale);

  RC.nav = {
    turnSvg: turnSvg,
    redraw: function () { if (R) draw(true); },
    // ao voltar a ter ecrã: desenha o que se andou entretanto
    catchUp: function () { if (R) drawPassed(R.passedIdx); },
    start: start, clear: clear, stop: stop, onPosition: onPosition, idleRoad: idleRoad, fitPod: fitPod, shortDur: shortDur, detour: detour, resume: resume,
    active: function () { return !!R; },
    // a próxima indicação dita outra vez (comando de voz "repete")
    nextSay: function () {
      if (!R) return "";
      var n = R.next;
      if (!n) return "Segue até ao destino. Faltam " + RC.sayDist(Math.max(0, Math.round((R.meta.total - (R.lastAlong || 0)) / 100) * 100)) + ".";
      return "Daqui a " + RC.sayDist(Math.max(20, Math.round(n.ahead / 50) * 50)) + ", " + n.tn.say.charAt(0).toLowerCase() + n.tn.say.slice(1) + ".";
    },
    // ícone da notificação fixa (app Android): a seta da próxima viragem, igual à do ecrã; null sem viagem
    notifIcon: function () {
      if (!R) return null;
      var n = R.next;
      return n ? { key: n.tn.icon + "@" + n.tn.ang, svg: turnSvg(n.tn.icon, n.tn.ang) } : { key: "flag", svg: ARROWS.flag };
    },
    onDetour: function () { return !!(R && R.target.resume); },
    restore: restoreTrip,
    /* o que o atalho por cima das outras apps mostra (app Android): a próxima viragem (seta, distância, estrada),
       a próxima curva (número 1–6 com a cor, desenho e distância, igual à do ecrã) e o que falta */
    overlayInfo: function () {
      if (!R) return null;
      var a = R.lastAlong || 0, n = R.next, remain = Math.max(0, R.meta.total - a), o = {};
      if (n) {
        o.dist = RC.fmtDist(Math.max(0, n.ahead)); o.road = RC.shortRoad(n.tn.name || "") || (n.tn.exit ? "Saída" : "");
        o.arrow = { key: n.tn.icon + "@" + n.tn.ang, svg: turnSvg(n.tn.icon, n.tn.ang) };
      } else { o.dist = RC.fmtDist(remain); o.road = R.target.label || ""; o.arrow = { key: "flag", svg: ARROWS.flag }; }
      var dur = R.remainDur != null ? R.remainDur : R.info.duration * (remain / Math.max(1, R.meta.total)), at = new Date(Date.now() + dur * 1000);
      o.left = RC.fmtDist(remain); o.eta = ("0" + at.getHours()).slice(-2) + ":" + ("0" + at.getMinutes()).slice(-2); o.dur = shortDur(dur);
      var cb = RC.$("curve-box"), svg = RC.$("curve-svg");
      if (cb && cb._key && cb.classList.contains("show") && svg) {
        var g = RC.$("curve-grade");
        o.curve = { key: cb._key.split("|")[0], grade: g ? g.textContent : "", color: g ? g.style.color : "", dist: RC.$("curve-dist").textContent.replace(/(\d)([a-z])/, "$1 $2"),
          view: svg.getAttribute("viewBox"), svg: svg.innerHTML };
      }
      return o;
    },
    _debug: function () { return R && { strikes: R.offStrikes, rerouting: R.rerouting, arrived: R.arrived, along: R.lastAlong, outliers: R.outliers, detourHere: R.detourHere }; },
    coords: function () { return R ? R.coords : null; },
    // metros até à próxima viragem (zoom pela velocidade)
    nextTurn: function () { var t = RC.nav.nextTurnInfo(); return t ? t.d : null; },
    // a próxima viragem: metros até lá e se é uma saída de autoestrada / bifurcação
    nextTurnInfo: function () {
      if (!R) return null;
      var a = R.lastAlong || 0;
      for (var i = 0; i < R.turns.length; i++) if (R.turns[i].along > a) return { d: R.turns[i].along - a, exit: !!R.turns[i].exit };
      return null;
    },
    // para outros módulos (autonomia, tempo, partilha): distância percorrida na rota e o que falta
    progress: function () { return R ? { along: R.lastAlong || 0, total: R.meta.total, cum: R.meta.cum, coords: R.coords, info: R.info, target: R.target, c: R.c } : null; }
  };
})(window.RC);
