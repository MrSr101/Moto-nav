/* routing.js — pede caminhos ao servidor OSRM, gera várias opções e mostra-as para escolheres.
   Três modos: "fast" (mais rápida), "curvy_tight" (mais curvas, máx. +5% de distância),
   "curvy" (explorar curvas) e ainda os percursos circulares. */
"use strict";
(function (RC) {
  var S = RC.settings;

  /* ---------- Fila de pedidos ----------
     O servidor gratuito da OSRM bloqueia quem faz muitos pedidos de uma vez: no máximo 2 em simultâneo. */
  var queue = [], active = 0;
  function osrmFetch(url) {
    return new Promise(function (resolve, reject) { queue.push({ url: url, resolve: resolve, reject: reject }); pump(); });
  }
  function pump() {
    while (active < 2 && queue.length) {
      var job = queue.shift(); active++;
      osrmGet(job.url).then(job.resolve, job.reject).then(done, done);
    }
  }
  function done() { active--; setTimeout(pump, 150); }
  // a OSRM responde com erro HTTP (400) mas com uma explicação em JSON: lê-a na mesma
  function osrmGet(url) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 15000) : null;
    return fetch(url, ctrl ? { signal: ctrl.signal } : {}).then(function (r) {
      clearTimeout(timer);
      return r.json().catch(function () { throw new Error("HTTP " + r.status); });
    }, function (e) { clearTimeout(timer); throw e; });
  }

  function osrmUrl(points, extra) {
    return "https://router.project-osrm.org/route/v1/driving/" +
      points.map(function (p) { return (+p[1]).toFixed(6) + "," + (+p[0]).toFixed(6); }).join(";") +
      "?overview=full&geometries=geojson&steps=true" + (extra || "");
  }
  /* "Sem portagens": primeiro pede ao motor para excluir as vias pagas. Se o servidor não aceitar a
     exclusão (ou não houver caminho assim), calcula normalmente e a app foge às portagens sozinha
     (avoidToll mais abaixo), escolhendo os caminhos com menos km pagos. */
  var excludeOk = true;
  function osrmRoutes(points, extra) {
    function plain() {
      return osrmFetch(osrmUrl(points, extra)).then(function (d) { return d && d.code === "Ok" && d.routes ? d.routes : []; });
    }
    if (S.tollPref !== "without" || !excludeOk) return plain();
    return osrmFetch(osrmUrl(points, "&exclude=toll" + (extra || ""))).then(function (d) {
      if (d && d.code === "Ok" && d.routes && d.routes.length) return d.routes;
      if (d && d.code === "InvalidValue") excludeOk = false; // este servidor não sabe excluir portagens
      return plain();
    }, plain);
  }
  function safe(p) { return p.catch(function () { return []; }); }
  RC.osrmRoutes = osrmRoutes;

  /* ---------- Portagens ----------
     A OSRM marca cada cruzamento com a classe "toll" quando a via tem portagem no OpenStreetMap. */
  function estimateToll(route) {
    var km = 0;
    (route.legs || []).forEach(function (leg) {
      (leg.steps || []).forEach(function (st) {
        var paid = (st.intersections || []).some(function (it) { return (it.classes || []).indexOf("toll") !== -1; });
        if (paid) km += (st.distance || 0) / 1000;
      });
    });
    return { km: km, amount: km * 0.08 }; // ~0,08 €/km Classe 1 (motas); o valor real varia
  }
  RC.tollText = function (t) {
    if (!t || t.km < 0.3) return "";
    return S.tollPref === "with" ? " · ~€" + t.amount.toFixed(2).replace(".", ",") + " portagem" : " · ⚠ " + t.km.toFixed(1).replace(".", ",") + " km com portagem";
  };

  /* ---------- Candidatos ----------
     Cada caminho devolvido pela OSRM é limpo (corta "ida e volta") e analisado (curvas). */
  function candidate(raw) {
    var coords = raw.geometry.coordinates.map(function (c) { return [c[1], c[0]]; });
    var t = RC.trimSpikes(coords);
    var meta = RC.analyseCurves(t.coords, raw);
    var ratio = raw.distance > 0 ? Math.max(0.3, (raw.distance - t.removedM) / raw.distance) : 1;
    return {
      raw: raw, coords: t.coords, meta: meta,
      distance: raw.distance * ratio, duration: raw.duration * ratio,
      toll: estimateToll(raw), fixed: t.fixed, remaining: t.remaining,
      turns: RC.turns.build(raw, coords, t.cuts)
    };
  }
  // junta os caminhos de vários pedidos e marca os troços de terra de cada um
  function collect(promises) {
    return Promise.all(promises.map(safe)).then(function (lists) {
      var out = [];
      lists.forEach(function (rs) { rs.forEach(function (r) { out.push(candidate(r)); }); });
      return RC.surface.annotate(out);
    });
  }
  // "Só alcatrão": cada km de terra conta como +10 min, para estas opções ficarem para trás
  function cost(c) {
    return c.duration + (RC.surface.avoid() ? c.unpavedM / 1000 * 600 : 0) +
      (S.tollPref === "without" && c.toll ? c.toll.km * 600 : 0); // cada km pago conta como +10 min
  }
  // onde fica a maior portagem de um caminho (ponto e rumo), ou null
  function tollSpot(c) {
    var best = null;
    (c.raw.legs || []).forEach(function (leg) {
      (leg.steps || []).forEach(function (st) {
        var it = (st.intersections || []).find(function (x) { return (x.classes || []).indexOf("toll") !== -1; });
        if (it && (!best || st.distance > best.d)) best = { d: st.distance, loc: it.location || st.maneuver.location };
      });
    });
    if (!best) return null;
    var hit = RC.SpatialGrid(c.coords, 200).near([best.loc[1], best.loc[0]], 500), i = hit ? hit.i : 0;
    return { p: c.coords[i], brg: RC.bearingOf(c.coords[Math.max(0, i - 1)], c.coords[Math.min(c.coords.length - 1, i + 1)]), km: best.d / 1000 };
  }
  // tenta caminhos pelos lados da portagem (2 e 6 km) e fica com os que pagam menos
  function avoidToll(points, best) {
    if (S.tollPref !== "without" || !best || !best.toll || best.toll.km < 0.3) return Promise.resolve([]);
    var spot = tollSpot(best);
    if (!spot) return Promise.resolve([]);
    var jobs = [];
    [2, 6].forEach(function (km) {
      [90, -90].forEach(function (side) {
        var via = RC.destPoint(spot.p, km + spot.km / 4, spot.brg + side);
        jobs.push(osrmRoutes(points.slice(0, -1).concat([via, points[points.length - 1]])));
      });
    });
    return collect(jobs).then(function (list) {
      return list.filter(function (c) { return c.toll.km < best.toll.km - 0.3 && c.duration <= best.duration * 1.8 && !c.remaining.length; });
    });
  }
  function pointAlong(coords, along) {
    var cum = RC.cumDist(coords), k = 1;
    while (k < cum.length - 1 && cum[k] < along) k++;
    return { p: coords[k], brg: RC.bearingOf(coords[k - 1], coords[k]) };
  }
  /* Tenta fugir ao maior troço de terra: pontos de passagem para os dois lados dele,
     a 0,6 e 1,5 km, e fica com os caminhos que têm menos terra sem demorar muito mais. */
  function avoidDirt(points, best) {
    if (!RC.surface.avoid() || !best.unpaved || !best.unpaved.length) return Promise.resolve([]);
    var run = best.unpaved.slice().sort(function (a, b) { return b.len - a.len; })[0];
    var at = pointAlong(best.coords, (run.from + run.to) / 2), jobs = [];
    [0.6, 1.5].forEach(function (km) {
      [90, -90].forEach(function (side) {
        var via = RC.destPoint(at.p, km + run.len / 2000, at.brg + side);
        jobs.push(osrmRoutes(points.slice(0, -1).concat([via, points[points.length - 1]])));
      });
    });
    return collect(jobs).then(function (list) {
      return list.filter(function (c) { return c.unpavedM < best.unpavedM - 50 && c.duration <= best.duration * 1.5 && !c.remaining.length; });
    });
  }
  // tira caminhos praticamente iguais (mais de 80% do percurso em comum)
  function distinct(cands, max) {
    var kept = [];
    cands.forEach(function (c) {
      if (kept.length >= max) return;
      var dup = kept.some(function (k) { return RC.overlap(c.coords, k.coords) > 0.8 && RC.overlap(k.coords, c.coords) > 0.8; });
      if (!dup) kept.push(c);
    });
    return kept;
  }
  // pontos de passagem para os lados da linha reta origem → destino
  function viaPoints(origin, dest, fractions, offsetsKm) {
    var brg = RC.bearingOf(origin, dest), out = [];
    fractions.forEach(function (f) {
      var base = [origin[0] + (dest[0] - origin[0]) * f, origin[1] + (dest[1] - origin[1]) * f];
      offsetsKm.forEach(function (km) {
        [90, -90].forEach(function (side) { out.push(RC.destPoint(base, km, brg + side)); });
      });
    });
    return out;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* ---------- Planeamento por modo ---------- */
  function planFast(origin, dest) {
    var straight = RC.haversine(origin, dest) / 1000;
    return collect([osrmRoutes([origin, dest], "&alternatives=3")]).then(function (base) {
      if (!base.length) return [];
      base.sort(function (a, b) { return cost(a) - cost(b); });
      // se a melhor tem portagens (com "sem portagens") ou terra, procura à volta
      return avoidToll([origin, dest], base[0]).then(function (free) {
        base = base.concat(free).sort(function (a, b) { return cost(a) - cost(b); });
        return avoidDirt([origin, dest], base[0]);
      }).then(function (clean) {
        var pool = base.concat(clean).sort(function (a, b) { return cost(a) - cost(b); });
        var list = distinct(pool, 3);
        if (list.length >= 3 || straight < 2) return label(list, "fast");
        // poucas alternativas: tenta caminhos pelos lados
        var off = clamp(straight * 0.12, 0.8, 10);
        var vias = viaPoints(origin, dest, [0.5], [off]);
        return collect(vias.map(function (v) { return osrmRoutes([origin, v, dest]); })).then(function (extra) {
          var limit = list[0].duration * 1.35;
          extra = extra.filter(function (c) { return c.duration <= limit && !c.fixed && !c.remaining.length; });
          return label(distinct(list.concat(extra).sort(function (a, b) { return cost(a) - cost(b); }), 3), "fast");
        });
      });
    });
  }

  function planCurvy(origin, dest, tight) {
    var straight = RC.haversine(origin, dest) / 1000;
    var jobs = [osrmRoutes([origin, dest], "&alternatives=3")];
    if (straight >= 1.5) {
      var vias = tight
        ? viaPoints(origin, dest, [1 / 3, 1 / 2, 2 / 3], [clamp(straight * 0.04, 0.4, 3)])
        : viaPoints(origin, dest, [1 / 2], [clamp(straight * 0.15, 1.5, 15), clamp(straight * 0.3, 3, 30)]);
      vias.forEach(function (v) { jobs.push(osrmRoutes([origin, v, dest])); });
      if (!tight) {
        // dois pontos do mesmo lado, para um arco largo
        var brg = RC.bearingOf(origin, dest), off = clamp(straight * 0.2, 2, 20);
        [90, -90].forEach(function (side) {
          var a = RC.destPoint([origin[0] + (dest[0] - origin[0]) / 3, origin[1] + (dest[1] - origin[1]) / 3], off, brg + side);
          var b = RC.destPoint([origin[0] + (dest[0] - origin[0]) * 2 / 3, origin[1] + (dest[1] - origin[1]) * 2 / 3], off, brg + side);
          jobs.push(osrmRoutes([origin, a, b, dest]));
        });
      }
    }
    return collect(jobs).then(function (all) {
      if (!all.length) return [];
      var shortest = Math.min.apply(null, all.map(function (c) { return c.distance; }));
      var maxDist = tight ? shortest * 1.05 : shortest * 2.2;
      var ok = all.filter(function (c) {
        if (c.distance > maxDist) return false;
        // "sem desvios" não aceita caminhos que tiveram de ser corrigidos
        return tight ? (!c.fixed && !c.remaining.length) : !c.remaining.length;
      });
      if (!ok.length) ok = all.slice().sort(function (a, b) { return a.distance - b.distance; }).slice(0, 1);
      // "Sem portagens": se houver caminhos sem portagem, ficam só esses
      if (S.tollPref === "without") {
        var free = ok.filter(function (c) { return !c.toll || c.toll.km < 0.3; });
        if (free.length) ok = free;
      }
      // "Só alcatrão": se houver caminhos sem terra, ficam só esses
      var clean = ok.filter(function (c) { return c.unpavedM < 100; });
      if (RC.surface.avoid() && !clean.length) ok.sort(function (a, b) { return a.unpavedM - b.unpavedM; }); // todos têm terra: menos terra primeiro
      else {
        if (RC.surface.avoid()) ok = clean;
        ok.sort(function (a, b) { return b.meta.curveScore - a.meta.curveScore; });
      }
      var list = distinct(ok, 3);
      return avoidDirt([origin, dest], list[0]).then(function (extra) {
        extra = extra.filter(function (c) { return c.distance <= maxDist; });
        if (extra.length) { extra.sort(function (a, b) { return a.unpavedM - b.unpavedM; }); list = distinct([extra[0]].concat(list), 3); }
        return label(list, tight ? "curvy_tight" : "curvy", shortest);
      });
    });
  }

  var DIR_NAMES = ["norte", "nordeste", "este", "sudeste", "sul", "sudoeste", "oeste", "noroeste"];
  function dirName(b) { return DIR_NAMES[Math.round(((b % 360) + 360) % 360 / 45) % 8]; }

  /* Percurso circular, em três estilos:
     - "fast": estradas boas, sem terra (3 direções, mais 3 se alguma tiver terra);
     - "curvy": experimenta 6 direções e fica com as 3 com mais curvas, sem terra;
     - "dirt": procura estradas de terra (off-road) — os pontos de passagem "agarram-se" à terra mais próxima.
     Os pontos ficam num círculo que passa pela tua posição, com o tamanho certo para a distância pedida. */
  function planLoop(origin, targetKm, style) {
    style = style || "fast";
    var b0 = Math.random() * 360, dirt = style === "dirt";
    function circle(dir, km) {
      var rho = km / (2 * Math.PI * 1.3); // estradas ~30% mais compridas do que a linha reta
      var c = RC.destPoint(origin, rho, dir);
      var pts = [RC.destPoint(c, rho, dir + 270), RC.destPoint(c, rho, dir), RC.destPoint(c, rho, dir + 90)];
      if (!dirt) return Promise.resolve(pts);
      var r = Math.max(800, Math.min(4000, rho * 400));
      return Promise.all(pts.map(function (p) { return RC.surface.nearestDirt(p, r).then(function (q) { return q || p; }); }));
    }
    function one(dir, km, attempt) {
      return circle(dir, km).then(function (mid) {
        return safe(osrmRoutes([origin].concat(mid, [origin])));
      }).then(function (rs) {
        if (!rs.length) return null;
        var ratio = rs[0].distance / 1000 / targetKm;
        if (attempt === 0 && (ratio > 1.3 || ratio < 0.75)) {
          return one(dir, km / ratio, 1).then(function (c2) { return c2 || withDir(candidate(rs[0]), dir); });
        }
        return withDir(candidate(rs[0]), dir);
      }).then(function (c) {
        if (!c || c.unpaved) return c;
        return RC.surface.annotate([c]).then(function (l) { return l[0]; });
      });
    }
    function withDir(c, dir) { c.dir = dir; return c; }
    function finish(res) {
      var list = res.filter(Boolean);
      if (S.tollPref === "without") {
        var free = list.filter(function (c) { return !c.toll || c.toll.km < 0.3; });
        if (free.length) list = free.concat(list.filter(function (c) { return free.indexOf(c) === -1; }));
      }
      if (dirt) list.sort(function (a, b) { return b.unpavedM - a.unpavedM; });
      else {
        var clean = list.filter(function (c) { return c.unpavedM < 100; });
        if (clean.length) list = clean.concat(list.filter(function (c) { return c.unpavedM >= 100; }).sort(function (a, b) { return a.unpavedM - b.unpavedM; }));
        if (style === "curvy") list = list.slice(0, Math.max(3, clean.length)).sort(function (a, b) { return (a.unpavedM >= 100) - (b.unpavedM >= 100) || b.meta.curveScore - a.meta.curveScore; });
      }
      var ok = distinct(list, 3);
      ok.forEach(function (c) {
        c.title = "Para " + dirName(c.dir);
        c.subtitle = RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration) + " · " + RC.curveSummary(c.meta) +
          (dirt ? (c.unpavedM >= 50 ? " · 🟫 " + RC.fmtDist(c.unpavedM) + " de terra" : " · sem terra por perto") : RC.surface.text(c.unpavedM));
      });
      return ok;
    }
    var first = style === "fast" ? [0, 120, 240] : [0, 60, 120, 180, 240, 300];
    return Promise.all(first.map(function (d) { return one(b0 + d, targetKm, 0); })).then(function (res) {
      var clean = res.filter(function (c) { return c && c.unpavedM < 100; });
      if (style !== "fast" || clean.length >= 3) return finish(res);
      // alguns têm terra: experimenta mais três direções e fica com os que têm menos
      return Promise.all([60, 180, 300].map(function (d) { return one(b0 + d, targetKm, 0); })).then(function (more) { return finish(res.concat(more)); });
    });
  }

  // títulos e descrições de cada opção
  function label(list, mode, shortest) {
    var best = list[0];
    list.forEach(function (c, i) {
      var parts = [RC.fmtDur(c.duration), RC.fmtDist(c.distance), RC.curveSummary(c.meta)];
      if (mode === "fast") {
        c.title = i === 0 ? "Mais rápida" : "Alternativa " + i + " · +" + Math.max(1, Math.round((c.duration - best.duration) / 60)) + " min";
      } else {
        var extraKm = (c.distance - shortest) / 1000;
        c.title = (i === 0 ? "Mais curvas" : "Opção " + (i + 1)) + (extraKm >= 0.1 ? " · +" + extraKm.toFixed(1).replace(".", ",") + " km" : " · a mais curta");
      }
      c.subtitle = parts.join(" · ") + RC.tollText(c.toll) + RC.surface.text(c.unpavedM);
    });
    return list;
  }

  /* ---------- Pedir rota (chamado pela interface) ---------- */
  RC.requestRoute = function (origin, dest, label_, mode) {
    RC.$("search-label").textContent = "A calcular rota…";
    if (mode !== "fast") RC.toast(mode === "curvy_tight" ? "A procurar caminhos com mais curvas, sem desvios…" : "A explorar caminhos com curvas…", 6000);
    var p = mode === "fast" ? planFast(origin, dest) : planCurvy(origin, dest, mode === "curvy_tight");
    p.then(function (list) {
      if (!list.length) return failed();
      var target = { dest: dest, label: label_, mode: mode };
      var intro = mode !== "fast" && list.length === 1 ? "Não encontrei alternativas com mais curvas aqui, vou pelo caminho mais direto." : "";
      if (list.length === 1) RC.nav.start(list[0], target, intro);
      else showChoices(list, target);
    }).catch(function () { failed("Erro ao calcular a rota. Verifica a ligação à internet."); });
  };
  RC.requestLoop = function (origin, km, style) {
    RC.$("search-label").textContent = "A gerar percursos…";
    if (style !== "fast") RC.toast(style === "dirt" ? "À procura de estradas de terra…" : "À procura das voltas com mais curvas…", 6000);
    planLoop(origin, km, style).then(function (list) {
      if (!list.length) return failed("Não foi possível gerar o percurso circular.");
      var target = { dest: null, label: style === "dirt" ? "Volta de terra" : style === "curvy" ? "Volta com curvas" : "Percurso circular", mode: "loop", dirtWanted: style === "dirt" };
      if (list.length === 1) RC.nav.start(list[0], target);
      else showChoices(list, target);
    }).catch(function () { failed("Erro ao gerar o percurso. Verifica a ligação à internet."); });
  };
  // percurso já desenhado (GPX denso): segue-o tal e qual, com as curvas e a terra analisadas
  RC.candidateFromCoords = function (coords) {
    var meta = RC.analyseCurves(coords, null);
    var c = { raw: null, coords: coords, meta: meta, distance: meta.total, duration: meta.total / (55 / 3.6),
      toll: { km: 0, amount: 0 }, fixed: 0, remaining: [], turns: [] };
    return RC.surface.annotate([c]).then(function (l) { return l[0]; });
  };
  // caminho que passa por vários pontos (máx. 25, o limite do servidor)
  RC.routeThrough = function (points) {
    var pts = points;
    if (pts.length > 25) {
      pts = [];
      for (var i = 0; i < 24; i++) pts.push(points[Math.round(i * (points.length - 1) / 24)]);
      pts.push(points[points.length - 1]);
    }
    return osrmRoutes(pts).then(function (rs) { return rs.length ? RC.surface.annotate([candidate(rs[0])]).then(function (l) { return l[0]; }) : null; });
  };
  // recálculo em viagem: um só caminho, sem perguntas
  RC.quickRoute = function (points) {
    return osrmRoutes(points).then(function (rs) { return rs.length ? RC.surface.annotate([candidate(rs[0])]).then(function (l) { return l[0]; }) : null; });
  };

  function failed(msg) {
    RC.toast(msg || "Não foi possível calcular a rota.");
    if (!RC.nav.active()) RC.$("search-label").textContent = "Para onde vamos?";
  }

  /* ---------- Escolha entre opções (linhas coloridas no mapa + lista) ---------- */
  var COLORS = ["#47D9C4", "#A78BFA", "#F472B6", "#FBBF24"];
  var previewLayers = [];
  RC.previewCount = function () { return previewLayers.length; };
  RC.clearPreview = function () { previewLayers.forEach(function (l) { RC.map.removeLayer(l); }); previewLayers = []; };

  function showChoices(list, target) {
    RC.clearPreview();
    var bounds = null;
    function pick(idx) { RC.clearPreview(); RC.ui.close("route-choices-sheet"); RC.nav.start(list[idx], target); }
    for (var k = list.length - 1; k >= 0; k--) {
      (function (idx) {
        var pl = L.polyline(list[idx].coords, { color: COLORS[idx], weight: idx === 0 ? 8 : 6, opacity: idx === 0 ? 0.95 : 0.8, lineCap: "round" }).addTo(RC.map);
        pl.on("click", function (ev) { L.DomEvent.stopPropagation(ev); pick(idx); });
        previewLayers.push(pl);
        bounds = bounds ? bounds.extend(pl.getBounds()) : L.latLngBounds(pl.getBounds().getSouthWest(), pl.getBounds().getNorthEast());
      })(k);
    }
    RC.fitTemporarily(bounds, { paddingTopLeft: [40, 90], paddingBottomRight: [40, Math.round(RC.map.getSize().y * 0.45)] });
    var el = RC.$("route-choices-list");
    el.innerHTML = "";
    list.forEach(function (c, idx) {
      var btn = document.createElement("button");
      btn.className = "sheet-opt";
      btn.style.borderLeft = "8px solid " + COLORS[idx];
      btn.innerHTML = "<b>" + RC.escHtml(c.title) + "</b><span>" + RC.escHtml(c.subtitle) + "</span>";
      btn.addEventListener("click", function () { pick(idx); });
      el.appendChild(btn);
    });
    RC.$("search-label").textContent = target.label;
    RC.ui.open("route-choices-sheet");
  }
})(window.RC);
