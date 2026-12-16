/* turns.js — indicações de mudança de direção ("vira à direita", "na rotunda, segunda saída").
   Vêm dos passos da OSRM; cada indicação fica com a distância ao longo da rota (já com os troços
   "ida e volta" cortados, para não mandar virar para uma rua que foi tirada). */
"use strict";
(function (RC) {
  var ORD = ["", "primeira", "segunda", "terceira", "quarta", "quinta", "sexta", "sétima", "oitava"];
  var DIRS = {
    "right": ["vira à direita", "↱"], "left": ["vira à esquerda", "↰"],
    "slight right": ["vira ligeiramente à direita", "↗"], "slight left": ["vira ligeiramente à esquerda", "↖"],
    "sharp right": ["vira apertado à direita", "↱"], "sharp left": ["vira apertado à esquerda", "↰"],
    "uturn": ["faz inversão de marcha", "↶"], "straight": ["segue em frente", "↑"]
  };

  // "para a N247", "para o IC19", "para Sintra"
  function toName(st) {
    var dest = st.destinations ? st.destinations.split(":").pop().split(",")[0].trim() : "";
    var n = (st.ref || "").split(";")[0].trim() || st.name || "";
    if (dest) return "em direção a " + dest;
    if (!n) return "";
    if (/^(I[CP]\d|Largo|Caminho|Beco|Bairro)/i.test(n)) return "para o " + n;
    if (/^(Rua|Avenida|Estrada|Travessa|Praça|Alameda|Calçada|Rotunda|Autoestrada|Variante|Via|Circular|E?N\d|A\d|R\d|M\d|ER\d|EM\d)/i.test(n)) return "para a " + n;
    return "para " + n;
  }

  // texto de um passo, ou null se não for preciso dizer nada
  function phrase(st) {
    var m = st.maneuver || {}, type = m.type, mod = m.modifier || "straight", where = toName(st);
    var d = DIRS[mod] || DIRS.straight;
    if (type === "depart" || type === "arrive" || type === "exit roundabout" || type === "exit rotary" || type === "notification") return null;
    if (type === "roundabout" || type === "rotary") {
      var ex = m.exit || 1;
      return { say: "Na rotunda, sai na " + (ORD[ex] || ex + "ª") + " saída" + (where ? ", " + where : ""), icon: "⟳" + ex };
    }
    if ((type === "new name" || type === "continue" || type === "use lane") && /straight|slight/.test(mod)) return null;
    if (type === "fork") return { say: "No cruzamento em Y, mantém-te à " + (/left/.test(mod) ? "esquerda" : "direita") + (where ? ", " + where : ""), icon: /left/.test(mod) ? "↖" : "↗" };
    if (type === "off ramp") {
      // número da saída (OSRM "exits": "7" ou "7;8"), como nas placas
      var num = st.exits ? String(st.exits).split(";")[0].trim() : "";
      return { say: "Apanha a saída " + (num ? num + " " : "") + "à " + (/left/.test(mod) ? "esquerda" : "direita") + (where ? ", " + where : ""), icon: /left/.test(mod) ? "↖" : "↗" };
    }
    if (type === "on ramp" || type === "merge") return { say: "Entra na via" + (where ? " " + where.replace(/^para /, "").replace(/^(a|o) /, "") : ""), icon: "↑" };
    if (mod === "straight") return null;
    return { say: d[0].charAt(0).toUpperCase() + d[0].slice(1) + (where ? " " + where : ""), icon: d[1] };
  }

  /* raw: rota da OSRM; coords: geometria ORIGINAL (antes de cortar); cuts: troços cortados [{from,to}] (metros na original) */
  /* Rotunda: para onde sais, medido na própria rota (graus, + = direita, 0 = em frente). O rumo antes de entrar
     comparado com o rumo depois de sair; a saída é onde a estrada deixa de curvar (25 m quase direitos). */
  function idxAt(cum, d) { var lo = 0, hi = cum.length - 1; while (lo < hi) { var m = (lo + hi) >> 1; if (cum[m] < d) lo = m + 1; else hi = m; } return lo; }
  function bearAt(coords, cum, d0, d1) {
    var i = idxAt(cum, d0), j = idxAt(cum, d1);
    if (j <= i) j = Math.min(i + 1, coords.length - 1);
    return i === j ? null : RC.bearingOf(coords[i], coords[j]);
  }
  function exitAngle(coords, cum, k) {
    var a = cum[k], end = cum[cum.length - 1];
    if (a < 20 || a > end - 60) return null;
    var before = bearAt(coords, cum, a - 35, a);
    for (var d = a + 15; d < a + 300 && d < end - 40; d += 5) {
      var b1 = bearAt(coords, cum, d, d + 12), b2 = bearAt(coords, cum, d + 12, d + 25);
      if (b1 == null || b2 == null) continue;
      if (Math.abs(RC.angleDiff(b1, b2)) < 12) {
        var after = bearAt(coords, cum, d, d + 30);
        return before == null || after == null ? null : Math.round(RC.angleDiff(before, after));
      }
    }
    return null;
  }

  function build(raw, coords, cuts) {
    if (!raw || !raw.legs) return [];
    cuts = cuts || [];
    var cum = RC.cumDist(coords), n = coords.length, last = 0, out = [];
    raw.legs.forEach(function (leg) {
      (leg.steps || []).forEach(function (st) {
        var loc = st.maneuver && st.maneuver.location;
        if (!loc) return;
        var q = [loc[1], loc[0]], best = -1, bd = 40;
        for (var i = last; i < n; i++) {
          var dd = RC.fastDist(q, coords[i]);
          if (dd < bd) { bd = dd; best = i; if (dd < 1) break; }
          else if (best >= 0 && cum[i] - cum[best] > 300) break;
        }
        if (best < 0) return;
        last = best;
        var a = cum[best];
        // passos dentro (ou na ponta) de um troço cortado: a rota já não passa por lá
        if (cuts.some(function (c) { return a > c.from - 25 && a < c.to + 25; })) return;
        var ph = phrase(st);
        if (!ph) return;
        var shift = cuts.reduce(function (s, c) { return c.to < a ? s + (c.to - c.from) : s; }, 0);
        // exit: saída de autoestrada / bifurcação (o zoom aproxima antes, para se perceber qual é a saída)
        out.push({ along: a - shift, say: ph.say, icon: ph.icon, ang: /^⟳/.test(ph.icon) ? exitAngle(coords, cum, best) : undefined, name: (st.ref || st.name || "").split(";")[0], exit: /^(off ramp|fork)$/.test(st.maneuver.type) });
      });
    });
    return out;
  }

  /* Estrada em que se vai em cada troço da rota: [{along, ref, name}] (ref "A1", name "Autoestrada do Norte").
     Serve para mostrar no ecrã em que estrada estás. */
  function roads(raw, coords, cuts) {
    if (!raw || !raw.legs) return [];
    cuts = cuts || [];
    var cum = RC.cumDist(coords), n = coords.length, last = 0, out = [];
    raw.legs.forEach(function (leg) {
      (leg.steps || []).forEach(function (st) {
        var loc = st.maneuver && st.maneuver.location;
        if (!loc || (st.maneuver.type === "arrive")) return;
        var q = [loc[1], loc[0]], best = -1, bd = 60;
        for (var i = last; i < n; i++) {
          var dd = RC.fastDist(q, coords[i]);
          if (dd < bd) { bd = dd; best = i; if (dd < 1) break; }
          else if (best >= 0 && cum[i] - cum[best] > 300) break;
        }
        if (best < 0) return;
        last = best;
        var a = cum[best];
        if (cuts.some(function (c) { return a > c.from - 25 && a < c.to + 25; })) return;
        var shift = cuts.reduce(function (s, c) { return c.to < a ? s + (c.to - c.from) : s; }, 0);
        var ref = (st.ref || "").split(";")[0].trim().replace(/^([A-Z]+)\s+(\d)/, "$1$2");
        var name = (st.name || "").trim();
        if (st.mode === "ferry") { ref = ""; name = name || "Ferry"; }
        out.push({ along: a - shift, ref: ref, name: name === ref ? "" : name });
      });
    });
    return out;
  }

  RC.turns = { build: build, phrase: phrase, roads: roads };
})(window.RC);
