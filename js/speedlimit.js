/* speedlimit.js — limite de velocidade da estrada onde vais.
   Os limites vêm do OpenStreetMap (data/speed/, gerado por tools/build_data.py). A app procura a estrada
   mais próxima que vai no mesmo sentido que tu e mostra o limite num sinal pequeno ao lado da velocidade.
   Passar o limite só pinta os km/h a vermelho: sem avisos de voz.
   Num controlo de velocidade média mostra também a tua média (Ø), a vermelho se estiver acima. */
"use strict";
(function (RC) {
  var S = RC.settings, cache = {}, CELL = 40 / 111320;
  var limit = null, limitAt = 0, curKey = null, curGrid = null;

  // cada zona: lista de troços [a, b, limite frente, limite trás] numa grelha de ~40 m
  function loadTile(key) {
    if (!cache[key]) cache[key] = RC.fetchJson("data/speed/" + key + ".json", null, 20000).then(function (d) {
      var grid = {};
      (d.w || []).forEach(function (enc) {
        var f = enc[0], b = enc[1], la = enc[2], lo = enc[3], prev = [la / 1e5, lo / 1e5];
        for (var i = 4; i + 1 < enc.length; i += 2) {
          la += enc[i]; lo += enc[i + 1];
          var cur = [la / 1e5, lo / 1e5], seg = [prev, cur, f, b];
          // regista o troço em todas as células por onde passa
          var n = Math.max(1, Math.ceil(RC.fastDist(prev, cur) / 30));
          var seen = {};
          for (var k = 0; k <= n; k++) {
            var t = k / n, key2 = Math.floor((prev[0] + (cur[0] - prev[0]) * t) / CELL) + ":" + Math.floor((prev[1] + (cur[1] - prev[1]) * t) / CELL);
            if (!seen[key2]) { seen[key2] = 1; (grid[key2] || (grid[key2] = [])).push(seg); }
          }
          prev = cur;
        }
      });
      return grid;
    }).catch(function () { delete cache[key]; return null; });
    return cache[key];
  }

  function distToSeg(p, a, b) {
    var c = Math.cos(RC.toRad(p[0])), ax = (a[1] - p[1]) * c, ay = a[0] - p[0], bx = (b[1] - p[1]) * c, by = b[0] - p[0];
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
    var x = ax + dx * t, y = ay + dy * t;
    return Math.sqrt(x * x + y * y) * 111320;
  }

  // limite da estrada em que vais (null se não se souber)
  function lookup(grid, p, heading) {
    var cy = Math.floor(p[0] / CELL), cx = Math.floor(p[1] / CELL), best = null, bd = 18;
    for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
      var list = grid[(cy + dy) + ":" + (cx + dx)];
      if (!list) continue;
      for (var i = 0; i < list.length; i++) {
        var s = list[i], d = distToSeg(p, s[0], s[1]);
        if (d >= bd) continue;
        var v = null;
        if (heading === null) v = s[2] || s[3];
        else {
          var brg = RC.bearingOf(s[0], s[1]);
          if (Math.abs(RC.angleDiff(heading, brg)) < 40) v = s[2];
          else if (Math.abs(RC.angleDiff(heading, brg + 180)) < 40) v = s[3];
        }
        if (v) { bd = d; best = v; }
      }
    }
    return best;
  }

  function paint(kmh) {
    var st = RC.state, sign = RC.$("limit-sign"), val = RC.$("speed-val"), avg = RC.$("avg-badge");
    var show = S.limitOn !== false;
    var lim = show ? st.limit : null;
    sign.textContent = lim || "";
    sign.classList.toggle("show", !!lim);
    val.classList.toggle("over", !!lim && kmh > lim + 2);
    if (st.sectionAvg != null) {
      avg.textContent = "Ø " + Math.round(st.sectionAvg);
      avg.classList.add("show");
      avg.classList.toggle("over", !!st.sectionLimit && st.sectionAvg > st.sectionLimit);
    } else avg.classList.remove("show");
  }

  function onPosition(latlng, kmh, heading) {
    var st = RC.state;
    RC.poi.index().then(function (idx) {
      if (!idx || !idx.speed) return;
      var key = Math.floor(latlng[0] / idx.tile) + "_" + Math.floor(latlng[1] / idx.tile);
      if (!idx.speed[key]) { setLimit(null); return; }
      if (key !== curKey) { curKey = key; curGrid = null; loadTile(key).then(function (g) { if (curKey === key) curGrid = g; }); }
      if (!curGrid) return;
      setLimit(lookup(curGrid, latlng, kmh >= 8 ? heading : null));
    });
    function setLimit(v) {
      // sem estrada conhecida por um momento (cruzamento, GPS): mantém o último limite 6 s
      if (v) { limit = v; limitAt = Date.now(); }
      else if (Date.now() - limitAt > 6000) limit = null;
      st.limit = limit;
      paint(kmh);
    }
    paint(kmh);
  }

  RC.speedLimit = { onPosition: onPosition, paint: paint, lookup: lookup, loadTile: loadTile };
})(window.RC);
