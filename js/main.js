/* main.js — arranque da app e GPS. Carregado por último (ver ordem em index.html). */
"use strict";
(function (RC) {
  var S = RC.settings, st = RC.state, prevFix = null, deniedWarned = false, lastView = null;

  function onPosition(pos) {
    if (RC.diag) RC.diag.fix(pos);
    var c = pos.coords, latlng = [c.latitude, c.longitude];
    st.lastLatLng = latlng; st.lastFixAt = Date.now(); st.lastAccuracy = c.accuracy || 0;
    RC.placeMarker(latlng, c.accuracy);

    var kmh = typeof c.speed === "number" && !isNaN(c.speed) && c.speed >= 0 ? Math.round(c.speed * 3.6) : null;
    RC.setText(RC.$("speed-val"), kmh === null ? "--" : String(kmh));
    st.lastSpeedKmh = kmh || 0;
    // parado há ≥ 5 s: voltam o ☰ e as definições, mesmo com rota (a andar não há botões)
    if (kmh !== null && kmh < 3) { if (!st.haltSince) st.haltSince = Date.now(); } else st.haltSince = 0;
    document.body.classList.toggle("halted", !!st.haltSince && Date.now() - st.haltSince >= 5000);

    // o rumo do GPS só é fiável em andamento: parado salta ao acaso, por isso guarda-se o último bom
    var raw = typeof c.heading === "number" && !isNaN(c.heading) ? c.heading : null;
    if (raw === null && prevFix && RC.fastDist(prevFix, latlng) > 8) raw = RC.bearingOf(prevFix, latlng);
    var moving = kmh === null || kmh >= 6;
    if (raw !== null && moving) st.lastGoodHeading = raw;
    if (!prevFix || RC.fastDist(prevFix, latlng) > 8) prevFix = latlng;
    RC.lean.onGps(moving ? raw : null, st.lastSpeedKmh);

    var rotate = st.lastGoodHeading !== null && RC.headingUp() && RC.mapCanRotate;

    var dot = RC.$("gps-dot"); if (dot) dot.classList.add("ok");
    // a página foi fechada à força a meio de uma viagem: continua onde estavas (nav.js, viagem guardada)
    if (!RC.nav.active() && RC.nav.restore) RC.nav.restore();
    if (RC.nav.active()) RC.nav.onPosition(latlng);
    else {
      var t = RC.$("status-text"), h = "<b>GPS</b> ±" + Math.round(c.accuracy) + " m";
      if (t && t._h !== h) { t._h = h; t.innerHTML = h; }
      RC.nav.idleRoad(latlng, st.lastSpeedKmh || 0);
    }
    RC.radars.check(latlng);
    if (RC.roadfx) RC.roadfx.onPosition();
    RC.speedLimit.onPosition(latlng, st.lastSpeedKmh, st.lastGoodHeading);
    RC.fuel.onPosition(latlng, st.lastSpeedKmh, st.lastAccuracy);
    if (RC.plancheck) RC.plancheck.onPosition(latlng);
    if (RC.manut) RC.manut.onPosition(latlng, st.lastSpeedKmh || 0, st.lastAccuracy);
    if (RC.segments) RC.segments.onPosition(latlng, st.lastSpeedKmh || 0, st.lastGoodHeading);
    if (RC.incidents) RC.incidents.onPosition();
    if (RC.traffic) RC.traffic.onPosition();
    if (RC.weather.onPosition) RC.weather.onPosition();
    if (RC.police) RC.police.onPosition(latlng, st.lastSpeedKmh || 0, st.lastGoodHeading);
    if (RC.sights) RC.sights.onPosition(latlng, st.lastSpeedKmh || 0, st.lastGoodHeading);
    RC.trips.onPosition(latlng, st.lastSpeedKmh, st.lastAccuracy);
    RC.crash.onSpeed(st.lastSpeedKmh);
    if (RC.grade) RC.grade.onPosition(latlng, st.lastSpeedKmh, st.lastGoodHeading);

    if (RC.power) RC.power.onPosition(st.lastSpeedKmh || 0);
    // bateria: sem ecrã (ou outra app à frente) o mapa não se mexe; parado (o GPS treme uns metros) também não
    // se redesenha se nada mudou a sério (< 3 m, < 4° de rumo, mesmo zoom)
    if (RC.follow.on && !(RC.power && RC.power.hidden())) {
      var zoom = S.autoZoom === false ? Math.max(RC.map.getZoom(), RC.nav.active() ? 17 : 16) : speedZoom(st.lastSpeedKmh || 0);
      var hd = rotate ? st.lastGoodHeading : null;
      if (!lastView || lastView.z !== zoom || RC.fastDist(lastView.p, latlng) >= 3 || (hd != null && (lastView.h == null || Math.abs(RC.angleDiff(lastView.h, hd)) >= 4)) || (hd == null) !== (lastView.h == null)) {
        lastView = { p: latlng, z: zoom, h: hd };
        if (rotate) {
          RC.setMapBearing(st.lastGoodHeading);
          RC.followLatLng(RC.nav.active() ? RC.lookAheadCenter(latlng, st.lastGoodHeading, zoom) : latlng, zoom);
        } else RC.followLatLng(latlng, zoom);
      }
    } else lastView = null;
    RC.updateMarkerHeading();
  }

  /* Zoom pela velocidade: perto devagar (vila, curvas apertadas), mais longe depressa (para veres o que vem).
     A navegar: 17 até ~40 km/h, 16 até ~80, 15 até ~120, 14 acima. Sem rota, um nível mais longe.
     Com folga de 6 km/h para não estar sempre a mudar, e mais perto antes de uma viragem. */
  var zv = null, zl = null;
  function speedZoom(kmh) {
    zv = zv == null ? kmh : zv + (kmh - zv) * 0.3;
    var nav = RC.nav.active(), thr = [40, 80, 120], top = nav ? 17 : 16, lvl = zl == null ? top : zl;
    var want = top - thr.filter(function (t) { return zv > t; }).length;
    var curIdx = top - lvl; // quantos níveis já afastou
    if (want < lvl && zv > thr[curIdx] + 6) lvl = want;          // mais depressa: afasta
    else if (want > lvl && zv < thr[curIdx - 1] - 6) lvl = want; // mais devagar: aproxima
    else if (zl == null || lvl > top) lvl = want;
    zl = lvl;
    var z = lvl, t = nav && RC.nav.nextTurnInfo ? RC.nav.nextTurnInfo() : null;
    if (t && t.exit) {
      // saída de autoestrada (ou bifurcação): aproxima uns ~25 s antes, mesmo a andar depressa, e mais ainda
      // nos últimos 300 m, para se ver bem qual das saídas é
      var early = Math.max(500, zv / 3.6 * 25);
      if (t.d < 300) z = Math.max(z, 17);
      else if (t.d < early) z = Math.max(z, 16);
    } else if (t && t.d < 250 && zv < 90) z = Math.max(z, Math.min(top, lvl + 1)); // viragem perto: aproxima um pouco
    return Math.max(RC.map.getMinZoom(), z);
  }
  RC.speedZoom = speedZoom;

  function onPositionError(err) {
    var dot = RC.$("gps-dot"); if (dot) dot.classList.remove("ok");
    var t = RC.$("status-text");
    if (t) { t._h = null; t.textContent = { 1: "Localização bloqueada", 2: "Sem sinal de GPS", 3: "À procura do GPS…" }[err.code] || "Erro de localização"; }
    if (err.code === 1 && !deniedWarned) {
      deniedWarned = true;
      RC.toast(window.RCAndroid ? "Localização bloqueada. Em Definições do telemóvel → Apps → Rota Curva → Permissões, permite a Localização." :
        "Localização bloqueada. Abre as definições do site no navegador (cadeado junto ao endereço) e permite a Localização.", 8000);
    }
  }


  try {
    RC.initVoice();
    // o mapa de origem passou a ser o Esri (o mais rápido sem chave); o CARTO pede chave e saiu
    if (RC.settings.mapStyle === "carto" || (RC.settings.mapStyle === "osmfr" && !RC.settings.mapStyleV3)) { RC.settings.mapStyle = "esri"; RC.settings.mapStyleV3 = 1; RC.saveSettings(); }
    RC.setMapStyle(RC.settings.mapStyle in { osmfr: 1, esri: 1, topo: 1, sat: 1, outdoors: 1, pt: 1 } ? RC.settings.mapStyle : "esri");
    RC.ui.init();
    RC.favorites.init();
    RC.radars.init();
    RC.lean.init();
    RC.weather.init();
    RC.gmaps.init();
    [RC.fuel, RC.trips, RC.curvyMap, RC.layers, RC.sights, RC.stats, RC.manut, RC.photos, RC.group, RC.androidApp, RC.traffic, RC.incidents, RC.diag, RC.myRoutes, RC.reach, RC.police, RC.power, RC.segments, RC.offline, RC.offmap, RC.backup, RC.live, RC.crash, RC.voiceCmd, RC.offRoute, RC.ldlink, RC.conta].forEach(function (m) {
      try { m.init(); } catch (e) { RC.showErr(e.message); } // uma função nova com problemas não deita a app abaixo
    });

    if (!window.isSecureContext) RC.showErr("Esta página não está em HTTPS — a localização e os sensores não vão funcionar.");
    /* GPS que se recompõe sozinho: se abrires a app com a localização desligada (ou ela falhar), o Android
       não volta a dar posições a esse pedido mesmo depois de ligares a localização. Por isso, sem posição há
       mais de 10 s, o pedido é refeito (de 5 em 5 s), e também ao voltar à app ou quando a permissão muda. */
    var watchId = null, lastStart = 0;
    function startGps() {
      if (!("geolocation" in navigator)) return;
      if (watchId !== null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) {} }
      lastStart = Date.now();
      watchId = navigator.geolocation.watchPosition(onPosition, onPositionError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
    }
    function gpsStale() { return !st.lastFixAt || Date.now() - st.lastFixAt > 10000; }
    RC.restartGps = startGps;
    if (window.RCAndroid) {
      // app Android: as posições vêm do GPS do Android (também com o ecrã desligado), não do navegador
    } else if ("geolocation" in navigator) {
      startGps();
      setInterval(function () { if (gpsStale() && Date.now() - lastStart > 5000) startGps(); }, 2500);
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible" && gpsStale()) startGps(); });
      window.addEventListener("focus", function () { if (gpsStale()) startGps(); });
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: "geolocation" }).then(function (p) { p.onchange = function () { deniedWarned = false; startGps(); }; }).catch(function () {});
      }
    } else RC.$("status-text").textContent = "GPS não suportado neste navegador";

    setInterval(function () {
      if (!st.lastFixAt || RC.nav.active() || document.hidden) return;
      var t = RC.$("status-text"), secs = Math.round((Date.now() - st.lastFixAt) / 1000);
      if (t && secs > 8) { t._h = null; t.innerHTML = "<b>GPS</b> sem sinal há " + (secs < 120 ? secs + " s" : Math.round(secs / 60) + " min"); }
    }, 2000);

    RC.onPosition = onPosition; // usado pelos testes
  } catch (e) { RC.showErr(e && e.message ? e.message : String(e)); }

  // service worker: procura versão nova e, quando existe, recarrega uma vez
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", function () {
      var reg0 = null;
      navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(function (reg) { reg0 = reg; reg.update(); }).catch(function () {});
      // ao voltar à app (sem viagem a decorrer) procura outra vez versão nova
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible" && reg0 && !(RC.nav && RC.nav.active())) reg0.update().catch(function () {});
      });
      // versão nova instalada: recarrega, mas NUNCA a meio de uma viagem (espera que a rota acabe)
      var reloaded = false;
      function reloadWhenFree() {
        if (reloaded) return;
        if (RC.nav && RC.nav.active()) { setTimeout(reloadWhenFree, 20000); return; } // sem RC.nav a app falhou a abrir: recarrega já
        reloaded = true; location.reload();
      }
      navigator.serviceWorker.addEventListener("controllerchange", reloadWhenFree);
    });
  }
})(window.RC);
