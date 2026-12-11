/* speedlimit.js — limite de velocidade da estrada onde vais.
   Os limites vêm do OpenStreetMap (data/speed/, gerado por tools/build_data.py). A app procura a estrada
   mais próxima que vai no mesmo sentido que tu e mostra o limite num sinal pequeno ao lado da velocidade.
   Passar o limite só pinta os km/h a vermelho: sem avisos de voz.
   Num controlo de velocidade média mostra também a tua média (Ø), a vermelho se estiver acima.
   Onde o OpenStreetMap não tem limite, usa o da TomTom (Snap to Roads): ao começar uma rota pede os limites
   ao longo dela (um pedido por cada 90 km; num recálculo só a parte que ainda não tinha). */
"use strict";
(function (RC) {
  var S = RC.settings, cache = {}, CELL = 40 / 111320;
  var limit = null, limitAt = 0, curKey = null, curGrid = null, ttGrid = {}, ttN = 0;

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

  /* ---------- TomTom: limites ao longo da rota ---------- */
  function addTT(a, b, v) {
    var seg = [a, b, v, v], n = Math.max(1, Math.ceil(RC.fastDist(a, b) / 30)), seen = {};
    for (var k = 0; k <= n; k++) {
      var t = k / n, key = Math.floor((a[0] + (b[0] - a[0]) * t) / CELL) + ":" + Math.floor((a[1] + (b[1] - a[1]) * t) / CELL);
      if (!seen[key]) { seen[key] = 1; (ttGrid[key] || (ttGrid[key] = [])).push(seg); }
    }
    ttN++;
  }
  function ttCovered(p) { return lookup(ttGrid, p, null) != null; }
  function setRoute(coords) {
    if (!RC.tomtom || !RC.tomtom.on() || !coords || coords.length < 2 || ttN > 60000) return;
    var pts = RC.resample(coords, 60), chunks = [], cur = [];
    // só os pedaços que ainda não têm limite da TomTom; cada pedido até ~90 km (o máximo são 100 km)
    pts.forEach(function (p, i) {
      var need = i % 5 ? null : !ttCovered(p);
      if (need === false && cur.length) { if (cur.length > 4) chunks.push(cur); cur = []; return; }
      if (need === false) return;
      cur.push(p);
      if (cur.length >= 1500) { chunks.push(cur); cur = [p]; }
    });
    if (cur.length > 4) chunks.push(cur);
    var fields = "{route{geometry{coordinates},properties{speedLimits{value,unit}}}}";
    chunks.slice(0, 6).forEach(function (ch) {
      var body = { points: ch.map(function (p) { return { type: "Feature", geometry: { type: "Point", coordinates: [+p[1].toFixed(6), +p[0].toFixed(6)] } }; }) };
      RC.tomtom.get("https://api.tomtom.com/snapToRoads/1?fields=" + encodeURIComponent(fields) + "&vehicleType=PassengerCar&measurementSystem=metric",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 20000).then(function (d) {
        (d && d.route || []).forEach(function (f) {
          var v = f.properties && f.properties.speedLimits && f.properties.speedLimits.value, c = f.geometry && f.geometry.coordinates;
          if (!v || !c || c.length < 2 || (f.properties.speedLimits.unit && f.properties.speedLimits.unit !== "kmph")) return;
          for (var i = 1; i < c.length; i++) addTT([c[i - 1][1], c[i - 1][0]], [c[i][1], c[i][0]], Math.round(v));
        });
      });
    });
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
    var hd = kmh >= 8 ? heading : null;
    // OpenStreetMap primeiro; onde não tem, a TomTom
    function tt() { return ttN ? lookup(ttGrid, latlng, hd) : null; }
    RC.poi.index().then(function (idx) {
      if (!idx || !idx.speed) { setLimit(tt()); return; }
      var key = Math.floor(latlng[0] / idx.tile) + "_" + Math.floor(latlng[1] / idx.tile);
      if (!idx.speed[key]) { setLimit(tt()); return; }
      if (key !== curKey) { curKey = key; curGrid = null; loadTile(key).then(function (g) { if (curKey === key) curGrid = g; }); }
      if (!curGrid) { var v0 = tt(); if (v0) setLimit(v0); return; }
      setLimit(lookup(curGrid, latlng, hd) || tt());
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

  RC.speedLimit = { onPosition: onPosition, paint: paint, lookup: lookup, loadTile: loadTile, setRoute: setRoute, _tt: function () { return ttN; } };
})(window.RC);
