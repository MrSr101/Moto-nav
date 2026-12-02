/* nav.js — navegação ativa: desenha a rota, segue a tua posição nela, avisa curvas por voz,
   avisa "ida e volta" que não deu para corrigir, e recalcula se saíres da rota. */
"use strict";
(function (RC) {
  var R = null; // rota ativa: { c (candidato), target, coords, meta, announced, ... }
  var layers = [], passedLayer = null;

  function setChip(label, sub) {
    RC.$("search-chip").classList.toggle("has-route", !!R);
    RC.$("search-label").textContent = label;
    RC.$("search-sub").textContent = sub || "";
  }
  function resetStatus() {
    RC.$("status-pod").innerHTML = '<div class="gps-dot' + (RC.state.lastLatLng ? " ok" : "") + '" id="gps-dot"></div><div class="status-text" id="status-text">' + (RC.state.lastLatLng ? "GPS ativo" : "A localizar…") + "</div>";
  }

  /* ---------- Desenho ----------
     Base branca (nunca se confunde com as cores das curvas) e troços de curva por cima.
     Troços seguidos da mesma cor são uma só linha: muito mais leve no telemóvel. */
  function draw(silent) {
    layers.forEach(function (l) { RC.map.removeLayer(l); }); layers = [];
    var coords = R.coords, nSeg = Math.max(0, coords.length - 1);
    layers.push(L.polyline(coords, { color: "#08110F", weight: 9, opacity: 0.55, lineCap: "round", lineJoin: "round", interactive: false }).addTo(RC.map));
    var color = new Array(nSeg).fill("#F2F5F4"), extreme = new Array(nSeg).fill(false);
    var last = RC.CURVE_BANDS[RC.CURVE_BANDS.length - 1];
    R.meta.events.forEach(function (ev) {
      var band = RC.curveBand(ev.angle);
      for (var k = Math.max(0, ev.startIdx - 1); k < Math.min(nSeg, ev.endIdx + 1); k++) { color[k] = band.color; extreme[k] = band === last; }
    });
    var i = 0;
    while (i < nSeg) {
      var j = i;
      while (j + 1 < nSeg && color[j + 1] === color[i] && extreme[j + 1] === extreme[i]) j++;
      var part = coords.slice(i, j + 2);
      if (extreme[i]) layers.push(L.polyline(part, { color: "#000", weight: 10, opacity: 0.9, lineCap: "round", interactive: false }).addTo(RC.map));
      layers.push(L.polyline(part, { color: color[i], weight: 5.5, opacity: 0.95, lineCap: "round", lineJoin: "round", interactive: false }).addTo(RC.map));
      i = j + 1;
    }
    passedLayer = L.polyline([], { color: "#6B7378", weight: 10, opacity: 0.92, lineCap: "round", interactive: false }).addTo(RC.map);
    layers.push(passedLayer);
    if (silent) return; // recálculo em viagem: não afasta o mapa
    RC.fitTemporarily(L.latLngBounds(coords));
    RC.resumeFollowSoon(3000);
  }

  /* ---------- Começar uma rota ---------- */
  function start(c, target, intro, silent) {
    RC.clearPreview();
    R = {
      c: c, target: target, coords: c.coords, meta: c.meta, info: { distance: c.distance, duration: c.duration },
      announced: {}, spikes: c.remaining || [], spikeWarned: {}, passedIdx: 0, lastIdx: 0,
      arrived: false, offStrikes: 0, rerouting: false
    };
    draw(silent);
    setChip(target.label, RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration) + RC.tollText(c.toll));
    if (RC.radars) RC.radars.setRoute(c.coords);
    if (RC.state.lastLatLng) hud(project(RC.state.lastLatLng).along);
    if (silent) { RC.speak("Rota recalculada."); return; }
    var msg = (intro ? intro + " " : "") + (target.mode === "loop" ? "Percurso circular de " : "Rota calculada. ") +
      RC.fmtDist(c.distance) + ", tempo estimado " + RC.fmtDur(c.duration) + ".";
    if (c.fixed) msg += c.fixed === 1 ? " Corrigi um troço de ida e volta." : " Corrigi " + c.fixed + " troços de ida e volta.";
    if (R.spikes.length) msg += " Atenção, há um sítio em que a rota volta para trás. Aviso quando lá chegares.";
    if (c.toll && c.toll.km >= 0.3) msg += RC.settings.tollPref === "with"
      ? " Portagem estimada de cerca de " + c.toll.amount.toFixed(2).replace(".", " vírgula ") + " euros."
      : " Atenção, não foi possível evitar todas as portagens.";
    RC.speak(msg);
  }

  function clear() {
    layers.forEach(function (l) { RC.map.removeLayer(l); }); layers = []; passedLayer = null;
    R = null;
    RC.clearPreview();
    if (RC.radars) RC.radars.setRoute(null);
    setChip("Para onde vamos?", "");
    resetStatus();
    RC.recenter();
  }

  /* ---------- Posição na rota ----------
     Projeta no troço mais próximo; procura primeiro perto de onde estavas (num percurso circular a
     rota passa duas vezes perto do mesmo sítio). */
  function project(latlng) {
    var coords = R.coords, cum = R.meta.cum, n = coords.length, cosLat = Math.cos(RC.toRad(latlng[0]));
    function search(from, to) {
      var best = { d: Infinity, idx: 0, along: 0 };
      for (var i = Math.max(0, from); i < Math.min(n - 1, to); i++) {
        var a = coords[i], b = coords[i + 1];
        var ax = (a[1] - latlng[1]) * cosLat, ay = a[0] - latlng[0], bx = (b[1] - latlng[1]) * cosLat, by = b[0] - latlng[0];
        var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        var t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        var px = ax + dx * t, py = ay + dy * t, d = Math.sqrt(px * px + py * py) * 111320;
        if (d < best.d) best = { d: d, idx: i, along: cum[i] + (cum[i + 1] - cum[i]) * t };
      }
      return best;
    }
    var res = search(R.lastIdx - 30, R.lastIdx + 500);
    if (res.d > 80) { var g = search(0, n - 1); if (g.d < res.d) res = g; }
    R.lastIdx = res.idx;
    return res;
  }

  function hud(alongNow) {
    var remain = Math.max(0, R.meta.total - alongNow);
    var remainDur = R.info.duration * (remain / Math.max(1, R.meta.total));
    RC.$("status-pod").innerHTML =
      '<div class="route-metric"><div class="n hud-num">' + RC.fmtDist(remain) + '</div><div class="u">RESTAM</div></div>' +
      '<div class="route-divider"></div>' +
      '<div class="route-metric"><div class="n hud-num">' + RC.fmtDur(remainDur) + '</div><div class="u">CHEGADA</div></div>';
  }

  /* ---------- Fora da rota ----------
     Rota para um destino: novo caminho até lá. Percurso circular ou sinuoso: volta a juntar-se à rota
     original um pouco mais à frente, para não perderes o percurso que escolheste. */
  function reroute(latlng, alongNow) {
    R.rerouting = true; R.offStrikes = 0;
    RC.toast("Fora da rota — a recalcular…", 4000);
    var mine = R, t = R.target, job;
    if (t.mode === "fast" && t.dest) {
      job = RC.quickRoute([latlng, t.dest]);
    } else {
      var cum = R.meta.cum, joinAlong = Math.min(R.meta.total, alongNow + Math.max(800, 0.08 * (R.meta.total - alongNow)));
      var k = 0; while (k < cum.length - 1 && cum[k] < joinAlong) k++;
      var rest = R.coords.slice(k), restLen = R.meta.total - cum[k], restDur = R.info.duration * restLen / Math.max(1, R.meta.total);
      job = RC.quickRoute([latlng, R.coords[k]]).then(function (c) {
        if (!c) return null;
        var coords = c.coords.concat(rest.slice(1));
        var meta = RC.analyseCurves(coords, c.raw);
        return { coords: coords, meta: meta, distance: c.distance + restLen, duration: c.duration + restDur, toll: c.toll, fixed: 0, remaining: [] };
      });
    }
    job.then(function (c) {
      if (R !== mine) return; // entretanto cancelaste ou mudaste de rota
      if (!c) { R.rerouting = false; return; }
      start(c, t, "", true);
    }).catch(function () { if (R === mine) R.rerouting = false; });
  }

  /* ---------- A cada posição do GPS ---------- */
  function onPosition(latlng) {
    if (!R) return;
    var p = project(latlng), along = p.along, st = RC.state;

    if (!R.arrived && R.meta.total - along < 35 && p.d < 50) {
      R.arrived = true;
      RC.speak(R.target.mode === "loop" ? "Percurso concluído." : "Chegaste ao destino.");
      RC.toast("🏁 Chegaste");
    }
    if (!R.arrived && !R.rerouting && p.d > 60 && st.lastAccuracy < 50) {
      if (++R.offStrikes >= 3) { reroute(latlng, along); return; }
    } else if (p.d <= 40) R.offStrikes = 0;

    // ~8 segundos antes (mínimo 150 m). As curvas leves não se anunciam.
    var warnDist = Math.max(150, (st.lastSpeedKmh || 0) / 3.6 * 8);
    var spoken = false;
    R.spikes.forEach(function (s, i) {
      var ahead = s.from - along;
      if (!R.spikeWarned[i] && ahead > -20 && ahead < warnDist) {
        R.spikeWarned[i] = true; spoken = true;
        RC.speak("Atenção, " + (ahead > 40 ? "daqui a " + Math.round(ahead / 10) * 10 + " metros " : "aqui ") + "a rota volta para trás pelo mesmo caminho.");
      }
    });
    var ev = R.meta.events;
    for (var i = 0; i < ev.length && !spoken; i++) {
      if (R.announced[i]) continue;
      var ahead = ev[i].distAlong - along;
      if (ahead < -10) { R.announced[i] = true; continue; }
      if (ahead > warnDist) break;
      R.announced[i] = true;
      if (RC.curveBand(ev[i].angle) === RC.CURVE_BANDS[0]) continue;
      var phrase = RC.curvePhrase(ev[i]), nx = ev[i + 1];
      if (nx && nx.distAlong - ev[i].distAlong < 120 && RC.curveBand(nx.angle) !== RC.CURVE_BANDS[0]) {
        phrase += " Depois, " + RC.curvePhrase(nx).toLowerCase(); R.announced[i + 1] = true;
      }
      RC.speak(phrase);
      break; // um aviso de cada vez
    }
    if (passedLayer && p.idx > R.passedIdx) { R.passedIdx = p.idx; passedLayer.setLatLngs(R.coords.slice(0, p.idx + 1)); }
    hud(along);
  }

  RC.nav = {
    start: start, clear: clear, onPosition: onPosition,
    active: function () { return !!R; },
    coords: function () { return R ? R.coords : null; }
  };
})(window.RC);
