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
    keep(t);
  }
  function keep(t) {
    if (!t || t.km < 1) return;
    RC.db.set("trips", t.id, t).then(function () { toLockDown(t); RC.toast("⏺ Volta gravada: " + t.km.toFixed(1).replace(".", ",") + " km", 3500); }).catch(function () {});
  }

  /* LOCK Down (outra app do David): cada viagem de mota guardada no diário dá pontos lá (o LOCK Down decide:
     300 por hora em andamento). Na app Android com o LOCK Down, ou noutro dispositivo ligado pelo código do LOCK Down
     (ldlink.js); só com "Dar pontos" ligado nas Definições, porque o
     telemóvel não distingue a mota do carro. Só contam viagens que começaram depois de ligar (S.lockdownSince). */
  // minutos que contam para o LOCK Down (0 = não conta): em andamento, sem as paragens longas das viagens com rota
  function ldMinutes(t) {
    if (!RC.ldlink.can() || !S.lockdownOn || !t || !t.end || t.moving < 60 || t.start < (S.lockdownSince || Infinity)) return 0;
    return Math.max(0, Math.floor((t.moving - (t.stopped || 0) / 1000) / 60));
  }
  // pontos que a viagem dá no LOCK Down (300 por hora, as regras do LOCK Down), para o resumo no fim
  function ldPoints(t) { return ldMinutes(t) * 5; }
  function toLockDown(t) {
    var m = ldMinutes(t);
    if (m < 1) return;
    var o = { id: t.id, inicio: t.start, fim: t.end, minutos: m };
    if (t.km >= 1) o.km = +t.km.toFixed(2); // as viagens "sem a app" não têm km
    ldSend(o, 0);
  }
  /* o LOCK Down pode abrir os avisos dele por cima ao receber a viagem: com o resumo da chegada aberto espera
     que o feches (no máximo 15 min), para os números da viagem não desaparecerem */
  function ldSend(o, n) {
    var sh = document.getElementById("arrival-sheet");
    if (sh && sh.classList.contains("open") && n < 45) { setTimeout(function () { ldSend(o, n + 1); }, 20000); return; }
    RC.ldlink.send(o); // neste telemóvel: ligação local; noutro: pelo relé cifrado (ldlink.js)
  }

  function onPosition(latlng, kmh, acc) {
    if (S.recordTrips === false) return;
    var now = Date.now();
    if (!cur) {
      if (kmh < 15 || acc > 40) return;
      cur = newTrip(now);
      RC.$("rec-dot").classList.add("show");
      if (RC.navBackground) RC.navBackground.askNotify(); // pergunta uma vez se pode deixar a notificação de voltar
    }
    if (kmh >= 6) lastMove = now; // parado o GPS ainda "anda" 2-4 km/h: isso não pode impedir a volta de fechar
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
        RC.confirm("Este GPX só tem " + g.wpts.length + " pontos soltos. Guardar nos favoritos?", { ok: "Guardar" }).then(function (ok) {
          if (!ok) return;
          g.wpts.forEach(function (p, i) { RC.favorites.add(p[2] || name + " " + (i + 1), [p[0], p[1]]); });
          RC.toast("★ " + g.wpts.length + " favoritos importados.");
        });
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
    var lay = viewLayer, before = RC.holdView();
    RC.ui.viewOnMap(from || "trips-sheet", from === "arrival-sheet" ? "resumo" : from === "tripd-sheet" ? "volta" : "voltas", function () {
      if (viewLayer === lay) { RC.map.removeLayer(lay); viewLayer = null; }
      RC.backToView(before);
    });
    RC.fitTemporarily(viewLayer.getBounds());
  }
  /* ---------- Dados de uma volta (tocar na volta da lista) ----------
     As voltas ficam guardadas no telemóvel (IndexedDB) até as apagares; só se perdem se limpares os
     dados do site/da app no Chrome. */
  function again(t, reverse) {
    var coords = (t.pts || []).map(function (p) { return [p[0], p[1]]; });
    if (coords.length < 2) { RC.toast("Esta volta não tem trajeto gravado."); return; }
    if (reverse) coords.reverse();
    var name = (reverse ? "Ao contrário · " : "Repetir · ") + (t.dest || fmtDate(t.start));
    RC.ui.closeAll();
    RC.$("search-label").textContent = "A preparar a volta…";
    RC.followTrack(coords).then(function (c) {
      if (!c) { RC.toast("Não consegui preparar esta volta. Verifica a internet."); RC.$("search-label").textContent = ""; return; }
      var loop = RC.fastDist(coords[0], coords[coords.length - 1]) < 500;
      // modo "gpx": se saíres da rota, volta a juntar-se a ela (não inventa outro caminho)
      RC.nav.start(c, { dest: loop ? null : coords[coords.length - 1], label: name, mode: loop ? "loop" : "gpx" });
    });
  }
  function detail(t, from) {
    from = from || (t.kind === "nav" ? "navs-sheet" : "trips-sheet");
    var mov = Math.max(t.moving, 1), avg = t.moving >= 60 ? t.km / (mov / 3600) : 0;
    // paragens: mais de 1 minuto sem andar
    var stops = 0, stopT = 0, still = 0;
    for (var i = 1; i < t.pts.length; i++) {
      var dt = t.pts[i][2] - t.pts[i - 1][2];
      if ((t.pts[i][3] || 0) < 3 || dt > 60) { still += dt; } else { if (still >= 60) { stops++; stopT += still; } still = 0; }
    }
    RC.$("tripd-title").textContent = (t.kind === "nav" ? (t.done ? "🏁 " : "⏹ ") : "⏺ ") + fmtDate(t.start) + (t.dest ? " → " + t.dest : "");
    var cells = [
      ["Distância", t.km.toFixed(1).replace(".", ",") + " km"],
      ["Em andamento", RC.fmtDur(t.moving)],
      ["Média", avg ? Math.round(avg) + " km/h" : "—"],
      ["Máxima", Math.round(t.vmax) + " km/h"],
      ["Início · fim", new Date(t.start).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) + " · " + new Date(t.end).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })],
      ["Paragens", stops ? stops + " · " + RC.fmtDur(stopT) : "nenhuma"]
    ];
    if (t.leanL || t.leanR) cells.push(["Ângulo máx.", Math.round(t.leanL) + "° esq · " + Math.round(t.leanR) + "° dir", "wide"]);
    if (RC.segments && RC.segments.results && t.start) RC.segments.results(t.start, (t.end || t.start) + 60000).forEach(function (r) {
      cells.push(["⏱ " + r.name, RC.segments.mmss(r.secs) + " · média " + r.avg + " · máx. " + r.max + " km/h", "wide"]);
    });
    if (t.kind === "nav") cells.push(t.done ? ["Previsto", RC.fmtDur(t.plan) + " · demoraste " + RC.fmtDur(t.moving), "wide"] : ["Terminada antes", "faltavam " + RC.fmtDist(t.left || 0), "wide"]);
    RC.$("tripd-body").innerHTML = cells.map(function (c) { return '<div class="' + (c[2] || "") + '"><span>' + c[0] + "</span><b>" + RC.escHtml(c[1]) + "</b></div>"; }).join("");
    RC.$("tripd-chart").innerHTML = speedChart(t);
    RC.$("btn-tripd-map").onclick = function () { showTrip(t, "tripd-sheet"); };
    RC.$("tripd-sheet").dataset.from = from;
    RC.$("btn-tripd-gpx").onclick = function () { RC.download("volta-" + new Date(t.start).toISOString().slice(0, 10) + ".gpx", toGPX("Volta " + fmtDate(t.start), t.pts), "application/gpx+xml"); };
    RC.$("btn-tripd-close").onclick = function () { RC.ui.close("tripd-sheet"); };
    // fazer outra vez a mesma volta, no mesmo sentido ou ao contrário (as curvas parecem outra estrada)
    RC.$("btn-tripd-again").onclick = function () { again(t, false); };
    RC.$("btn-tripd-rev").onclick = function () { again(t, true); };
    // ⭐ marcar um troço desta volta: mostra-a no mapa e tocas no início e no fim
    RC.$("btn-tripd-play").onclick = function () { if (RC.replay) RC.replay.open(t); };
    RC.$("btn-tripd-seg").onclick = function () {
      if (!t.pts || t.pts.length < 5) { RC.toast("Esta volta não tem trajeto gravado."); return; }
      if (!RC.segments) return;
      // ⏱ a volta toda (rota pré-definida, do início ao fim) ou só um troço dela
      RC.confirm("Cronometrar a volta toda, do início ao fim, ou só um troço?", { ok: "A volta toda", cancel: "Só um troço" }).then(function (all) {
        if (all) {
          RC.prompt("Nome da rota", t.dest && t.dest !== "Sem a app" ? t.dest : "Rota " + fmtDate(t.start)).then(function (name) {
            if (name !== null) RC.segments.addCourse(t.pts, name.trim() || "Rota");
          });
          return;
        }
        showTrip(t, "tripd-sheet");
        RC.segments.pick(t.pts);
      });
    };
    RC.$("btn-tripd-del").onclick = function () {
      RC.confirm(t.kind === "nav" ? "Apagar esta viagem?" : "Apagar esta volta?", { ok: "Apagar", danger: true }).then(function (ok) {
        if (ok) RC.db.del("trips", t.id).then(function () { RC.ui.close("tripd-sheet"); RC.ui.open(from); if (t.kind === "nav") renderNavs(); else renderList(); });
      });
    };
    RC.ui.open("tripd-sheet");
  }
  // velocidade ao longo da volta (km no eixo de baixo), em SVG simples
  function speedChart(t) {
    var P = t.pts.filter(function (p) { return p[3] != null; });
    if (P.length < 5) return "";
    var xs = [0], d = 0;
    for (var i = 1; i < P.length; i++) { d += RC.fastDist([P[i - 1][0], P[i - 1][1]], [P[i][0], P[i][1]]) / 1000; xs.push(d); }
    var W = 320, H = 90, vmax = Math.max(60, Math.ceil(Math.max.apply(null, P.map(function (p) { return p[3]; })) / 20) * 20), dmax = Math.max(0.1, d);
    var path = P.map(function (p, k) { return (k ? "L" : "M") + (xs[k] / dmax * W).toFixed(1) + " " + (H - Math.min(p[3], vmax) / vmax * H).toFixed(1); }).join(" ");
    return '<span>Velocidade</span><svg viewBox="0 0 ' + W + " " + (H + 2) + '" preserveAspectRatio="none" aria-label="Velocidade ao longo da volta">' +
      '<line x1="0" x2="' + W + '" y1="' + (H / 2) + '" y2="' + (H / 2) + '" class="g"/><path d="' + path + '" class="v"/></svg>' +
      '<div class="tripd-axis"><i>0 km</i><i>' + Math.round(vmax / 2) + " km/h a meio · máx. " + vmax + "</i><i>" + d.toFixed(1).replace(".", ",") + " km</i></div>";
  }

  /* Listas divididas por dias: "Hoje", "Ontem", "terça, 8 de dezembro"… (as mais recentes primeiro) */
  function dayKey(t) { var d = new Date(t); return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate(); }
  function dayLabel(t) {
    var d = new Date(t), now = new Date(), y = new Date(now.getTime() - 864e5);
    if (dayKey(t) === dayKey(now.getTime())) return "Hoje";
    if (dayKey(t) === dayKey(y.getTime())) return "Ontem";
    var s = d.toLocaleDateString("pt-PT", { weekday: "long", day: "numeric", month: "long" }) + (d.getFullYear() !== now.getFullYear() ? " de " + d.getFullYear() : "");
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  // põe um título de dia antes da primeira volta/viagem de cada dia, com o total de km desse dia
  function addDayHeaders(el, list) {
    var last = null, rows = el.querySelectorAll(".trip-row"); // uma linha por item, pela mesma ordem
    list.forEach(function (t, i) {
      var k = dayKey(t.start);
      if (k === last) return;
      last = k;
      var km = list.filter(function (x) { return dayKey(x.start) === k; }).reduce(function (a, x) { return a + (x.km || 0); }, 0);
      var h = document.createElement("div");
      h.className = "day-head";
      h.innerHTML = "<b>" + RC.escHtml(dayLabel(t.start)) + "</b><span>" + km.toFixed(1).replace(".", ",") + " km</span>";
      el.insertBefore(h, rows[i]);
    });
  }
  function hhmm(t) { return new Date(t).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }); }

  /* ---------- Pasta "Viagens": cada navegação com destino (chegaste, ou terminaste com ≥ 1 km) ---------- */
  function renderNavs() {
    var el = RC.$("navs-list");
    el.innerHTML = '<div class="search-hint">A carregar…</div>';
    RC.db.all("trips").then(function (list) {
      list = list.filter(function (t) { return t.kind === "nav"; }).sort(function (a, b) { return b.start - a.start; });
      if (!list.length) { el.innerHTML = '<div class="search-hint">Ainda não há viagens. Ficam aqui sozinhas quando chegas a um destino (ou terminas depois de andar 1 km).</div>'; return; }
      el.innerHTML = "";
      list.forEach(function (t) {
        var row = document.createElement("div");
        row.className = "trip-row";
        row.innerHTML = "<div class='trip-main'><b>" + (t.done ? "🏁 " : "⏹ ") + hhmm(t.start) + " → " + RC.escHtml(t.dest || "") + "</b><span>" +
          t.km.toFixed(1).replace(".", ",") + " km · " + RC.fmtDur(t.moving) + " · máx " + Math.round(t.vmax) + " km/h" + (t.done ? "" : " · terminada antes") + "</span></div>";
        row.querySelector(".trip-main").addEventListener("click", function () { detail(t, "navs-sheet"); });
        var del = document.createElement("button");
        del.className = "trip-btn"; del.textContent = "✕"; del.title = "Apagar"; del.setAttribute("aria-label", "Apagar");
        del.addEventListener("click", function () { RC.confirm("Apagar esta viagem?", { ok: "Apagar", danger: true }).then(function (ok) { if (ok) RC.db.del("trips", t.id).then(renderNavs); }); });
        row.appendChild(del);
        el.appendChild(row);
      });
      addDayHeaders(el, list);
    }).catch(function () { el.innerHTML = '<div class="search-hint">Este telemóvel não deixou guardar as viagens.</div>'; });
  }

  function renderList() {
    var el = RC.$("trips-list");
    el.innerHTML = '<div class="search-hint">A carregar…</div>';
    if (RC.segments) RC.segments.render();
    RC.db.all("trips").then(function (list) {
      list = list.filter(function (t) { return t.kind !== "nav"; }); // as viagens têm a pasta delas
      list.sort(function (a, b) { return b.start - a.start; });
      if (!list.length) { el.innerHTML = '<div class="search-hint">Ainda não há voltas gravadas. Começam a gravar sozinhas quando passas dos 15 km/h.</div>'; return; }
      el.innerHTML = "";
      list.forEach(function (t) {
        var mov = Math.max(t.moving, 60), avg = t.km / (mov / 3600);
        var row = document.createElement("div");
        row.className = "trip-row";
        row.innerHTML = "<div class='trip-main'><b>" + hhmm(t.start) + (t.dest ? " → " + RC.escHtml(t.dest) : "") + "</b><span>" + t.km.toFixed(1).replace(".", ",") + " km · " + RC.fmtDur(t.moving) +
          (t.moving >= 60 ? " · média " + Math.round(avg) : "") + " · máx " + Math.round(t.vmax) + " km/h" + "</span></div>";
        row.querySelector(".trip-main").addEventListener("click", function () { detail(t); }); // toca na volta: os dados todos
        [["🗺", "Ver no mapa", function () { showTrip(t); }],
         ["⤓", "GPX", function () { RC.download("volta-" + new Date(t.start).toISOString().slice(0, 10) + ".gpx", toGPX("Volta " + fmtDate(t.start), t.pts), "application/gpx+xml"); }],
         ["✕", "Apagar", function () { RC.confirm("Apagar esta volta?", { ok: "Apagar", danger: true }).then(function (ok) { if (ok) RC.db.del("trips", t.id).then(renderList); }); }]].forEach(function (b) {
          var btn = document.createElement("button");
          btn.className = "trip-btn"; btn.textContent = b[0]; btn.title = b[1]; btn.setAttribute("aria-label", b[1]);
          btn.addEventListener("click", b[2]);
          row.appendChild(btn);
        });
        el.appendChild(row);
      });
      addDayHeaders(el, list);
    }).catch(function () { el.innerHTML = '<div class="search-hint">Este telemóvel não deixou guardar as voltas.</div>'; });
  }

  /* ---------- "Andaste sem a app?" ----------
     A app Android sabe (pelo reconhecimento de atividade do Android, sem GPS) quando andaste num veículo com a
     app fechada. Ao abrir junta TODOS esses troços numa só pergunta (o David não quer uma por viagem): quantas
     viagens, quando e o tempo total, e pede os km de todas juntas. Guardar → uma entrada no diário com o tempo
     somado e esses km (sem GPS não há trajeto). Cancelar → não volta a perguntar por estas. Troços que coincidem
     com voltas já gravadas não contam; só os dos últimos 7 dias. */
  function hm(sec) { var m = Math.round(sec / 60), h = Math.floor(m / 60); return h ? h + " h" + (m % 60 ? " " + (m % 60) + " min" : "") : m + " min"; }
  /* voltas gravadas pela app Android com a app FECHADA (Gravar.java): pergunta UMA vez por todas se foram de mota (as
     que começaram com o intercomunicador ligado nem pergunta), guarda-as como as outras e cronometra os percursos ⏱ */
  var NO = "motonav_naomota"; // até quando as viagens com a app fechada já tiveram "Não"
  function trackTrip(pts) {
    var t = newTrip(pts[0][2]), last = null;
    t.closed = true;
    pts.forEach(function (p) {
      t.vmax = Math.max(t.vmax, p[3]); t.end = p[2];
      if (last) {
        var d = RC.fastDist(last, p), dt = (p[2] - last[2]) / 1000;
        if (d > 800) { last = p; return; }
        if (d < 20 && dt < 10) return;
        t.km += d / 1000;
        if (p[3] >= 3 && dt < 120) t.moving += dt;
      }
      last = p;
      t.pts.push([p[0], p[1], Math.round(p[2] / 1000), Math.round(p[3]), null]);
    });
    return t;
  }
  function takeTracks() {
    var A = window.RCAndroid, list;
    if (!A || !A.tracks) return Promise.resolve();
    try { list = JSON.parse(A.tracks() || "[]"); } catch (e) { return Promise.resolve(); }
    if (!list.length) return Promise.resolve();
    function done(r) { try { A.trackDone(r.id, r.s, r.e); } catch (e) { /* app antiga */ } }
    return RC.db.all("trips").then(function (trips) {
      var mine = cur ? trips.concat([cur]) : trips;
      list = list.map(function (r) {
        var P = r.pts.split("\n").map(function (l) { var v = l.split(",").map(Number); return [v[1], v[2], v[0], v[3], v[4]]; })
          .filter(function (p) { return p[4] <= 40 && isFinite(p[0]) && isFinite(p[1]) && p[2] > 0; });
        r.s = P.length ? P[0][2] : 0; r.e = P.length ? P[P.length - 1][2] : 0;
        // o que a app já gravou aberta não conta duas vezes
        r.P = P.filter(function (p) { return !mine.some(function (t) { return t.kind !== "auto" && p[2] >= t.start && p[2] <= (t === cur ? Infinity : t.end || t.start); }); });
        r.t = r.P.length > 1 ? trackTrip(r.P) : null;
        return r;
      }).filter(function (r) { if (r.t && r.t.km >= 1) return true; done(r); return false; });
      if (!list.length) return;
      var ask = list.filter(function (r) { return !r.moto; }), km = ask.reduce(function (a, r) { return a + r.t.km; }, 0);
      function saveAll(L) {
        if (!L.length) return;
        return Promise.all(L.map(function (r) {
          return RC.db.set("trips", r.t.id, r.t).then(function () { r.got = RC.segments.replay(r.P); done(r); toLockDown(r.t); });
        })).then(function () {
          var got = [].concat.apply([], L.map(function (r) { return r.got; })), tk = L.reduce(function (a, r) { return a + r.t.km; }, 0);
          RC.toast("⏺ " + (L.length === 1 ? "Volta guardada: " : L.length + " voltas guardadas: ") + tk.toFixed(1).replace(".", ",") + " km" +
            got.slice(-4).map(function (o) { return " · ⏱ " + o.name + " " + RC.segments.mmss(o.secs) + (o.best ? " 🏆" : ""); }).join(""), 9000);
        });
      }
      if (!ask.length) return saveAll(list);
      return RC.confirm("Andaste com a app fechada: " + (ask.length === 1 ? "1 volta" : ask.length + " voltas") + ", " + km.toFixed(1).replace(".", ",") + " km (" +
        ask.slice(0, 3).map(function (r) { return when(r); }).join(", ") + (ask.length > 3 ? "…" : "") + "). Foi de mota?", { ok: "Sim", cancel: "Não" }).then(function (ok) {
        if (ok) return saveAll(list);
        ask.forEach(done);
        RC.save(NO, Math.max.apply(null, ask.map(function (r) { return r.e; })));
        return saveAll(list.filter(function (r) { return r.moto; }));
      });
    }).catch(function () {});
  }
  function when(r) {
    var d = new Date(r.s), day = d.toDateString() === new Date().toDateString() ? "hoje" : d.toLocaleDateString("pt-PT", { day: "numeric", month: "short" });
    return day + " " + hhmm(r.s) + "–" + hhmm(r.e);
  }
  // ao abrir: nunca a andar nem a meio de uma rota (tenta outra vez um minuto depois)
  function askClosed() {
    if (RC.nav.active() || (RC.state.lastSpeedKmh || 0) > 6) { setTimeout(askClosed, 60000); return Promise.resolve(); }
    return takeTracks().then(askRides);
  }
  function askRides() {
    var A = window.RCAndroid;
    if (!A || !A.rides) return Promise.resolve();
    var list;
    try { list = JSON.parse(A.rides() || "[]"); } catch (e) { return Promise.resolve(); }
    if (!list.length) return Promise.resolve();
    var last = Math.max.apply(null, list.map(function (r) { return r.e; }));
    function done() { try { A.ridesDone(last); } catch (e) { /* app antiga */ } }
    return RC.db.all("trips").then(function (trips) {
      var todo = list.filter(function (r) {
        return r.e > r.s && r.s > RC.load(NO, 0) && Date.now() - r.e < 7 * 864e5 &&
          !trips.some(function (t) { return t.start < r.e && (t.end || t.start) > r.s; }); // a app já gravou
      }).sort(function (a, b) { return a.s - b.s; });
      if (!todo.length) { done(); return; }
      var secs = todo.reduce(function (a, r) { return a + (r.e - r.s) / 1000; }, 0);
      var title = "Andaste de mota com a app fechada? " + (todo.length === 1 ? "1 viagem" : todo.length + " viagens") + " (" +
        todo.slice(0, 4).map(when).join(", ") + (todo.length > 4 ? "…" : "") + "), " + hm(secs) + " no total. Quantos km fizeste ao todo?";
      return RC.prompt(title, "", { type: "number", placeholder: "km (podes deixar vazio)", ok: "Guardar" }).then(function (v) {
        done();
        if (v === null) return;
        var km = Math.max(0, Math.min(5000, parseFloat(String(v).replace(",", ".")) || 0));
        var t = { id: "a" + todo[0].s, kind: "auto", start: todo[0].s, end: todo[todo.length - 1].e, pts: [], km: km, moving: Math.round(secs),
          vmax: 0, leanL: 0, leanR: 0, auto: true, n: todo.length, dest: "Sem a app" + (todo.length > 1 ? " (" + todo.length + " viagens)" : "") };
        return RC.db.set("trips", t.id, t).then(function () {
          toLockDown(t);
          RC.toast("⏺ Guardado no diário: " + hm(secs) + (km ? ", " + String(Math.round(km * 10) / 10).replace(".", ",") + " km" : "") + ".", 3500);
        });
      });
    }).catch(function () {});
  }

  RC.trips = {
    onPosition: onPosition, askRides: askRides, askClosed: askClosed, renderList: renderList, renderNavs: renderNavs, detail: detail,
    saveNav: function (t) { if (t.km >= 1 || t.done) return RC.db.set("trips", t.id, t).then(function () { toLockDown(t); }).catch(function () {}); }, toLockDown: toLockDown, ldPoints: ldPoints, importGPX: importGPX, exportRoute: exportRoute, toGPX: toGPX, parseGPX: parseGPX,
    clearView: function () { if (viewLayer) { RC.map.removeLayer(viewLayer); viewLayer = null; } },
    current: function () { return cur; },
    tag: function (label) { if (cur) cur.dest = label; },
    showLine: function (pts, title, from) { showTrip({ pts: pts, start: Date.now(), title: title }, from); },
    _finish: function () { finish(); },
    init: function () {
      setTimeout(askClosed, 6000); // "andaste sem a app?" — depois de a app abrir e o GPS assentar
      // volta que ficou a meio (app fechada): continua se foi há pouco, senão guarda-a
      RC.db.get("kv", "currentTrip").then(function (t) {
        if (!t) return;
        // o GPS pode já ter começado outra volta enquanto isto lia: essa fica, a antiga guarda-se à parte
        if (cur) { if (t.id !== cur.id) keep(t); return; }
        if (Date.now() - t.end < 10 * 60000) { cur = t; lastMove = t.end; RC.$("rec-dot").classList.add("show"); }
        else { cur = t; finish(); }
      }).catch(function () {});
      // parado sem posições novas (o GPS não manda nada se não te mexes): fecha a volta na mesma ao fim de 10 min
      setInterval(function () { if (cur && Date.now() - lastMove > 10 * 60000) finish(); }, 60000);
      window.addEventListener("pagehide", persist);
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") persist(); });
    }
  };
})(window.RC);
