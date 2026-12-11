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

  /* notificação fixa: liga ao começar a andar (navegar, gravar volta ou > 8 km/h), atualiza de 10 em 10 s e
     sai 2 min depois de deixares de andar (paragens curtas não a fazem desaparecer) */
  var on = false, idleSince = 0, overlayAskedNow = false, phoneAskedNow = false;
  function tick() {
    var nb = RC.navBackground;
    if (!nb || !nb.riding) return;
    if (nb.riding()) {
      idleSince = 0; on = true;
      // uma vez: autorizar o atalho por cima das outras apps (como o Waze; aparece numa chamada, por exemplo)
      // voltar ao mapa sozinho depois de atender/desligar uma chamada (precisa de "Telefone")
      if (!S.phoneAsked && !phoneAskedNow && A.canPhone && !A.canPhone() && (!A.canOverlay || A.canOverlay())) {
        phoneAskedNow = true;
        RC.ask("📞 Voltar ao mapa sozinho quando atendes ou desligas uma chamada?", [
          ["Sim", function () { S.phoneAsked = true; RC.saveSettings(); A.askPhone(); }],
          ["Não", function () { S.phoneAsked = true; RC.saveSettings(); }]], 30000);
      }
      // (fica marcado só quando respondes: se o aviso for tapado por outro, volta a perguntar na viagem seguinte)
      if (!S.overlayAsked && !overlayAskedNow && A.canOverlay && !A.canOverlay()) {
        overlayAskedNow = true;
        RC.ask("🏍️ Mostrar um atalho da Rota Curva por cima das outras apps (numa chamada, por exemplo)?", [
          ["Sim", function () { S.overlayAsked = true; RC.saveSettings(); A.askOverlay(); }],
          ["Não", function () { S.overlayAsked = true; RC.saveSettings(); }]], 30000);
      }
      try { A.ride(RC.nav.active() ? "🏍️ Rota Curva — a navegar" : "🏍️ Rota Curva", nb.text()); } catch (e) {}
    } else if (on) {
      if (!idleSince) idleSince = Date.now();
      if (Date.now() - idleSince > 120000) { on = false; try { A.rideStop(); } catch (e) {} }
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
      function paint() {
        var ok = !A.canOverlay || A.canOverlay();
        b.textContent = ok ? "✓ Atalho por cima das outras apps" : "Autorizar atalho por cima das outras apps"; b.disabled = ok;
        bt.style.display = ok && A.overlayTest ? "" : "none";
        var bp = RC.$("btn-phone");
        if (bp) { var okp = !A.canPhone || A.canPhone(); bp.style.display = A.canPhone ? "" : "none"; bp.textContent = okp ? "✓ Volta ao mapa depois das chamadas" : "Voltar ao mapa depois das chamadas"; bp.disabled = okp; }
        bu.textContent = "📲 App " + (A.versionName ? A.versionName() : "") + " · procurar atualização";
      }
      if (g) {
        g.style.display = ""; paint();
        b.addEventListener("click", function () { if (A.askOverlay) A.askOverlay(); });
        bt.addEventListener("click", function () { A.overlayTest(); RC.toast("Sai da app (botão de início): o atalho aparece em cima durante 25 s.", 5000); });
        bu.addEventListener("click", function () { checkUpdate(true); });
        RC.$("btn-phone").addEventListener("click", function () { if (A.askPhone) A.askPhone(); });
        document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") { paint(); if (Date.now() - lastCheck > 6 * 3600e3) checkUpdate(false); } });
      }
      // versão nova da app (a casca Android; o resto atualiza-se sozinho): ao abrir, ao voltar à app e de 6 em 6 h
      setTimeout(function () { checkUpdate(false); }, 15000);
      setInterval(function () { checkUpdate(false); }, 6 * 3600e3);
    },
    _tick: tick
  };
})(window.RC);
