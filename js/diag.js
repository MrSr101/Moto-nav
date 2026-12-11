/* diag.js — "caixa negra" das viagens, para afinar a app com o que acontece na estrada a sério.
   Guarda no telemóvel (IndexedDB "kv", chave "diag"), só das 2 últimas viagens com rota: a rota (de 50 em 50 m),
   as posições do GPS (lat, lon, precisão, velocidade, rumo, hora) e os acontecimentos da navegação (recálculos,
   desvios, chegada, erros e coisas estranhas, como a posição a saltar mais de 1,5 km de uma vez).
   Nada sai do telemóvel sozinho: em Definições → "Enviar relatório da última viagem" grava um ficheiro
   (.json) que o David manda ao Claude; tools/replay_relatorio.py repete essa viagem nos testes. */
"use strict";
(function (RC) {
  var cur = null, trips = [], dirty = false, MAX_FIXES = 20000;

  function load() {
    return RC.db.get("kv", "diag").then(function (v) { trips = (v && v.trips) || []; }).catch(function () {});
  }
  function save() {
    if (!dirty) return;
    dirty = false;
    var all = trips.slice(-2);
    RC.db.set("kv", "diag", { trips: all }).catch(function () {});
  }
  function ev(type, data) {
    if (!cur) return;
    cur.ev.push([Math.round(Date.now() / 1000), type, data || null]);
    dirty = true;
  }
  /* nova viagem (nav.start sem ser recálculo) */
  function begin(c, target) {
    var route = RC.resample(c.coords, 50).map(function (p) { return [+p[0].toFixed(5), +p[1].toFixed(5)]; });
    cur = { t0: Date.now(), app: (window.RCAndroid ? "android " + (window.RCAndroid.versionName ? window.RCAndroid.versionName() : "") : "browser"),
      label: target.label, mode: target.mode, dist: Math.round(c.distance), dur: Math.round(c.duration), route: route, fixes: [], ev: [] };
    trips.push(cur);
    if (trips.length > 2) trips.shift();
    dirty = true;
  }
  function fix(pos) {
    if (!cur || !RC.nav.active()) return;
    var k = pos.coords;
    if (cur.fixes.length >= MAX_FIXES) return;
    cur.fixes.push([+k.latitude.toFixed(6), +k.longitude.toFixed(6), Math.round(k.accuracy || 0), k.speed == null ? null : +k.speed.toFixed(1),
      k.heading == null ? null : Math.round(k.heading), Math.round((pos.timestamp || Date.now()) / 1000)]);
    dirty = true;
  }
  function end(why) { if (cur) { ev("fim", why || null); cur = null; save(); } }

  function report() {
    load().then(function () {
      if (!trips.length) { RC.toast("Ainda não há viagens com rota gravadas no relatório.", 3500); return; }
      var d = new Date(), name = "rota-curva-relatorio-" + d.toISOString().slice(0, 16).replace(/[:T]/g, "-") + ".json";
      RC.download(name, JSON.stringify({ v: 1, made: d.toISOString(), ua: navigator.userAgent, settings: { mapStyle: RC.settings.mapStyle, tollPref: RC.settings.tollPref }, trips: trips }), "application/json");
      if (!RC.native) RC.toast("Relatório guardado: manda o ficheiro ao Claude.", 4000);
    });
  }

  RC.diag = {
    begin: begin, fix: fix, ev: ev, end: end, report: report, _trips: function () { return trips; },
    init: function () {
      load();
      setInterval(save, 120000); // de 2 em 2 min (e ao sair da app / no fim): menos escrita, menos bateria
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") save(); });
      window.addEventListener("error", function (e) { ev("erro", String(e.message || "").slice(0, 200)); });
      var b = RC.$("btn-diag-report"); if (b) b.addEventListener("click", report);
    }
  };
})(window.RC);
