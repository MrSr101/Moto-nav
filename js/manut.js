/* manut.js — menu ☰ Viagem → "Diário da mota": conta-quilómetros, manutenção e pressão dos pneus.
   Conta-quilómetros: os km que a app conta (GPS com boa precisão, como o combustível; buracos de sinal
   possíveis a andar contam em linha reta + 20%) somados ao valor que escreveste ("Corrigir").
   Manutenção: cada item tem intervalo em km e/ou meses; "✓ Feito" guarda os km e a data. Intervalos por omissão
   da CFMoto 450MT (óleo e filtro 5000 km ou 6 meses; filtro de ar 10 000; velas 12 000), o resto genérico.
   Toca no nome para mudar o intervalo. Aviso uma vez por dia, ao abrir a app parado, do que está a chegar.
   Pneus: ao arrancar uma rota com terra a sério (≥ 5 km, ou ≥ 2 km numa volta de terra) lembra de baixar
   a pressão; quando a terra acaba e ainda faltam ≥ 15 km de alcatrão, lembra de voltar a subir.
   Tudo em settings.bike = { odo, odoAt, items: { id: { every, months, lastKm, lastDate } }, press: { road, dirt } }
   e settings.appKm (km contados pela app). */
"use strict";
(function (RC) {
  var S = RC.settings, prev = null, lastSave = 0, dirtTrip = null;
  var ITEMS = [
    ["oil", "🛢️", "Óleo e filtro", 5000, 6], ["chain", "⛓️", "Lubrificar a corrente", 600, 0],
    ["tyres", "🛞", "Pneus (ver o desgaste)", 5000, 0], ["air", "🌬️", "Filtro de ar", 10000, 0],
    ["plugs", "⚡", "Velas", 12000, 0], ["brake", "🛑", "Líquido dos travões", 0, 24], ["service", "🔧", "Revisão geral", 10000, 12]
  ];
  function bike() {
    if (!S.bike) S.bike = { odo: null, odoAt: 0, items: {}, press: {} };
    ITEMS.forEach(function (it) { if (!S.bike.items[it[0]]) S.bike.items[it[0]] = { every: it[3], months: it[4] }; });
    return S.bike;
  }
  function odo() { var b = bike(); return b.odo == null ? null : b.odo + ((S.appKm || 0) - b.odoAt); }
  function num(v) { return Math.round(v).toLocaleString("pt-PT"); }

  /* estado de um item: { txt, level } level 2 = passou, 1 = está a chegar, 0 = ok */
  function status(id) {
    var it = bike().items[id], o = odo(), parts = [], level = 0;
    if (it.lastKm == null && !it.lastDate) return { txt: "Ainda sem registo", level: 0 };
    if (it.every && it.lastKm != null && o != null) {
      var left = it.lastKm + it.every - o;
      parts.push(left >= 0 ? "faltam " + num(left) + " km" : "passou " + num(-left) + " km");
      level = Math.max(level, left < 0 ? 2 : left <= Math.max(100, it.every * 0.1) ? 1 : 0);
    }
    if (it.months && it.lastDate) {
      var due = new Date(it.lastDate); due.setMonth(due.getMonth() + it.months);
      var days = Math.round((due - Date.now()) / 864e5);
      parts.push(days >= 0 ? (days > 60 ? "faltam " + Math.round(days / 30) + " meses" : "faltam " + days + " dias") : "passou do prazo");
      level = Math.max(level, days < 0 ? 2 : days <= 14 ? 1 : 0);
    }
    return { txt: parts.join(" · ") || "—", level: level };
  }

  function render() {
    var b = bike(), o = odo(), p = b.press || {};
    var html = '<button class="near-row" id="bike-odo"><span class="near-ic">🏍️</span><span>Conta-quilómetros</span><small>' + (o == null ? "escrever" : num(o) + " km") + "</small></button>" +
      '<button class="near-row" id="bike-press"><span class="near-ic">🛞</span><span>Pressão' + (p.road ? "<br><small class=\"bike-sub\">estrada " + RC.escHtml(p.road) + " · terra " + RC.escHtml(p.dirt || "—") + "</small>" : "") +
      "</span><small>" + (p.road ? "mudar" : "escrever") + "</small></button>" + '<div class="near-title">Manutenção</div>';
    ITEMS.forEach(function (it) {
      var s = status(it[0]);
      html += '<div class="bike-row lv' + s.level + '"><button class="bike-name" data-id="' + it[0] + '"><span class="near-ic">' + it[1] + "</span><span>" + it[2] +
        '<br><small class="bike-sub">' + s.txt + '</small></span></button><button class="bike-done" data-id="' + it[0] + '">✓ Feito</button></div>';
    });
    var body = RC.$("bike-body");
    body.innerHTML = html;
    RC.$("bike-odo").onclick = askOdo;
    RC.$("bike-press").onclick = askPress;
    body.querySelectorAll(".bike-done").forEach(function (btn) { btn.onclick = function () { done(btn.dataset.id); }; });
    body.querySelectorAll(".bike-name").forEach(function (btn) { btn.onclick = function () { askInterval(btn.dataset.id); }; });
  }
  function askOdo() {
    var o = odo(), v = window.prompt("Quantos km tem a mota agora?", o == null ? "" : Math.round(o));
    if (v == null) return;
    v = parseFloat(String(v).replace(/\s/g, "").replace(",", "."));
    if (!isFinite(v) || v < 0) return;
    var b = bike(); b.odo = v; b.odoAt = S.appKm || 0; RC.saveSettings(); render();
  }
  function askPress() {
    var b = bike(), p = b.press || (b.press = {});
    var road = window.prompt("Pressão em estrada (frente / trás), por exemplo 2,25 / 2,5", p.road || "");
    if (road == null) return;
    var dirt = window.prompt("Pressão na terra (frente / trás), por exemplo 1,8 / 2,0", p.dirt || "");
    p.road = road.trim(); if (dirt != null) p.dirt = dirt.trim();
    RC.saveSettings(); render();
  }
  function askInterval(id) {
    var it = bike().items[id], name = ITEMS.filter(function (x) { return x[0] === id; })[0][2];
    var km = window.prompt(name + ": de quantos em quantos km? (0 = não conta km)", it.every || 0);
    if (km == null) return;
    var m = window.prompt(name + ": de quantos em quantos meses? (0 = não conta meses)", it.months || 0);
    it.every = Math.max(0, parseInt(km, 10) || 0);
    if (m != null) it.months = Math.max(0, parseInt(m, 10) || 0);
    RC.saveSettings(); render();
  }
  function done(id) {
    var it = bike().items[id];
    if (odo() == null) { askOdo(); if (odo() == null) return; }
    it.lastKm = Math.round(odo()); it.lastDate = Date.now();
    RC.saveSettings(); render();
    RC.toast("✓ Registado aos " + num(it.lastKm) + " km.", 2500);
  }
  function open() { RC.ui.open("bike-sheet"); render(); if (odo() == null) setTimeout(askOdo, 300); }

  /* aviso diário (ao abrir a app, parado) */
  function remind() {
    if (odo() == null || (RC.state.lastSpeedKmh || 0) > 5 || RC.nav.active()) return;
    var today = new Date().toDateString();
    if (S.bikeReminded === today) return;
    var due = ITEMS.map(function (it) { return { it: it, s: status(it[0]) }; }).filter(function (x) { return x.s.level > 0; })
      .sort(function (a, b) { return b.s.level - a.s.level; });
    if (!due.length) return;
    S.bikeReminded = today; RC.saveSettings();
    RC.ask(due[0].it[1] + " " + due[0].it[2] + ": " + due[0].s.txt + (due.length > 1 ? " (+" + (due.length - 1) + ")" : ""), [["Ver", open], ["OK"]], 15000);
  }

  /* conta-quilómetros */
  function onPosition(latlng, kmh, acc) {
    if (acc > 35) return;
    var now = Date.now();
    if (prev) {
      var d = RC.fastDist(prev.p, latlng), dt = Math.max(1, (now - prev.t) / 1000);
      if (d < 600) { if (kmh > 3 || d > 30) S.appKm = (S.appKm || 0) + d / 1000; }
      else if (d / dt * 3.6 < 160) S.appKm = (S.appKm || 0) + d * 1.2 / 1000;
    }
    prev = { p: latlng, t: now };
    if (now - lastSave > 30000) { lastSave = now; RC.saveSettings(); }
    dirtEnd();
  }

  /* pressão dos pneus */
  function pressTxt(k) { var p = bike().press || {}; return p[k] ? " (" + p[k] + ")" : ""; }
  function begin(c, target) {
    dirtTrip = null;
    var dirtM = c.unpavedM || 0;
    if (dirtM >= 5000 || (target.dirtWanted && dirtM >= 2000)) {
      dirtTrip = { warned: false };
      setTimeout(function () { RC.ask("🛞 " + RC.fmtDist(dirtM) + " de terra: baixa a pressão dos pneus" + pressTxt("dirt"), [["OK"]], 15000); }, 6000);
    }
  }
  function dirtEnd() {
    if (!dirtTrip || dirtTrip.warned) return;
    var p = RC.nav.progress();
    if (!p || !p.c) { dirtTrip = null; return; }
    var runs = p.c.unpaved || [], last = runs.length ? runs[runs.length - 1].to : 0;
    if (!last || p.along < last + 300 || p.total - p.along < 15000) return;
    dirtTrip.warned = true;
    RC.speak("Acabou a terra. Quando parares, volta a pôr a pressão de estrada nos pneus.");
    RC.ask("🛞 Acabou a terra: pressão de estrada" + pressTxt("road"), [["OK"]], 20000);
  }

  RC.manut = {
    odo: odo, status: status, begin: begin, onPosition: onPosition, open: open,
    init: function () { RC.$("btn-bike").addEventListener("click", open); setTimeout(remind, 20000); },
    _remind: remind, _dirtEnd: dirtEnd
  };
})(window.RC);
