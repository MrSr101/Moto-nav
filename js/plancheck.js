/* plancheck.js — o que convém saber de cada opção de rota antes de arrancar. Aparece por baixo de cada
   opção, em linhas curtas, só quando há alguma coisa a dizer:
   🌙 chegas depois do pôr do sol (e quanta terra fica para o escuro) — calculado no telemóvel (RC.sun)
   ⛽ o depósito não chega: em que bomba da rota abastecer (a última antes de a autonomia ficar curta)
   🌧 chuva no caminho à hora a que lá passas, e 🕓 a que horas sair para a evitar
   💧 lama provável nos troços de terra (chuva dos últimos 3 dias, a mais recente pesa mais)
   📍 locais bonitos por onde a rota passa (castelos, miradouros, cascatas…)
   🌫️ nevoeiro (visibilidade < 1 km ou código de nevoeiro) e 🧊 gelo/geada (≤ 3 °C) à hora em que passas; na
      navegação a voz avisa ~1,5 km antes ("Zona de nevoeiro à frente")
   💨 rajadas de vento DE LADO (previsão do Open-Meteo para o sítio e a hora: rajada × seno do ângulo entre o
      vento e a estrada), na rota (≥ 45 km/h) e nas pontes (≥ 30 km/h: lá em cima sopra mais e não há abrigo)
   Na navegação: avisa por voz a ~2 km da bomba escolhida (onPosition) e a voz da terra junta "pode ter lama". */
