/* map.js — mapa, estilos, rotação "sempre à frente" e o marcador da mota. */
"use strict";
(function (RC) {
  var S = RC.settings;

  var map = L.map("map", {
    // linhas em SVG com margem grande: acompanham o mapa ao arrastar e ao fazer zoom, sem atraso nem cortes
    zoomControl: false, attributionControl: false, renderer: L.svg({ padding: 0.6 }),
    rotate: true, rotateControl: false, touchRotate: true, shiftKeyRotate: false, compassBearing: false
  }).setView([38.7223, -9.1393], 15);
  // um só mundo, e nunca tão afastado que se veja o planeta inteiro
  map.setMinZoom(5);
  map.setMaxBounds([[-85, -180], [85, 180]]);
  map.options.maxBoundsViscosity = 1;
  RC.map = map;
  RC.mapCanRotate = !window.__rotateFailed && typeof map.setBearing === "function";

  /* Zoom com dois dedos sem atraso (no telemóvel). O leaflet-rotate, a cada movimento dos dedos, dava o zoom
     por "terminado" (zoomend + moveend): redesenhava todas as linhas, os quadrados e o resto, dezenas de vezes
     por segundo. No PC (roda do rato) isto não acontece. Agora, como no Leaflet normal, durante o gesto o
     mapa só se escala e o zoom termina uma vez, quando levantas os dedos. Rodar só começa depois de 15° de
     torção: um zoom normal já não roda o mapa um bocadinho (o que também obrigava a redesenhar tudo). */
  (function () {
    var tg = map.touchGestures;
    if (!tg || !map._animateZoomNoDelay) return;
    var noDelay = map._animateZoomNoDelay;
    map._animateZoomNoDelay = function () { if (tg._gesture) return; return noDelay.apply(this, arguments); };
    var setB = map.setBearing, unlocked = false;
    map.setBearing = function (b, o) {
      if (tg._gesture === "pinch" && tg._rotating && !unlocked) {
        var d = ((b - this.getBearing()) % 360 + 540) % 360 - 180;
        if (Math.abs(d) < 15) return;
        unlocked = true;
        tg._startBearing -= d; // continua a partir daqui, sem saltar os 15°
        return;
      }
      return setB.call(this, b, o);
    };
    map.getContainer().addEventListener("touchstart", function (e) { if (e.touches.length >= 2 && !tg._gesture) unlocked = false; }, { passive: true, capture: true });
    // os marcadores deslizam (a mota entre posições do GPS), mas não durante o zoom: aí ficam colados ao mapa
    map.on("zoomstart", function () { map.getContainer().classList.add("rc-zooming"); });
    map.on("zoomend", function () { setTimeout(function () { map.getContainer().classList.remove("rc-zooming"); }, 50); });
  })();

  /* Estilos sem chave de API. NUNCA usar tile.openstreetmap.org (bloqueou a app antes). */
  /* Rapidez medida (servicos.yml, 11 dez. 2026, mediana por quadrado): Esri em services.arcgisonline.com 0,06 s,
     Stadia 0,15 s, OSM Alemanha 0,7 s, OpenTopoMap 0,7 s; OSM France deixou de responder (15 s, 19 em 20 falharam)
     → "Detalhado" passou para o OSM Alemanha (mesmo desenho do OpenStreetMap). O CARTO NÃO serve: sem chave
     devolve "API KEY REQUIRED". Por isso o de origem é o Esri. */
  var MAP_STYLES = {
    osmfr: { url: "https://tile.openstreetmap.de/{z}/{x}/{y}.png", sub: "", max: 19, invert: true,
             attrib: 'Mapa © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · openstreetmap.de' },
    esri:  { url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", sub: "", max: 19, invert: true,
             attrib: "Mapa © Esri, HERE, Garmin, OpenStreetMap" },
    // relevo: acima do 17 o Esri quase não tem quadrados próprios em Portugal (ficava à espera de erros); amplia o 17
    topo:  { url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}", sub: "", max: 17, invert: true,
             attrib: "Mapa © Esri, HERE, Garmin, OpenStreetMap" },
    // Stadia Outdoors: caminhos de terra, trilhos e relevo bem marcados (autorizado pelo domínio do site)
    outdoors: { url: "https://tiles.stadiamaps.com/tiles/outdoors/{z}/{x}/{y}{r}.png", sub: "", max: 20, invert: true,
             attrib: '© <a href="https://stadiamaps.com/" target="_blank" rel="noopener">Stadia Maps</a> © <a href="https://openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' },
    sat:   { url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", sub: "", max: 19, invert: false,
             attrib: "Imagem © Esri, Maxar, Earthstar Geographics" },
    // mapa de Portugal guardado no telemóvel (offmap.js); não usa a internet
    pt:    { url: "", sub: "", max: 14, invert: true, attrib: "Mapa © OpenStreetMap · Protomaps (guardado no telemóvel)" }
  };
  var FALLBACK_ORDER = ["esri", "topo", "osmfr"];
  var currentStyle = MAP_STYLES[S.mapStyle] ? S.mapStyle : "esri";
  var st0 = MAP_STYLES[currentStyle];
  var tileLayer = L.tileLayer(st0.url, { subdomains: st0.sub || "abc", maxZoom: 20, maxNativeZoom: st0.max, updateWhenZooming: false, updateWhenIdle: false, keepBuffer: 4, noWrap: true }).addTo(map);
  var tileErrorCount = 0, tileLoadCount = 0, triedStyles = {};

  // URL de um quadrado do mapa atual (para guardar mapas sem rede); mesmo subdomínio que o Leaflet usa
  // (o Outdoors guarda-se como Esri: os créditos grátis do Stadia não chegam para guardar mapas inteiros; sem rede
  //  o estilo troca sozinho para o Esri guardado)
  RC.tileUrl = function (z, x, y) {
    var st = MAP_STYLES[currentStyle === "outdoors" ? "esri" : currentStyle], sub = st.sub || "abc";
    return st.url.replace("{s}", sub[Math.abs(x + y) % sub.length]).replace("{z}", z).replace("{x}", x).replace("{y}", y).replace("{r}", "");
  };
  RC.tileMaxZoom = function () { return MAP_STYLES[currentStyle === "outdoors" ? "esri" : currentStyle].max; };
  RC.setMapStyle = function (key, isFallback) {
    var s = MAP_STYLES[key]; if (!s) return;
    if (key === "pt") {
      if (!RC.offmap || !RC.offmap.ready()) { RC.toast("O mapa sem rede ainda não está no telemóvel — vê o menu ☰.", 5000); key = currentStyle === "pt" ? "osmfr" : currentStyle; s = MAP_STYLES[key]; }
    }
    if (key === "pt") { if (map.hasLayer(tileLayer)) map.removeLayer(tileLayer); }
    else if (!map.hasLayer(tileLayer)) tileLayer.addTo(map);
    if (!isFallback) triedStyles = {};
    currentStyle = key; triedStyles[key] = true; tileErrorCount = 0; tileLoadCount = 0;
    if (key !== "pt") {
      tileLayer.options.subdomains = s.sub || "abc";
      tileLayer.options.maxNativeZoom = s.max;
      tileLayer.setUrl(s.url);
    }
    if (RC.offmap) RC.offmap.update();
    RC.$("map-attrib").innerHTML = s.attrib;
    var pane = map.getPane("tilePane"); if (pane) pane.classList.toggle("invertible", !!s.invert);
    document.querySelectorAll("#mapstyle-seg button").forEach(function (b) { b.classList.toggle("active", b.dataset.v === key); });
    if (isFallback) RC.toast("Mapa: o estilo anterior não carregou, troquei para outro.", 4000);
  };
  // se o estilo atual não carregar (mapa em branco), troca sozinho para o próximo
  var lastTileAt = 0;
  tileLayer.on("tileload", function () { tileLoadCount++; lastTileAt = Date.now(); });
  /* Vigia do mapa em branco: se os quadrados do mapa estiverem a carregar há mais de 8 s,
     volta a pedi-los; se mesmo assim não vierem, troca para outro estilo. */
  var loadingSince = 0, retried = false;
  tileLayer.on("loading", function () { if (!loadingSince) loadingSince = Date.now(); });
  tileLayer.on("load", function () { loadingSince = 0; retried = false; });
  setInterval(function () {
    // só conta se nenhum quadrado chegou nos últimos 8 s (em andamento estão sempre a chegar novos)
    if (!loadingSince || Date.now() - Math.max(loadingSince, lastTileAt) < 8000 || !navigator.onLine) return;
    loadingSince = Date.now();
    if (!retried) { retried = true; tileLayer.redraw(); return; }
    retried = false;
    var i = FALLBACK_ORDER.indexOf(currentStyle), next = FALLBACK_ORDER[(i + 1) % FALLBACK_ORDER.length];
    if (next !== currentStyle) RC.setMapStyle(next, true);
  }, 4000);
  // depois de voltar a ter rede (túnel, zona sem sinal), pede de novo o que faltou
  window.addEventListener("online", function () { tileLayer.redraw(); });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") map.invalidateSize();
  });
  // os mapas da internet estão a falhar? (o mapa guardado entra por baixo — offmap.js)
  var errTimes = [];
  RC.tilesFailing = function () {
    var now = Date.now();
    errTimes = errTimes.filter(function (t) { return now - t < 30000; });
    return errTimes.length >= 3 && now - lastTileAt > 15000;
  };
  tileLayer.on("tileerror", function () {
    errTimes.push(Date.now());
    tileErrorCount++;
    if (tileErrorCount > 6 && tileLoadCount < 2) {
      var next = FALLBACK_ORDER.find(function (k) { return !triedStyles[k]; });
      if (next) RC.setMapStyle(next, true);
    }
  });

  /* ---------- Seguir a posição ----------
     Gestos do utilizador (arrastar, zoom) desligam o "seguir-me"; movimentos feitos pela app não. */
  RC.follow = { resumeTimer: null };
  // body.following esconde o botão de centrar (só aparece quando deixas de seguir: mais mapa à vista)
  (function () {
    var on = true;
    Object.defineProperty(RC.follow, "on", {
      get: function () { return on; },
      set: function (v) { on = !!v; document.body.classList.toggle("following", on); },
      enumerable: true
    });
    document.body.classList.add("following");
  })();
  var suppress = 0, suppressTimer = null;
  function programmatic(fn) {
    suppress++;
    fn();
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(function () { suppress = 0; }, 700);
  }
  RC.programmatic = programmatic;
  // mexeste no mapa: fica onde o puseste até tocares no botão de centrar (o GPS não o puxa de volta)
  function stopResume() { clearTimeout(RC.follow.resumeTimer); RC.follow.resumeTimer = null; }
  function userMoved() { stopResume(); RC.follow.on = false; }
  // arrastar é sempre teu. O zoom e a rotação também são feitos pela app, que a andar mexe no mapa a cada segundo:
  // a roda do rato, dois dedos ou dois toques contam logo, mesmo a meio de um movimento da app
  map.on("dragstart", userMoved);
  map.on("zoomstart", function () { if (suppress <= 0) userMoved(); });
  // (arrastar durante uma animação de zoom da app: o Leaflet ignora-o e toma-o por um toque, que abria o destino)
  (function (el) {
    var down = null, moved = false;
    el.addEventListener("pointerdown", function (e) { down = [e.clientX, e.clientY]; moved = false; }, true);
    el.addEventListener("pointermove", function (e) {
      if (down && !moved && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 12) { moved = true; userMoved(); }
    }, true);
    ["pointerup", "pointercancel"].forEach(function (n) { window.addEventListener(n, function () { down = null; if (moved) setTimeout(function () { moved = false; }, 400); }, true); });
    el.addEventListener("click", function (e) { if (moved) { moved = false; e.stopPropagation(); } }, true);
    el.addEventListener("wheel", userMoved, { capture: true, passive: true });
    el.addEventListener("dblclick", userMoved, true);
    el.addEventListener("touchstart", function (e) { if (e.touches.length > 1) userMoved(); }, { capture: true, passive: true });
  })(map.getContainer());
  // rodar com dois dedos: deixa de seguir (o botão de centrar volta a seguir e a rodar sozinho)
  map.on("rotate", function () {
    if (suppress <= 0) userMoved();
    var b = RC.mapCanRotate ? map.getBearing() : 0, n = RC.$("compass-needle");
    if (n) n.style.transform = "rotate(" + (-b) + "deg)"; // a agulha aponta sempre para norte
    RC.updateMarkerHeading();
  });
  RC.followLatLng = function (latlng, zoom) { programmatic(function () { map.setView(latlng, zoom, { animate: true }); }); };
  // o plugin roda o mapa no sentido contrário ao rumo: para pôr o rumo H para cima, bearing = 360 - H
  RC.setMapBearing = function (headingDeg) {
    if (!RC.mapCanRotate) return;
    programmatic(function () { map.setBearing((360 - headingDeg) % 360); });
  };
  // centro um pouco à frente da mota, para ela ficar no terço de baixo e veres mais estrada
  // (na horizontal o ecrã é baixo: a mota fica mais em baixo, a 3/4, para veres o mais possível à frente)
  RC.lookAheadCenter = function (latlng, headingDeg, zoom) {
    var sz = map.getSize(), h = sz.y * (sz.x > sz.y ? 1.15 : 1);
    var metersPerPx = 156543.03392 * Math.cos(RC.toRad(latlng[0])) / Math.pow(2, zoom);
    return RC.destPoint(latlng, h * 0.22 * metersPerPx / 1000, headingDeg);
  };
  RC.fitTemporarily = function (bounds, opts) {
    RC.follow.on = false;
    programmatic(function () { map.fitBounds(bounds, opts || { padding: [60, 60] }); });
  };
  RC.resumeFollowSoon = function (ms) {
    stopResume();
    RC.follow.resumeTimer = setTimeout(function () { RC.follow.resumeTimer = null; RC.follow.on = true; }, ms || 3000);
  };
  /* Rotação: sem viagem, norte sempre para cima; em viagem, o mapa sempre virado para a frente.
     A bússola, em viagem, põe o norte para cima até lhe tocares outra vez ou a viagem acabar. */
  RC.northLock = false;
  RC.headingUp = function () { return !!(RC.nav && RC.nav.active()) && !RC.northLock; };
  RC.headingChanged = function () {
    RC.northLock = false;
    var h = RC.state.lastGoodHeading;
    RC.setMapBearing(RC.headingUp() && h !== null ? h : 0); RC.updateMarkerHeading();
  };
  RC.recenter = function () {
    stopResume();
    RC.follow.on = true;
    if (RC.trips) RC.trips.clearView();
    if (RC.ui && RC.ui.exitView) RC.ui.exitView(false); // estavas a ver uma volta no mapa: acabou
    var h = RC.state.lastGoodHeading;
    RC.setMapBearing(RC.headingUp() && h !== null ? h : 0);
    if (marker) RC.followLatLng(marker.getLatLng(), Math.max(map.getZoom(), 16));
  };
  /* antes de mostrar outra coisa no mapa (uma volta, um percurso…): guarda o sítio que estavas a ver (null = estavas a
     seguir a tua posição); no fim RC.backToView(isso) volta lá */
  RC.holdView = function () { return RC.follow.on ? null : { c: map.getCenter(), z: map.getZoom() }; };
  RC.backToView = function (h) {
    if (!h) { RC.recenter(); return; }
    programmatic(function () { map.setView(h.c, h.z, { animate: false }); });
  };
  // fim da viagem: norte para cima; só volta à tua posição se a estavas a seguir (ou a app ia voltar a ela)
  RC.settleView = function () { if (RC.follow.on || RC.follow.resumeTimer) RC.recenter(); else { RC.setMapBearing(0); RC.updateMarkerHeading(); } };
  // a página recarregou sozinha (versão ou dados novos): abre no sítio que estavas a ver
  try {
    var old = JSON.parse(sessionStorage.getItem("motonav_view") || "null");
    sessionStorage.removeItem("motonav_view");
    if (old && Date.now() - old.t < 30000) { programmatic(function () { map.setView(old.c, old.z, { animate: false }); }); RC.follow.on = false; }
  } catch (e) { /* nada */ }
  window.addEventListener("pagehide", function () {
    if (RC.follow.on || (RC.nav && RC.nav.active())) return;
    var c = map.getCenter();
    try { sessionStorage.setItem("motonav_view", JSON.stringify({ c: [c.lat, c.lng], z: map.getZoom(), t: Date.now() })); } catch (e) { /* nada */ }
  });
  // a seta aponta para o rumo real em qualquer rotação do mapa (ecrã = rumo + rotação do mapa)
  RC.updateMarkerHeading = function () {
    var h = RC.state.lastGoodHeading;
    if (h === null) return;
    var b = RC.mapCanRotate ? map.getBearing() : 0;
    RC.rotateMarker(((h + b) % 360 + 360) % 360);
  };

  /* ---------- Marcador da mota ---------- */
  RC.bikeSvg = function (color, size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" style="display:block;filter:drop-shadow(0 3px 6px rgba(0,0,0,.5))">' +
      '<circle cx="24" cy="24" r="21" fill="' + color + '" opacity="0.16"/>' +
      '<g transform="translate(24,24)"><path d="M0,-16 L9,10 L0,5 L-9,10 Z" fill="' + color + '" stroke="#0B0E10" stroke-width="1.5" stroke-linejoin="round"/></g></svg>';
  };
  var marker = null, accuracyCircle = null, currentHeading = 0;
  function buildIcon() {
    return L.divIcon({ className: "bike-marker", html: RC.bikeSvg(S.pinColor, S.pinSize), iconSize: [S.pinSize, S.pinSize], iconAnchor: [S.pinSize / 2, S.pinSize / 2] });
  }
  RC.placeMarker = function (latlng, accuracy) {
    if (!marker) {
      marker = L.marker(latlng, { icon: buildIcon(), interactive: false }).addTo(map);
      accuracyCircle = L.circle(latlng, { radius: 15, color: S.pinColor, weight: 1, fillOpacity: 0.08, opacity: 0.35, interactive: false }).addTo(map);
    } else { marker.setLatLng(latlng); accuracyCircle.setLatLng(latlng); }
    accuracyCircle.setRadius(Math.min(300, Math.max(8, accuracy || 15)));
  };
  RC.rotateMarker = function (deg) {
    currentHeading = deg;
    var el = marker && marker.getElement();
    var g = el && el.querySelector("svg > g");
    if (g) g.setAttribute("transform", "translate(24,24) rotate(" + deg + ")");
  };
  RC.refreshMarkerStyle = function () {
    RC.$("pin-size-preview").innerHTML = RC.bikeSvg(S.pinColor, 48);
    if (!marker) return;
    marker.setIcon(buildIcon()); RC.rotateMarker(currentHeading); accuracyCircle.setStyle({ color: S.pinColor });
  };

  window.addEventListener("resize", function () { map.invalidateSize(); });
  // altura da barra de cima → CSS (--top-h), para o inclinómetro e o tempo nunca ficarem por cima do destino
  var topbar = document.querySelector(".topbar");
  function setTopH() { document.documentElement.style.setProperty("--top-h", topbar.getBoundingClientRect().height + "px"); }
  // e a do painel de baixo (--dash-h), para os botões do mapa e os avisos ficarem por cima dele
  var dash = document.querySelector(".hud-bottom");
  function setDashH() { document.documentElement.style.setProperty("--dash-h", dash.getBoundingClientRect().height + "px"); }
  if (window.ResizeObserver) { new ResizeObserver(setTopH).observe(topbar); new ResizeObserver(setDashH).observe(dash); }
  setTopH(); setDashH();
  window.addEventListener("orientationchange", function () { setTimeout(function () { map.invalidateSize(); }, 300); });
})(window.RC);
