/* android.js — quando a página corre dentro da app Android (android/, ponte window.RCAndroid):
   voz do Android, notificação FIXA da viagem (RideService), guardar ficheiros em Transferências, partilhar e
   aviso de versão nova da app. O GPS vem do Android (MainActivity chama RC.onPosition); main.js não liga o do
   navegador. Também pede (uma vez) o atalho por cima das outras apps (RideService) e, quando android/versao.json
   tem uma versão maior, oferece "Atualizar" (a app descarrega o APK e o Android pede confirmação). No Chrome
   normal não faz nada. */
"use strict";
(function (RC) {
  var A = window.RCAndroid;
  RC.APK_URL = "https://github.com/MrSr101/Moto-nav/releases/download/app/RotaCurva.apk";
  RC.native = !!A;
  if (!A) { RC.androidApp = { init: function () {} }; return; }
  var S = RC.settings;

  RC.speak = function (text, opts) {
    if (!S.voiceOn || !text) return;
    if (!(opts && opts.cmd)) RC.voiceLast = String(text); // para o comando de voz "repete"
    try { A.speak(String(text), !!(opts && opts.urgent), S.voiceRate || 1); } catch (e) {}
  };
  RC.stopSpeech = function () { try { A.stopSpeech(); } catch (e) {} };
  RC.download = function (name, text, type) {
    var ok = false;
    try { ok = A.saveFile(name, String(text), type || ""); } catch (e) {}
    RC.toast(ok ? "📁 Guardado em Transferências: " + name : "Não consegui guardar o ficheiro.", 4000);
  };
  navigator.share = function (d) {
    d = d || {};
    try { A.share(d.title || "Rota Curva", d.text || "", d.url || ""); } catch (e) {}
    return Promise.resolve();
  };

  /* Notificação fixa e atalho por cima das outras apps (RideService).
     App 3.0+ (A.rideInfo): a notificação está SEMPRE lá com a app aberta (se a afastares, volta 5 s depois), com a
     seta do ícone da app na barra de cima. A navegar, a notificação e o atalho mostram a seta da próxima viragem
     (a mesma do ecrã, rotunda com o n.º da saída), a distância, a estrada, a próxima curva (número 1–6 com a cor e
     o desenho) e a chegada. Desenhos feitos aqui em PNG; só vão quando mudam (a app guarda o último).
     Apps antigas: ícone vivo (A.rideIcon) e notificação só a andar (A.ride / A.rideStop). */
  var iconCache = {};
  function notifIcon() {
    var n = RC.nav.notifIcon && RC.nav.notifIcon();
    if (n) return n;
    var v = Math.round(RC.state.lastSpeedKmh || 0);
    return { key: "v" + v, num: String(v) };
  }
  function svgPng(markup, N, done) {
    var img = new Image(), cv = document.createElement("canvas");
    cv.width = cv.height = N;
    img.onload = function () { var png = ""; try { cv.getContext("2d").drawImage(img, 0, 0, N, N); png = cv.toDataURL("image/png").split(",")[1]; } catch (e) { /* nada */ } done(png); };
    img.onerror = function () { done(""); };
    img.src = "data:image/svg+xml," + encodeURIComponent(markup);
  }
  function arrowSvg(inner, N) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="' + N + '" height="' + N +
      '" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" color="#fff" font-family="sans-serif">' + inner + "</svg>";
  }
  // a próxima curva como no ecrã (estrada cinzenta, a curva com a cor da gravidade, tu em lilás)
  function curveSvg(c, N) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + c.view + '" width="' + N + '" height="' + N + '"><style>' +
      ".cv-road,.cv-curve,.cv-edge{fill:none;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}" +
      ".cv-road{stroke:#59626A;stroke-width:12px}.cv-edge{stroke:#000;stroke-width:19px}.cv-curve{stroke-width:13px}" +
      ".cv-you{fill:#A994FF;stroke:#171A1D;stroke-width:3px;vector-effect:non-scaling-stroke}</style>" + c.svg + "</svg>";
  }
  function drawIcon(ic, done) {
    if (!A.rideIcon) { done(null); return; }
    if (iconCache.key === ic.key) { done(iconCache.png); return; }
    var N = 96, cv, g;
    function keep(png) { iconCache = { key: ic.key, png: png }; done(png); }
    if (ic.num != null) {
      cv = document.createElement("canvas"); cv.width = cv.height = N; g = cv.getContext("2d");
      g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
      g.font = "700 " + (ic.num.length > 2 ? 58 : 80) + "px 'Barlow Condensed', sans-serif";
      g.fillText(ic.num, N / 2, N / 2 + 4);
      var png = ""; try { png = cv.toDataURL("image/png").split(",")[1]; } catch (e) { /* nada */ }
      keep(png); return;
    }
    svgPng(arrowSvg(ic.svg, N), N, function (p) { if (p) keep(p); else done(null); });
  }

  /* o estado para a app: riding = a andar (a navegar, a gravar uma volta ou > 8 km/h; fica mais 2 min depois de
     parares). A andar a app mantém o telemóvel acordado e mostra o atalho por cima ao saíres. */
  function state(riding) {
    var o = RC.nav.active() && RC.nav.overlayInfo ? RC.nav.overlayInfo() : null, kmh = Math.round(RC.state.lastSpeedKmh || 0);
    var d = { riding: riding, nav: !!o, speed: RC.state.lastLatLng ? String(kmh) : "" };
    if (o) {
      d.dist = o.dist; d.road = o.road; d.left = o.left; d.eta = o.eta; d.dur = o.dur; d.arrowKey = o.arrow.key; d._arrow = o.arrow.svg;
      if (o.curve) { d.curve = { grade: o.curve.grade, color: o.curve.color, dist: o.curve.dist, key: o.curve.key + "|" + o.curve.view }; d._curve = o.curve; }
      d.title = o.dist + (o.road ? " · " + o.road : "");
      d.text = (o.curve ? "Curva " + (o.curve.grade || "") + " a " + o.curve.dist + " · " : "") + "Chegada " + o.eta + " · faltam " + o.left;
    } else {
      d.title = "Rota Curva";
      d.text = riding ? RC.navBackground.text() + (RC.state.lastLatLng ? " · " + kmh + " km/h" : "") : (RC.state.lastLatLng ? "GPS ativo · toca para abrir o mapa" : "Toca para abrir o mapa");
    }
    return d;
  }
  var sentArrow = "", sentCurve = "", sentJson = "", sentT = 0;
  function sendInfo(d) {
    var arrowSvgIn = d._arrow, curve = d._curve, png1 = "", png2 = "";
    delete d._arrow; delete d._curve;
    var json = JSON.stringify(d);
    if (json === sentJson && Date.now() - sentT < 30000) return;
    sentJson = json; sentT = Date.now();
    function go() { try { A.rideInfo(json, png1, png2); } catch (e) { /* nada */ } }
    var needArrow = d.arrowKey && d.arrowKey !== sentArrow, needCurve = d.curve && d.curve.key !== sentCurve;
    if (!needArrow && !needCurve) { go(); return; }
    var N = 160;
    svgPng(needArrow ? arrowSvg(arrowSvgIn, N) : "<svg xmlns='http://www.w3.org/2000/svg'/>", N, function (p) {
      if (needArrow && p) { png1 = p; sentArrow = d.arrowKey; }
      if (!needCurve) { go(); return; }
      svgPng(curveSvg(curve, N), N, function (q) { if (q) { png2 = q; sentCurve = d.curve.key; } go(); });
    });
  }

  var on = false, idleSince = 0, overlayAskedNow = false, phoneAskedNow = false, lastSent = "", lastSentT = 0;
  function tick() {
    var nb = RC.navBackground;
    if (!nb || !nb.riding) return;
    var moving = nb.riding();
    if (moving) { idleSince = 0; on = true; }
    else if (on) { if (!idleSince) idleSince = Date.now(); if (Date.now() - idleSince > 120000) { on = false; lastSent = ""; if (!A.rideInfo) try { A.rideStop(); } catch (e) {} } }
    if (A.rideInfo) sendInfo(state(on));
    else if (moving) {
      var title = RC.nav.active() ? "🏍️ Rota Curva — a navegar" : "🏍️ Rota Curva", text = nb.text();
      var ic = notifIcon();
      if (title + text + ic.key !== lastSent || Date.now() - lastSentT > 30000) {
        lastSent = title + text + ic.key; lastSentT = Date.now();
        drawIcon(ic, function (png) {
          if (png && A.rideIcon) try { A.rideIcon(png); } catch (e) { /* app antiga */ }
          try { A.ride(title, text); } catch (e) {}
        });
      }
    }
    if (!moving) return;
    // voltar ao mapa sozinho depois de atender/desligar uma chamada (precisa de "Telefone")
    if (!S.phoneAsked && !phoneAskedNow && A.canPhone && !A.canPhone() && (!A.canOverlay || A.canOverlay())) {
      phoneAskedNow = true;
      RC.ask("📞 Voltar ao mapa sozinho quando atendes ou desligas uma chamada?", [
        ["Sim", function () { S.phoneAsked = true; RC.saveSettings(); A.askPhone(); }],
        ["Não", function () { S.phoneAsked = true; RC.saveSettings(); }]], 30000);
    }
    // uma vez: autorizar o atalho por cima das outras apps (como o Waze; aparece numa chamada, por exemplo)
    // (fica marcado só quando respondes: se o aviso for tapado por outro, volta a perguntar na viagem seguinte)
    if (!S.overlayAsked && !overlayAskedNow && A.canOverlay && !A.canOverlay()) {
      overlayAskedNow = true;
      RC.ask("🏍️ Mostrar um atalho da Rota Curva por cima das outras apps (numa chamada, por exemplo)?", [
        ["Sim", function () { S.overlayAsked = true; RC.saveSettings(); A.askOverlay(); }],
        ["Não", function () { S.overlayAsked = true; RC.saveSettings(); }]], 30000);
    }
  }

  /* atualizar: com A.update (app 1.2+) descarrega e o Android só pede "Atualizar"; nas antigas abre o link */
  function update() {
    if (!A.update) { A.openUrl(RC.APK_URL); return; }
    if (RC.nav.active()) { RC.toast("Atualiza no fim da viagem.", 3000); return; }
    if (A.update(RC.APK_URL)) RC.toast("📲 A descarregar a versão nova…", 5000);
    else RC.toast("Autoriza \"instalar apps desta origem\" e toca outra vez em Atualizar.", 6000);
  }

  /* gravar com a app fechada (app 3.5+, Gravar.java): liga/desliga nas Definições; pergunta uma vez, parado */
  function recPaint() {
    var s = A.recState ? A.recState() : "";
    // "perm": ligado mas falta "Permitir sempre" → nenhum fica marcado; tocar em Sim pede outra vez
    RC.$("rec-seg").querySelectorAll("button").forEach(function (b) { b.classList.toggle("active", b.dataset.v === s); });
  }
  function recSet(on) {
    S.recAsked = true; RC.saveSettings();
    if (on && A.recState() === "off") RC.toast("Na Localização escolhe \"Permitir sempre\".", 6000);
    A.recOn(on); recPaint();
  }
  function recAsk() {
    if (S.recAsked || A.recState() !== "off") return;
    if (RC.nav.active() || (RC.state.lastSpeedKmh || 0) > 6 || document.visibilityState !== "visible" ||
      document.querySelector("#ask-bar.show, .dlg.open, .sheet.open")) { setTimeout(recAsk, 30000); return; }
    RC.ask("⏱ Gravar a volta e cronometrar os percursos mesmo com a app fechada?", [
      ["Sim", function () { recSet(true); }], ["Não", function () { recSet(false); }]], 30000);
  }

  var lastCheck = 0;
  function checkUpdate(manual) {
    lastCheck = Date.now();
    RC.fetchJson("android/versao.json?" + Date.now(), { cache: "no-store" }, 10000).then(function (v) {
      if (v && v.code > A.versionCode()) {
        if (RC.nav.active() && !manual) return; // a meio de uma viagem não incomoda; pergunta na próxima vez
        RC.ask("📲 Há uma versão nova da app (" + v.name + ")", [["Atualizar", update], ["Depois"]], 60000);
      } else if (manual) RC.toast("✓ Tens a versão mais recente da app.", 3000);
    }).catch(function () { if (manual) RC.toast("Sem internet para procurar atualizações.", 3000); });
  }

  RC.androidApp = {
    check: checkUpdate, recPaint: recPaint,
    updated: function (what) {
      if (what === "assinatura") RC.toast("Esta versão tem outra assinatura: guarda uma cópia de segurança, desinstala e instala pelo link.", 8000);
      else RC.toast("Não consegui atualizar. Tenta mais tarde.", 4000);
    },
    init: function () {
      // de 2 em 2 s (com a app escondida quem chama é a app Android, porque o navegador quase para os relógios)
      setInterval(tick, 2000);
      if (A.ready) try { A.ready(); } catch (e) { /* app antiga */ }
      // Definições (só na app): atalho por cima das outras apps (aparece durante uma viagem) e atualizações
      var g = RC.$("overlay-group"), b = RC.$("btn-overlay"), bt = RC.$("btn-overlay-test"), bu = RC.$("btn-app-update");
      // só aparece o que falta autorizar (o que já está feito sai, para não ocupar espaço); "Testar" só até o usares
      function paint() {
        var ok = !A.canOverlay || A.canOverlay(), okp = !A.canPhone || A.canPhone(), bp = RC.$("btn-phone");
        b.style.display = ok ? "none" : "";
        bt.style.display = ok && A.overlayTest && !S.overlayTested ? "" : "none";
        if (bp) bp.style.display = okp ? "none" : "";
        bu.textContent = "📲 App " + (A.versionName ? A.versionName() : "") + " · procurar atualização";
      }
      if (g) {
        g.style.display = ""; paint();
        b.addEventListener("click", function () { if (A.askOverlay) A.askOverlay(); });
        bt.addEventListener("click", function () { if (!A.overlayTest) return; A.overlayTest(); S.overlayTested = true; RC.saveSettings(); paint(); RC.toast("Sai da app (botão de início): o atalho aparece em cima durante 25 s.", 5000); });
        bu.addEventListener("click", function () { checkUpdate(true); });
        RC.$("btn-phone").addEventListener("click", function () { if (A.askPhone) A.askPhone(); });
        document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") { paint(); if (Date.now() - lastCheck > 6 * 3600e3) checkUpdate(false); } });
      }
      if (A.recOn) {
        RC.$("rec-row").style.display = ""; recPaint();
        RC.$("rec-seg").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) recSet(b.dataset.v === "on"); });
        document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") recPaint(); });
        setTimeout(recAsk, 25000);
      }
      // versão nova da app (a casca Android; o resto atualiza-se sozinho): ao abrir, ao voltar à app e de 6 em 6 h
      setTimeout(function () { checkUpdate(false); }, 15000);
      setInterval(function () { checkUpdate(false); }, 6 * 3600e3);
    },
    _tick: tick, _icon: drawIcon, _state: state
  };
})(window.RC);
