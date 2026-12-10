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
  var on = false, idleSince = 0;
  function tick() {
    var nb = RC.navBackground;
    if (!nb || !nb.riding) return;
    if (nb.riding()) {
      idleSince = 0; on = true;
      // uma vez: autorizar o atalho por cima das outras apps (como o Waze; aparece numa chamada, por exemplo)
      if (!S.overlayAsked && A.canOverlay && !A.canOverlay()) {
        S.overlayAsked = true; RC.saveSettings();
        RC.ask("🏍️ Mostrar um atalho da Rota Curva por cima das outras apps (numa chamada, por exemplo)?", [["Sim", function () { A.askOverlay(); }], ["Não"]], 30000);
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

  RC.androidApp = {
    updated: function (what) {
      if (what === "assinatura") RC.toast("Esta versão tem outra assinatura: guarda uma cópia de segurança, desinstala e instala pelo link.", 8000);
      else RC.toast("Não consegui atualizar. Tenta mais tarde.", 4000);
    },
    init: function () {
      setInterval(tick, 5000);
      // Definições: estado do atalho por cima das outras apps (só aparece durante uma viagem)
      var g = RC.$("overlay-group"), b = RC.$("btn-overlay");
      function paint() { var ok = !A.canOverlay || A.canOverlay(); b.textContent = ok ? "✓ Atalho por cima das outras apps" : "Autorizar atalho por cima das outras apps"; b.disabled = ok; }
      if (g && A.canOverlay) {
        g.style.display = ""; paint();
        b.addEventListener("click", function () { A.askOverlay(); });
        document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") paint(); });
        setInterval(paint, 5000);
      }
      // versão nova da app (a casca Android; o resto atualiza-se sozinho)
      setTimeout(function () {
        RC.fetchJson("android/versao.json?" + Date.now(), null, 10000).then(function (v) {
          if (v && v.code > A.versionCode()) RC.ask("📲 Há uma versão nova da app (" + v.name + ")", [["Atualizar", update], ["Depois"]], 30000);
        }).catch(function () {});
      }, 15000);
    },
    _tick: tick
  };
})(window.RC);
