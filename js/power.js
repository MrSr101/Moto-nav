/* power.js — poupar bateria para a app estar ligada o dia inteiro.
   Ecrã: fica sempre ligado a andar (e até 5 min depois de parares) e numa viagem com rota até 10 min parado.
   Parado mais tempo (café, almoço, em casa), o telemóvel apaga o ecrã como de costume; mal voltes a andar
   (ou toques), volta a ficar ligado. Na app Android: RCAndroid.keepScreen; no navegador: Wake Lock.
   Sem ecrã (RC.appHidden na app Android, document.hidden no navegador) o mapa não se mexe: a viagem continua
   a ser gravada e a voz a falar, mas não se gasta nada a desenhar. O GPS e os sensores abrandam parados (na
   app Android, MainActivity). */
"use strict";
(function (RC) {
  var A = window.RCAndroid, lastMoving = Date.now(), want = null, sentinel = null, wasHidden = false;

  function hidden() { return !!RC.appHidden || document.visibilityState === "hidden"; }
  function wanted() {
    var still = Date.now() - lastMoving;
    return still < 5 * 60000 || (RC.nav.active() && still < 10 * 60000);
  }
  function apply() {
    var w = wanted();
    if (w === want) return;
    want = w;
    if (A && A.keepScreen) { A.keepScreen(w); return; }
    if (!("wakeLock" in navigator)) return;
    if (w && !sentinel && !hidden()) navigator.wakeLock.request("screen").then(function (s) { sentinel = s; s.addEventListener("release", function () { sentinel = null; }); }).catch(function () {});
    else if (!w && sentinel) { sentinel.release().catch(function () {}); sentinel = null; }
  }
  function onPosition(kmh) {
    if (kmh >= 5) lastMoving = Date.now();
    var h = hidden();
    if (wasHidden && !h && RC.nav.catchUp) RC.nav.catchUp(); // voltou o ecrã: desenha o que se andou entretanto
    wasHidden = h;
    apply();
  }

  RC.power = {
    hidden: hidden, onPosition: onPosition, wanted: wanted,
    _set: function (t) { lastMoving = t; apply(); },
    init: function () {
      apply();
      setInterval(apply, 30000);
      // ao voltar à app, a Wake Lock do navegador perdeu-se: pede outra vez se fizer falta
      document.addEventListener("visibilitychange", function () { if (!hidden()) { want = null; sentinel = null; apply(); } });
      // tocar no ecrã conta como estar a usar
      document.addEventListener("pointerdown", function () { if (!wanted()) { lastMoving = Date.now() - 4 * 60000; apply(); } }, true);
    }
  };
})(window.RC);
