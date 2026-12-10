/* lean.js — inclinómetro.
   Física de uma mota em curva: o ângulo de inclinação θ cumpre  sen θ = v · ω / g
   (v = velocidade do GPS, g = 9,81, ω = rapidez de rotação medida pelo giroscópio à volta do eixo
   "para cima" da mota, que é a direção da gravidade aparente). Assim:
   - não precisa de calibração nem de saber como o telemóvel está montado;
   - a vibração e a força centrífuga já não enganam o valor (antes usava só o acelerómetro);
   - parado ou devagar mostra 0°.
   Sem giroscópio, usa a variação do rumo do GPS (menos preciso, com ~1 s de atraso).
   Na app Android o WebView não dá o giroscópio à página: a app lê os sensores e chama RC.lean.native(…)
   20 vezes por segundo, com as mesmas unidades do "devicemotion". */
"use strict";
(function (RC) {
  var S = RC.settings, G = 9.81;
  var running = false, gotGyro = false;
  var gx = 0, gy = 0, gz = 0, gInit = false;  // gravidade aparente filtrada (eixos do telemóvel)
  var wLP = 0, bias = 0, lastT = 0;           // rotação filtrada (graus/s) e desvio do sensor
  var lean = 0, maxL = 0, maxR = 0, lastDraw = 0;
  var gpsPrev = null;
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

  function draw(deg) {
    var now = performance.now();
    if (now - lastDraw < 66) return; // ~15 imagens por segundo chegam
    lastDraw = now;
    var a = Math.abs(deg);
    RC.$("lean-deg").textContent = Math.round(a) + "°";
    var rad = (Math.max(-70, Math.min(70, deg)) / 70) * (Math.PI / 2.3);
    var needle = RC.$("lean-needle");
    needle.setAttribute("x2", (36 + 26 * Math.sin(rad)).toFixed(1));
    needle.setAttribute("y2", (38 - 26 * Math.cos(rad)).toFixed(1));
    needle.setAttribute("stroke", a > 45 ? "var(--danger)" : a > 28 ? "var(--warn)" : "var(--accent)");
  }
  // positivo = inclinado para a direita
  function setLean(target, dt) {
    var k = 1 - Math.exp(-dt / 0.25);
    lean += (target - lean) * k;
    if (lean > maxR) maxR = lean;
    if (-lean > maxL) maxL = -lean;
    draw(lean);
  }
  RC.leanFromRate = function (speedMs, rateDegS) {
    if (speedMs < 3) return 0; // < ~10 km/h
    var s = speedMs * RC.toRad(rateDegS) / G;
    return RC.toDeg(Math.asin(Math.max(-0.9, Math.min(0.9, s)))); // máx. ~64°
  };

  var A = window.RCAndroid, useNative = !!(A && A.motion);
  function onMotion(e) {
    if (useNative && e.type === "devicemotion") return; // na app Android só contam os sensores do Android
    var a = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!a || a.x == null) return;
    var now = performance.now(), dt = lastT ? Math.min(0.2, (now - lastT) / 1000) : 0.02;
    lastT = now;
    var kg = 1 - Math.exp(-dt / 0.4);
    if (!gInit) { gx = a.x; gy = a.y; gz = a.z; gInit = true; }
    else { gx += (a.x - gx) * kg; gy += (a.y - gy) * kg; gz += (a.z - gz) * kg; }
    if (!r || r.alpha == null) return;
    gotGyro = true;
    var norm = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
    // rotação à volta do eixo "para cima" (no iPhone a gravidade vem com o sinal ao contrário)
    var w = (r.beta * gx + r.gamma * gy + r.alpha * gz) / norm * (IOS ? -1 : 1);
    wLP += (w - wLP) * (1 - Math.exp(-dt / 0.3));
    var v = (RC.state.lastSpeedKmh || 0) / 3.6;
    if (v < 1) bias += (wLP - bias) * (1 - Math.exp(-dt / 3)); // parado: aprende o desvio do sensor
    // virar à esquerda = rotação positiva (sentido anti-horário visto de cima) = inclinar à esquerda
    setLean(-RC.leanFromRate(v, wLP - bias), dt);
  }

  // reserva sem giroscópio: rumo do GPS
  function onGps(heading, speedKmh) {
    if (!running || gotGyro) return;
    var now = performance.now();
    if (heading == null) { gpsPrev = null; return; }
    if (gpsPrev) {
      var dt = (now - gpsPrev.t) / 1000;
      if (dt > 0.3 && dt < 5) {
        var rate = RC.angleDiff(gpsPrev.h, heading) / dt; // positivo = à direita
        var v = speedKmh / 3.6;
        var target = v < 3 ? 0 : RC.toDeg(Math.atan(v * RC.toRad(rate) / G));
        lean = Math.max(-64, Math.min(64, target));
        if (lean > maxR) maxR = lean;
        if (-lean > maxL) maxL = -lean;
        lastDraw = 0; draw(lean);
      }
    }
    gpsPrev = { h: heading, t: now };
  }

  function start() {
    if (running) return;
    running = true; gotGyro = false; gInit = false; lastT = 0;
    window.addEventListener("devicemotion", onMotion, true);
    if (useNative) A.motion(true);
    RC.$("lean-gauge").classList.add("show");
    RC.$("lean-perm").classList.remove("show");
    draw(0);
    setTimeout(function () {
      if (running && !gotGyro) RC.toast("Este telemóvel não dá acesso ao giroscópio — a inclinação vai ser calculada pelo GPS (menos precisa).", 7000);
    }, 4000);
  }
  function stop() {
    running = false;
    window.removeEventListener("devicemotion", onMotion, true);
    if (useNative) A.motion(false);
    RC.$("lean-gauge").classList.remove("show");
    RC.$("lean-perm").classList.remove("show");
  }
  function request() {
    if (useNative) { start(); return; } // a app Android não precisa de autorização para os sensores
    if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
      // pede logo; se o telemóvel exigir um toque (iPhone ao abrir a app), mostra o botão "Ativar"
      DeviceMotionEvent.requestPermission().then(function (st) {
        if (st === "granted") start(); else RC.$("lean-perm").classList.add("show");
      }).catch(function () { RC.$("lean-perm").classList.add("show"); });
    } else start();
  }
  function applySeg() {
    RC.$("lean-seg").querySelectorAll("button").forEach(function (b) { b.classList.toggle("active", (b.dataset.v === "on") === S.leanOn); });
  }

  RC.lean = {
    onGps: onGps,
    native: function (ax, ay, az, alpha, beta, gamma) {
      if (running) onMotion({ type: "native", accelerationIncludingGravity: { x: ax, y: ay, z: az }, rotationRate: { alpha: alpha, beta: beta, gamma: gamma } });
    },
    value: function () { return running ? lean : null; }, // positivo = direita
    init: function () {
      RC.$("btn-lean-enable").addEventListener("click", function () {
        DeviceMotionEvent.requestPermission().then(function (st) {
          if (st === "granted") start(); else RC.toast("Sem permissão para os sensores de movimento.");
        }).catch(function (err) { RC.toast("Erro ao pedir permissão: " + (err && err.message ? err.message : err)); });
      });
      // tocar no indicador mostra o máximo desta viagem e volta a contar
      RC.$("lean-gauge").addEventListener("click", function () {
        RC.toast("Máximo: " + Math.round(maxL) + "° à esquerda, " + Math.round(maxR) + "° à direita", 4000);
        maxL = maxR = 0;
      });
      RC.$("lean-seg").addEventListener("click", function (e) {
        var b = e.target.closest("button"); if (!b) return;
        S.leanOn = b.dataset.v === "on"; RC.saveSettings(); applySeg();
        if (S.leanOn) request(); else stop();
      });
      applySeg();
      if (S.leanOn) request();
    }
  };
})(window.RC);
