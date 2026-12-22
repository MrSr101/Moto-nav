/* routing.js — pede caminhos a dois servidores gratuitos, gera várias opções e mostra-as para escolheres.
   - OSRM (router.project-osrm.org): rápido, bom para muitos pedidos (curvas, voltas). NÃO sabe excluir
     portagens nem diz onde elas estão (confirmado pelo workflow "diagnostico.yml").
   - Valhalla (valhalla1.openstreetmap.de, perfil de MOTA): sabe evitar portagens (use_tolls), preferir ou
     evitar terra (use_trails / exclude_unpaved) e dar o caminho mais curto (shortest). Máx. 1 pedido/s.
   As portagens e a terra de cada caminho são medidas com os dados da app (data/toll, data/unpaved).
   Modos: "fast", "shortest" (menos km), "curvy_tight", "curvy", "offroad" (procura terra) e as voltas. */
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

  /* ---------- Valhalla ----------
     1.º Stadia Maps (Valhalla alojado, com perfil de mota; plano grátis não comercial, sem chave: autoriza pelo
     domínio mrsr101.github.io registado na conta do David). Mais rápido e fiável, sem limite de 1 pedido/s.
     Se falhar (domínio por registar → 401/403 durante 1 h; servidor em baixo ou limite → 5 min) usa o
     servidor gratuito da FOSSGIS (valhalla1.openstreetmap.de), um pedido de cada vez e 1,1 s entre eles. */
  var vq = Promise.resolve(), vLast = 0, stadiaOff = 0, s5xx = 0, s5xxAt = 0, pathOff = {};
  RC.routingServer = function () { return Date.now() > Math.max(stadiaOff, pathOff.route || 0) ? (RC.stadiaError ? "stadia+fossgis" : "stadia") : "fossgis"; };
  function fossgis(path, body) {
    var p = vq.then(function () {
      return new Promise(function (r) { setTimeout(r, Math.max(0, vLast + (RC.valhallaGap || 1100) - Date.now())); });
    }).then(function () {
      vLast = Date.now();
      if (path === "route") return RC.fetchJson("https://valhalla1.openstreetmap.de/route?json=" + encodeURIComponent(JSON.stringify(body)), null, 20000);
      // POST text/plain: sem pedido prévio de CORS (confirmado no diagnóstico)
      return RC.fetchJson("https://valhalla1.openstreetmap.de/" + path, { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: JSON.stringify(body) }, 30000);
    });
    vq = p.catch(function () {});
    return p;
  }
  function valhalla(path, body) {
    if (Date.now() <= stadiaOff || Date.now() <= (pathOff[path] || 0)) return fossgis(path, body);
    return RC.fetchJson("https://api.stadiamaps.com/" + path + "/v1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 20000)
      .catch(function (e) {
        var code = +((/HTTP (\d+)/.exec(String(e && e.message)) || [])[1] || 0);
        if (code === 400) throw e; // pedido sem caminho possível: o outro servidor diria o mesmo
        RC.stadiaError = (code || String(e && e.message).slice(0, 40)) + " em " + path; // para o diagnóstico (tools/estrada.py)
        // sem autorização: 1 h; muitos pedidos seguidos (429): só 30 s. Um erro do servidor (500) num pedido
        // esquisito (acontece em voltas de terra) só manda ESSE pedido para o outro servidor; 3 seguidos: 5 min.
        // Sem resposta (rede, tempo): 1 min.
        if (code >= 500) { s5xx = Date.now() - s5xxAt < 120e3 ? s5xx + 1 : 1; s5xxAt = Date.now(); if (s5xx >= 3) stadiaOff = Date.now() + 300e3; }
        // sem autorização só para ESTE serviço: no plano grátis as isócronas e o trace_route não vêm incluídos,
        // e um "não" deles não pode mandar as rotas para o servidor de reserva durante 1 h
        else if (code === 401 || code === 403) pathOff[path] = Date.now() + 3600e3;
        else stadiaOff = Date.now() + (code === 429 ? 30e3 : 60e3);
        return fossgis(path, body);
      });
  }
  function valhallaGet(body) { return valhalla("route", body); }
  RC._stadiaReset = function () { stadiaOff = 0; pathOff = {}; delete RC.stadiaError; }; // testes
  RC.valhallaCall = valhalla; // isócronas ("Até onde chego") e outros serviços do Valhalla, Stadia primeiro
  // linha codificada com 6 casas decimais → [[lat, lon], ...]
  function decode6(str) {
    var out = [], idx = 0, lat = 0, lon = 0;
    while (idx < str.length) {
      [0, 1].forEach(function (k) {
        var res = 0, shift = 0, b;
        do { b = str.charCodeAt(idx++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
        var d = res & 1 ? ~(res >> 1) : res >> 1;
        if (k === 0) lat += d; else lon += d;
      });
      out.push([lat / 1e6, lon / 1e6]);
    }
    return out;
  }
  // tipos de manobra do Valhalla → os da OSRM (o resto da app só conhece estes)
  var VT = { 1: ["depart"], 2: ["depart"], 3: ["depart"], 4: ["arrive"], 5: ["arrive"], 6: ["arrive"], 7: ["new name", "straight"], 8: ["continue", "straight"],
    9: ["turn", "slight right"], 10: ["turn", "right"], 11: ["turn", "sharp right"], 12: ["turn", "uturn"], 13: ["turn", "uturn"], 14: ["turn", "sharp left"],
    15: ["turn", "left"], 16: ["turn", "slight left"], 17: ["on ramp", "straight"], 18: ["on ramp", "right"], 19: ["on ramp", "left"], 20: ["off ramp", "right"],
    21: ["off ramp", "left"], 22: ["continue", "straight"], 23: ["fork", "right"], 24: ["fork", "left"], 25: ["merge", "straight"], 26: ["roundabout", "right"],
    27: ["exit roundabout", "right"], 28: ["notification", "straight"], 37: ["merge", "right"], 38: ["merge", "left"] };
  var REF = /^(A|IC|IP|N|EN|R|ER|M|EM|VR|VRI)\s?-?\d/i;
  function vToOsrm(trip) {
    var coords = [], steps = [], vias = [];
    trip.legs.forEach(function (leg, li) {
      var pts = decode6(leg.shape);
      if (li) vias.push(pts[0]);
      (li ? pts.slice(1) : pts).forEach(function (p) { coords.push(p); });
      (leg.maneuvers || []).forEach(function (m) {
        var t = VT[m.type];
        if (!t || ((t[0] === "depart" || t[0] === "arrive") && li > 0 && li < trip.legs.length)) return;
        var names = m.street_names || [], loc = pts[Math.min(m.begin_shape_index || 0, pts.length - 1)];
        var ref = names.find(function (n) { return REF.test(n); }) || "", name = names.find(function (n) { return !REF.test(n); }) || "";
        // placa da saída: número e "em direção a" (para a voz dizer "apanha a saída 7 …, em direção a Sintra")
        var sg = m.sign || {}, txt = function (a) { return (a || []).map(function (e) { return e.text; }).filter(Boolean); };
        var exits = txt(sg.exit_number_elements).join(";"), toward = txt(sg.exit_toward_elements).join(",");
        steps.push({ exits: exits || undefined, destinations: toward || undefined, distance: (m.length || 0) * 1000, duration: m.time != null ? m.time : undefined, name: name, ref: ref, mode: m.type === 28 || m.travel_type === "ferry" ? "ferry" : "driving",
          maneuver: { type: t[0], modifier: t[1] || "straight", location: [loc[1], loc[0]], exit: m.roundabout_exit_count || undefined },
          intersections: [{ classes: m.toll ? ["toll"] : [] }] });
      });
    });
    return { distance: trip.summary.length * 1000, duration: trip.summary.time, engine: "valhalla", vias: vias,
      geometry: { coordinates: coords.map(function (p) { return [p[1], p[0]]; }) }, legs: [{ steps: steps }] };
  }
  /* opts: tolls (0 evita … 1 indiferente), trails (0 evita terra … 1 procura terra), shortest, alternates,
     paved (carro com "exclude_unpaved": a forma mais forte de não passar em terra), ferry (0 evita ferries),
     exclude: [[lat, lon], ...] sítios por onde NÃO pode passar (praças e pórticos de portagem) */
  function valhallaRoutes(points, opts) {
    opts = opts || {};
    var costing = opts.paved ? "auto" : "motorcycle";
    var co = { use_tolls: opts.tolls != null ? opts.tolls : (S.tollPref === "without" ? 0 : 0.5) };
    if (costing === "motorcycle") co.use_trails = opts.trails != null ? opts.trails : 0;
    else co.exclude_unpaved = true;
    if (opts.shortest) co.shortest = true;
    if (opts.ferry != null) co.use_ferry = opts.ferry;
    else if (S.tollPref === "without") co.use_ferry = 0; // o ferry também se paga
    var body = { costing: costing, costing_options: {}, directions_options: { units: "km", language: "pt-PT" },
      locations: points.map(function (p, i) { return { lat: +p[0].toFixed(6), lon: +p[1].toFixed(6), type: i === 0 || i === points.length - 1 ? "break" : "through" }; }) };
    // recálculo a andar: sai no sentido em que vais (nada de "inverte a marcha" logo à partida)
    if (opts.heading != null) { body.locations[0].heading = Math.round((opts.heading + 360) % 360); body.locations[0].heading_tolerance = 50; }
    // já recusaste a autoestrada nesta viagem: o Valhalla foge mais delas
    if (opts.noHighways) co.use_highways = 0.15;
    body.costing_options[costing] = co;
    if (opts.alternates && points.length === 2) body.alternates = opts.alternates;
    // zonas onde não pode passar (praças e pórticos): retângulos [[sul, oeste], [norte, este]]
    if (opts.exclude && opts.exclude.length) body.exclude_polygons = opts.exclude.map(rect);
    return valhallaGet(body).then(function (d) {
      if (!d || !d.trip) return [];
      return [d.trip].concat((d.alternates || []).map(function (a) { return a.trip; })).filter(Boolean).map(vToOsrm);
    });
  }
  RC.valhallaRoutes = valhallaRoutes;
  // quadrado de lado 2·m metros à volta de p, no formato do Valhalla ([lon, lat])
  /* O Valhalla público aceita no máximo 100 vértices (20 retângulos) e 10 km de perímetro somado em
     exclude_polygons (confirmado no diagnóstico). exclude_locations não chega: só tira uma faixa e a rota
     passa pela do lado. Por isso: um retângulo por praça (as cabines juntas), com 40 m de margem. */
  var MAX_EXCLUDE = 20, MAX_PERIMETER = 9500;
  function rect(z) {
    var m = 40 / 111320, k = Math.cos(RC.toRad(z.s)), r = function (v) { return Math.round(v * 1e5) / 1e5; };
    var s = r(z.s - m), n = r(z.n + m), w = r(z.w - m / k), e = r(z.e + m / k);
    return [[w, s], [e, s], [e, n], [w, n], [w, s]];
  }
  function perimeter(z) { return 2 * (RC.fastDist([z.s, z.w], [z.n, z.w]) + RC.fastDist([z.s, z.w], [z.s, z.e])) + 320; }

  /* ---------- Portagens ----------
     Primeira estimativa pelas manobras com "toll" (só o Valhalla as marca); depois RC.surface.annotate
     mede os km de portagem a sério com os dados da app (data/toll) e fica com o maior dos dois. */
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
  function euros(v) { return v.toFixed(2).replace(".", ","); }
  // diz sempre o valor (estimado), seja qual for a preferência; o ferry aparece à parte
  RC.tollText = function (t, ferry) {
    var out = "";
    if (t && t.km >= 0.3 && t.amount >= 0.05) out += " · " + (S.tollPref === "with" ? "" : "⚠ ") + "~" + euros(t.amount) + " € de portagem";
    if (ferry && ferry.n) out += " · ⛴ ferry ~" + euros(ferry.amount) + " €";
    return out;
  };
  /* Ferry: a OSRM marca os passos de barco com mode "ferry"; o Valhalla com a manobra 28 (convertida acima).
     Em Portugal continental o único com carros e motas é Setúbal–Tróia (mota com condutor: 12,50 € em 2025). */
  var FERRY_EUR = 13;
  function ferryOf(route) {
    var n = 0, km = 0;
    (route.legs || []).forEach(function (leg) { (leg.steps || []).forEach(function (st) { if (st.mode === "ferry") { n++; km += (st.distance || 0) / 1000; } }); });
    return n ? { n: n, km: km, amount: n * FERRY_EUR } : null;
  }
  // quanto se paga (portagens + ferry) e se é grátis
  function paid(c) { return (c.toll && c.toll.km >= 0.3 ? c.toll.amount : 0) + (c.ferry ? c.ferry.amount : 0); }
  function isFree(c) { return paid(c) < 0.05 && !c.ferry; }
  RC.routePaid = paid;

  /* ---------- Candidatos ----------
     Cada caminho devolvido pela OSRM é limpo (corta "ida e volta") e analisado (curvas). */
  // pontos de passagem que a app pediu (fim de cada perna menos a última): só aí se cortam idas e voltas
  function viaPts(raw) {
    if (raw.vias) return raw.vias;
    var legs = raw.legs || [], out = [];
    for (var i = 0; i < legs.length - 1; i++) {
      var st = legs[i].steps || [], last = st[st.length - 1];
      if (last && last.maneuver && last.maneuver.location) out.push([last.maneuver.location[1], last.maneuver.location[0]]);
    }
    return out;
  }
  function candidate(raw) {
    var coords = raw.geometry.coordinates.map(function (c) { return [c[1], c[0]]; });
    var t = RC.trimSpikes(coords, viaPts(raw));
    var meta = RC.analyseCurves(t.coords, raw);
    var ratio = raw.distance > 0 ? Math.max(0.3, (raw.distance - t.removedM) / raw.distance) : 1;
    return RC.eta.adjust({
      raw: raw, coords: t.coords, meta: meta,
      distance: raw.distance * ratio, duration: raw.duration * ratio,
      toll: estimateToll(raw), ferry: ferryOf(raw), fixed: t.fixed, remaining: t.remaining,
      tollSure: raw.engine === "valhalla", // a Valhalla sabe de cada troço se tem portagem: vale mais do que a nossa comparação
      turns: RC.turns.build(raw, coords, t.cuts), roads: RC.turns.roads(raw, coords, t.cuts)
    }); // tempo corrigido pelo tipo de estrada e pelo que a app aprendeu contigo (eta.js)
  }
  // junta os caminhos de vários pedidos e marca os troços de terra de cada um
  function collect(promises) {
    return Promise.all(promises.map(safe)).then(function (lists) {
      var out = [];
      lists.forEach(function (rs) { rs.forEach(function (r) { out.push(candidate(r)); }); });
      return RC.surface.annotate(out);
    }).then(function (list) {
      debug("collect", list);
      // verificação com os servidores reais (tools/verificar_terra.py): guarda os candidatos
      if (window.__rcKeep) window.__rcCands = (window.__rcCands || []).concat(list).slice(-120);
      return list;
    });
  }
  // registo curto para a verificação com os servidores reais (tools/verificar_rotas.py)
  function debug(what, list) {
    var log = window.__rcDebug || (window.__rcDebug = []);
    log.push({ w: what, c: list.map(function (c) {
      return [c.raw && c.raw.engine || "osrm", Math.round(c.duration / 60) + "min", Math.round(c.distance / 1000) + "km",
        c.toll ? "€" + c.toll.amount.toFixed(2) + "/" + c.toll.km.toFixed(1) + "km" : "-", c.ferry ? "ferry" : "", c.unpavedM ? Math.round(c.unpavedM) + "m terra" : ""].join(" ");
    }) });
    if (log.length > 60) log.splice(0, log.length - 60);
  }
  RC.routeDebug = debug;
  /* Portagens:
     - "Sem": só se não houver mesmo outro caminho (cada km pago pesa muito);
     - "Com": tenta não pagar; só escolhe a portagem se poupar mais de 5 min ou 10% do tempo. */
  function tollPenalty(c) {
    if (isFree(c)) return 0;
    return S.tollPref === "without" ? 1800 + paid(c) * 900 : Math.max(300, 0.1 * c.duration);
  }
  // "Só alcatrão": cada km de terra conta como +10 min, para estas opções ficarem para trás
  function cost(c) {
    return c.duration + (RC.surface.avoid() ? c.unpavedM / 1000 * 600 : 0) + tollPenalty(c);
  }
  // onde fica a maior portagem de um caminho (ponto e rumo), ou null
  function tollSpot(c) {
    if (!c.tollRuns || !c.tollRuns.length) return null;
    var run = c.tollRuns.slice().sort(function (a, b) { return b.len - a.len; })[0];
    var at = pointAlong(c.coords, (run.from + run.to) / 2);
    return { p: at.p, brg: at.brg, km: run.len / 1000 };
  }
  // tenta caminhos pelos lados da portagem (2 e 6 km) e fica com os que pagam menos
  function avoidToll(points, best) {
    if (!best || isFree(best) || !best.toll || best.toll.km < 0.3) return Promise.resolve([]);
    var spot = tollSpot(best);
    if (!spot) return Promise.resolve([]);
    var jobs = [valhallaRoutes(points, { tolls: 0 })];
    [2, 6].forEach(function (km) {
      [90, -90].forEach(function (side) {
        var via = RC.destPoint(spot.p, km + spot.km / 4, spot.brg + side);
        jobs.push(osrmRoutes(points.slice(0, -1).concat([via, points[points.length - 1]])));
      });
    });
    return collect(jobs).then(function (list) {
      return list.filter(function (c) { return paid(c) < paid(best) - 0.2 && c.duration <= best.duration * 1.8 && !c.remaining.length; });
    });
  }
  /* Caminho SEM pagar: pede ao Valhalla para não passar nas praças e pórticos onde os outros caminhos
     pagam (e sem ferry). Se o novo caminho ainda passar noutra praça, junta-a e tenta outra vez (até 3 vezes).
     Assim as autoestradas que deixaram de pagar (A22, A23, A24, A25…) continuam a poder ser usadas. */
  function findFree(points, seeds, extra) {
    var excl = [], found = [];
    function addPaid(list) {
      list.forEach(function (c) {
        if (isFree(c)) return;
        (c.tollPoints || []).forEach(function (x) {
          var p = x.p, z = excl.find(function (e) { return RC.fastDist([(e.s + e.n) / 2, (e.w + e.e) / 2], p) < 300; });
          if (z) { z.s = Math.min(z.s, p[0]); z.n = Math.max(z.n, p[0]); z.w = Math.min(z.w, p[1]); z.e = Math.max(z.e, p[1]); return; }
          var used = excl.reduce(function (t, e) { return t + perimeter(e); }, 0);
          var nz = { s: p[0], n: p[0], w: p[1], e: p[1] };
          if (excl.length < MAX_EXCLUDE && used + perimeter(nz) < MAX_PERIMETER) excl.push(nz);
        });
      });
    }
    function round(n, seedList) {
      addPaid(seedList);
      if (!excl.length && !seedList.some(function (c) { return c.ferry; })) return Promise.resolve(found);
      var vo = { tolls: 1, ferry: 0, exclude: excl.slice(), alternates: n === 0 ? 1 : 0 };
      for (var k in extra || {}) vo[k] = extra[k];
      return collect([valhallaRoutes(points, vo)]).then(function (list) {
        debug("sem pagar, volta " + (n + 1) + " (" + excl.length + " praças a evitar)", list);
        found = found.concat(list);
        if (!list.length || list.some(isFree) || n >= 2) return found;
        return round(n + 1, list);
      });
    }
    // primeiro a que paga menos (muitas vezes só falta fugir a uma ou duas praças), depois a mais rápida
    var paying = seeds.filter(function (c) { return !isFree(c); });
    var cheapest = paying.slice().sort(function (a, b) { return paid(a) - paid(b); })[0];
    var fastest = paying.slice().sort(function (a, b) { return a.duration - b.duration; })[0];
    var paidSeeds = cheapest === fastest ? [cheapest] : [cheapest, fastest].filter(Boolean);
    if (!paidSeeds.length) return Promise.resolve([]);
    return round(0, paidSeeds).catch(function () { return found; });
  }
  /* "Sem portagens" é mesmo sem portagens, em todos os modos: só ficam opções que não pagam nada (nem ferry).
     Se nenhuma for grátis, procura uma (findFree). Se mesmo assim não houver, fica só a que paga menos,
     marcada "Não há caminho sem portagens". Com "Com portagens" não se tira nada. */
  function strictFree(points, list, extra) {
    if (S.tollPref !== "without" || !list.length) return Promise.resolve(list);
    var free = list.filter(isFree);
    if (free.length) return Promise.resolve(free);
    return findFree(points, list, extra).then(function (found) {
      var f2 = found.filter(isFree);
      if (f2.length) return f2;
      var cheapest = list.concat(found).sort(function (a, b) { return paid(a) - paid(b) || a.duration - b.duration; })[0];
      cheapest.noFree = true;
      return [cheapest];
    });
  }
  // "Com portagens": se nenhuma das opções for grátis mas houver uma grátis, entra no lugar da última
  function ensureFreeOption(list, pool) {
    if (S.tollPref === "without" || list.some(isFree)) return list;
    var f = pool.filter(function (c) { return isFree(c) && !c.remaining.length && list.indexOf(c) === -1; })[0];
    if (!f) return list;
    if (list.length >= 3) list.pop();
    list.push(f);
    return list;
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
    var at = pointAlong(best.coords, (run.from + run.to) / 2), jobs = [valhallaRoutes(points, { paved: true })];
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

  /* Opções da "mais rápida" (até 3, sem repetidas):
     1) a recomendada: com "Sem portagens", a mais rápida que não paga nada (se houver); com "Com", a de menor
        custo (só paga se poupar > 5 min ou 10%);
     2) a mais rápida de todas, se poupar pelo menos 5 min (com o preço à vista: podes escolher pagar);
     3) outra que faça sentido: grátis sem demorar muito mais, ou que paga menos sem demorar muito mais.
     Fora: mais lentas E mais caras do que outra opção (não fazem sentido). */
  function onlyPaved(pool) {
    if (!RC.surface.avoid() || !pool.length) return pool;
    var clean = pool.filter(function (c) { return (c.unpavedM || 0) < 50; });
    if (clean.length) return clean;
    var minU = Math.min.apply(null, pool.map(function (c) { return c.unpavedM || 0; }));
    return pool.filter(function (c) { c.noPaved = true; return (c.unpavedM || 0) <= minU + 100; });
  }
  function choose(pool) {
    if (!pool.length) return [];
    // "Só alcatrão" é só alcatrão: havendo caminhos sem terra, os com terra nem aparecem (seja qual for o
    // desvio). Se TODOS tiverem terra (o destino é numa estrada de terra, por exemplo), ficam os com menos.
    pool = onlyPaved(pool);
    var byTime = pool.slice().sort(function (a, b) { return a.duration - b.duration; });
    var byCost = pool.slice().sort(function (a, b) { return cost(a) - cost(b); });
    var primary = byCost[0], list = [primary];
    function dup(c) { return list.some(function (k) { return k === c || (RC.overlap(c.coords, k.coords) > 0.8 && RC.overlap(k.coords, c.coords) > 0.8); }); }
    function add(c) { if (c && list.length < 3 && !dup(c)) list.push(c); }
    if (byTime[0].duration < primary.duration - 300) add(byTime[0]);
    var dominated = function (c) {
      // há outra opção mais rápida (1 min ou mais) que não paga mais nem tem mais terra: esta não interessa
      return list.some(function (k) { return k.duration < c.duration - 60 && paid(k) <= paid(c) + 0.05 && (k.unpavedM || 0) <= (c.unpavedM || 0) + 50; });
    };
    var limit = primary.duration + Math.max(600, primary.duration * 0.15);
    byCost.forEach(function (c) {
      if (list.length >= 3 || dup(c) || c.remaining.length) return;
      if (c.duration > limit && !(isFree(c) && !list.some(isFree))) return;
      if (dominated(c)) return;
      add(c);
    });
    // "Com portagens": há sempre uma opção sem portagens à vista (se existir) e uma com portagem (se poupar tempo)
    if (S.tollPref !== "without") {
      var bestFree = byCost.filter(function (c) { return isFree(c) && !c.remaining.length; })[0];
      if (bestFree && !list.some(isFree) && !dup(bestFree)) { if (list.length >= 3) list.pop(); list.push(bestFree); }
    }
    // Só uma opção? Junta a melhor alternativa por outro caminho que não pague mais, mesmo que demore
    // um pouco mais (até +15 min ou +40%): podes sempre escolher. Mais lenta E mais cara continua fora.
    if (list.length < 2) {
      var relaxed = primary.duration + Math.max(900, primary.duration * 0.4);
      byCost.forEach(function (c) {
        if (list.length >= 2 || dup(c) || c.remaining.length || c.duration > relaxed) return;
        if (paid(c) > paid(primary) + 0.05) return;
        add(c);
      });
    }
    return list;
  }
  RC.chooseRoutes = choose;

  /* ---------- Planeamento por modo ---------- */
  function planFast(origin, dest) {
    var straight = RC.haversine(origin, dest) / 1000;
    var jobs = [osrmRoutes([origin, dest], "&alternatives=3"), valhallaRoutes([origin, dest], { alternates: 2, tolls: S.tollPref === "without" ? 0 : 0.5 })];
    // também o melhor caminho com portagens (para comparar o tempo que se poupa a pagar)
    jobs.push(valhallaRoutes([origin, dest], { tolls: 1, ferry: 1 }));
    // com "Com portagens", também o melhor sem portagens (para haver sempre as duas opções)
    if (S.tollPref !== "without") jobs.push(valhallaRoutes([origin, dest], { tolls: 0, ferry: 0 }));
    // "Só alcatrão": e um caminho que exclui de certeza as estradas de terra
    if (RC.surface.avoid()) jobs.push(valhallaRoutes([origin, dest], { paved: true, alternates: 1 }));
    return collect(jobs).then(function (base) {
      if (!base.length) return [];
      // procura a sério um caminho grátis (sem as praças/pórticos onde os outros pagam)
      var needFree = S.tollPref === "without" && !base.some(function (c) { return isFree(c) && c.duration < Math.min.apply(null, base.map(function (x) { return x.duration; })) * 1.25; });
      return (needFree ? findFree([origin, dest], base) : Promise.resolve([])).then(function (free) {
        base = base.concat(free);
        if (!base.some(isFree) && S.tollPref === "without") {
          base.sort(function (a, b) { return cost(a) - cost(b); });
          return avoidToll([origin, dest], base[0]).then(function (more) { return base.concat(more); });
        }
        return base;
      }).then(function (all) {
        base = all.sort(function (a, b) { return cost(a) - cost(b); });
        return avoidDirt([origin, dest], base[0]);
      }).then(function (clean) {
        return strictFree([origin, dest], base.concat(clean));
      }).then(function (pool0) {
        var pool = pool0;
        debug("pool", pool.slice().sort(function (a, b) { return cost(a) - cost(b); }));
        var list = choose(pool);
        if (list.length >= 2 || straight < 2) { debug("escolha", list); return label(list, "fast"); }
        // poucas alternativas: tenta caminhos pelos lados
        var off = clamp(straight * 0.12, 0.8, 10);
        var vias = viaPoints(origin, dest, [0.5], [off]);
        // pela OSRM e pelo Valhalla (este sabe fugir às portagens e à terra), um de cada lado
        var ej = vias.map(function (v) { return osrmRoutes([origin, v, dest]); });
        vias.forEach(function (v) { ej.push(valhallaRoutes([origin, v, dest], { paved: RC.surface.avoid(), tolls: S.tollPref === "without" ? 0 : 0.5 })); });
        return collect(ej).then(function (extra) {
          // "Sem portagens" e a única opção paga: um caminho grátis serve mesmo que demore bastante mais
          var noFree = S.tollPref === "without" && !list.some(isFree);
          var limit = list[0].duration * (noFree ? 3 : 1.35);
          extra = extra.filter(function (c) { return c.duration <= limit && !c.fixed && !c.remaining.length && (S.tollPref !== "without" || isFree(c) || pool[0].noFree); });
          var all = pool.concat(extra);
          if (S.tollPref === "without" && all.some(isFree)) all = all.filter(isFree); // sem portagens é sem portagens
          list = choose(all);
          debug("escolha", list);
          return label(list, "fast");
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
      // "Sem portagens": a OSRM não sabe evitar portagens, por isso os mesmos desvios também pelo Valhalla sem portagens
      if (S.tollPref === "without") vias.slice(0, 3).forEach(function (v) { jobs.push(valhallaRoutes([origin, v, dest], { tolls: 0, ferry: 0 })); });
      else jobs.push(valhallaRoutes([origin, dest], { tolls: 0, ferry: 0 })); // "Com": há sempre uma opção sem portagens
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
      // "Sem portagens": só as que não pagam (procura uma, se nenhuma for grátis)
      return strictFree([origin, dest], ok).then(function (ok2) { return [ok2, shortest, maxDist]; });
    }).then(function (r) {
      if (!r.length) return [];
      var ok = r[0], shortest = r[1], maxDist = r[2];
      // "Só alcatrão": se houver caminhos sem terra, ficam só esses (senão os com menos terra)
      ok = onlyPaved(ok);
      ok.sort(function (a, b) { return b.meta.curveScore - a.meta.curveScore; });
      var list = distinct(ok, 3);
      return avoidDirt([origin, dest], list[0]).then(function (extra) {
        extra = extra.filter(function (c) { return c.distance <= maxDist && (S.tollPref !== "without" || isFree(c)); });
        if (extra.length) { extra.sort(function (a, b) { return a.unpavedM - b.unpavedM; }); list = distinct(onlyPaved([extra[0]].concat(list)), 3); }
        debug("curvas", list);
        if (list.length >= 2 || tight) return label(ensureFreeOption(list, ok), tight ? "curvy_tight" : "curvy", shortest);
        return sideOptions(origin, dest).then(function (more) {
          more = more.filter(function (c) { return c.distance <= maxDist; });
          var all = onlyPaved(list.concat(more)).sort(function (a, b) { return b.meta.curveScore - a.meta.curveScore; });
          return label(ensureFreeOption(distinct(all, 3), ok), "curvy", shortest);
        });
      });
    });
  }

  /* Poucas opções? Caminhos pelos dois lados da linha reta, pelo Valhalla (que respeita "sem portagens" e
     "só alcatrão"), para haver por onde escolher. */
  function sideOptions(origin, dest, extra) {
    var straight = RC.haversine(origin, dest) / 1000;
    if (straight < 2) return Promise.resolve([]);
    var vias = viaPoints(origin, dest, [0.5], [clamp(straight * 0.12, 0.8, 10)]);
    var o = Object.assign({ paved: RC.surface.avoid(), tolls: S.tollPref === "without" ? 0 : 0.5 }, extra || {});
    return collect(vias.map(function (v) { return valhallaRoutes([origin, v, dest], o); })).then(function (l) {
      return l.filter(function (c) { return !c.fixed && !c.remaining.length && (S.tollPref !== "without" || isFree(c)); });
    });
  }

  /* Mais curta em km: o Valhalla calcula a distância mínima ("shortest"); juntam-se as da OSRM e
     fica primeiro a de menos km (respeitando "sem portagens" e "só alcatrão" sempre que possível). */
  function planShortest(origin, dest) {
    var jobs = [valhallaRoutes([origin, dest], { shortest: true }), osrmRoutes([origin, dest], "&alternatives=3")];
    jobs.push(valhallaRoutes([origin, dest], { shortest: true, tolls: 0, ferry: 0 })); // a mais curta sem pagar (com "Com" fica como opção)
    if (RC.surface.avoid()) jobs.push(valhallaRoutes([origin, dest], { shortest: true, paved: true }));
    return collect(jobs).then(function (all) {
      if (!all.length) return [];
      return strictFree([origin, dest], all, { shortest: true });
    }).then(function (ok) {
      if (!ok.length) return [];
      ok = onlyPaved(ok);
      ok.sort(function (a, b) { return a.distance - b.distance; });
      var list = distinct(ok, 3);
      debug("mais curta", list);
      if (list.length >= 2) return label(ensureFreeOption(list, ok), "shortest", ok[0].distance);
      return sideOptions(origin, dest, { shortest: true }).then(function (extra) {
        extra = extra.filter(function (c) { return c.distance <= ok[0].distance * 1.2 + 2000; });
        var all = onlyPaved(ok.concat(extra)).sort(function (a, b) { return a.distance - b.distance; });
        return label(ensureFreeOption(distinct(all, 3), all), "shortest", all[0].distance);
      });
    });
  }

  /* quanto de um caminho volta a passar por onde já passou (ida e volta, laçadas): 0 a 1 */
  function revisit(coords, skipM) {
    var P = RC.resample(coords, 25), grid = {}, cell = 25 / 111320, again = 0, n = 0, skip = Math.round((skipM || 0) / 25);
    P.forEach(function (q, i) {
      var cy = Math.floor(q[0] / cell), cx = Math.floor(q[1] / cell), hit = false;
      for (var dy = -1; dy <= 1 && !hit; dy++) for (var dx = -1; dx <= 1 && !hit; dx++) {
        var l = grid[(cy + dy) + ":" + (cx + dx)];
        if (l) for (var j = 0; j < l.length; j++) if (i - l[j] > 12 && RC.fastDist(q, P[l[j]]) < 20) { hit = true; break; }
      }
      // nas voltas, sair e chegar pela mesma estrada perto de casa é normal: não conta
      if (i >= skip && i < P.length - skip) { n++; if (hit) again++; }
      (grid[cy + ":" + cx] || (grid[cy + ":" + cx] = [])).push(i);
    });
    return n ? again / n : 0;
  }
  RC.revisit = revisit;

  /* Off-road até um destino: estradas de terra BOAS que façam sentido para lá chegar, sem idas e voltas.
     - pontos de passagem nos sítios com mais terra boa perto da linha reta (data/unpaved, com a qualidade);
     - Valhalla de mota a preferir terra (use_trails), direto e por esses sítios;
     - fora: as que demoram muito mais (> 1,6× a mais rápida + 10 min), as muito mais compridas, e as que
       voltam para trás ou passam duas vezes no mesmo sítio (para isso há a volta circular);
     - ficam primeiro as com mais terra boa por cada minuto a mais (1 km de terra "vale" 4 min). */
  function planOffroad(origin, dest) {
    var straight = RC.haversine(origin, dest) / 1000, r = clamp(straight * 250, 1000, 6000);
    var fr = straight >= 3 ? [0.3, 0.5, 0.7] : [0.5];
    var spots = fr.map(function (f) { return [origin[0] + (dest[0] - origin[0]) * f, origin[1] + (dest[1] - origin[1]) * f]; });
    return Promise.all(spots.map(function (p) { return RC.surface.dirtSpot(p, r); })).then(function (dirt) {
      dirt = dirt.filter(Boolean).filter(function (d, i, a) { return !a.slice(0, i).some(function (e) { return RC.fastDist(d, e) < 800; }); });
      var jobs = [osrmRoutes([origin, dest], "&alternatives=2"), valhallaRoutes([origin, dest], { trails: 1, alternates: 2 }), valhallaRoutes([origin, dest], { trails: 0.6 })];
      dirt.forEach(function (d) { jobs.push(valhallaRoutes([origin, d, dest], { trails: 1 })); jobs.push(osrmRoutes([origin, d, dest])); });
      if (dirt.length > 1) jobs.push(valhallaRoutes([origin].concat(dirt, [dest]), { trails: 1 }));
      return collect(jobs);
    }).then(function (all) {
      if (!all.length) return [];
      var fastDur = Math.min.apply(null, all.map(function (c) { return c.duration; }));
      var shortest = Math.min.apply(null, all.map(function (c) { return c.distance; }));
      var sane = all.filter(function (c) {
        // (um "ida e volta" que já foi cortado do caminho conta como limpo: o que fica não volta para trás)
        return c.duration <= fastDur * 1.6 + 600 && c.distance <= shortest * 1.6 + 3000 && !c.remaining.length && revisit(c.coords) < 0.04;
      });
      if (!sane.length) sane = all.slice().sort(function (a, b) { return a.duration - b.duration; }).slice(0, 1);
      return strictFree([origin, dest], sane, { trails: 1 }).then(function (ok) { return [ok, fastDur, shortest]; });
    }).then(function (r) {
      if (!r.length) return [];
      var ok = r[0], fastDur = r[1], shortest = r[2];
      ok.forEach(function (c) { c.extraMin = Math.max(0, Math.round((c.duration - fastDur) / 60)); c.offScore = (c.dirtValue || 0) / 1000 - (c.duration - fastDur) / 240; });
      var withDirt = ok.filter(function (c) { return (c.dirtValue || 0) >= 300; }).sort(function (a, b) { return b.offScore - a.offScore; });
      // há terra: só opções com terra. Não há: a mais rápida (e a app diz que não encontrou terra)
      var byTime = ok.slice().sort(function (a, b) { return a.duration - b.duration; });
      var list = withDirt.length ? distinct(withDirt, 3) : [byTime[0]];
      // só uma com terra: mostra também o caminho normal (o mais rápido sem terra), para poderes escolher
      var normal = byTime.filter(function (c) { return list.indexOf(c) < 0 && (c.dirtValue || 0) < 300; })[0];
      if (list.length === 1 && withDirt.length && normal) list.push(normal);
      debug("offroad", list);
      return label(list, "offroad", shortest);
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
    // sem rede: as voltas são calculadas no telemóvel (BRouter), menos direções porque cada uma demora uns segundos
    var noNet = !navigator.onLine && offAvailable();
    function offLoop(pts) {
      return offlineRoute(pts, { free: S.tollPref === "without", paved: !dirt && RC.surface.avoid(), offroad: dirt }).then(function (c) { return c ? [c.raw] : []; });
    }
    function circle(dir, km) {
      var rho = km / (2 * Math.PI * 1.3); // estradas ~30% mais compridas do que a linha reta
      var c = RC.destPoint(origin, rho, dir);
      var pts = [RC.destPoint(c, rho, dir + 270), RC.destPoint(c, rho, dir), RC.destPoint(c, rho, dir + 90)];
      if (!dirt) return Promise.resolve(pts);
      // terra: 5 pontos à volta do círculo (mais sítios com terra pelo caminho)
      pts = [240, 300, 0, 60, 120].map(function (a) { return RC.destPoint(c, rho, dir + a); });
      // volta de terra: cada ponto vai para o sítio com mais terra boa ali à volta (não só o pedacinho mais perto)
      var r = Math.max(1000, Math.min(5000, rho * 500));
      return Promise.all(pts.map(function (p) { return RC.surface.dirtSpot(p, r).then(function (q) { return q || p; }); }));
    }
    function one(dir, km, attempt) {
      var mid0 = null;
      return circle(dir, km).then(function (mid) {
        mid0 = mid;
        // terra: a OSRM (carro) não anda em caminhos de terra, por isso a volta vai pelo Valhalla de mota a
        // preferir terra (use_trails); a OSRM fica de reserva
        if (noNet) return offLoop([origin].concat(mid, [origin]));
        if (dirt) return safe(valhallaRoutes([origin].concat(mid, [origin]), { trails: 1 })).then(function (rs) { return rs.length ? rs : safe(osrmRoutes([origin].concat(mid, [origin]))); });
        return safe(osrmRoutes([origin].concat(mid, [origin]))).then(function (rs) { return rs.length || !offAvailable() ? rs : offLoop([origin].concat(mid, [origin])); });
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
      }).then(function (c) {
        // "Rápida" e "Curvas" são só alcatrão: se esta volta tem terra, pede a mesma volta ao Valhalla
        // a fugir à terra (exclude_unpaved) e fica com a que tiver menos
        if (!c || dirt || c.unpavedM < 50 || !mid0 || c.paved || noNet) return c;
        return collect([valhallaRoutes([origin].concat(mid0, [origin]), { paved: true })]).then(function (l) {
          var v = l.filter(function (x) { return x.unpavedM < c.unpavedM && x.distance < c.distance * 1.5 && x.duration < c.duration * 1.5; })[0];
          if (!v) return c;
          v.paved = true;
          return withDir(v, c.dir);
        }, function () { return c; });
      });
    }
    function withDir(c, dir) { c.dir = dir; return c; }
    function clean(c) { return c && c.unpavedM < 50; }
    function finish(res) {
      var list = res.filter(Boolean);
      if (S.tollPref === "without") {
        // sem portagens é sem portagens: só as voltas grátis; se nenhuma for, fica a que paga menos (avisada)
        var free = list.filter(isFree);
        if (free.length) list = free;
        else if (list.length) { list = [list.sort(function (a, b) { return paid(a) - paid(b); })[0]]; list[0].noFree = true; }
      }
      // voltas sem repetir estrada: nada de ir e voltar pela mesma avenida (só os primeiros/últimos ~150 m
      // à porta de casa podem coincidir). Se todas repetirem, ficam as que repetem menos.
      // em metros: um bocado de 400 m feito duas vezes numa volta de 25 km já se nota (em % parecia pouco)
      list.forEach(function (c) { c.rvM = revisit(c.coords, 150) * c.distance; });
      function fewRepeats(arr) {
        var m = Math.min.apply(null, arr.map(function (c) { return c.rvM; }).concat([1e9]));
        return arr.filter(function (c) { return c.rvM < 300 || c.rvM <= m + 300; });
      }
      if (dirt) {
        // primeiro as com mais terra boa; as que quase não têm terra só ficam se não houver outras
        list.sort(function (a, b) { return (b.dirtValue || 0) / b.distance - (a.dirtValue || 0) / a.distance; });
        list = distinct(list, 6);
        var real = fewRepeats(list.filter(function (c) { return (c.dirtValue || 0) >= Math.max(500, 0.1 * c.distance); }));
        var little = list.filter(function (c) { return real.indexOf(c) < 0; }).slice(0, real.length === 1 ? 1 : real.length ? 0 : 1);
        little.forEach(function (c) { c.littleDirt = true; });
        list = real.concat(little);
      } else {
        // só alcatrão: as voltas com terra ficam de fora; se TODAS tiverem, fica só a que tem menos
        var ok = list.filter(clean);
        if (ok.length) list = ok;
        else {
          // todas têm terra (a saída de casa, por exemplo): ficam as com menos, com o aviso
          var minU = Math.min.apply(null, list.map(function (c) { return c.unpavedM; }));
          list = list.filter(function (c) { return c.unpavedM <= minU + 150; }).map(function (c) { c.noPaved = RC.surface.avoid(); return c; });
        }
        list = fewRepeats(list);
        if (style === "curvy") list.sort(function (a, b) { return b.meta.curveScore - a.meta.curveScore; });
      }
      var all0 = list.length, out = distinct(list, 3), names = {};
      debug("volta " + style + " (" + res.filter(Boolean).length + " pedidas, " + all0 + " ficaram)", out);
      out.forEach(function (c) {
        var n = dirName(c.dir);
        names[n] = (names[n] || 0) + 1;
        c.title = (c.noFree ? "Não há volta sem portagens · " : "") + (c.littleDirt ? "Pouca terra por aqui · " : "") + (c.noPaved ? "Não há volta só de alcatrão · " : "") + "Para " + n + (names[n] > 1 ? " (" + names[n] + ".ª)" : "");
        c.subtitle = RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration) + " · " + RC.curveSummary(c.meta) +
          (dirt ? (c.unpavedM >= 50 ? " · 🟫 " + RC.fmtDist(c.unpavedM) + " de terra" : " · sem terra por perto") : RC.surface.text(c.unpavedM));
      });
      return out;
    }
    var first = style === "fast" || noNet ? [0, 120, 240] : [0, 60, 120, 180, 240, 300];
    return Promise.all(first.map(function (d) { return one(b0 + d, targetKm, 0); })).then(function (res) {
      if (dirt || res.filter(clean).length >= 3) {
        var out = finish(res);
        if (out.length >= 2) return out;
      }
      // faltam voltas (sem terra, sem repetir estrada…): experimenta mais direções (entre as que já foram)
      var more = style === "fast" || noNet ? [60, 180, 300] : [30, 90, 150, 210, 270, 330];
      return Promise.all(more.map(function (d) { return one(b0 + d, targetKm, 0); })).then(function (r2) { return finish(res.concat(r2)); });
    });
  }

  // títulos e descrições de cada opção
  function label(list, mode, shortest) {
    var best = list[0];
    list.forEach(function (c, i) {
      var parts = [RC.fmtDur(c.duration), RC.fmtDist(c.distance), RC.curveSummary(c.meta)];
      if (mode === "fast") {
        // diferença com sinal certo: "4 min mais rápida" ou "+3 min"
        var dm = Math.round((c.duration - best.duration) / 60), pays = !isFree(c), bestPaid = !isFree(best);
        if (i === 0) c.title = list.some(function (o) { return o.duration < c.duration - 60; }) ? (bestPaid ? "Recomendada" : "Recomendada · sem portagens") : "Mais rápida";
        else c.title = (dm <= -1 ? (-dm) + " min mais rápida" : dm >= 1 ? "+" + dm + " min" : "Mesmo tempo") +
          (pays && !bestPaid ? (c.ferry && !(c.toll && c.toll.km >= 0.3) ? " · de ferry" : " · com portagem") : !pays && bestPaid ? " · sem portagens" : "");
      } else if (mode === "shortest") {
        var mk = (c.distance - shortest) / 1000;
        c.title = (i === 0 ? "Mais curta" : "Opção " + (i + 1)) + (mk >= 0.1 ? " · +" + mk.toFixed(1).replace(".", ",") + " km" : "");
      } else if (mode === "offroad") {
        c.title = (c.unpavedM >= 50 ? (i === 0 ? "Terra · " : "Opção " + (i + 1) + " · ") + RC.fmtDist(c.unpavedM) + " de terra" : "Sem terra no caminho") +
          (c.extraMin >= 1 ? " · +" + c.extraMin + " min" : "");
      } else {
        var extraKm = (c.distance - shortest) / 1000;
        c.title = (i === 0 ? "Mais curvas" : "Opção " + (i + 1)) + (extraKm >= 0.1 ? " · +" + extraKm.toFixed(1).replace(".", ",") + " km" : " · a mais curta");
      }
      c.subtitle = parts.join(" · ") + RC.tollText(c.toll, c.ferry) + (mode === "offroad" ? "" : RC.surface.text(c.unpavedM));
      if (c.noFree) c.title = "Não há caminho sem portagens · " + c.title;
      if (c.noPaved && mode !== "offroad") c.title = "Não há caminho só de alcatrão · " + c.title;
    });
    return list;
  }

  /* ---------- Pedir rota (chamado pela interface) ---------- */
  RC.requestRoute = function (origin, dest, label_, mode, opts) {
    opts = opts || {};
    RC.$("search-label").textContent = "A calcular rota…";
    var MSG = { curvy_tight: "A procurar caminhos com mais curvas, sem desvios…", curvy: "A explorar caminhos com curvas…",
      offroad: "À procura de estradas de terra até ao destino…", shortest: "A calcular o caminho com menos quilómetros…" };
    if (MSG[mode]) RC.toast(MSG[mode], 6000);
    var noNet = !navigator.onLine && offAvailable();
    var p = noNet ? Promise.resolve([]) : mode === "shortest" ? planShortest(origin, dest) : mode === "offroad" ? planOffroad(origin, dest)
      : mode === "fast" ? planFast(origin, dest) : planCurvy(origin, dest, mode === "curvy_tight");
    p = p.catch(function () { return []; }).then(function (l) {
      return l.length || !offAvailable() ? l : offlineRoute([origin, dest], freeOpts(mode)).then(function (c) { return c ? [c] : []; });
    });
    // ⭐ o teu caminho para este destino (guardado no fim de uma viagem), como opção extra
    var mine = RC.myRoutes && !noNet ? RC.myRoutes.option(origin, dest).catch(function () { return null; }) : Promise.resolve(null);
    Promise.all([p, mine]).then(function (r) {
      var list = r[0], my = r[1];
      // o teu caminho também cumpre as regras: "Sem portagens" é sempre sem portagens, "Só alcatrão" sempre sem terra
      if (my && !(S.tollPref === "without" && !isFree(my)) && !(RC.surface.avoid() && mode !== "offroad" && (my.unpavedM || 0) >= 50)) list = list.concat([my]);
      if (!list.length) return failed(!navigator.onLine ? (window.RCAndroid ? "Sem rede e sem os dados de rotas no telemóvel (Definições → Rotas sem rede)." : "Sem rede: para calcular rotas sem rede usa a app Android.") : null);
      var target = { dest: dest, label: label_, mode: mode, dirtWanted: mode === "offroad", follow: opts.follow, mini: opts.mini, intro: opts.intro };
      var intro = (mode === "curvy" || mode === "curvy_tight") && list.length === 1 ? "Não encontrei alternativas com mais curvas aqui, vou pelo caminho mais direto."
        : mode === "offroad" && !(list[0].unpavedM >= 50) ? "Não encontrei estradas de terra por aqui, vou pelo caminho normal." : "";
      // uma só opção vai logo, a não ser que tenha um aviso (paga portagem com "Sem", ou tem terra com "Só alcatrão");
      // 🏠 Casa (opts.auto) vai logo pela primeira, com a mesma regra dos avisos
      // rota vinda do Google Maps (opts.mini): nunca arranca sozinha, fica à vista para a acertares
      if (!opts.mini && (list.length === 1 || opts.auto) && !list[0].noFree && !list[0].noPaved) RC.nav.start(list[0], target, intro);
      else showChoices(list, target);
    }).catch(function () { failed("Erro ao calcular a rota. Verifica a ligação à internet."); });
  };
  /* wantSecs: volta pelo tempo que tens ("tenho 1 h"). O tempo é o limite: as voltas têm de caber nele
     (até +5%) e não ficar muito curtas (≥ 70%). Os km de partida saem da velocidade média do tipo de volta;
     se nenhuma couber, pede outra vez com os km corrigidos pelo tempo que deram (até 2 vezes). Se mesmo
     assim nenhuma couber, fica a mais curta, avisada. Cada opção diz a que horas estás de volta. */
  function loopForTime(origin, km, style, wantSecs) {
    var all = [];
    function fit(c) { return c.duration <= wantSecs * 1.05 && c.duration >= wantSecs * 0.7; }
    function round(k, tries) {
      return planLoop(origin, k, style).then(function (list) {
        all = all.concat(list);
        if (all.filter(fit).length >= 2 || !tries || !list.length) return;
        var durs = list.map(function (c) { return c.duration; }).sort(function (x, y) { return x - y; }), med = durs[Math.floor(durs.length / 2)];
        return round(k * Math.max(0.3, Math.min(3, wantSecs * 0.92 / Math.max(60, med))), tries - 1);
      });
    }
    return round(km, 2).then(function () {
      var ok = all.filter(fit).sort(function (a, b) { return Math.abs(a.duration - wantSecs * 0.92) - Math.abs(b.duration - wantSecs * 0.92); });
      if (!ok.length) {
        ok = all.filter(function (c) { return c.duration <= wantSecs * 1.05; }).sort(function (a, b) { return b.duration - a.duration; });
        if (!ok.length && all.length) { ok = [all.sort(function (a, b) { return a.duration - b.duration; })[0]]; ok[0].title = "Não deu para caber no tempo · " + ok[0].title; }
      }
      var out = distinct(ok, 3);
      out.forEach(function (c) { c.subtitle = "De volta às " + RC.sun.hhmm(Date.now() + c.duration * 1000) + " · " + c.subtitle; });
      return out;
    });
  }
  RC.requestLoop = function (origin, km, style, wantSecs, opts) {
    opts = opts || {};
    RC.$("search-label").textContent = "A gerar percursos…";
    if (style !== "fast") RC.toast(style === "dirt" ? "À procura de estradas de terra…" : "À procura das voltas com mais curvas…", 6000);
    (wantSecs ? loopForTime(origin, km, style, wantSecs) : planLoop(origin, km, style)).then(function (list) {
      if (!list.length) return failed("Não foi possível gerar o percurso circular.");
      var target = { dest: null, label: style === "dirt" ? "Volta de terra" : style === "curvy" ? "Volta com curvas" : "Percurso circular", mode: "loop", dirtWanted: style === "dirt" };
      // pedida por voz (opts.auto): vai logo pela primeira, com a mesma regra dos avisos
      if ((list.length === 1 || opts.auto) && !list[0].noFree && !list[0].noPaved && !list[0].littleDirt && (!wantSecs || opts.auto)) RC.nav.start(list[0], target);
      else showChoices(list, target);
    }).catch(function () { failed("Erro ao gerar o percurso. Verifica a ligação à internet."); });
  };
  // percurso já desenhado (GPX denso): segue-o tal e qual, com as curvas e a terra analisadas
  RC.candidateFromCoords = function (coords) {
    var meta = RC.analyseCurves(coords, null);
    var c = RC.eta.adjust({ raw: null, coords: coords, meta: meta, distance: meta.total, duration: meta.total / (55 / 3.6),
      toll: { km: 0, amount: 0 }, fixed: 0, remaining: [], turns: [] });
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
    if (!navigator.onLine && offAvailable()) return offlineRoute(pts, {});
    return osrmRoutes(pts).then(function (rs) { return rs.length ? RC.surface.annotate([candidate(rs[0])]).then(function (l) { return l[0]; }) : null; })
      .catch(function () { return null; }).then(function (c) { return c || offlineRoute(pts, {}); });
  };
  /* Seguir uma volta gravada (Repetir / Ao contrário, rota do grupo), com indicações de viragem.
     1.º trace_route do Valhalla (encaixa o trajeto nas estradas; Stadia ou FOSSGIS, ver valhalla()). Se o resultado não bater com o trajeto (± 15%: ao contrário, uma
     estrada de sentido único não dá), passa pela OSRM com 25 pontos do trajeto (carro: respeita os sentidos). */
  RC.followTrack = function (coords) {
    var cum = RC.cumDist(coords), total = cum[cum.length - 1];
    var shape = RC.resample(coords, Math.max(60, total / 3500)).map(function (p) { return { lat: +p[0].toFixed(6), lon: +p[1].toFixed(6) }; });
    var body = { shape: shape, costing: "motorcycle", shape_match: "map_snap", directions_options: { units: "km", language: "pt-PT" } };
    return valhalla("trace_route", body).then(function (d) {
      if (!d || !d.trip) return null;
      var c = candidate(vToOsrm(d.trip));
      return c.distance > total * 0.85 && c.distance < total * 1.15 ? c : null;
    }).catch(function () { return null; }).then(function (c) {
      if (c) return RC.surface.annotate([c]).then(function (l) { return l[0]; });
      var pts = RC.resample(coords, Math.max(200, total / 24));
      return RC.routeThrough(pts);
    });
  };
  // recálculo em viagem: um só caminho, sem perguntas
  /* Recálculo em viagem. opts.free: a rota que escolheste não pagava nada, por isso o novo caminho também
     não deve pagar (Valhalla sem portagens nem ferry); opts.paved: sem terra. A OSRM fica de reserva. */
  RC.quickRoute = function (points, opts) {
    opts = opts || {};
    var off = function (c) { return c || offlineRoute(points, { free: opts.free, paved: opts.paved }); };
    if (!navigator.onLine && offAvailable()) return off(null);
    return quickOnline(points, opts).catch(function () { return null; }).then(off);
  };
  function quickOnline(points, opts) {
    // heading: rumo de quem vai a andar (a OSRM só aceita sair por estradas nesse sentido, ±50°)
    var bear = opts.heading != null ? "&bearings=" + Math.round((opts.heading + 360) % 360) + ",50" + new Array(points.length).join(";") : "";
    function viaOsrm() {
      return osrmRoutes(points, bear).then(function (rs) {
        if (!rs.length && bear) return osrmRoutes(points); // sem estrada nesse sentido (rotunda, beco): sem rumo
        return rs;
      }).then(function (rs) { return rs.length ? RC.surface.annotate([candidate(rs[0])]).then(function (l) { return l[0]; }) : null; });
    }
    if (!opts.free && !opts.paved && !(opts.exclude && opts.exclude.length) && !opts.noHighways) return viaOsrm();
    // exclude: zonas a evitar (estrada cortada — incidents.js; estrada que recusaste no recálculo), só o Valhalla sabe
    return valhallaRoutes(points, { tolls: opts.free ? 0 : 0.5, ferry: opts.free ? 0 : 0.5, paved: !!opts.paved, exclude: opts.exclude, heading: opts.heading, noHighways: opts.noHighways }).then(function (rs) {
      if (!rs.length) return viaOsrm();
      return RC.surface.annotate([candidate(rs[0])]).then(function (l) { return l[0]; });
    }, viaOsrm);
  }
  RC.isFreeRoute = isFree;

  /* ---------- Rotas SEM REDE (app Android: motor BRouter no telemóvel, dados de Portugal guardados) ----------
     Quando não há rede ou os servidores falham: o telemóvel calcula a rota (sentidos proibidos e viragens
     proibidas respeitados, "Sem portagens"/"Só alcatrão" também) e devolve-a no formato da OSRM, com as
     viragens e rotundas (sem nomes de ruas). */
  var offCb = {}, offN = 0, offSt = null, offWarned = false;
  var BRC = { 2: ["turn", "left"], 3: ["turn", "slight left"], 4: ["turn", "sharp left"], 5: ["turn", "right"], 6: ["turn", "slight right"],
    7: ["turn", "sharp right"], 8: ["fork", "slight left"], 9: ["fork", "slight right"], 10: ["turn", "uturn"], 11: ["turn", "uturn"], 15: ["turn", "uturn"],
    13: ["roundabout", "straight"], 14: ["roundabout", "straight"], 17: ["off ramp", "slight left"], 18: ["off ramp", "slight right"] };
  function offStatus() {
    var A = window.RCAndroid;
    if (!A || !A.offStatus) return null;
    try { return JSON.parse(A.offStatus()); } catch (e) { return null; }
  }
  function offAvailable() { var s = offStatus(); return !!(s && s.ready); }
  function brouterToRaw(geo, points) {
    var f = JSON.parse(geo).features[0], c = f.geometry.coordinates, p = f.properties || {};
    var steps = [{ maneuver: { type: "depart", modifier: "straight", location: [c[0][0], c[0][1]] }, name: "", distance: 0 }];
    (p.voicehints || []).forEach(function (h) {
      var t = BRC[h[1]], q = c[Math.min(h[0], c.length - 1)], ang = Math.abs(h[4] || 0);
      if (!t || !q) return;
      // o BRouter avisa também desvios pequenos: "ligeiramente" só a partir de 30°, "mantém-te" a partir de 8°
      if ((h[1] === 3 || h[1] === 6) && ang < 30) return;
      if ((h[1] === 8 || h[1] === 9) && ang < 8) return;
      steps.push({ name: "", ref: "", distance: h[3] || 0, maneuver: { type: t[0], modifier: t[1], location: [q[0], q[1]], exit: h[2] || undefined }, intersections: [{ classes: [] }] });
    });
    return { distance: +p["track-length"] || 0, duration: +p["total-time"] || 0, engine: "brouter", vias: points.slice(1, -1),
      geometry: { coordinates: c.map(function (x) { return [x[0], x[1]]; }) }, legs: [{ steps: steps }] };
  }
  var offQueue = Promise.resolve();
  function offlineRoute(points, opts) {
    var A = window.RCAndroid;
    if (!A || !A.offRoute || !offAvailable()) return Promise.resolve(null);
    opts = opts || {};
    // uma de cada vez: o telemóvel tem pouca memória para várias ao mesmo tempo (as voltas pedem várias)
    var mine = offQueue.then(function () { return offlineOne(points, opts); });
    offQueue = mine.catch(function () {});
    return mine;
  }
  function offlineOne(points, opts) {
    var A = window.RCAndroid;
    return new Promise(function (ok) {
      var id = "o" + (++offN), timer = setTimeout(function () { delete offCb[id]; ok(null); }, 70000);
      offCb[id] = function (json) {
        clearTimeout(timer);
        try { var r = JSON.parse(json); ok(r.ok ? brouterToRaw(r.geo, points) : null); } catch (e) { ok(null); }
      };
      try { A.offRoute(JSON.stringify({ pts: points.map(function (q) { return [+q[0].toFixed(6), +q[1].toFixed(6)]; }), free: !!opts.free, paved: !!opts.paved, offroad: !!opts.offroad }), id); }
      catch (e) { clearTimeout(timer); delete offCb[id]; ok(null); }
    }).then(function (raw) {
      if (!raw || raw.geometry.coordinates.length < 2) return null;
      var c = candidate(raw);
      // a terra vem dos dados guardados; se demorar (sem rede), segue sem essa conta
      return Promise.race([RC.surface.annotate([c]).then(function (l) { return l[0]; }), new Promise(function (ok) { setTimeout(function () { ok(c); }, 4000); })])
        .catch(function () { return c; });
    }).then(function (c) {
      if (c && !offWarned) { offWarned = true; RC.toast("📵 Sem rede: rota calculada no telemóvel (sem nomes de ruas).", 5000); }
      return c;
    });
  }
  RC.offRoute = {
    available: offAvailable, route: offlineRoute, status: offStatus,
    // app Android: descarrega sozinha no Wi-Fi (e atualiza quando há dados novos); o botão descarrega já
    init: function () {
      var A = window.RCAndroid;
      if (!A || !A.offStatus) return;
      RC.offRoute.paint();
      setTimeout(function () { try { A.offDownload(false); } catch (e) {} }, 15000);
      RC.$("btn-offroute").addEventListener("click", function () {
        var s = offStatus() || {};
        if (s.busy) { RC.offRoute.paint(); return; }
        if (s.ready) { RC.toast("🧭 Rotas sem rede prontas (" + s.mb + " MB). Sem rede, a app calcula as rotas no telemóvel.", 5000); return; }
        RC.confirm("Descarregar os dados para calcular rotas sem rede em Portugal (~120 MB)?", { ok: "Descarregar" }).then(function (ok) {
          if (ok) { try { A.offDownload(true); } catch (e) {} setTimeout(RC.offRoute.paint, 500); }
        });
      });
    },
    _result: function (id, json) { var f = offCb[id]; if (f) { delete offCb[id]; f(json); } },
    _status: function (json) { try { offSt = JSON.parse(json); } catch (e) { return; } RC.offRoute.paint(); },
    paint: function () {
      var b = RC.$("btn-offroute"), s = offSt || offStatus();
      if (!b) return;
      b.style.display = window.RCAndroid && window.RCAndroid.offStatus ? "" : "none";
      if (!s) return;
      var d = s.date ? s.date.slice(8, 10) + "/" + s.date.slice(5, 7) : "";
      b.textContent = "🧭 " + (s.busy ? "Rotas sem rede: " + (s.total ? Math.round(s.done / s.total * 100) : 0) + "%" :
        s.ready ? "Rotas sem rede: prontas (" + d + ")" : "Descarregar rotas sem rede" + (s.err ? " (falhou)" : ""));
    }
  };
  function freeOpts(mode) { return { free: S.tollPref === "without", paved: RC.surface.avoid() && mode !== "offroad", offroad: mode === "offroad" }; }

  function failed(msg) {
    RC.toast(msg || "Não foi possível calcular a rota.");
    if (!RC.nav.active()) RC.$("search-label").textContent = "Para onde vamos?";
  }

  /* ---------- Escolha entre opções (linhas coloridas no mapa + lista) ---------- */
  var COLORS = ["#A994FF", "#47D9C4", "#F472B6", "#FBBF24"];
  /* Nomes das estradas por cima das linhas (A1, IC8, N2…): uma etiqueta a meio de cada troço comprido de
     uma estrada, para se perceber logo por onde vai cada opção. Sem número de estrada (cidade), o nome da
     rua mais comprida. */
  function roadLabels(c, color, maxN) {
    var roads = c.roads || [], total = c.meta && c.meta.total || 0, segs = [];
    if (!roads.length || !total) return [];
    for (var i = 0; i < roads.length; i++) {
      var r = roads[i], end = i + 1 < roads.length ? roads[i + 1].along : total, key = r.ref || "";
      var last = segs[segs.length - 1];
      if (last && last.key === key && key) { last.to = end; continue; }
      segs.push({ key: key, name: r.name, from: r.along, to: end });
    }
    var withRef = segs.filter(function (x) { return x.key && x.to - x.from >= Math.min(3000, total * 0.15); });
    var pickSegs = withRef.length ? withRef : segs.filter(function (x) { return x.name && x.to - x.from >= 300; });
    pickSegs.sort(function (a, b) { return (b.to - b.from) - (a.to - a.from); });
    return pickSegs.slice(0, maxN || 4).map(function (x) {
      var at = pointAlong(c.coords, (x.from + x.to) / 2).p, txt = x.key || RC.shortRoad(x.name);
      var cls = /^A\d/.test(txt) ? "a" : /^I[PC]\d/.test(txt) ? "ic" : /^E?N\d|^R\d/.test(txt) ? "n" : "m";
      return L.marker(at, { interactive: false, keyboard: false, icon: L.divIcon({ className: "", iconSize: null,
        html: '<span class="road-label ' + cls + '"' + (color ? ' style="box-shadow:0 0 0 3px ' + color + '"' : "") + ">" + RC.escHtml(txt) + "</span>" }) });
    });
  }
  RC.roadLabels = roadLabels;
  var previewLayers = [];
  RC.previewCount = function () { return previewLayers.length; };
  RC.clearPreview = function () { previewLayers.forEach(function (l) { RC.map.removeLayer(l); }); previewLayers = []; };

  /* Setas pequenas ao longo de uma volta, a mostrar o sentido (numa volta não se percebe só a olhar).
     Rodam com o mapa (leaflet-rotate: rotation + rotateWithView). */
  RC.directionArrows = function (coords, color, maxN) {
    var cum = RC.cumDist(coords), total = cum[cum.length - 1], out = [];
    if (total < 500) return out;
    var n = Math.max(3, Math.min(maxN || 12, Math.round(total / 1500))), step = total / n;
    for (var a = step / 2; a < total; a += step) {
      var p = pointAlong(coords, a).p, b0 = pointAlong(coords, Math.max(0, a - 25)).p, b1 = pointAlong(coords, Math.min(total, a + 25)).p;
      out.push(L.marker(p, { interactive: false, keyboard: false, rotation: RC.toRad(RC.bearingOf(b0, b1)), rotateWithView: true,
        icon: L.divIcon({ className: "dir-arrow", iconSize: [16, 16], iconAnchor: [8, 8],
          html: '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 1.5 14 13 8 10 2 13Z" fill="' + color + '" stroke="#0B1215" stroke-width="1.3" stroke-linejoin="round"/></svg>' }) }));
    }
    return out;
  };

  /* ---------- "Passar por aqui": acertar a rota tocando no mapa ----------
     Com as opções à vista (painel em baixo, minimizado), tocar numa estrada pergunta "Passar por aqui?": a rota
     é refeita a passar nesse ponto (e nos que já tinhas tocado, pela ordem em que a rota passa por eles), com as
     tuas regras de portagens e terra, e aparece em 1.º lugar. Serve para a pôr igual à do Google Maps. */
  var choiceCtx = null;
  RC.routeVia = function (ll) {
    if (!choiceCtx) return;
    RC.ask("📍 Passar por aqui?", [["Passar por aqui", function () { addVia(ll); }], ["Não"]], 15000);
  };
  function addVia(ll) {
    var ctx = choiceCtx, base = ctx.list[0], target = ctx.target;
    var start = base.coords[0], end = target.mode === "loop" || !target.dest ? (target.mode === "loop" ? start : base.coords[base.coords.length - 1]) : target.dest;
    var cum = base.meta.cum;
    function alongOf(p) {
      var best = 0, bd = Infinity;
      for (var i = 0; i < base.coords.length; i += 2) { var d = RC.fastDist(p, base.coords[i]); if (d < bd) { bd = d; best = cum[i]; } }
      return best;
    }
    var vias = (base.userVias || []).concat([ll]);
    // as paragens que vieram do Google Maps (base.fixed) continuam na rota, pela ordem em que ela passa
    // (e as passagens por onde a rota foi arrastada lá, base.gvias)
    var all = (base.fixed || []).concat(base.gvias || [], vias).sort(function (a, b) { return alongOf(a) - alongOf(b); });
    RC.toast("A refazer a rota por aí…", 3000);
    RC.quickRoute([start].concat(all, [end]), freeOpts(target.mode)).then(function (c) {
      if (!c) { RC.toast("Não consegui fazer a rota a passar por aí.", 4000); return; }
      c.userVias = vias; c.fixed = base.fixed; c.gvias = base.gvias;
      c.title = "Por onde escolheste (" + vias.length + (vias.length > 1 ? " pontos)" : " ponto)");
      c.subtitle = RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration) + " · " + RC.curveSummary(c.meta) + RC.tollText(c.toll, c.ferry) + RC.surface.text(c.unpavedM);
      showChoices([c].concat(ctx.list.filter(function (x) { return !x.userVias; }).slice(0, 2)), target);
    });
  }

  function showChoices(list, target) {
    RC.lastChoices = list; // para tools/sondar.py e testes
    choiceCtx = { list: list, target: target };
    RC.clearPreview();
    var bounds = null;
    function pick(idx) {
      RC.clearPreview(); RC.ui.close("route-choices-sheet");
      list[idx].chosenPaid = list.some(isFree); // escolheste pagar: não diz "não deu para evitar"
      RC.nav.start(list[idx], target, target.intro);
    }
    for (var k = list.length - 1; k >= 0; k--) {
      (function (idx) {
        // linhas finas (contorno leve), para se ver o mapa e os nomes das estradas por baixo;
        // uma linha larga invisível por cima para ser fácil tocar com luvas
        var c0 = list[idx].coords, main = idx === 0;
        var casing = L.polyline(c0, { color: "#0B1215", weight: main ? 6 : 5, opacity: 0.35, lineCap: "round", interactive: false }).addTo(RC.map);
        var line = L.polyline(c0, { color: COLORS[idx], weight: main ? 3.5 : 2.5, opacity: main ? 0.95 : 0.85, lineCap: "round", interactive: false }).addTo(RC.map);
        var pl = L.polyline(c0, { color: "#000", weight: 22, opacity: 0, lineCap: "round" }).addTo(RC.map);
        pl.on("click", function (ev) { L.DomEvent.stopPropagation(ev); pick(idx); });
        previewLayers.push(casing, line, pl);
        bounds = bounds ? bounds.extend(pl.getBounds()) : L.latLngBounds(pl.getBounds().getSouthWest(), pl.getBounds().getNorthEast());
      })(k);
    }
    (list[0].userVias || []).forEach(function (v) {
      previewLayers.push(L.circleMarker(v, { radius: 9, color: "#fff", weight: 3, fillColor: COLORS[0], fillOpacity: 1, interactive: false }).addTo(RC.map));
    });
    list.forEach(function (c, idx) {
      roadLabels(c, COLORS[idx], idx === 0 ? 3 : 2).forEach(function (m) { m.addTo(RC.map); previewLayers.push(m); });
      // voltas: setas com o sentido
      if (target && target.mode === "loop") RC.directionArrows(c.coords, COLORS[idx], 8).forEach(function (m) { m.addTo(RC.map); previewLayers.push(m); });
    });
    // telemóvel deitado: as opções ficam num painel à esquerda, as linhas à direita dele
    var sz = RC.map.getSize(), side = sz.x > sz.y && sz.y <= 560;
    RC.fitTemporarily(bounds, side
      ? { paddingTopLeft: [Math.round(Math.min(420, sz.x * 0.5)) + 30, 60], paddingBottomRight: [30, 30] }
      : { paddingTopLeft: [40, 90], paddingBottomRight: [40, target.mini ? 140 : Math.round(sz.y * 0.45)] });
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
    if (RC.plancheck) RC.plancheck.forChoices(list, el.children); // pôr do sol, bomba, chuva, lama, locais
    RC.$("search-label").textContent = target.label;
    RC.ui.open("route-choices-sheet");
    if (target.mini) RC.$("route-choices-sheet").classList.add("mini"); // já pronta para tocares nas estradas
  }
  RC.showRouteChoices = showChoices;
})(window.RC);
