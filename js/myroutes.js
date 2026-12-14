/* myroutes.js — o que a app aprende contigo:
   ⭐ O teu caminho: se chegaste por um caminho diferente do planeado (a app recalculou pelo menos uma vez), o
      resumo de chegada mostra "Guardar o caminho que fiz". Da próxima vez que pedires rota para esse destino
      (a ≤ 300 m), aparece como opção extra se partires de perto do mesmo sítio (≤ 2 km) OU de qualquer ponto
      por onde esse caminho passa (≤ 300 m): aí usa o caminho a partir desse ponto.
   🏠 Casa (menu): rota para o favorito com o símbolo 🏠, no último tipo de rota que escolheste; arranca logo
      (se a primeira opção tiver um aviso, mostra as opções, como sempre).
   🏍️ Onde está a mota (menu): onde paraste da última vez (fim de uma viagem, ou parado 2 min depois de andar)
      no mapa, com a distância e "Ir a pé" (Google Maps a pé).
   Guardado em localStorage: motonav_myroutes_v1 (no máx. 40 caminhos) e settings.parked. */
"use strict";
(function (RC) {
  var S = RC.settings, KEY = "motonav_myroutes_v1", list = RC.load(KEY, []), parkMk = null;

  /* ---------- ⭐ os teus caminhos ---------- */
  function save(label, dest, pts) {
    if (!dest || !pts || pts.length < 5) return false;
    var line = RC.resample(pts.map(function (p) { return [p[0], p[1]]; }), 40).map(function (p) { return [+p[0].toFixed(5), +p[1].toFixed(5)]; });
    if (line.length < 5) return false;
    // o mesmo destino e partida: fica só o mais recente
    list = list.filter(function (r) { return !(RC.fastDist(r.dest, dest) < 300 && RC.fastDist(r.from, line[0]) < 2000); });
    list.push({ id: "m" + Date.now(), label: label, dest: [+dest[0].toFixed(5), +dest[1].toFixed(5)], from: line[0], t: Date.now(), pts: line });
    if (list.length > 40) list.shift();
    RC.save(KEY, list);
    return true;
  }
  // → { r, pts } (pts = o caminho a partir de onde estás) ou null
  function match(origin, dest) {
    if (!origin || !dest) return null;
    for (var i = list.length - 1; i >= 0; i--) {
      var r = list[i];
      if (RC.fastDist(r.dest, dest) >= 300) continue;
      if (RC.fastDist(r.from, origin) < 2000) return { r: r, pts: r.pts };
      // partes de um sítio por onde o teu caminho passa: o resto dele (pelo menos 1 km até ao fim)
      var best = -1, bd = 300;
      r.pts.forEach(function (p, k) { var d = RC.fastDist(p, origin); if (d < bd) { bd = d; best = k; } });
      if (best >= 0 && best < r.pts.length - 3) {
        var rest = r.pts.slice(best);
        if (RC.cumDist(rest).pop() > 1000) return { r: r, pts: [origin].concat(rest) };
      }
    }
    return null;
  }
  // opção extra para requestRoute: segue o teu caminho (com indicações) ou null
  function option(origin, dest) {
    var mm = match(origin, dest);
    if (!mm || !RC.followTrack) return Promise.resolve(null);
    var m = mm.r;
    return RC.followTrack(mm.pts).then(function (c) {
      if (!c) return null;
      var d = new Date(m.t);
      c.title = "⭐ O teu caminho";
      c.subtitle = "de " + d.getDate() + "/" + (d.getMonth() + 1) + " · " + RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration);
      c.mine = true;
      return c;
    }).catch(function () { return null; });
  }

  /* ---------- 🏠 Casa ---------- */
  function goHome() {
    // ainda sem casa escolhida: escolhes nos favoritos (muda-se lá depois, no símbolo de cada um)
    RC.favorites.goSlot("home");
  }

  /* ---------- 🏍️ onde está a mota ---------- */
  function park(latlng) {
    if (!latlng) return;
    S.parked = { lat: +latlng[0].toFixed(6), lon: +latlng[1].toFixed(6), t: Date.now() }; RC.saveSettings();
  }
  function walkUrl(p) { return "https://www.google.com/maps/dir/?api=1&destination=" + p.lat + "," + p.lon + "&travelmode=walking"; }
  function showBike() {
    var p = S.parked;
    if (!p) { RC.toast("Ainda não sei onde paraste: guarda-se no fim de uma viagem.", 4000); return; }
    RC.ui.closeAll();
    if (parkMk) RC.map.removeLayer(parkMk);
    parkMk = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "map-emoji", iconSize: [30, 30], html: "🏍️" }) }).addTo(RC.map);
    var me = RC.state.lastLatLng, d = me ? RC.fastDist(me, [p.lat, p.lon]) : null;
    if (me && d > 30) RC.fitTemporarily(L.latLngBounds([me, [p.lat, p.lon]]).pad(0.4), { maxZoom: 18 });
    else RC.fitTemporarily(L.latLngBounds([[p.lat, p.lon], [p.lat, p.lon]]), { maxZoom: 18 });
    RC.ask("🏍️ A mota" + (d != null ? " está a " + RC.fmtDist(Math.round(d / 10) * 10) : "") + " · desde as " + RC.sun.hhmm(p.t), [
      ["🚶 Ir a pé", function () { var u = walkUrl(p); if (window.RCAndroid && window.RCAndroid.openUrl) window.RCAndroid.openUrl(u); else window.open(u, "_blank"); }],
      ["OK", function () { if (parkMk) { RC.map.removeLayer(parkMk); parkMk = null; } }]], 60000);
  }

  RC.myRoutes = {
    save: save, match: match, option: option, park: park, goHome: goHome, showBike: showBike,
    list: function () { return list.slice(); },
    init: function () {
      RC.$("btn-home").addEventListener("click", goHome);
      RC.$("btn-work").addEventListener("click", function () { RC.favorites.goSlot("work"); });
      RC.$("btn-bike-where").addEventListener("click", showBike);
    }
  };
})(window.RC);
