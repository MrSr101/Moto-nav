/* eta.js — tempos de viagem mais realistas, e que aprendem contigo.

   O problema: a OSRM e o Valhalla dão o tempo de cada troço pela velocidade "teórica" da estrada. Nas
   cidades isso fica curto (semáforos, cruzamentos, rotundas, trânsito: os estudos dão erros > 20%, sempre
   para menos). Nas nacionais com poucas casas fica comprido (de mota anda-se mais perto do limite do que
   o perfil de carro assume). E os dois servidores erram de maneira diferente, por isso comparar uma opção
   da OSRM com uma do Valhalla dava diferenças que não existiam (+11 min que afinal eram −9).

   A solução (a mesma ideia dos navegadores que "aprendem" o condutor):
   1. cada troço da rota (cada passo, com o seu tempo) é classificado pela velocidade prevista:
      U = cidade/local (< 40 km/h), R = nacional/regional (40–75), H = via rápida/autoestrada (≥ 75);
   2. o tempo de cada troço é multiplicado por um fator do servidor × tipo de troço;
   3. os fatores começam com valores de partida (cidade mais lenta, nacionais mais rápidas) e depois
      aprendem com as TUAS viagens: em cada troço que fazes a navegar, a app compara o tempo que
      demoraste (sem contar paragens longas) com o previsto, e guarda as somas por servidor e tipo;
   4. a meio da viagem, o tempo que falta acompanha também o teu ritmo de hoje (sem exagerar);
   5. e os percursos que repetes (mesma partida ≤ 800 m e mesmo destino ≤ 300 m): guarda quanto demoraste de
      facto (sem as paragens de mais de 3 min) face ao previsto, e da próxima vez puxa o tempo para esse teu
      costume — 40% com uma viagem, 60% com duas, 80% com três ou mais (as últimas 5 contam). */
