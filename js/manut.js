/* manut.js — menu ☰ Viagem → "Diário da mota": conta-quilómetros, manutenção e pressão dos pneus.
   Conta-quilómetros: os km que a app conta (GPS com boa precisão, como o combustível; buracos de sinal
   possíveis a andar contam em linha reta + 20%) somados ao valor que escreveste ("Corrigir").
   Manutenção: cada item tem intervalo em km e/ou meses; "✓ Feito" guarda os km e a data. Intervalos por omissão
   da CFMoto 450MT (óleo e filtro 5000 km ou 6 meses; filtro de ar 10 000; velas 12 000), o resto genérico.
   Toca numa linha para corrigir (conta-km, pressões, intervalos, km e data do último "Feito"). Aviso uma vez por dia, ao abrir a app parado, do que está a chegar.
   Pneus (sempre, não depende da lista): numa rota com terra a sério (≥ 5 km, ou ≥ 2 km numa volta de terra),
   ~600 m antes do primeiro troço de terra com ≥ 1 km avisa (voz + aviso) para baixar a pressão; quando a terra
   acaba e ainda faltam ≥ 15 km de alcatrão, avisa para voltar a subir.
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

  /* Painel: cada linha abre por baixo um pequeno formulário para mudar os números (sem janelas do sistema).
     Dá para corrigir o conta-quilómetros, as pressões, o intervalo de cada item e os km/data do último "Feito". */
  var editing = null;
  function field(label, id, val, type) {
    return '<label class="bike-f"><span>' + label + '</span><input id="' + id + '" type="' + (type === "date" ? "date" : "text") + '" inputmode="' + (type === "date" ? "none" : type === "free" ? "text" : "decimal") + '" value="' + RC.escHtml(val == null ? "" : String(val)) + '"></label>';
  }
  function editor(id) {
    var b = bike();
    if (id === "odo") return field("Km da mota agora", "bf-odo", odo() == null ? "" : Math.round(odo()));
    if (id === "press") return field("Estrada (frente / trás)", "bf-road", (b.press || {}).road, "free") + field("Terra (frente / trás)", "bf-dirt", (b.press || {}).dirt, "free");
    var it = b.items[id];
    return field("De quantos em quantos km (0 = não conta)", "bf-every", it.every || 0) + field("De quantos em quantos meses (0 = não conta)", "bf-months", it.months || 0) +
      field("Feito aos (km)", "bf-last", it.lastKm == null ? "" : it.lastKm) + field("Em", "bf-date", it.lastDate ? new Date(it.lastDate).toISOString().slice(0, 10) : "", "date");
  }
  function numIn(id) { var el = RC.$(id); if (!el || el.value.trim() === "") return null; var v = parseFloat(el.value.replace(/\s/g, "").replace(",", ".")); return isFinite(v) && v >= 0 ? v : null; }
  function saveEdit(id) {
    var b = bike();
    if (id === "odo") { var v = numIn("bf-odo"); if (v != null) { b.odo = v; b.odoAt = S.appKm || 0; } }
    else if (id === "press") { b.press = b.press || {}; b.press.road = RC.$("bf-road").value.trim(); b.press.dirt = RC.$("bf-dirt").value.trim(); }
    else {
      var it = b.items[id], ev = numIn("bf-every"), mo = numIn("bf-months"), lk = numIn("bf-last"), dt = RC.$("bf-date").value;
      it.every = Math.round(ev || 0); it.months = Math.round(mo || 0);
      it.lastKm = lk == null ? null : Math.round(lk);
      it.lastDate = dt ? new Date(dt + "T12:00:00").getTime() : (it.lastKm != null ? it.lastDate || Date.now() : null);
    }
    editing = null; RC.saveSettings(); render();
  }
  function row(id, icon, title, sub, level, right) {
    var open = editing === id;
    return '<div class="bike-item' + (open ? " open" : "") + '"><div class="bike-row lv' + level + '"><button class="bike-name" data-edit="' + id + '"><span class="near-ic">' + icon + "</span><span>" + title +
      (sub ? '<br><small class="bike-sub">' + sub + "</small>" : "") + "</span></button>" + right + "</div>" +
      (open ? '<div class="bike-edit">' + editor(id) + '<div class="arrival-btns"><button class="btn-secondary" data-cancel="1">Cancelar</button><button class="btn-primary" data-save="' + id + '">Guardar</button></div></div>' : "") + "</div>";
  }
  function render() {
    var b = bike(), o = odo(), p = b.press || {};
    var html = row("odo", "🏍️", "Conta-quilómetros", o == null ? "toca para escrever" : num(o) + " km", 0, "") +
      row("press", "🛞", "Pressão dos pneus", p.road ? "estrada " + RC.escHtml(p.road) + " · terra " + RC.escHtml(p.dirt || "—") : "toca para escrever", 0, "") +
      '<div class="near-title">Manutenção</div>';
    ITEMS.forEach(function (it) {
      var s = status(it[0]);
      html += row(it[0], it[1], it[2], s.txt, s.level, '<button class="bike-done" data-id="' + it[0] + '">✓ Feito</button>');
    });
    var body = RC.$("bike-body");
    body.innerHTML = html;
    body.querySelectorAll("[data-edit]").forEach(function (btn) { btn.onclick = function () { editing = editing === btn.dataset.edit ? null : btn.dataset.edit; render(); var f = body.querySelector(".bike-edit input"); if (f) f.focus(); }; });
    body.querySelectorAll(".bike-done").forEach(function (btn) { btn.onclick = function () { done(btn.dataset.id); }; });
    body.querySelectorAll("[data-save]").forEach(function (btn) { btn.onclick = function () { saveEdit(btn.dataset.save); }; });
    body.querySelectorAll("[data-cancel]").forEach(function (btn) { btn.onclick = function () { editing = null; render(); }; });
  }
  function done(id) {
    var it = bike().items[id];
    if (odo() == null) { editing = "odo"; render(); RC.toast("Escreve primeiro os km da mota."); return; }
    it.lastKm = Math.round(odo()); it.lastDate = Date.now();
    RC.saveSettings(); render();
    RC.toast("✓ Registado aos " + num(it.lastKm) + " km. Toca no nome para corrigir.", 3000);
  }
  function open() { editing = odo() == null ? "odo" : null; RC.ui.open("bike-sheet"); render(); }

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
  /* Lista antes de sair (Definições → "Lista antes de sair", desligada por omissão): numa volta longa
     (≥ 80 km) ou com terra (≥ 2 km) aparece uma lista para ir marcando. Não obriga a nada: "Pronto" fecha. */
  var CHECK = ["🛞 Pneus (estado e furos)", "⛓️ Corrente", "💡 Luzes e piscas", "🛑 Travões", "⛽ Combustível", "🪪 Documentos e carta", "🔋 Telemóvel carregado"];
  var CHECK_DIRT = ["🧰 Kit de furos e ferramentas", "💧 Água"];
  function checklist(c, target) {
    if (!S.checklist) return;
    var dirt = (c.unpavedM || 0) >= 2000 || target.dirtWanted;
    if (c.distance < 80000 && !dirt) return;
    var items = CHECK.concat(dirt ? CHECK_DIRT : []), box = RC.$("check-body");
    box.innerHTML = items.map(function (t) { return '<button class="layer-row check-row">' + RC.escHtml(t) + "<i></i></button>"; }).join("");
    box.querySelectorAll(".check-row").forEach(function (b) { b.onclick = function () { b.classList.toggle("active"); }; });
    RC.$("btn-check-ok").onclick = function () { RC.ui.close("check-sheet"); };
    RC.ui.open("check-sheet");
  }
  function begin(c, target) {
    dirtTrip = null;
    try { checklist(c, target); } catch (e) {}
    var dirtM = c.unpavedM || 0;
    if (dirtM >= 5000 || (target.dirtWanted && dirtM >= 2000)) dirtTrip = { down: false, warned: false, dirtM: dirtM };
  }
  function dirtEnd() {
    if (!dirtTrip || dirtTrip.warned) return;
    var p = RC.nav.progress();
    if (!p || !p.c) { dirtTrip = null; return; }
    var runs = p.c.unpaved || [], last = runs.length ? runs[runs.length - 1].to : 0;
    if (!dirtTrip.down) {
      // antes do primeiro troço de terra com pelo menos 1 km
      var big = runs.filter(function (r) { return r.to - r.from >= 1000; })[0];
      if (big && p.along >= big.from - 600 && p.along < big.to) {
        dirtTrip.down = true;
        var ahead = Math.max(0, big.from - p.along), rest = runs.filter(function (r) { return r.to > p.along; }).reduce(function (s, r) { return s + r.to - Math.max(r.from, p.along); }, 0);
        RC.speak((ahead > 100 ? "Daqui a " + RC.sayDist(Math.round(ahead / 100) * 100) + " começa" : "Começa") + " a terra. Se quiseres, para e baixa a pressão dos pneus.");
        RC.ask("🛞 Terra" + (ahead > 100 ? " daqui a " + RC.fmtDist(Math.round(ahead / 100) * 100) : "") + " (" + RC.fmtDist(rest) + "): baixa a pressão" + pressTxt("dirt"), [["OK"]], 20000);
      }
      return;
    }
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
