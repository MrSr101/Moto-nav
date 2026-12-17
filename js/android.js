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

  /* ícone pequeno da notificação fixa (barra de cima do telemóvel), vivo como o fogo do LOCK Down:
     a navegar é a seta da próxima viragem (a mesma do ecrã, rotunda com o n.º da saída); sem rota é a
     velocidade em números. Desenhado aqui (branco, o Android pinta-o) e passado à app em PNG. */
  var iconCache = {};
  function notifIcon() {
    var n = RC.nav.notifIcon && RC.nav.notifIcon();
    if (n) return n;
    var v = Math.round(RC.state.lastSpeedKmh || 0);
    return { key: "v" + v, num: String(v) };
  }
  function drawIcon(ic, done) {
    if (!A.rideIcon) { done(null); return; }
    if (iconCache.key === ic.key) { done(iconCache.png); return; }
    var N = 96, cv = document.createElement("canvas"), g;
    cv.width = cv.height = N; g = cv.getContext("2d");
    function out() { var png = ""; try { png = cv.toDataURL("image/png").split(",")[1]; } catch (e) { /* nada */ } iconCache = { key: ic.key, png: png }; done(png); }
    if (ic.num != null) {
      g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
      g.font = "700 " + (ic.num.length > 2 ? 58 : 80) + "px 'Barlow Condensed', sans-serif";
      g.fillText(ic.num, N / 2, N / 2 + 4);
      out(); return;
    }
    var img = new Image();
    img.onload = function () { g.drawImage(img, 0, 0, N, N); out(); };
    img.onerror = function () { done(null); };
    img.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="' + N + '" height="' + N +
      '" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" color="#fff" font-family="sans-serif">' + ic.svg + "</svg>");
  }

  /* notificação fixa: liga ao começar a andar (navegar, gravar volta ou > 8 km/h), atualiza de 10 em 10 s e
     sai 2 min depois de deixares de andar (paragens curtas não a fazem desaparecer) */
  var on = false, idleSince = 0, overlayAskedNow = false, phoneAskedNow = false, lastSent = "", lastSentT = 0;
  function tick() {
    var nb = RC.navBackground;
    if (!nb || !nb.riding) return;
    if (nb.riding()) {
      idleSince = 0; on = true;
      var title = RC.nav.active() ? "🏍️ Rota Curva — a navegar" : "🏍️ Rota Curva", text = nb.text();
      var ic = notifIcon();
      if (title + text + ic.key !== lastSent || Date.now() - lastSentT > 30000) {
        lastSent = title + text + ic.key; lastSentT = Date.now();
        drawIcon(ic, function (png) {
          if (png && A.rideIcon) try { A.rideIcon(png); } catch (e) { /* app antiga */ }
          try { A.ride(title, text); } catch (e) {}
        });
      }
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
    } else if (on) {
      if (!idleSince) idleSince = Date.now();
      if (Date.now() - idleSince > 120000) { on = false; lastSent = ""; try { A.rideStop(); } catch (e) {} }
    }
  }

  /* atualizar: com A.update (app 1.2+) descarrega e o Android só pede "Atualizar"; nas antigas abre o link */
  function update() {
    if (!A.update) { A.openUrl(RC.APK_URL); return; }
    if (RC.nav.active()) { RC.toast("Atualiza no fim da viagem.", 3000); return; }
    if (A.update(RC.APK_URL)) RC.toast("📲 A descarregar a versão nova…", 5000);
    else RC.toast("Autoriza \"instalar apps desta origem\" e toca outra vez em Atualizar.", 6000);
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
    check: checkUpdate,
    updated: function (what) {
      if (what === "assinatura") RC.toast("Esta versão tem outra assinatura: guarda uma cópia de segurança, desinstala e instala pelo link.", 8000);
      else RC.toast("Não consegui atualizar. Tenta mais tarde.", 4000);
    },
    init: function () {
      setInterval(tick, 5000);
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
      // versão nova da app (a casca Android; o resto atualiza-se sozinho): ao abrir, ao voltar à app e de 6 em 6 h
      setTimeout(function () { checkUpdate(false); }, 15000);
      setInterval(function () { checkUpdate(false); }, 6 * 3600e3);
    },
    _tick: tick, _icon: drawIcon
  };
})(window.RC);