"use strict";
(function (RC) {
  // K: quantos segundos de "experiência" valem os valores de partida (300 s: o teu ritmo manda depressa)
  // cidade: de mota passa-se entre os carros parados, por isso a folga de partida é pequena (era 1,35/1,25 e
  // dava tempos muito altos na cidade, dez. 2026)
  var KEY = "motonav_eta_v1", K = 300;
  var PRIOR = { osrm: { U: 1.15, R: 0.92, H: 0.95 }, valhalla: { U: 1.05, R: 0.8, H: 0.95 } };
  var st = RC.load(KEY, {});
  var RKEY = "motonav_eta_routes_v1", hist = RC.load(RKEY, []);
  function same(h, from, to) { return RC.fastDist(h.f, from) < 800 && RC.fastDist(h.t, to) < 300; }
  // fator do teu costume neste percurso (1 = sem histórico)
  function routeFactor(from, to) {
    if (!from || !to) return 1;
    var l = hist.filter(function (h) { return same(h, from, to); }).slice(-5);
    if (!l.length) return 1;
    var r = l.map(function (h) { return h.a / h.p; }).sort(function (a, b) { return a - b; });
    var med = r[Math.floor(r.length / 2)], w = l.length >= 3 ? 0.8 : l.length === 2 ? 0.6 : 0.4;
    return 1 + (med - 1) * w;
  }
  // chegada: pred = tempo previsto SEM o fator do costume; act = o que demoraste sem as paragens longas
  function recordRoute(from, to, pred, act) {
    if (!from || !to || !(pred > 120) || !(act > 60) || act / pred < 0.4 || act / pred > 2.5) return;
    hist.push({ f: [+from[0].toFixed(5), +from[1].toFixed(5)], t: [+to[0].toFixed(5), +to[1].toFixed(5)], p: Math.round(pred), a: Math.round(act), d: Date.now() });
    // no máximo 5 por percurso e 80 no total
    var mine = hist.filter(function (h) { return same(h, from, to); });
    if (mine.length > 5) hist.splice(hist.indexOf(mine[0]), 1);
    if (hist.length > 80) hist.shift();
    RC.save(RKEY, hist);
  }

  // um troço a 40 km/h não é "meio cidade meio nacional" de repente: os pesos passam de um tipo para o
  // outro aos poucos (25 km/h = só cidade, 60 = só nacional, 100 = só via rápida)
  function weights(v) {
    if (v <= 25) return { U: 1 };
    if (v < 60) { var a = (v - 25) / 35; return { U: 1 - a, R: a }; }
    if (v < 100) { var b = (v - 60) / 40; return { R: 1 - b, H: b }; }
    return { H: 1 };
  }
  function band(v) { return v < 40 ? "U" : v < 75 ? "R" : "H"; }
  function eng(raw) { return raw && raw.engine === "valhalla" ? "valhalla" : "osrm"; }
  function bandFactor(e, b) {
    var p = (PRIOR[e] || PRIOR.osrm)[b] || 1, s = st[e] && st[e][b];
    return s ? (s[0] + K * p) / (s[1] + K) : p;
  }
  function factor(e, b) { return bandFactor(e, b); }
  function speedFactor(e, v) { var w = weights(v), f = 0; for (var b in w) f += w[b] * bandFactor(e, b); return f; }

  /* troços com o tempo de cada um, em metros ao longo da linha da rota (coords) */
  function profile(raw, total) {
    var steps = [];
    ((raw && raw.legs) || []).forEach(function (leg) { (leg.steps || []).forEach(function (s) { steps.push(s); }); });
    var sumD = steps.reduce(function (t, s) { return t + (s.distance || 0); }, 0);
    var e = eng(raw), segs = [], a = 0, k = sumD > 0 ? total / sumD : 1;
    var stepsDur = steps.reduce(function (t, s) { return t + (s.duration || 0); }, 0);
    steps.forEach(function (s) {
      var len = (s.distance || 0) * k;
      if (len <= 0) return;
      // sem tempo por passo (ex.: o Valhalla antigo): reparte o total pela distância
      var dur = s.duration != null && stepsDur > 0 ? s.duration * (raw.duration / stepsDur) : raw.duration * (s.distance / sumD);
      var ferry = s.mode === "ferry", v = s.distance / Math.max(1, dur) * 3.6;
      // o Valhalla dá ~5–10 km/h em caminhos (de terra ou não marcados como tal): numa mota de aventura, um troço
      // com mais de 150 m nunca conta abaixo de 18 km/h (sonda: volta de 9,4 km "em 62 min")
      if (e === "valhalla" && !ferry && s.distance >= 150 && v < 18) { dur = s.distance / (18 / 3.6); v = 18; }
      var b = ferry ? "F" : band(v);
      segs.push([a, a + len, dur * (ferry ? 1 : speedFactor(e, v)), b, dur, v]);
      a += len;
    });
    if (!segs.length) { var v0 = (raw && raw.duration) ? raw.distance / raw.duration * 3.6 : 55, d0 = raw && raw.duration ? raw.duration : total / (55 / 3.6); segs.push([0, total, d0 * speedFactor(e, v0), band(v0), d0, v0]); }
    return { engine: e, segs: segs };
  }

  // c: candidato já com coords/meta. Troca c.duration pelo tempo corrigido (o "cru" fica em c.rawDuration)
  function adjust(c) {
    if (!c || !c.meta) return c;
    var D = c.raw && c.raw.distance > 0 ? c.raw.distance : c.meta.total;
    var ratio = c.raw && c.raw.distance > 0 ? Math.min(1, c.distance / c.raw.distance) : 1; // parte que ficou (idas e voltas cortadas)
    var pr = profile(c.raw, D), sx = c.meta.total / Math.max(1, D);
    pr.segs.forEach(function (sg) { sg[0] *= sx; sg[1] *= sx; sg[2] *= ratio; sg[4] *= ratio; });
    // percurso que já fizeste: o teu costume (c.routeF fica guardado para não aprender em círculo)
    var co = c.coords, f = co && co.length > 1 ? routeFactor(co[0], co[co.length - 1]) : 1;
    if (f !== 1) pr.segs.forEach(function (sg) { sg[2] *= f; });
    c.routeF = f;
    c.eta = pr;
    c.rawDuration = c.duration;
    c.duration = pr.segs.reduce(function (t, sg) { return t + sg[2]; }, 0);
    return c;
  }

  /* Terra: o Valhalla (perfil de mota) conta os caminhos de terra a ~5 km/h (sonda de dez. 2026: volta de terra
     de 4,6 km em 45 min). Uma mota de aventura anda lá a ~30 km/h em terra boa, ~22 normal, ~15 má.
     Nos troços de terra usa o mais rápido dos dois (nunca abranda o que o servidor já dá como rápido).
     Chamado por surface.annotate depois de marcar c.unpaved. */
  function dirt(c) {
    if (!c || !c.eta || !c.unpaved || !c.unpaved.length) return c;
    c.unpaved.forEach(function (r) {
      var good = r.good || 0, bad = r.bad || 0, v = (30 * good + 15 * bad + 22 * Math.max(0, 1 - good - bad)) / 3.6; // m/s
      c.eta.segs.forEach(function (sg) {
        var len = sg[1] - sg[0], o = Math.max(0, Math.min(sg[1], r.to) - Math.max(sg[0], r.from));
        if (o <= 0 || len <= 0) return;
        var now = sg[2] * o / len, want = o / v;
        if (want < now) sg[2] -= now - want;
      });
    });
    c.duration = c.eta.segs.reduce(function (t, sg) { return t + sg[2]; }, 0);
    return c;
  }

  // tempo que falta a partir de "along" (metros na linha da rota)
  function remaining(c, along) {
    if (!c || !c.eta) return null;
    var t = 0;
    c.eta.segs.forEach(function (sg) {
      if (sg[1] <= along) return;
      var f = sg[0] >= along ? 1 : (sg[1] - along) / Math.max(1, sg[1] - sg[0]);
      t += sg[2] * f;
    });
    // o ritmo de hoje: depois de ~5 min de troços feitos, puxa um pouco o que falta para o teu ritmo real
    if (trip && trip.c === c && trip.P > 300) {
      var r = Math.max(0.6, Math.min(1.6, trip.A / trip.P));
      t *= 0.6 + 0.4 * r;
    }
    return t;
  }

  /* ---------- Aprender durante a navegação ---------- */
  var trip = null; // { c, i (troço atual), t0 (quando entrou), still (maior paragem no troço), A, P }
  function begin(c) {
    if (!c || !c.eta) { trip = null; return; }
    var keep = trip && trip.c && trip.c !== c ? { A: trip.A, P: trip.P } : null; // recálculo: o ritmo de hoje continua
    trip = { c: c, i: -1, t0: 0, still: 0, stillStart: 0, A: keep ? keep.A : 0, P: keep ? keep.P : 0 };
  }
  function tick(along, kmh, now) {
    if (!trip) return;
    now = now || Date.now();
    var segs = trip.c.eta.segs, i = trip.i;
    // paragens dentro do troço: uma paragem longa (> 90 s: café, bomba) não é culpa da estrada
    if (kmh < 3) { if (!trip.stillStart) trip.stillStart = now; }
    else if (trip.stillStart) { trip.still = Math.max(trip.still, (now - trip.stillStart) / 1000); trip.stillStart = 0; }
    var j = i;
    while (j + 1 < segs.length && along >= segs[j + 1][0]) j++;
    if (j === i) return;
    if (i >= 0 && j === i + 1 && trip.t0) {
      var sg = segs[i], act = (now - trip.t0) / 1000 - Math.max(0, trip.still - 90);
      if (sg[3] !== "F" && sg[4] > 3 && act > 0 && act / sg[2] > 0.25 && act / sg[2] < 4) learn(trip.c.eta.engine, sg[5] || 50, act, sg[4], sg[2]);
    }
    // saltou troços (GPS, recálculo): começa a contar só a partir do novo
    trip.i = j; trip.t0 = now; trip.still = 0; trip.stillStart = kmh < 3 ? now : 0;
  }
  function learn(e, v, act, rawPred, adjPred) {
    var s = st[e] || (st[e] = {}), w = weights(v);
    for (var b in w) {
      var x = s[b] || (s[b] = [0, 0]);
      x[0] += act * w[b]; x[1] += rawPred * w[b];
      if (x[1] > 20000) { x[0] *= 0.8; x[1] *= 0.8; } // as viagens recentes pesam mais
    }
    trip.A += act; trip.P += adjPred;
    RC.save(KEY, st);
  }
  function end() { trip = null; }

  RC.eta = {
    adjust: adjust, dirt: dirt, remaining: remaining, routeFactor: routeFactor, recordRoute: recordRoute, _hist: function () { return hist; }, begin: begin, tick: tick, end: end, factor: factor, speedFactor: speedFactor, profile: profile,
    // para ver nas Definições/testes: fatores atuais
    factors: function () { var o = {}; ["osrm", "valhalla"].forEach(function (e) { o[e] = {}; ["U", "R", "H"].forEach(function (b) { o[e][b] = +factor(e, b).toFixed(2); }); }); return o; },
    reset: function () { st = {}; RC.save(KEY, st); }
  };
})(window.RC);