"use strict";
(function (RC) {
  var seq = 0, stop = null, stopWarned = false, bridges = [], hazards = [];
  // tipo → [emoji, interesse, nome quando não tem nome]
  var SIGHT = {
    "historic=castle": ["🏰", 5, "Castelo"], "natural=waterfall": ["💦", 5, "Cascata"], "tourism=viewpoint": ["🔭", 4, "Miradouro"],
    "historic=fort": ["🏰", 4, "Forte"], "historic=aqueduct": ["🏛️", 3, "Aqueduto"], "tourism=attraction": ["📍", 3, "Atração"],
    "historic=ruins": ["🏛️", 2, "Ruínas"], "historic=monument": ["🗿", 2, "Monumento"], "historic=city_gate": ["🏛️", 2, "Porta antiga"],
    "historic=citywalls": ["🧱", 2, "Muralhas"], "historic=tower": ["🗼", 2, "Torre"], "historic=bridge": ["🌉", 2, "Ponte antiga"],
    "natural=peak": ["⛰️", 1, "Pico"]
  };
  function sightOf(r) {
    var s = SIGHT[r.type];
    if (!s || (!r.name && s[1] < 4)) return null;
    return { lat: r.lat, lon: r.lon, name: r.name || s[2], named: !!r.name, emoji: s[0], score: s[1], type: r.type };
  }
  var hhmm = function (ms) { return RC.sun.hhmm(ms); };
  function km(m) { return Math.max(1, Math.round(m / 1000)); }

  /* ---------- 🌙 pôr do sol ---------- */
  function sunLine(c, now) {
    var end = c.coords[c.coords.length - 1], s = RC.sun.times(end, now), arrive = now + c.duration * 1000;
    if (now >= s.set || arrive <= s.set) return null;
    var txt = "🌙 Pôr do sol às " + hhmm(s.set) + " · chegas às " + hhmm(arrive) + (arrive > s.dusk ? ", já de noite" : "");
    var total = c.meta && c.meta.total || c.distance, atSet = (s.set - now) / (c.duration * 1000) * total, dark = 0;
    (c.unpaved || []).forEach(function (r) { dark += Math.max(0, r.to - Math.max(r.from, atSet)); });
    if (dark >= 300) txt += " · " + RC.fmtDist(dark) + " de terra sem luz";
    return txt;
  }

  /* ---------- ⛽ onde abastecer ---------- */
  function fuelLine(c, rows, grid) {
    if (!RC.fuel || !RC.fuel.enabled()) return null;
    var left = RC.fuel.left(), need = c.distance / 1000;
    if (need <= left - 30) return null;
    // a última bomba antes de ficares com menos de 20 km; com pouca autonomia, a primeira da rota
    var best = null, limit = left - 20, first = limit < 2;
    rows.forEach(function (r) {
      if (r.type !== "amenity=fuel") return;
      var h = grid.near([r.lat, r.lon], 300);
      if (!h) return;
      var along = h.i * 50;
      if (along / 1000 > (first ? left : limit)) return;
      if (!best || (first ? along < best.along : along > best.along)) best = { lat: r.lat, lon: r.lon, name: r.brand || r.name || "bomba", along: along };
    });
    if (best) { c.fuelStop = best; return "⛽ Abastecer: " + best.name + (best.along < 1000 ? ", logo à saída" : ", ao km " + km(best.along)) + " (autonomia ~" + Math.round(left) + " km)"; }
    return need > left ? "⛽ Sem bomba na rota antes de a autonomia acabar (~" + Math.round(left) + " km)" : "⛽ Chegas à justa: ~" + Math.round(left) + " km de autonomia";
  }

  /* ---------- 📍 locais bonitos no caminho ---------- */
  /* Locais bonitos: "na rota" (a ≤ 80 m: passas mesmo lá) ou "perto, com desvio". Os que valem a pena
     (castelos, cascatas, miradouros e fortes com nome; interesse ≥ 4) procuram-se até 3 km da rota, porque
     os miradouros ficam quase sempre fora da estrada principal; os outros até 800 m (interesse 3) ou 250 m.
     Desvio estimado = ida e volta pela estrada ≈ 2 × distância × 1,3. s.anchor = ponto da rota mais perto. */
  function sightsLine(c, rows, res) {
    var list = [], g3 = RC.SpatialGrid(res, 3000);
    rows.forEach(function (r) {
      var s = sightOf(r);
      if (!s) return;
      var h = g3.near([s.lat, s.lon], s.score >= 4 && s.named ? 3000 : s.score >= 3 ? 800 : 250);
      if (!h) return;
      // "passa mesmo por" só a ≤ 40 m da rota (a 80 m o marcador via-se ao lado da estrada)
      s.along = h.i * 50; s.off = h.d; s.anchor = res[h.i]; s.detour = h.d > 40 ? Math.max(100, Math.round(2 * h.d * 1.3 / 100) * 100) : 0;
      list.push(s);
    });
    list.sort(function (a, b) { return a.along - b.along; });
    c.sights = list;
    var on = list.filter(function (s) { return s.named && s.score >= 2 && !s.detour; }).sort(function (a, b) { return b.score - a.score || a.along - b.along; }).slice(0, 2);
    var near = list.filter(function (s) { return s.named && s.detour && (s.score >= 4 || s.detour <= 1000); }).sort(function (a, b) { return b.score - a.score || a.detour - b.detour; }).slice(0, 2);
    var out = [];
    if (on.length) out.push("📍 Passa mesmo por " + on.map(function (s) { return s.name; }).join(" e "));
    if (near.length) out.push("🔭 Perto, com desvio: " + near.map(function (s) { return s.name + " (+" + RC.fmtDist(Math.max(200, s.detour)) + ")"; }).join(", "));
    return out.length ? out.join(" · ") : null;
  }

  /* ---------- 🌧 chuva e 💧 lama (um só pedido ao Open-Meteo para todas as opções) ---------- */
  function nearestHour(h, t) {
    var best = 0, bd = Infinity;
    for (var i = 0; i < h.time.length; i++) { var d = Math.abs(h.time[i] - t); if (d < bd) { bd = d; best = i; } }
    return best;
  }
  // lama: chuva das 72 h antes de passares (incluindo a prevista até lá); as últimas 24 h contam por inteiro,
  // as 24 h antes 60%, as outras 35%. ≥ 10 → lama provável (2), ≥ 4 → pode ter lama (1). Terra má fica mais depressa.
  function mudLevel(h, t, bad) {
    var idx = 0, raw = 0;
    for (var i = 0; i < h.time.length; i++) {
      var age = (t - h.time[i]) / 3600, mm = h.precipitation[i] || 0;
      if (age < 0 || age > 72) continue;
      raw += mm; idx += mm * (age < 24 ? 1 : age < 48 ? 0.6 : 0.35);
    }
    var f = bad ? 0.6 : 1;
    return { level: idx >= 10 * f ? 2 : idx >= 4 * f ? 1 : 0, mm: raw };
  }
  // rajada de lado à hora t num ponto com a estrada no rumo hd: rajada × |seno(vento − estrada)|
  function crossGust(h, t, hd) {
    if (!h || hd == null || !h.wind_gusts_10m || !h.wind_direction_10m) return null;
    var i = nearestHour(h, t), g = h.wind_gusts_10m[i], dir = h.wind_direction_10m[i];
    if (g == null || dir == null) return null;
    return { lat: g * Math.abs(Math.sin((dir - hd) * Math.PI / 180)), gust: g, t: h.time[i] * 1000 };
  }
  function worstRain(pts, list, now, dur, total, offset) {
    var w = null;
    pts.forEach(function (s) {
      var h = list[s.k] && list[s.k].hourly;
      if (!h) return;
      var t = now / 1000 + offset + dur * (s.along / Math.max(1, total)), i = nearestHour(h, t), prob = h.precipitation_probability[i] || 0;
      if (!w || prob > w.prob) w = { prob: prob, along: s.along, t: t * 1000, code: h.weather_code[i] };
    });
    return w;
  }
  function weatherLines(list, now, paint, my) {
    var reqs = [], per = list.map(function (c) {
      var total = c.meta && c.meta.total || c.distance, cum = c.meta && c.meta.cum || RC.cumDist(c.coords), step = Math.max(5000, total / 8), rain = [], mud = [];
      // rumo da estrada num ponto (para o vento de lado): de 100 m antes a 100 m depois
      function heading(i) {
        var a0 = i, a1 = i;
        while (a0 > 0 && cum[i] - cum[a0] < 100) a0--;
        while (a1 < cum.length - 1 && cum[a1] - cum[i] < 100) a1++;
        return a0 === a1 ? null : RC.bearingOf(c.coords[a0], c.coords[a1]);
      }
      for (var a = 0, k = 0; a < total - step / 3; a += step) {
        while (k < cum.length - 1 && cum[k] < a) k++;
        rain.push({ p: c.coords[k], along: a, k: reqs.length, hd: heading(k) }); reqs.push(c.coords[k]);
      }
      rain.push({ p: c.coords[c.coords.length - 1], along: total, k: reqs.length, hd: heading(c.coords.length - 1) }); reqs.push(c.coords[c.coords.length - 1]); // o destino
      // pontes (nome da estrada "Ponte …"): um ponto a meio de cada uma, no máx. 4
      var br = [];
      (c.roads || []).forEach(function (r, ri) {
        if (br.length >= 4 || !/^ponte\b/i.test(r.name || "")) return;
        var next = c.roads[ri + 1], mid = next ? (r.along + next.along) / 2 : r.along + 300, k3 = 0;
        while (k3 < cum.length - 1 && cum[k3] < mid) k3++;
        br.push({ name: r.name, p: c.coords[k3], along: mid, k: reqs.length, hd: heading(k3) }); reqs.push(c.coords[k3]);
      });
      // troços de terra juntos quando ficam a menos de 1 km uns dos outros (um ponto por grupo, no máx. 6)
      var groups = [];
      (c.unpaved || []).forEach(function (r) {
        var g = groups[groups.length - 1];
        if (g && r.from - g.to < 1000) { g.to = r.to; g.runs.push(r); } else groups.push({ from: r.from, to: r.to, runs: [r] });
      });
      groups.sort(function (a, b) { return (b.to - b.from) - (a.to - a.from); }).slice(0, 6).forEach(function (g) {
        var mid = (g.from + g.to) / 2, k2 = 0;
        while (k2 < cum.length - 1 && cum[k2] < mid) k2++;
        mud.push({ g: g, along: mid, k: reqs.length }); reqs.push(c.coords[k2]);
      });
      return { c: c, total: total, rain: rain, mud: mud, br: br };
    });
    if (!reqs.length || reqs.length > 90 || !navigator.onLine) return;
    var url = "https://api.open-meteo.com/v1/forecast?latitude=" + reqs.map(function (p) { return p[0].toFixed(3); }).join(",") +
      "&longitude=" + reqs.map(function (p) { return p[1].toFixed(3); }).join(",") +
      "&hourly=precipitation,precipitation_probability,weather_code,wind_gusts_10m,wind_direction_10m,visibility,temperature_2m&past_days=3&forecast_days=3&timeformat=unixtime&timezone=GMT";
    RC.fetchJson(url, null, 12000).then(function (d) {
      if (my !== seq) return;
      var res = Array.isArray(d) ? d : [d];
      per.forEach(function (o, idx) { try { one(o, idx); } catch (e) {} }); // um erro numa opção não apaga as outras
      function one(o, idx) {
        var dur = o.c.duration, w = worstRain(o.rain, res, now, dur, o.total, 0);
        if (w && w.prob >= 40) {
          paint(idx, "🌧 " + w.prob + "% de " + (w.code >= 95 ? "trovoada" : "chuva") + (w.along < 1000 ? " à saída" : " ao km " + km(w.along)) + " (" + hhmm(w.t) + ")");
          // a que horas sair para fugir à chuva (até 4 h mais tarde)
          if (w.prob >= 50) for (var off = 1800; off <= 4 * 3600; off += 1800) {
            var w2 = worstRain(o.rain, res, now, dur, o.total, off);
            if (w2 && w2.prob <= 25) { paint(idx, "🕓 Se saíres às " + hhmm(now + off * 1000) + ", quase sem chuva (" + w2.prob + "%)"); break; }
          }
        }
        // 🌫️ nevoeiro e 🧊 gelo à hora de passagem (zonas guardadas para a voz na navegação)
        var fog = null, ice = null;
        o.c.hazards = [];
        o.rain.forEach(function (s) {
          var h = res[s.k] && res[s.k].hourly;
          if (!h) return;
          var t = now / 1000 + dur * (s.along / Math.max(1, o.total)), i = nearestHour(h, t), vis = h.visibility ? h.visibility[i] : null, code = h.weather_code[i], tc = h.temperature_2m ? h.temperature_2m[i] : null;
          if ((vis != null && vis < 1000) || code === 45 || code === 48) {
            o.c.hazards.push({ lat: s.p[0], lon: s.p[1], kind: "fog" });
            if (!fog) fog = { along: s.along, t: h.time[i] * 1000 };
          }
          if (tc != null && tc <= 3) {
            o.c.hazards.push({ lat: s.p[0], lon: s.p[1], kind: "ice", temp: Math.round(tc) });
            if (!ice || tc < ice.temp) ice = { along: s.along, t: h.time[i] * 1000, temp: Math.round(tc) };
          }
        });
        if (fog) paint(idx, "🌫️ Nevoeiro" + (fog.along < 1000 ? " à saída" : " ao km " + km(fog.along)) + " (" + hhmm(fog.t) + ")");
        if (ice) paint(idx, "🧊 Risco de gelo: " + ice.temp + " °C" + (ice.along < 1000 ? " à saída" : " ao km " + km(ice.along)) + " (" + hhmm(ice.t) + ")");
        // 💨 vento de lado
        var side = null;
        o.rain.forEach(function (s) {
          var g = crossGust(res[s.k] && res[s.k].hourly, now / 1000 + dur * (s.along / Math.max(1, o.total)), s.hd);
          if (g && (!side || g.lat > side.lat)) { side = g; side.along = s.along; }
        });
        if (side && side.lat >= 45) paint(idx, "💨 Rajadas de lado até " + Math.round(side.lat) + " km/h ao km " + km(side.along) + " (" + hhmm(side.t) + ")");
        o.c.windBridges = [];
        o.br.forEach(function (b) {
          var g = crossGust(res[b.k] && res[b.k].hourly, now / 1000 + dur * (b.along / Math.max(1, o.total)), b.hd);
          if (g && g.lat >= 30) {
            o.c.windBridges.push({ lat: b.p[0], lon: b.p[1], name: b.name, gust: Math.round(g.lat) });
            paint(idx, "💨 Vento de lado na " + b.name + ": rajadas até " + Math.round(g.lat) + " km/h");
          }
        });
        var mudM = 0, sure = false, mm = 0;
        o.mud.forEach(function (m) {
          var h = res[m.k] && res[m.k].hourly;
          if (!h) return;
          var bad = m.g.runs.some(function (r) { return r.bad > 0.5; });
          var lv = mudLevel(h, now / 1000 + dur * (m.along / Math.max(1, o.total)), bad);
          m.g.runs.forEach(function (r) { r.mud = lv.level; });
          if (lv.level) { mudM += m.g.runs.reduce(function (s, r) { return s + r.len; }, 0); sure = sure || lv.level === 2; mm = Math.max(mm, lv.mm); }
        });
        if (mudM) paint(idx, "💧 " + (sure ? "Lama provável" : "Pode ter lama") + " em " + RC.fmtDist(mudM) + " de terra (" + Math.round(mm) + " mm de chuva em 3 dias)");
      }
    }).catch(function () {});
  }

  /* Junta as linhas a cada botão de opção (els[i] ↔ list[i]) */
  function forChoices(list, els) {
    var my = ++seq, now = Date.now();
    function paint(idx, txt) {
      if (my !== seq || !txt || !els[idx]) return;
      var box = els[idx].querySelector(".opt-x");
      if (!box) { box = document.createElement("div"); box.className = "opt-x"; els[idx].appendChild(box); }
      var s = document.createElement("small"); s.textContent = txt; box.appendChild(s);
    }
    list.forEach(function (c, i) { try { paint(i, sunLine(c, now)); } catch (e) {} });
    // bombas e locais: base local das zonas por onde as opções passam
    var all = [].concat.apply([], list.map(function (c) { return c.coords; }));
    RC.poi.rowsAlong(all, 40).then(function (rows) {
      if (my !== seq) return;
      list.forEach(function (c, i) {
        var res = RC.resample(c.coords, 50), grid = RC.SpatialGrid(res, 400);
        paint(i, fuelLine(c, rows, grid));
        paint(i, sightsLine(c, rows, res));
      });
    }).catch(function () {});
    weatherLines(list, now, paint, my);
    if (RC.traffic && RC.traffic.on()) list.forEach(function (c, i) { RC.traffic.line(c).then(function (t) { paint(i, t); }); });
    if (RC.incidents && RC.tomtom && RC.tomtom.on()) list.forEach(function (c, i) { RC.incidents.line(c).then(function (t) { paint(i, t); }); });
  }

  /* Na navegação: aviso da bomba escolhida a ~2 km (uma vez) */
  function begin(c) { stop = c.fuelStop || null; stopWarned = false; bridges = (c.windBridges || []).slice(); hazards = (c.hazards || []).slice(); t0 = Date.now(); duskWarned = false; }
  var t0 = 0, duskWarned = false;
  /* 🌙 meia hora antes de escurecer (fim do crepúsculo: já é noite), se ainda não tiveres chegado. Uma vez por
     viagem, e não se ao sair já faltavam menos de 40 min (isso já aparece nas opções de rota). */
  function duskSay(latlng, now, start, arriveAt) {
    var s = RC.sun.times(latlng, now);
    if (now >= s.dusk || s.dusk - now > 30 * 60000 || s.dusk - start <= 40 * 60000 || arriveAt <= s.dusk - 5 * 60000) return null;
    return "Daqui a " + RC.sayDur(Math.round((s.dusk - now) / 60000) * 60) + " é de noite, às " + hhmm(s.dusk) + ". Chegas às " + hhmm(arriveAt) + ".";
  }
  function onPosition(latlng) {
    if (!RC.nav.active()) return;
    if (!duskWarned && t0) {
      var pr = RC.nav.progress(), rem = pr && pr.c ? RC.eta.remaining(pr.c, pr.along) : null;
      if (pr && rem == null) rem = pr.info.duration * Math.max(0, 1 - pr.along / Math.max(1, pr.total));
      var ds = pr ? duskSay(latlng, Date.now(), t0, Date.now() + rem * 1000) : null;
      if (ds) { duskWarned = true; RC.speak(ds); }
    }
    var z = hazards.filter(function (h) { return RC.fastDist(latlng, [h.lat, h.lon]) < 1500; })[0];
    if (z) {
      RC.speak(z.kind === "fog" ? "Zona de nevoeiro à frente." : "Atenção, risco de gelo na estrada à frente, " + z.temp + " graus.", { urgent: true });
      // tira esta e as do mesmo tipo a menos de 5 km (não repete o aviso a cada amostra)
      hazards = hazards.filter(function (o) { return o.kind !== z.kind || RC.fastDist(latlng, [o.lat, o.lon]) > 5000; });
    }
    bridges = bridges.filter(function (b) {
      if (RC.fastDist(latlng, [b.lat, b.lon]) > 1500) return true;
      RC.speak("Atenção, na " + b.name + " há rajadas de vento de lado até " + b.gust + " à hora. Segura bem o guiador.");
      return false;
    });
    if (!stop || stopWarned) return;
    var d = RC.fastDist(latlng, [stop.lat, stop.lon]);
    if (d < 2200) {
      stopWarned = true;
      RC.speak("Daqui a " + RC.sayDist(Math.round(d / 100) * 100) + ", bomba " + stop.name + ". Abastece aí, a autonomia não chega ao fim.");
    }
  }

  RC.plancheck = { forChoices: forChoices, begin: begin, onPosition: onPosition, sightOf: sightOf, SIGHT: SIGHT,
    _sunLine: sunLine, _duskSay: duskSay, _mudLevel: mudLevel, _crossGust: crossGust };
})(window.RC);
