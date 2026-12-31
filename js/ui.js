/* ui.js — painéis, pesquisa, definições e o botão "voltar" do Android. */
"use strict";
(function (RC) {
  var S = RC.settings, $ = RC.$;

  /* ---------- Painéis ----------
     Cada painel tem (opcionalmente) um fundo escuro por trás que o fecha ao tocar. */
  var PANELS = {
    "drawer": "scrim",
    "search-overlay": null,
    "route-sheet": "route-sheet-scrim",
    "loop-sheet": "loop-sheet-scrim",
    "route-choices-sheet": "route-choices-scrim",
    "weather-sheet": "weather-sheet-scrim",
    "tripd-sheet": "tripd-sheet-scrim",
    "seg-sheet": "seg-sheet-scrim",
    "navs-sheet": "navs-sheet-scrim",
    "trip-sheet": "trip-sheet-scrim",
    "trips-sheet": "trips-sheet-scrim",
    "fav-sheet": "fav-sheet-scrim",
    "arrival-sheet": "arrival-sheet-scrim",
    "layers-sheet": "layers-sheet-scrim",
    "near-sheet": "near-sheet-scrim",
    "stats-sheet": "stats-sheet-scrim",
    "photo-sheet": "photo-sheet-scrim",
    "bike-sheet": "bike-sheet-scrim",
    "group-sheet": "group-sheet-scrim",
    "check-sheet": "check-sheet-scrim"
  };
  function isOpen(id) { return $(id).classList.contains("open"); }
  function openPanel(id) {
    Object.keys(PANELS).forEach(function (p) { if (p !== id && isOpen(p)) closePanel(p); });
    $(id).classList.add("open");
    if (id === "route-choices-sheet") $(id).classList.remove("mini");
    if (PANELS[id]) $(PANELS[id]).classList.add("open");
    armBackGuard();
  }
  function closePanel(id) {
    var was = isOpen(id);
    $(id).classList.remove("open");
    if (PANELS[id]) $(PANELS[id]).classList.remove("open");
    // fechar a escolha de rotas sem escolher = cancelar (apaga as linhas de pré-visualização)
    if (was && id === "route-choices-sheet") {
      if (!RC.nav.active()) RC.stopSpeech();
      RC.clearPreview();
      if (!RC.nav.active()) $("search-label").textContent = "Para onde vamos?";
    }
    if (was && id === "search-overlay") $("search-input").blur();
  }
  function openPanels() { return Object.keys(PANELS).filter(isOpen); }
  function closeAll() { openPanels().forEach(closePanel); }

  /* ---------- Botão "voltar" do Android ----------
     Há sempre uma entrada extra no histórico do navegador. Quando carregas em "voltar":
     1) fecha o painel aberto; 2) com rota ativa, pede segundo toque para cancelar a rota;
     3) sem nada aberto, pede segundo toque para sair. */
  var exitArmed = false, cancelArmed = false, rearmTimer = null;
  function armBackGuard() {
    if (!history.state || history.state.rc !== 1) history.pushState({ rc: 1 }, "");
  }
  /* ---------- Ver no mapa e voltar ----------
     "Ver no mapa" (uma volta gravada, o percurso no fim da viagem…) fecha o painel para se ver o mapa; o
     destino lá em cima passa a dizer "‹ Voltar …": tocar nele (ou no voltar do Android) volta ao painel. */
  var viewRet = null;
  function viewOnMap(panelId, title, onExit) {
    var keepPrev = viewRet ? viewRet.prev : $("search-label").textContent;
    closeAll();
    viewRet = { panel: panelId, onExit: onExit, prev: keepPrev };
    $("search-label").textContent = "‹ Voltar" + (title ? " · " + title : "");
    $("search-chip").classList.add("view-back");
    armBackGuard();
  }
  function exitView(reopen) {
    if (!viewRet) return false;
    var v = viewRet; viewRet = null;
    $("search-chip").classList.remove("view-back");
    $("search-label").textContent = v.prev;
    if (v.onExit) v.onExit();
    if (reopen && v.panel) openPanel(v.panel);
    return true;
  }

  function onBack() {
    if (RC.dialog && RC.dialog.close()) { armBackGuard(); return; } // pergunta aberta: voltar = cancelar
    var open = openPanels();
    if (open.length) { open.forEach(closePanel); armBackGuard(); return; }
    if (exitView(true)) { armBackGuard(); return; }
    if (RC.nav.active()) {
      if (RC.nav.onDetour()) { RC.nav.stop(); } // num desvio, voltar = desistir do desvio e continuar a rota
      else if (cancelArmed) { cancelArmed = false; RC.nav.clear(); RC.toast("Rota cancelada."); }
      else {
        cancelArmed = true; RC.toast("Carrega outra vez em voltar para cancelar a rota.", 3000);
        setTimeout(function () { cancelArmed = false; }, 3000);
      }
      armBackGuard(); return;
    }
    if (!exitArmed) {
      // não volta a pôr a entrada extra: o próximo "voltar" sai da app
      exitArmed = true;
      RC.toast("Carrega outra vez em voltar para sair.", 2500);
      clearTimeout(rearmTimer);
      rearmTimer = setTimeout(function () { exitArmed = false; armBackGuard(); }, 2500);
      return;
    }
    history.back();
  }

  /* ---------- Destino escolhido (pesquisa, mapa, favorito) ---------- */
  var pending = null, chosenMode = S.lastMode || "fast";
  function chooseDest(latlng, label) {
    pending = { latlng: latlng, label: label };
    $("route-sheet-dest").textContent = label;
    if (RC.segments && RC.segments.paintSheet) RC.segments.paintSheet(latlng);
    openPanel("route-sheet");
    RC.favorites.updateToggle();
  }
  function applyModeButtons() {
    document.querySelectorAll("#route-sheet .sheet-opt").forEach(function (b) { b.classList.toggle("active", b.dataset.mode === chosenMode); });
  }

  /* ---------- Pesquisa ---------- */
  var resultsEl, searchSeq = 0, debounce = null;
  var PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 6-9 12-9 12s-9-6-9-12a9 9 0 0 1 18 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
  function hint(msg) { resultsEl.innerHTML = '<div class="search-hint">' + RC.escHtml(msg) + "</div>"; }
  /* Resultados no mapa: "Ver no mapa" põe um ponto em cada um (os mais perto) e enquadra-os; tocar num
     ponto escolhe-o como destino; "‹ Voltar" lá em cima volta à lista. */
  var resLayer = null;
  function clearResLayer() { if (resLayer) { RC.map.removeLayer(resLayer); resLayer = null; } }
  function showOnMap(items, title) {
    clearResLayer();
    var list = items.slice(0, 30);
    resLayer = L.layerGroup().addTo(RC.map);
    list.forEach(function (it, i) {
      L.marker([it.lat, it.lon], { icon: L.divIcon({ className: "", iconSize: null,
        html: '<div class="res-pin"><b>' + (i + 1) + "</b><span>" + RC.escHtml(it.name.length > 18 ? it.name.slice(0, 17) + "…" : it.name) + (it.where ? "<i>" + RC.escHtml(it.where) + "</i>" : "") + "</span></div>" }) })
        .on("click", function () { clearResLayer(); RC.ui.exitView(false); chooseDest([it.lat, it.lon], it.name); })
        .addTo(resLayer);
    });
    RC.ui.viewOnMap("search-overlay", title, clearResLayer);
    var pts = list.slice(0, 10).map(function (it) { return [it.lat, it.lon]; });
    if (RC.state.lastLatLng) pts.push(RC.state.lastLatLng);
    if (pts.length) RC.fitTemporarily(L.latLngBounds(pts), { padding: [50, 80] });
  }
  RC.ui_showResultsOnMap = showOnMap;
  function renderResults(items, emptyMsg, title) {
    if (!items.length) return hint(emptyMsg);
    resultsEl.innerHTML = "";
    if (items.length >= 2) {
      var head = document.createElement("button");
      head.className = "results-map";
      head.id = "btn-results-map";
      head.textContent = "🗺️ Ver " + Math.min(30, items.length) + " no mapa";
      head.addEventListener("click", function () { showOnMap(items, title || $("search-input").value || "pesquisa"); });
      resultsEl.appendChild(head);
    }
    items.forEach(function (it) {
      var div = document.createElement("div");
      div.className = "result-item";
      div.innerHTML = PIN + '<div class="result-body"><div class="result-title">' + RC.escHtml(it.name) + '</div><div class="result-sub">' + RC.escHtml(it.sub || "") + "</div></div>" +
        '<div class="result-sub result-dist hud-num">' + RC.fmtDist(it.d) + "</div>";
      div.addEventListener("click", function () { chooseDest([it.lat, it.lon], it.name); });
      resultsEl.appendChild(div);
    });
  }
  function setChip(key) { document.querySelectorAll("#poi-chips button").forEach(function (b) { b.classList.toggle("active", b.dataset.k === key); }); }
  function runCategory(key) {
    var my = ++searchSeq;
    setChip(key);
    hint("A procurar perto de ti…");
    RC.poi.searchCategory(key).then(function (items) {
      if (my === searchSeq) renderResults(items, "Nada encontrado perto de ti.", RC.poi.categories[key].n);
    }).catch(function () { if (my === searchSeq) hint("Sem rede ou servidor ocupado — tenta de novo daqui a pouco."); });
  }
  function runText(q) {
    var my = ++searchSeq;
    var cat = RC.poi.categoryFor(q);
    if (cat) { searchSeq--; return runCategory(cat); }
    RC.poi.searchText(q, function (partial) { if (my === searchSeq) renderResults(partial, ""); })
      .then(function (items) { if (my === searchSeq) renderResults(items, "Sem resultados. Tenta outro nome, ou toca no sítio diretamente no mapa."); })
      .catch(function () { if (my === searchSeq) hint("Erro na pesquisa — verifica a ligação à internet."); });
  }

  /* ---------- Segmentos das definições ---------- */
  function seg(id, isActive, onPick) {
    var el = $(id);
    function paint() { el.querySelectorAll("button").forEach(function (b) { b.classList.toggle("active", isActive(b.dataset.v)); }); }
    el.addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      onPick(b.dataset.v); RC.saveSettings(); paint();
    });
    paint();
    return paint;
  }
  /* Tema "Auto": escuro do pôr ao nascer do sol, calculado para onde estás (RC.sun); revisto a cada minuto. */
  function autoMode() {
    var p = RC.state.lastLatLng || RC.refPoint(), now = Date.now(), t = RC.sun.times(p, now);
    return now >= t.rise && now < t.set ? "light" : "dark";
  }
  function applyTheme() {
    var mode = S.theme === "auto" ? autoMode() : S.theme;
    if (document.documentElement.getAttribute("data-theme") === mode) return;
    document.documentElement.setAttribute("data-theme", mode);
    // barra de cima (hora, bateria) e de baixo do telemóvel com a cor do tema, como numa app
    var bar = mode === "light" ? "#FFFFFF" : "#171A1D", meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", bar);
    if (window.RCAndroid && window.RCAndroid.bars) try { window.RCAndroid.bars(bar, mode === "light"); } catch (e) { /* app antiga */ }
    if (RC.nav && RC.nav.redraw) RC.nav.redraw(); // as cores da rota dependem do tema
  }
  RC.applyTheme = applyTheme;
  function highlightSwatch() {
    document.querySelectorAll("#pin-colors .swatch").forEach(function (s) { s.classList.toggle("active", !!s.dataset.c && s.dataset.c.toLowerCase() === S.pinColor.toLowerCase()); });
  }

  function init() {
    resultsEl = $("search-results");

    // fundos escuros fecham o respetivo painel
    Object.keys(PANELS).forEach(function (id) { if (PANELS[id]) $(PANELS[id]).addEventListener("click", function () { closePanel(id); }); });

    // pesquisa
    $("search-chip").addEventListener("click", function () { if (exitView(true)) return; openPanel("search-overlay"); $("search-input").focus(); RC.poi.preload(); });
    $("chip-x").addEventListener("click", function (e) { e.stopPropagation(); RC.nav.stop(); });
    $("btn-close-search").addEventListener("click", function () { closePanel("search-overlay"); });
    $("search-input").addEventListener("input", function (e) {
      var q = e.target.value.trim();
      clearTimeout(debounce);
      setChip(null);
      if (q.length < 2) { searchSeq++; return hint("Escreve o que procuras, ou toca numa categoria"); }
      hint("A pesquisar…");
      debounce = setTimeout(function () { runText(q); }, 350);
    });
    $("search-input").addEventListener("keydown", function (e) { if (e.key === "Enter") { clearTimeout(debounce); var q = e.target.value.trim(); if (q.length >= 2) runText(q); } });
    document.querySelectorAll("#poi-chips button").forEach(function (b) {
      b.addEventListener("click", function () { $("search-input").value = ""; runCategory(b.dataset.k); });
    });

    // painel do destino
    applyModeButtons();
    document.querySelectorAll("#route-sheet .sheet-opt").forEach(function (b) {
      b.addEventListener("click", function () { chosenMode = b.dataset.mode; applyModeButtons(); });
    });
    seg("toll-seg", function (v) { return v === S.tollPref; }, function (v) { S.tollPref = v; });
    seg("surface-seg", function (v) { return v === (S.surface || "paved"); }, function (v) { S.surface = v; });
    $("btn-confirm-route").addEventListener("click", function () {
      if (!pending) return;
      if (!RC.state.lastLatLng) { RC.toast("Ainda não tenho a tua posição por GPS — espera uns segundos."); return; }
      closePanel("route-sheet");
      S.lastMode = chosenMode; RC.saveSettings();
      RC.requestRoute(RC.state.lastLatLng, pending.latlng, pending.label, chosenMode);
    });

    // percurso circular
    var loopKm = 20, loopMin = 0, slider = $("loop-km-slider");
    function setLoopKm(km) {
      loopKm = km; loopMin = 0; slider.value = km; $("loop-km-label").textContent = km + " km";
      document.querySelectorAll("#loop-dist-row button").forEach(function (b) { b.classList.toggle("active", +b.dataset.km === km); });
      document.querySelectorAll("#loop-time-row button").forEach(function (b) { b.classList.remove("active"); });
    }
    // volta pelo tempo que tens: os km saem da velocidade média de cada tipo de volta (routing.js afina)
    var LOOP_KMH = { fast: 40, curvy: 34, dirt: 24 };
    document.querySelectorAll("#loop-dist-row button").forEach(function (b) { b.addEventListener("click", function () { setLoopKm(+b.dataset.km); }); });
    document.querySelectorAll("#loop-time-row button").forEach(function (b) {
      b.addEventListener("click", function () {
        loopMin = +b.dataset.min;
        document.querySelectorAll("#loop-dist-row button").forEach(function (x) { x.classList.remove("active"); });
        document.querySelectorAll("#loop-time-row button").forEach(function (x) { x.classList.toggle("active", x === b); });
        $("loop-km-label").textContent = "≈ " + loopMin / 60 + " h";
      });
    });
    slider.addEventListener("input", function (e) { setLoopKm(+e.target.value); });
    // menu Viagem: tudo o que não é preciso o tempo todo fica aqui, para o ecrã não encher
    function openMenu() {
      RC.fuel.render();
      $("btn-gpx-export").style.display = RC.nav.active() ? "" : "none";
      $("btn-refuel").style.display = RC.fuel.enabled() ? "" : "none";
      openPanel("trip-sheet");
    }
    $("btn-plan-trip").addEventListener("click", openMenu);
    // a andar não há ☰ no ecrã: tocar no painel dos números (ou no desenho da curva) abre o menu
    document.querySelector(".hud-bottom").addEventListener("click", function (e) { if (!e.target.closest("button")) openMenu(); });
    $("curve-box").addEventListener("click", openMenu);
    $("btn-open-loop").addEventListener("click", function () { openPanel("loop-sheet"); });
    $("btn-trips").addEventListener("click", function () { openPanel("trips-sheet"); RC.trips.renderList(); });
    $("btn-navs").addEventListener("click", function () { openPanel("navs-sheet"); RC.trips.renderNavs(); });
    $("btn-favs").addEventListener("click", function () { openPanel("fav-sheet"); });
    $("btn-offline").addEventListener("click", function () { RC.offmap.menu(); });
    $("btn-curvy").addEventListener("click", function () { RC.curvyMap.toggle(); });
    $("btn-live").addEventListener("click", function () { RC.live.toggle(); });
    $("btn-refuel").addEventListener("click", function () { RC.fuel.refuel(); });
    $("btn-gpx-import").addEventListener("click", function () { RC.trips.importGPX(); });
    $("btn-gpx-export").addEventListener("click", function () { RC.trips.exportRoute(); });
    seg("record-seg", function (v) { return (v === "on") === (S.recordTrips !== false); }, function (v) { S.recordTrips = v === "on"; });
    // LOCK Down: as viagens de mota dão pontos lá (RC.trips.toLockDown). Desligado por omissão: o telemóvel não
    // distingue a mota do carro. Ao ligar, só contam as viagens a partir desse momento.
    var paintLd = seg("lockdown-seg", function (v) { return (v === "on") === !!S.lockdownOn; }, function (v) {
      S.lockdownOn = v === "on";
      if (S.lockdownOn) S.lockdownSince = Date.now(); else delete S.lockdownSince;
    });
    seg("loop-style-seg", function (v) { return v === (S.loopStyle || "fast"); }, function (v) { S.loopStyle = v; });
    $("btn-confirm-loop").addEventListener("click", function () {
      closePanel("loop-sheet");
      if (!RC.state.lastLatLng) { RC.toast("Espera pela localização GPS antes de criar um percurso."); return; }
      var st = S.loopStyle || "fast";
      if (loopMin) RC.requestLoop(RC.state.lastLatLng, Math.round(LOOP_KMH[st] * loopMin / 60), st, loopMin * 60);
      else RC.requestLoop(RC.state.lastLatLng, loopKm, st);
    });

    // tocar no mapa: fecha o painel aberto, senão escolhe esse ponto como destino
    // escolha de rotas: minimizar/mostrar (toque no ▾, na pega ou no mapa) e cancelar no ✕
    function toggleChoices(force) {
      var sh = $("route-choices-sheet"), mini = typeof force === "boolean" ? force : !sh.classList.contains("mini");
      sh.classList.toggle("mini", mini);
    }
    $("btn-choices-min").addEventListener("click", function () { toggleChoices(); });
    $("choices-handle").addEventListener("click", function () { toggleChoices(); });
    $("choices-title").addEventListener("click", function () { toggleChoices(false); });
    $("btn-choices-cancel").addEventListener("click", function () { closePanel("route-choices-sheet"); });
    enableDrag(toggleChoices);
    RC.map.on("click", function (e) {
      // opções de rota à vista: com o painel aberto, um toque mostra o mapa; já minimizado, "Passar por aqui?"
      if (isOpen("route-choices-sheet")) {
        if (!$("route-choices-sheet").classList.contains("mini")) { toggleChoices(true); return; }
        RC.routeVia([e.latlng.lat, e.latlng.lng]); return;
      }
      if (openPanels().length) { closeAll(); return; }
      var ll = [e.latlng.lat, e.latlng.lng];
      chooseDest(ll, "Local selecionado no mapa");
      RC.fetchJson("https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=" + ll[0] + "&lon=" + ll[1], null, 8000).then(function (d) {
        var name = (d && (d.name || (d.display_name && d.display_name.split(",")[0]))) || "Ponto no mapa";
        if (pending && pending.latlng === ll) { pending.label = name; $("route-sheet-dest").textContent = name; }
      }).catch(function () { if (pending && pending.latlng === ll) { pending.label = "Ponto no mapa"; $("route-sheet-dest").textContent = "Ponto no mapa"; } });
    });

    $("btn-recenter").addEventListener("click", RC.recenter);

    // definições
    function openSettings() {
      RC.fuel.render();
      RC.offmap.status();
      // cada secção abre-se com um toque: ao abrir as Definições começam todas fechadas
      document.querySelectorAll("#drawer details[open]").forEach(function (d) { d.open = false; });
      document.querySelectorAll("#drawer .qa").forEach(function (q) { q.hidden = true; });
      openPanel("drawer");
      RC.poi.status().then(function (t) { $("data-status").textContent = t; });
      lockdownStatus();
    }
    // Ligações › LOCK Down: no telemóvel do LOCK Down o estado da ligação local; noutro dispositivo, ligar pelo
    // código do LOCK Down (ldlink.js) e o estado dessa ligação
    function lockdownStatus() {
      var st = RC.ldlink.local(), linked = RC.ldlink.linked(), here = st !== "sem";
      var txt = here ? { ligada: "Ligado ✓", pendente: "Aceita no LOCK Down", desligada: "Desligado no LOCK Down", nova: "Ainda sem viagens" }[st] || st
        : linked ? { espera: "À espera do LOCK Down", ligada: "Ligado ✓", desligada: "Desligado no LOCK Down" }[S.ldState] || "À espera do LOCK Down"
        : "Não ligado";
      $("lockdown-state").textContent = txt;
      $("lockdown-dev").textContent = RC.ldlink.name().replace("Rota Curva · ", "") + (here ? " · neste telemóvel" : linked ? " · código " + RC.ldlink.canal().slice(0, 4) + "…" : "");
      paintLd();
      $("lockdown-seg").closest(".set-row").style.display = here || linked ? "" : "none";
      // ler o QR também no telemóvel do LOCK Down: o código vai pela conta para os outros aparelhos
      $("ld-off").style.display = linked ? "none" : "";
      $("ld-on").style.display = linked ? "" : "none";
    }
    function ldPair(v) { if (v && RC.ldlink.pair(v)) lockdownStatus(); }
    $("btn-ld-qr").addEventListener("click", function () {
      RC.ldlink.scan().then(function (v) { if (v) ldPair(v); else if (v === false) pasteCode(); }); // sem câmara: colar
    });
    function pasteCode() { RC.prompt("Código do LOCK Down", "", { ok: "Ligar", placeholder: "ld1:…" }).then(ldPair); }
    $("btn-ld-paste").addEventListener("click", pasteCode);
    $("btn-ld-test").addEventListener("click", function () { RC.ldlink.test(); });
    $("btn-ld-unpair").addEventListener("click", function () {
      RC.confirm("Desligar deste LOCK Down? As viagens deixam de dar pontos lá.", { ok: "Desligar", danger: true })
        .then(function (ok) { if (ok) { RC.ldlink.unpair(); lockdownStatus(); } });
    });
    $("btn-settings").addEventListener("click", openSettings);
    $("btn-close-drawer").addEventListener("click", function () { closePanel("drawer"); });
    var paintTheme = seg("theme-seg", function (v) { return v === S.theme; }, function (v) { S.theme = v; applyTheme(); });
    $("btn-theme").addEventListener("click", function () {
      var order = ["dark", "light", "auto"];
      S.theme = order[(order.indexOf(S.theme) + 1) % 3]; RC.saveSettings(); applyTheme(); paintTheme();
    });
    // quem estava no escuro de origem passa uma vez para "Auto" (claro de dia, escuro de noite); dá para voltar
    if (!S.themeSun) { if (S.theme === "dark") S.theme = "auto"; S.themeSun = 1; RC.saveSettings(); paintTheme(); }
    // a mota com a cor da app (lilás) para quem tinha a cor de origem antiga (turquesa); quem escolheu outra mantém-na
    if (!S.pinLilac) { if ((S.pinColor || "").toLowerCase() === "#47d9c4") { S.pinColor = "#A994FF"; if (RC.refreshMarkerStyle) RC.refreshMarkerStyle(); } S.pinLilac = 1; RC.saveSettings(); }
    setInterval(function () { if (S.theme === "auto") applyTheme(); }, 60000);
    applyTheme();
    // instalar como app (Android: fica uma app a sério no telemóvel, que se atualiza sozinha)
    // app Android a sério (android/): descarrega o APK; dentro dela este grupo desaparece
    if (RC.native) $("install-group").style.display = "none";
    if (RC.native) $("voice-select").style.display = "none"; // na app Android a voz é a do telemóvel (não há lista)
    $("btn-apk").addEventListener("click", function () { window.open(RC.APK_URL, "_blank"); });
    var installEvt = null;
    window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); installEvt = e; $("btn-install").style.display = ""; });
    $("btn-install").addEventListener("click", function () {
      if (!installEvt) return;
      installEvt.prompt();
      installEvt.userChoice.then(function () { installEvt = null; $("btn-install").style.display = "none"; });
    });
    seg("mapstyle-seg", function (v) { return v === S.mapStyle; }, function (v) { S.mapStyle = v; RC.setMapStyle(v); });
    // bússola: sem viagem põe o norte para cima (se rodaste com dois dedos); em viagem alterna norte / à frente
    $("btn-compass").addEventListener("click", function () {
      if (!RC.nav.active()) { RC.northLock = false; RC.setMapBearing(0); RC.updateMarkerHeading(); return; }
      RC.northLock = !RC.northLock;
      if (RC.northLock) { RC.setMapBearing(0); RC.updateMarkerHeading(); } else RC.recenter();
      RC.toast(RC.northLock ? "Norte para cima" : "Mapa sempre à frente", 1800);
    });
    // avisos de curva: números de 1 a 6 (de origem) ou simples; a legenda segue o modo
    function curveLegend() { var n = S.curveNotes !== "simple"; $("legend-num").style.display = n ? "" : "none"; $("legend-simple").style.display = n ? "none" : ""; }
    seg("curvenotes-seg", function (v) { return v === (S.curveNotes === "simple" ? "simple" : "num"); }, function (v) { S.curveNotes = v; curveLegend(); });
    curveLegend();
    // (?) ao lado de uma opção: mostra/esconde a explicação curta por baixo
    $("drawer").addEventListener("click", function (e) {
      var q = e.target.closest(".q"); if (!q) return;
      e.preventDefault();
      var row = q.closest(".set-row"), qa = row && row.nextElementSibling;
      if (qa && qa.classList.contains("qa")) qa.hidden = !qa.hidden;
    });
    seg("roadfx-seg", function (v) { return (v === "on") === (S.roadFx !== false); }, function (v) { S.roadFx = v === "on"; });
    seg("autozoom-seg", function (v) { return (v === "on") === (S.autoZoom !== false); }, function (v) { S.autoZoom = v === "on"; });
    seg("autosave-seg", function (v) { return v === (S.autoSave || "wifi"); }, function (v) { S.autoSave = v; });
    seg("voice-seg", function (v) { return (v === "on") === S.voiceOn; }, function (v) { S.voiceOn = v === "on"; });
    seg("pause-seg", function (v) { return (v === "on") === (S.pause !== false); }, function (v) { S.pause = v === "on"; });
    seg("sights-seg", function (v) { return (v === "on") === (S.sights !== false); }, function (v) { S.sights = v === "on"; });
    seg("checklist-seg", function (v) { return (v === "on") === !!S.checklist; }, function (v) { S.checklist = v === "on"; });
    seg("radar-seg", function (v) { return v === S.radarShow; }, function (v) { S.radarShow = v; RC.radars.render(); });
    seg("radar-warn-seg", function (v) { return +v === (S.radarWarn || 500); }, function (v) { S.radarWarn = +v; });
    seg("limit-seg", function (v) { return (v === "on") === (S.limitOn !== false); }, function (v) { S.limitOn = v === "on"; RC.speedLimit.paint(RC.state.lastSpeedKmh || 0); });
    $("pin-colors").addEventListener("click", function (e) {
      var sw = e.target.closest(".swatch"); if (!sw || !sw.dataset.c) return;
      S.pinColor = sw.dataset.c; RC.saveSettings(); RC.refreshMarkerStyle(); highlightSwatch();
    });
    $("pin-color-custom").addEventListener("input", function (e) { S.pinColor = e.target.value; RC.saveSettings(); RC.refreshMarkerStyle(); highlightSwatch(); });
    $("pin-size").value = S.pinSize;
    $("pin-size").addEventListener("input", function (e) { S.pinSize = +e.target.value; RC.saveSettings(); RC.refreshMarkerStyle(); });
    highlightSwatch();
    RC.refreshMarkerStyle();

    // botão voltar
    history.replaceState({ rc: 0 }, "");
    armBackGuard();
    window.addEventListener("popstate", onBack);
  }

  /* ---------- Arrastar painéis ----------
     Painéis de baixo: arrastar pela pega (ou pelo título) para baixo fecha; a escolha de rotas
     desce até ficar só o título e sobe outra vez. Definições: arrastar para a direita fecha. */
  function enableDrag(toggleChoices) {
    var suppressClick = false;
    document.addEventListener("click", function (e) { if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
    function track(el, axis, onEnd, canStart) {
      var st = null;
      el.addEventListener("pointerdown", function (e) {
        if (e.button > 0 || !canStart(e)) return;
        st = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId, moved: false, base: 0 };
        st.base = axis === "y" && el.classList.contains("mini") ? el.offsetHeight - 92 : 0;
      });
      el.addEventListener("pointermove", function (e) {
        if (!st || e.pointerId !== st.id) return;
        var dx = e.clientX - st.x, dy = e.clientY - st.y, d = axis === "y" ? dy : dx;
        if (!st.moved) {
          var main = Math.abs(d), other = Math.abs(axis === "y" ? dx : dy);
          if (main < 8) return;
          if (other > main) { st = null; return; } // gesto na outra direção (deslizar a lista, por exemplo)
          if (axis === "x" && d < 0) { st = null; return; }
          st.moved = true;
          try { el.setPointerCapture(e.pointerId); } catch (err) {}
          el.style.transition = "none";
        }
        var off = Math.max(0, st.base + d);
        el.style.transform = axis === "y" ? "translateY(" + off + "px)" : "translateX(" + off + "px)";
        st.off = off; st.d = d;
      });
      function end(e) {
        if (!st || e.pointerId !== st.id) return;
        var s0 = st; st = null;
        if (!s0.moved) return;
        suppressClick = true; setTimeout(function () { suppressClick = false; }, 350);
        el.style.transition = ""; el.style.transform = "";
        var v = s0.d / Math.max(1, Date.now() - s0.t); // px/ms
        onEnd(s0.off, v);
      }
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    }
    var header = function (e) { return !e.target.closest("button, input, select, a") && !!e.target.closest(".sheet-handle, h3, .sheet-title-row"); };
    Object.keys(PANELS).forEach(function (id) {
      var el = $(id);
      if (!el || !el.classList.contains("sheet")) return;
      track(el, "y", function (off, v) {
        var h = el.offsetHeight;
        // um gesto rápido conta, mas só se o dedo andou pelo menos 40 px (um toque tremido não fecha nada)
        var fling = Math.abs(off - (el.classList.contains("mini") ? h - 92 : 0)) > 40;
        if (id === "route-choices-sheet") toggleChoices((fling && v > 0.4) || (!(fling && v < -0.4) && off > h * 0.35));
        else if (off > Math.min(140, h * 0.3) || (fling && v > 0.5)) closePanel(id);
      }, header);
    });
    var drawer = $("drawer");
    track(drawer, "x", function (off, v) {
      if (off > drawer.offsetWidth * 0.3 || (off > 40 && v > 0.5)) closePanel("drawer");
    }, function (e) { return !e.target.closest("input, select, textarea, .seg, .swatches"); });
  }

  RC.ui = {
    init: init, open: openPanel, close: closePanel, closeAll: closeAll, viewOnMap: viewOnMap, exitView: exitView,
    chooseDest: chooseDest, pending: function () { return pending; }
  };
})(window.RC);
