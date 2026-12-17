/* curves.js — análise da geometria de uma rota:
   - encontra as curvas e classifica-as (leve … em cotovelo);
   - encontra os troços "ida e volta" (a rota sobe uma rua e volta para trás pelo mesmo sítio) e corta-os. */
"use strict";
(function (RC) {

  // bandas de gravidade — usadas na cor e na voz, para ficarem sempre coerentes
  var BANDS = [
    { max: 20, label: "leve", color: "#94A3B8" },             // não se pinta nem se diz (cinzento por precaução)
    { max: 50, label: "moderada", color: "#16A34A" },         // verde
    { max: 90, label: "acentuada", color: "#FACC15" },        // amarelo
    { max: 160, label: "muito acentuada", color: "#F97316" }, // laranja
    { max: Infinity, label: "em cotovelo", color: "#DC2626" } // vermelho, com contorno preto
  ];
  RC.CURVE_BANDS = BANDS;
  RC.curveBand = function (angle) {
    for (var i = 0; i < BANDS.length; i++) if (angle < BANDS[i].max) return BANDS[i];
    return BANDS[BANDS.length - 1];
  };
  // o que se diz em voz alta para cada banda (mais natural do que o nome da banda)
  var SPOKEN = ["Curva suave à {d}", "Curva à {d}", "Curva apertada à {d}", "Curva muito apertada à {d}, abranda", "Curva em cotovelo à {d}, abranda bem"];
  RC.curvePhrase = function (ev) {
    return SPOKEN[BANDS.indexOf(RC.curveBand(ev.angle))].replace("{d}", ev.sign > 0 ? "direita" : "esquerda");
  };

  /* ---------- Números de 1 a 6 (modo "Números", o de origem) ----------
     1 = a mais aberta, 6 = a mais fechada. Cada banda de cor divide-se em dois números (o laranja e o vermelho
     ficam com um), por isso a cor no mapa é a mesma nos dois modos:
       verde 1 (20–35°) 2 (35–50°) · amarelo 3 (50–70°) 4 (70–90°) · laranja 5 (90–160°) · vermelho 6 (≥ 160°)
     Nomes próprios: "gancho" (≥ 150° e raio < 30 m) e "esquadria" (70–110° e raio < 15 m, como uma esquina).
     "aperta"/"abre": a segunda metade da curva é bem mais fechada/aberta do que a primeira. */
  var GRADE_MAX = [20, 35, 50, 70, 90, 160];
  RC.curveGrade = function (angle) {
    for (var g = 0; g < GRADE_MAX.length; g++) if (angle < GRADE_MAX[g]) return g;
    return 6;
  };
  RC.curveNumbers = function () { return RC.settings.curveNotes !== "simple"; };
  function side(ev) { return ev.sign > 0 ? "direita" : "esquerda"; }
  function oneCall(ev) {
    if (ev.kind === "hairpin") return "gancho à " + side(ev);
    if (ev.kind === "square") return "esquadria à " + side(ev);
    return side(ev) + " " + RC.curveGrade(ev.angle) + (ev.mod === "tight" ? " aperta" : ev.mod === "open" ? " abre" : "");
  }
  RC.curveCall = oneCall;
  /* O que a voz diz para uma curva (e a seguinte, se vier logo a seguir). Devolve { text, both }.
     Números: "Direita 4 aperta, para esquerda 3" (< 15 m de reta), "Direita 3 e esquerda 2" (< 50 m),
     "Direita 3, 80 metros, esquerda 4" (< 120 m). Simples: como sempre ("… e logo a seguir, …"). */
  RC.curveSay = function (ev, nx) {
    var gap = nx ? Math.max(0, nx.distAlong - (ev.endAlong != null ? ev.endAlong : ev.distAlong)) : Infinity;
    var chain = !!nx && RC.curveGrade(nx.angle) > 0 && gap < 120;
    if (!RC.curveNumbers()) {
      chain = !!nx && RC.curveGrade(nx.angle) > 0 && nx.distAlong - ev.distAlong < 120;
      return { text: RC.curvePhrase(ev) + (chain ? ", e logo a seguir, " + RC.curvePhrase(nx).toLowerCase() : ""), both: !!chain };
    }
    var t = oneCall(ev);
    if (chain) t += gap < 15 ? ", para " + oneCall(nx) : gap < 50 ? " e " + oneCall(nx) : ", " + Math.round(gap / 10) * 10 + " metros, " + oneCall(nx);
    return { text: t.charAt(0).toUpperCase() + t.slice(1), both: !!chain };
  };

  /* ---------- Curvas ----------
     Duas janelas de medição (15 m e 45 m) servem para ENCONTRAR onde começa e acaba cada curva.
     A gravidade é o ângulo TOTAL que a estrada vira do início ao fim (como na bússola).
     As rotundas (que a OSRM identifica) não contam como curvas. */
  RC.analyseCurves = function (coords, rawRoute) {
    var n = coords.length, cum = RC.cumDist(coords), total = cum[n - 1];
    var bearingOf = RC.bearingOf;

    var roundaboutDists = [];
    if (rawRoute && rawRoute.legs) {
      var grid = RC.SpatialGrid(coords, 60);
      rawRoute.legs.forEach(function (leg) {
        (leg.steps || []).forEach(function (step) {
          var t = step.maneuver && step.maneuver.type;
          if (t === "roundabout" || t === "rotary" || t === "roundabout turn" || t === "exit roundabout" || t === "exit rotary") {
            var hit = grid.near([step.maneuver.location[1], step.maneuver.location[0]], 60);
            if (hit) roundaboutDists.push(cum[hit.i]);
          }
        });
      });
    }
    function nearRoundabout(d) { return roundaboutDists.some(function (rd) { return Math.abs(rd - d) < 40; }); }

    function makeWindow(W) {
      var bIdx = 0, fIdx = 0;
      function interp(k, target) {
        var segLen = cum[k + 1] - cum[k], t = segLen > 0 ? (target - cum[k]) / segLen : 0;
        return [coords[k][0] + (coords[k + 1][0] - coords[k][0]) * t, coords[k][1] + (coords[k + 1][1] - coords[k][1]) * t];
      }
      return {
        back: function (i) {
          var target = cum[i] - W;
          if (target <= 0) return coords[0];
          while (bIdx < n - 1 && cum[bIdx + 1] < target) bIdx++;
          return interp(bIdx, target);
        },
        fwd: function (i) {
          var target = cum[i] + W;
          if (target >= total) return coords[n - 1];
          while (fIdx < n - 1 && cum[fIdx + 1] < target) fIdx++;
          return interp(fIdx, target);
        }
      };
    }
    // a de 100 m apanha as curvas longas e abertas (ex.: 90° com 200 m de raio), que nas outras viram pouco
    var wS = makeWindow(15), wL = makeWindow(45), wX = makeWindow(100);
    var vAngle = new Float32Array(n), vSigned = new Float32Array(n), turn = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var isRb = nearRoundabout(cum[i]);
      var dS = RC.angleDiff(bearingOf(wS.back(i), coords[i]), bearingOf(coords[i], wS.fwd(i)));
      var dL = RC.angleDiff(bearingOf(wL.back(i), coords[i]), bearingOf(coords[i], wL.fwd(i)));
      if (isRb) continue;
      var d = Math.abs(dL) > Math.abs(dS) ? dL : dS;
      var dX = RC.angleDiff(bearingOf(wX.back(i), coords[i]), bearingOf(coords[i], wX.fwd(i)));
      if (Math.abs(dX) >= 25 && Math.abs(dX) > Math.abs(d)) d = dX;
      vSigned[i] = d; vAngle[i] = Math.abs(d);
      if (i > 0 && i < n - 1 && cum[i] - cum[i - 1] >= 0.5 && cum[i + 1] - cum[i] >= 0.5)
        turn[i] = RC.angleDiff(bearingOf(coords[i - 1], coords[i]), bearingOf(coords[i], coords[i + 1]));
    }

    var ON = 15, GAP = 15, runs = [], score = 0, counts = [0, 0, 0, 0, 0];
    function addCurve(start, end) {
      var tot = 0, first = -1, last = -1;
      for (var q = start; q <= end; q++) { tot += turn[q]; if (Math.abs(turn[q]) > 2) { if (first < 0) first = q; last = q; } }
      var absTot = Math.abs(tot);
      var coreLen = (first >= 0 && last > first) ? cum[last] - cum[first] : 0;
      var radius = absTot > 0 ? coreLen / RC.toRad(absTot) : Infinity;
      // a gravidade é o ângulo total, mas uma curva de raio grande faz-se depressa: no máximo "moderada"
      // (raio ≥ 150 m) ou "acentuada" (80–150 m)
      var sev = radius >= 150 ? Math.min(absTot, 45) : radius >= 80 ? Math.min(absTot, 89) : absTot;
      if (absTot < 12) return;
      if (first >= 0 && last > first) { start = first; end = last; } // pinta só a curva, não a reta antes/depois
      var ev = { startIdx: start, endIdx: end, distAlong: cum[first >= 0 ? first : start], endAlong: cum[end], len: coreLen,
        angle: sev, sign: tot >= 0 ? 1 : -1, radius: radius };
      // nomes próprios: gancho (volta para trás, apertado) e esquadria (esquina a ~90°, muito apertada)
      if (sev >= 150 && radius < 30) ev.kind = "hairpin";
      else if (sev >= 70 && sev < 110 && radius < 15) ev.kind = "square";
      // aperta / abre: compara a curvatura da primeira e da segunda metade (só em curvas com ≥ 40 m e ≥ 35°)
      if (!ev.kind && sev >= 35 && coreLen >= 40) {
        var mid = cum[first] + coreLen / 2, a1 = 0, a2 = 0;
        for (var qm = first; qm <= last; qm++) { if (cum[qm] < mid) a1 += turn[qm]; else a2 += turn[qm]; }
        a1 = Math.abs(a1); a2 = Math.abs(a2);
        if (a2 >= 1.8 * a1 && a2 - a1 >= 20) ev.mod = "tight";
        else if (a1 >= 1.8 * a2 && a1 - a2 >= 20) ev.mod = "open";
      }
      runs.push(ev);
      var bi = BANDS.indexOf(RC.curveBand(sev));
      counts[bi]++;
      if (bi > 0) score += sev; // as leves não contam para "sinuosa"
    }
    i = 0;
    while (i < n) {
      if (vAngle[i] < ON) { i++; continue; }
      var pos = vSigned[i] >= 0, start = i, end = i, j = i + 1;
      while (j < n) {
        if (vAngle[j] >= ON * 0.5 && (vSigned[j] >= 0) === pos) { end = j; j++; }
        else if (cum[j] - cum[end] < GAP && j + 1 < n && vAngle[j + 1] >= ON * 0.5 && (vSigned[j + 1] >= 0) === pos) j++;
        else break;
      }
      /* Duas curvas para o mesmo lado com uma reta pelo meio (≥ 35 m sem a estrada virar) eram vistas como
         UMA só (a janela de 45 m "colava-as"). Agora separa-as nessa reta, desde que cada parte vire
         pelo menos 12° (senão é uma curva longa e aberta, e fica inteira); com 20–35 m de reta, só se as duas
         forem fortes (≥ 45°). */
      var pieces = [[start, end]];
      var act = [];
      for (var q0 = start; q0 <= end; q0++) if (Math.abs(turn[q0]) > 2) act.push(q0);
      // espaçamento normal entre pontos da curva: uma "reta" tem de ser bem maior do que isso (uma curva
      // desenhada com poucos pontos, de 25 em 25 m, não é várias curvas)
      var sp = [];
      for (var a1 = 1; a1 < act.length; a1++) sp.push(cum[act[a1]] - cum[act[a1 - 1]]);
      sp.sort(function (x, y) { return x - y; });
      var med = sp.length ? sp[sp.length >> 1] : 0;
      for (var a2 = act.length - 1; a2 > 0; a2--) {
        var qa = act[a2 - 1], qb = act[a2];
        var gap = cum[qb] - cum[qa];
        if (gap < 20 || gap < med * 2) continue;
        var cur = pieces[0], sumA = 0, sumB = 0;
        for (var q1 = cur[0]; q1 <= qa; q1++) sumA += turn[q1];
        for (var q2 = qb; q2 <= cur[1]; q2++) sumB += turn[q2];
        // reta ≥ 35 m entre duas curvas (≥ 12° cada), ou ≥ 20 m entre duas curvas fortes (≥ 45° cada)
        var need = gap >= 35 ? 12 : 45;
        if (Math.abs(sumA) >= need && Math.abs(sumB) >= need) { pieces.shift(); pieces.unshift([cur[0], qa], [qb, cur[1]]); }
      }
      pieces.forEach(function (pc) { addCurve(pc[0], pc[1]); });
      i = j;
    }
    return { cum: cum, total: total, events: runs, curveScore: score, counts: counts };
  };

  // texto curto com o número de curvas, para as opções de rota
  RC.curveSummary = function (meta) {
    var c = meta.counts, real = c[1] + c[2] + c[3] + c[4], sharp = c[3] + c[4];
    if (!real) return "quase sem curvas";
    var per10 = real / Math.max(1, meta.total / 10000);
    return real + (real === 1 ? " curva" : " curvas") + (sharp ? " (" + sharp + (sharp === 1 ? " forte)" : " fortes)") : "") + " · " + per10.toFixed(0) + " por 10 km";
  };

  /* ---------- Troços "ida e volta" ----------
     Procura sítios onde a rota sai de um ponto, anda entre 60 m e 4 km, e volta a menos de 25 m desse
     ponto PELO MESMO CAMINHO (pelo menos metade do troço de ida coincide com o de volta, a menos de 20 m).
     Ganchos de serra não contam: as duas pernas ficam afastadas. Um percurso circular também não.
     Também apanha os "laços" (volta a um quarteirão e passa outra vez no mesmo sítio), que também se cortam. */
  var STEP = 15;
  RC.findSpikes = function (coords) {
    var cum = RC.cumDist(coords), total = cum[cum.length - 1];
    if (total < 300) return [];
    var P = RC.resample(coords, STEP), m = P.length, maxPts = Math.min(4000, total * 0.35) / STEP;
    // laços: até 4 km e 25% da rota (numa volta circular que passa duas vezes na mesma vila, nunca corta metade da volta)
    var maxPocket = Math.min(4000, total * 0.25) / STEP;
    var cell = 30 / 111320, map = {};
    function key(p) { return Math.floor(p[0] / cell) + ":" + Math.floor(p[1] / cell); }
    P.forEach(function (p, idx) { var k = key(p); (map[k] || (map[k] = [])).push(idx); });
    function within(q, r, lo, hi) {
      var cy = Math.floor(q[0] / cell), cx = Math.floor(q[1] / cell), out = [];
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        var list = map[(cy + dy) + ":" + (cx + dx)];
        if (list) for (var t = 0; t < list.length; t++) {
          var k = list[t];
          if (k >= lo && k <= hi && RC.fastDist(q, P[k]) <= r) out.push(k);
        }
      }
      return out;
    }
    var spikes = [];
    for (var i = 0; i < m; i++) {
      var cands = within(P[i], 25, i + 4, i + maxPocket);
      if (!cands.length) continue;
      var j = Math.max.apply(null, cands);
      // confirma que é mesmo ida e volta pelo mesmo caminho
      var mid = Math.floor((i + j) / 2), checked = 0, hit = 0;
      for (var k = i + 1; k < mid; k += 2) {
        checked++;
        if (within(P[k], 20, mid, j).length) hit++;
      }
      if (checked && hit / checked >= 0.5 && j <= i + maxPts) {
        spikes.push({ from: i * STEP, to: Math.min(total, j * STEP), len: (j - i) * STEP });
        i = j;
      } else if ((j - i) * STEP >= 200 && i > 0 && j < m - 1) {
        /* "Laço": a rota dá uma volta a um quarteirão (ou a um bairro) e volta a passar no MESMO sítio, a
           seguir no mesmo sentido — como subir a avenida, virar, descer por outra rua e voltar à avenida.
           Não serve para nada: corta-se (segue em frente). Um cruzamento em "8" não conta (o sentido muda). */
        var hIn = RC.bearingOf(P[i - 1], P[i]), hOut = RC.bearingOf(P[j], P[j + 1]);
        if (Math.abs(RC.angleDiff(hIn, hOut)) < 60) {
          spikes.push({ from: i * STEP, to: Math.min(total, j * STEP), len: (j - i) * STEP, pocket: true });
          i = j;
        }
      }
    }
    return spikes;
  };

  /* Corta os "ida e volta" que ficam no meio da rota (a rota passa a seguir em frente), MAS SÓ os que
     passam por um ponto de passagem que a própria app pôs (vias: voltas, "pelos lados", desvios): esses
     são lixo nosso. Um ida e volta que o servidor escolheu sozinho é quase sempre por causa dos sinais
     (sentido proibido, proibido virar à esquerda → vai à rotunda e volta): cortá-lo mandava-te contra o
     sinal. Esses ficam como estão (a voz diz as viragens normalmente).
     Os do início ou do fim não se cortam (podes mesmo precisar de inverter a marcha) — ficam para aviso.
     Devolve { coords, removedM, fixed, remaining }. */
  RC.trimSpikes = function (coords, vias) {
    var spikes = RC.findSpikes(coords);
    if (!spikes.length) return { coords: coords, removedM: 0, fixed: 0, remaining: [], cuts: [] };
    var cum = RC.cumDist(coords), total = cum[cum.length - 1];
    var out = [], removed = 0, fixed = 0, remaining = [], idx = 0, cuts = [];
    function hasVia(s) {
      if (!vias || !vias.length) return false;
      for (var k = 0; k < coords.length; k++) {
        if (cum[k] < s.from - 30) continue;
        if (cum[k] > s.to + 30) break;
        for (var v = 0; v < vias.length; v++) if (RC.fastDist(coords[k], vias[v]) < 60) return true;
      }
      return false;
    }
    spikes.forEach(function (s) {
      // as idas e voltas no início/fim ficam (para aviso); no meio só se corta o que é nosso
      if (!s.pocket && (s.from < 150 || s.to > total - 150)) { remaining.push(s); return; }
      if (!hasVia(s)) return;
      var a = idx; while (a < cum.length - 1 && cum[a + 1] <= s.from) a++;
      var b = a; while (b < cum.length - 1 && cum[b] < s.to) b++;
      // as duas pontas têm de ficar juntas (o corte é uma linha reta entre elas)
      if (RC.fastDist(coords[a], coords[b]) > 50) return;
      for (var k = idx; k <= a; k++) out.push(coords[k]);
      idx = b;
      removed += cum[b] - cum[a];
      cuts.push({ from: cum[a], to: cum[b] });
      fixed++;
    });
    for (var k2 = idx; k2 < coords.length; k2++) out.push(coords[k2]);
    // posições dos avisos que ficaram, já na rota cortada
    if (fixed && remaining.length) {
      var newCum = RC.cumDist(out), newTotal = newCum[newCum.length - 1];
      remaining = remaining.map(function (s) { return s.from < 150 ? s : { from: newTotal - (total - s.from), to: newTotal - (total - s.to), len: s.len }; });
    }
    return { coords: out, removedM: removed, fixed: fixed, remaining: remaining, cuts: cuts };
  };
})(window.RC);
