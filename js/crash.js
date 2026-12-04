/* crash.js — deteção de queda (desligada por omissão).
   Só dispara se acontecerem as TRÊS coisas:
     1) um impacto forte no telemóvel (mais de ~4 g; travar a fundo fica abaixo de 1,5 g);
     2) ias a mais de 25 km/h nos segundos antes;
     3) 15 segundos depois estás parado (menos de 5 km/h).
   Uma paragem normal (bomba, área de serviço) não tem o impacto, por isso não conta.
   Quando dispara: avisa por voz e pergunta "Estás bem?" durante 60 s. Se ninguém tocar, envia um alerta
   com a tua localização para o canal de alertas (o teu contacto recebe-o na app gratuita ntfy). */
"use strict";
(function (RC) {
  var S = RC.settings, G = 9.81;
  var speeds = [], armed = false, countdown = null, listening = false;

  function alertTopic() { return RC.ntfyTopic("alertTopic"); }
  function maxRecentSpeed() {
    var now = Date.now();
    speeds = speeds.filter(function (s) { return now - s[0] < 8000; });
    return speeds.reduce(function (m, s) { return Math.max(m, s[1]); }, 0);
  }

  function onMotion(e) {
    var a = e.accelerationIncludingGravity;
    if (!a || a.x == null || armed || countdown) return;
    var g = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) / G;
    if (g < 4 || maxRecentSpeed() < 25) return;
    armed = true;
    // espera 15 s: se continuares a andar, foi um buraco na estrada
    setTimeout(function () {
      armed = false;
      // parado, ou o GPS deixou de dar posições (telemóvel caído, sem sinal): a última velocidade já não vale
      var stale = Date.now() - (RC.state.lastFixAt || 0) > 6000;
      if (stale || (RC.state.lastSpeedKmh || 0) < 5) start();
    }, 15000);
  }

  function start() {
    var left = 60, ll = RC.state.lastLatLng;
    RC.speak("Detetei uma possível queda. Se estás bem, toca em estou bem. Se não, daqui a um minuto envio um alerta.", { urgent: true });
    function bar() {
      RC.ask("⚠️ Possível queda — alerta em " + left + " s", [["Estou bem", cancel]], 61000);
    }
    bar();
    countdown = setInterval(function () {
      left -= 5;
      if (left <= 0) { clearInterval(countdown); countdown = null; send(ll); return; }
      if (left % 15 === 0) RC.speak("Possível queda. Alerta em " + left + " segundos.", { urgent: true });
      bar();
    }, 5000);
  }
  function cancel() {
    if (countdown) clearInterval(countdown);
    countdown = null;
    RC.toast("Ainda bem. Alerta cancelado.");
  }
  function send(ll) {
    ll = RC.state.lastLatLng || ll;
    var where = ll ? "https://www.google.com/maps?q=" + ll[0].toFixed(5) + "," + ll[1].toFixed(5) : "posição desconhecida";
    RC.ntfy(alertTopic(), "Possível queda de mota detetada pela Rota Curva às " + new Date().toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) + ". Localização: " + where,
      { title: "⚠️ Possível queda", priority: "urgent", tags: "warning,motorcycle", click: where })
      .then(function () {
        RC.speak("Alerta enviado.", { urgent: true });
        RC.ask("⚠️ Alerta de queda enviado", [["Foi engano", function () {
          RC.ntfy(alertTopic(), "Falso alarme — está tudo bem.", { title: "✅ Está tudo bem", priority: "high", tags: "white_check_mark" });
          RC.toast("Enviada mensagem de falso alarme.");
        }]], 600000);
      })
      .catch(function () {
        // sem rede: prepara uma mensagem para enviar com um toque
        RC.ask("⚠️ Sem rede para o alerta", [["Enviar SMS", function () { location.href = "sms:?body=" + encodeURIComponent("Possível queda de mota. Localização: " + where); }]], 600000);
      });
  }

  function listen(v) {
    if (v && !listening) { window.addEventListener("devicemotion", onMotion, true); listening = true; }
    if (!v && listening) { window.removeEventListener("devicemotion", onMotion, true); listening = false; }
  }
  function enable(v) {
    S.crashOn = v; RC.saveSettings();
    if (!v) return listen(false);
    if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function")
      DeviceMotionEvent.requestPermission().then(function (s) { listen(s === "granted"); }).catch(function () { listen(true); });
    else listen(true);
  }
  function shareContact() {
    var url = "https://ntfy.sh/" + alertTopic();
    var text = "Se eu cair de mota, a app Rota Curva envia um alerta com a minha localização. Para o receberes: instala a app gratuita \"ntfy\" (Play Store / App Store), toca em + e subscreve: " + alertTopic() + " (ou abre " + url + ")";
    if (navigator.share) navigator.share({ title: "Alertas de queda", text: text }).catch(function () {});
    else window.prompt("Envia isto à pessoa que deve receber os alertas:", text);
  }

  RC.crash = {
    onSpeed: function (kmh) { speeds.push([Date.now(), kmh || 0]); },
    simulate: start, cancel: cancel,
    init: function () {
      var seg = RC.$("crash-seg");
      function paint() { seg.querySelectorAll("button").forEach(function (b) { b.classList.toggle("active", (b.dataset.v === "on") === !!S.crashOn); }); }
      seg.addEventListener("click", function (e) { var b = e.target.closest("button"); if (!b) return; enable(b.dataset.v === "on"); paint(); });
      paint();
      RC.$("btn-crash-contact").addEventListener("click", shareContact);
      RC.$("btn-crash-test").addEventListener("click", function () {
        RC.ntfy(alertTopic(), "Teste da Rota Curva: se recebeste isto, os alertas de queda estão a funcionar.", { title: "Teste de alerta", tags: "test_tube" })
          .then(function () { RC.toast("Teste enviado. Confirma com o teu contacto."); }, function () { RC.toast("Não consegui enviar (sem rede?)."); });
      });
      if (S.crashOn) enable(true);
    }
  };
})(window.RC);
