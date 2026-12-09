/* trips.js — gravar as voltas e ficheiros GPX.
   Grava sozinho quando passas dos 15 km/h e fecha a volta depois de 10 minutos parado.
   Guarda: percurso, km, tempo em andamento, velocidade média e máxima, inclinação máxima de cada lado.
   GPX: exportar uma volta ou a rota ativa; importar um GPX (trilho → segue-o tal e qual;
   poucos pontos → calcula o caminho por eles; só pontos soltos → favoritos). */
"use strict";
(function (RC) {
  var S = RC.settings, cur = null, lastPt = null, lastMove = 0, lastSave = 0, viewLayer = null;

  /* ---------- Gravação ---------- */
  function newTrip(t) { return { id: "t" + t, start: t, end: t, pts: [], km: 0, moving: 0, vmax: 0, leanL: 0, leanR: 0 }; }
  function persist() { if (cur) RC.db.set("kv", "currentTrip", cur).catch(function () {}); }
  function finish() {
    var t = cur; cur = null; lastPt = null;
    RC.$("rec-dot").classList.remove("show");
    RC.db.del("kv", "currentTrip").catch(function () {});
    if (!t || t.km < 1) return;
    RC.db.set("trips", t.id, t).then(function () { RC.toast("⏺ Volta gravada: " + t.km.toFixed(1).replace(".", ",") + " km", 3500); }).catch(function () {});
  }

  function onPosition(latlng, kmh, acc) {
    if (S.recordTrips === false) return;
    var now = Date.now();
    if (!cur) {
      if (kmh < 15 || acc > 40) return;
      cur = newTrip(now);
      RC.$("rec-dot").classList.add("show");
    }
    if (kmh >= 3) lastMove = now;
    if (now - lastMove > 10 * 60000) { finish(); return; } // 10 min parado: volta terminada
    if (acc > 40) return;
    var lean = RC.lean.value();
    if (lean !== null && kmh > 15) { cur.leanR = Math.max(cur.leanR, lean); cur.leanL = Math.max(cur.leanL, -lean); }
    cur.vmax = Math.max(cur.vmax, kmh);
    if (lastPt) {
      var d = RC.fastDist([lastPt[0], lastPt[1]], latlng), dt = (now - lastPt[2]) / 1000;
      if (d > 800) { lastPt = [latlng[0], latlng[1], now]; return; } // salto do GPS
      if (d < 20 && dt < 10) return;
      cur.km += d / 1000;
      if (kmh >= 3 && dt < 120) cur.moving += dt;
    }
    lastPt = [latlng[0], latlng[1], now];
    cur.pts.push([+latlng[0].toFixed(6), +latlng[1].toFixed(6), Math.round(now / 1000), Math.round(kmh), lean === null ? null : Math.round(lean)]);
    cur.end = now;
    if (now - lastSave > 60000) { lastSave = now; persist(); }
  }

  /* ---------- GPX ---------- */
  function toGPX(name, pts) {
    var x = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Rota Curva" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>' +
      RC.escHtml(name) + "</name><trkseg>\n";
    pts.forEach(function (p) {
      x += '<trkpt lat="' + p[0] + '" lon="' + p[1] + '">' + (p[2] ? "<time>" + new Date(p[2] * 1000).toISOString() + "</time>" : "") + "</trkpt>\n";
    });
    return x + "</trkseg></trk>\n</gpx>\n";
  }
  function fileName(s) { return RC.norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "rota"; }
  function exportRoute() {
    var p = RC.nav.progress();
    if (!p) { RC.toast("Não há nenhuma rota ativa para exportar."); return; }
    RC.download(fileName(p.target.label) + ".gpx", toGPX(p.target.label, p.coords.map(function (c) { return [+c[0].toFixed(6), +c[1].toFixed(6)]; })), "application/gpx+xml");
  }

  function parseGPX(text) {
    var doc = new DOMParser().parseFromString(text, "application/xml");
    function pts(sel) { return Array.prototype.map.call(doc.getElementsByTagName(sel), function (n) { return [+n.getAttribute("lat"), +n.getAttribute("lon"), (n.getElementsByTagName("name")[0] || {}).textContent || ""]; }).filter(function (p) { return isFinite(p[0]) && isFinite(p[1]); }); }
    var nameEl = doc.querySelector("trk > name, rte > name, metadata > name");
    return { name: nameEl ? nameEl.textContent.trim() : "", track: pts("trkpt"), route: pts("rtept"), wpts: pts("wpt") };
  }
  function importGPX() {
    RC.pickFile(".gpx,application/gpx+xml,application/xml,text/xml").then(function (f) {
      if (!f) return;
      var g;
      try { g = parseGPX(f.text); } catch (e) { RC.toast("Este ficheiro não parece um GPX válido."); return; }
      var line = g.track.length >= 2 ? g.track : g.route, name = g.name || f.name.replace(/\.gpx$/i, "");
      RC.ui.closeAll();
      if (line.length >= 2) {
        var coords = line.map(function (p) { return [p[0], p[1]]; });
        var cum = RC.cumDist(coords), total = cum[cum.length - 1];
        var dense = coords.length >= 100 || total / coords.length < 300;
        var job = dense ? RC.candidateFromCoords(coords)
          : RC.routeThrough(coords); // poucos pontos: calcula o caminho por eles
        RC.$("search-label").textContent = "A abrir " + name + "…";
        job.then(function (c) {
          if (!c) { RC.toast("Não consegui abrir este percurso."); return; }
          RC.nav.start(c, { dest: coords[coords.length - 1], label: name, mode: "gpx" });
        });
        return;
      }
      if (g.wpts.length) {
        if (!window.confirm("Este GPX só tem " + g.wpts.length + " pontos soltos. Guardar nos favoritos?")) return;
        g.wpts.forEach(function (p, i) { RC.favorites.add(p[2] || name + " " + (i + 1), [p[0], p[1]]); });
        RC.toast("★ " + g.wpts.length + " favoritos importados.");
        return;
      }
      RC.toast("Não encontrei nenhum percurso nem pontos neste ficheiro.");
    });
  }

  /* ---------- Lista de voltas ---------- */
  function fmtDate(t) { var d = new Date(t); return d.toLocaleDateString("pt-PT", { day: "numeric", month: "short" }) + " · " + d.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }); }
  // ver no mapa; "‹ Voltar" lá em cima (ou o voltar do Android) volta ao painel de onde vieste
  function showTrip(t, from) {
    if (viewLayer) RC.map.removeLayer(viewLayer);
    var line = t.pts.map(function (p) { return [p[0], p[1]]; });
    viewLayer = L.polyline(line, { color: "#A78BFA", weight: 5, opacity: 0.9 }).addTo(RC.map);
    var lay = viewLayer;
    RC.ui.viewOnMap(from || "trips-sheet", from === "arrival-sheet" ? "resumo" : "voltas", function () {
      if (viewLayer === lay) { RC.map.removeLayer(lay); viewLayer = null; }
      RC.recenter();
    });
    RC.fitTemporarily(viewLayer.getBounds());
  }
  function renderList() {
    var el = RC.$("trips-list");
    el.innerHTML = '<div class="search-hint">A carregar…</div>';
    RC.db.all("trips").then(function (list) {
      list.sort(function (a, b) { return b.start - a.start; });
      if (!list.length) { el.innerHTML = '<div class="search-hint">Ainda não há voltas gravadas. Começam a gravar sozinhas quando passas dos 15 km/h.</div>'; return; }
      el.innerHTML = "";
      list.forEach(function (t) {
        var mov = Math.max(t.moving, 60), avg = t.km / (mov / 3600);
        var row = document.createElement("div");
        row.className = "trip-row";
        row.innerHTML = "<div class='trip-main'><b>" + fmtDate(t.start) + (t.dest ? " → " + RC.escHtml(t.dest) : "") + "</b><span>" + t.km.toFixed(1).replace(".", ",") + " km · " + RC.fmtDur(t.moving) +
          (t.moving >= 60 ? " · média " + Math.round(avg) : "") + " · máx " + Math.round(t.vmax) + " km/h" + (t.leanL || t.leanR ? " · incl. " + Math.round(t.leanL) + "°/" + Math.round(t.leanR) + "°" : "") + "</span></div>";
        [["🗺", "Ver no mapa", function () { showTrip(t); }],
         ["⤓", "GPX", function () { RC.download("volta-" + new Date(t.start).toISOString().slice(0, 10) + ".gpx", toGPX("Volta " + fmtDate(t.start), t.pts), "application/gpx+xml"); }],
         ["✕", "Apagar", function () { if (window.confirm("Apagar esta volta?")) RC.db.del("trips", t.id).then(renderList); }]].forEach(function (b) {
          var btn = document.createElement("button");
          btn.className = "trip-btn"; btn.textContent = b[0]; btn.title = b[1]; btn.setAttribute("aria-label", b[1]);
          btn.addEventListener("click", b[2]);
          row.appendChild(btn);
        });
        el.appendChild(row);
      });
    }).catch(function () { el.innerHTML = '<div class="search-hint">Este telemóvel não deixou guardar as voltas.</div>'; });
  }

  RC.trips = {
    onPosition: onPosition, renderList: renderList, importGPX: importGPX, exportRoute: exportRoute, toGPX: toGPX, parseGPX: parseGPX,
    clearView: function () { if (viewLayer) { RC.map.removeLayer(viewLayer); viewLayer = null; } },
    current: function () { return cur; },
    tag: function (label) { if (cur) cur.dest = label; },
    showLine: function (pts, title, from) { showTrip({ pts: pts, start: Date.now(), title: title }, from); },
    _finish: function () { finish(); },
    init: function () {
      // volta que ficou a meio (app fechada): continua se foi há pouco, senão guarda-a
      RC.db.get("kv", "currentTrip").then(function (t) {
        if (!t) return;
        if (Date.now() - t.end < 10 * 60000) { cur = t; lastMove = t.end; RC.$("rec-dot").classList.add("show"); }
        else { cur = t; finish(); }
      }).catch(function () {});
      window.addEventListener("pagehide", persist);
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") persist(); });
    }
  };
})(window.RC);
