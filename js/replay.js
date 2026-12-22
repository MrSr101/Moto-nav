/* replay.js — "▶ Rever" no detalhe de uma volta: a volta desenha-se sozinha (~15 s), com a cor da velocidade
   (verde devagar → vermelho depressa), a velocidade, o ângulo de inclinação, os km e a hora a mudar em baixo.
   Desenhado num canvas próprio (1080×1350, sem o mapa por baixo), por isso dá para gravar: "Guardar vídeo"
   grava uma passagem (MediaRecorder, .webm) e abre a partilha do telemóvel; sem partilha, descarrega. */
"use strict";
(function (RC) {
  var W = 1080, H = 1350, DUR = 15000, BOX = { x: 70, y: 250, w: W - 140, h: 760 };

  function speedColor(v) {
    // 0–40 verde, 40–90 amarelo/laranja, 90+ vermelho
    var k = Math.max(0, Math.min(1, (v || 0) / 120)), hue = 130 - 130 * k;
    return "hsl(" + hue.toFixed(0) + ",85%,55%)";
  }
  function hhmm(sec) { return new Date(sec * 1000).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }); }

  // prepara os pontos: posição no ecrã (proporções certas) e km acumulados
  function prepare(t) {
    var P = (t.pts || []).filter(function (p) { return isFinite(p[0]) && isFinite(p[1]); });
    if (P.length < 2) return null;
    var la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
    P.forEach(function (p) { la0 = Math.min(la0, p[0]); la1 = Math.max(la1, p[0]); lo0 = Math.min(lo0, p[1]); lo1 = Math.max(lo1, p[1]); });
    var kx = Math.cos((la0 + la1) / 2 * Math.PI / 180), dx = Math.max(1e-6, (lo1 - lo0) * kx), dy = Math.max(1e-6, la1 - la0);
    var s = Math.min((BOX.w - 60) / dx, (BOX.h - 60) / dy), ox = BOX.x + (BOX.w - dx * s) / 2, oy = BOX.y + (BOX.h - dy * s) / 2;
    var km = 0;
    return P.map(function (p, i) {
      if (i) km += RC.fastDist([P[i - 1][0], P[i - 1][1]], [p[0], p[1]]) / 1000;
      return { x: ox + (p[1] - lo0) * kx * s, y: oy + (la1 - p[0]) * s, t: p[2], v: p[3], lean: p[4], km: km };
    });
  }

  function frame(ctx, t, Q, n) {
    ctx.fillStyle = "#0B1215"; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#A994FF"; ctx.font = "700 44px 'Barlow Condensed', sans-serif"; ctx.fillText("ROTA CURVA", 70, 110);
    var d = new Date(t.start);
    ctx.fillStyle = "#F2F5F4"; ctx.font = "700 72px 'Barlow Condensed', sans-serif";
    ctx.fillText(t.dest || ("Volta de " + d.toLocaleDateString("pt-PT", { day: "numeric", month: "long" })), 70, 195);
    ctx.fillStyle = "#16242A"; ctx.fillRect(BOX.x, BOX.y, BOX.w, BOX.h);
    // a volta toda, apagada, para se ver para onde vai
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(242,245,244,.12)"; ctx.lineWidth = 6; ctx.beginPath();
    Q.forEach(function (q, i) { if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); }); ctx.stroke();
    // o que já foi feito, com a cor da velocidade
    ctx.lineWidth = 9;
    for (var i = 1; i <= n; i++) {
      ctx.strokeStyle = speedColor(Q[i].v); ctx.beginPath(); ctx.moveTo(Q[i - 1].x, Q[i - 1].y); ctx.lineTo(Q[i].x, Q[i].y); ctx.stroke();
    }
    var q = Q[n];
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(q.x, q.y, 16, 0, 7); ctx.fill();
    ctx.fillStyle = speedColor(q.v); ctx.beginPath(); ctx.arc(q.x, q.y, 10, 0, 7); ctx.fill();
    var lean = q.lean == null ? "—" : Math.abs(q.lean) + "° " + (q.lean < 0 ? "esq" : q.lean > 0 ? "dir" : "");
    [["Velocidade", (q.v == null ? "—" : q.v) + " km/h"], ["Inclinação", lean], ["Distância", q.km.toFixed(1).replace(".", ",") + " km"], ["Hora", q.t ? hhmm(q.t) : "—"]]
      .forEach(function (c, k) {
        var x = 70 + (k % 2) * 480, y = 1090 + Math.floor(k / 2) * 120;
        ctx.fillStyle = "#8FA3A8"; ctx.font = "500 30px Barlow, sans-serif"; ctx.fillText(c[0], x, y);
        ctx.fillStyle = "#F2F5F4"; ctx.font = "700 62px 'Barlow Condensed', sans-serif"; ctx.fillText(c[1], x, y + 62);
      });
  }

  // toca uma vez; devolve uma promessa que acaba no fim (ou quando é parada)
  function play(ctx, t, Q, st) {
    return new Promise(function (done) {
      var t0 = performance.now();
      (function step(now) {
        if (st.stop) { done(); return; }
        var k = Math.min(1, (now - t0) / DUR);
        frame(ctx, t, Q, Math.max(1, Math.round(k * (Q.length - 1))));
        if (k < 1) requestAnimationFrame(step); else setTimeout(done, 1200); // fica um bocadinho no fim
      })(t0);
    });
  }

  function save(cv, ctx, t, Q, st, btn) {
    var stream = cv.captureStream(30), type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"]
      .filter(function (m) { return window.MediaRecorder.isTypeSupported(m); })[0];
    if (!type) { RC.toast("Este telemóvel não grava vídeo aqui."); return; }
    var rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6e6 }), parts = [];
    rec.ondataavailable = function (e) { if (e.data && e.data.size) parts.push(e.data); };
    rec.onstop = function () {
      st.rec = false; btn.disabled = false; btn.textContent = "⤓ Guardar vídeo";
      if (st.stop) return;
      var ext = /mp4/.test(type) ? "mp4" : "webm", blob = new Blob(parts, { type: type.split(";")[0] });
      var name = "volta-" + new Date(t.start).toISOString().slice(0, 10) + "." + ext;
      var file = typeof File !== "undefined" ? new File([blob], name, { type: blob.type }) : null;
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: "Rota Curva" }).catch(function () {}); return; }
      var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
    };
    if (st.rec) return;
    st.rec = true; btn.disabled = true; btn.textContent = "⏺ A gravar…";
    st.stop = true; // pára a passagem que estiver a correr e começa uma nova, gravada
    setTimeout(function () {
      st.stop = false; rec.start();
      play(ctx, t, Q, st).then(function () { if (rec.state !== "inactive") rec.stop(); });
    }, 50);
  }

  function open(t) {
    var Q = prepare(t);
    if (!Q) { RC.toast("Esta volta não tem trajeto gravado."); return; }
    var box = document.createElement("div"), st = { stop: false };
    box.className = "replay";
    box.innerHTML = '<canvas width="' + W + '" height="' + H + '"></canvas><div class="replay-btns">' +
      '<button class="btn-secondary" data-a="again">↻ Outra vez</button>' +
      (window.MediaRecorder && HTMLCanvasElement.prototype.captureStream ? '<button class="btn-secondary" data-a="save">⤓ Guardar vídeo</button>' : "") +
      '<button class="btn-primary" data-a="close">Fechar</button></div>';
    document.body.appendChild(box);
    var cv = box.querySelector("canvas"), ctx = cv.getContext("2d");
    function run() { if (st.rec) return; st.stop = true; setTimeout(function () { st.stop = false; play(ctx, t, Q, st); }, 30); }
    box.addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      if (b.dataset.a === "close") { st.stop = true; box.remove(); }
      else if (b.dataset.a === "again") run();
      else if (b.dataset.a === "save") save(cv, ctx, t, Q, st, b);
    });
    play(ctx, t, Q, st);
    return box;
  }

  RC.replay = { open: open, _prepare: prepare };
})(window.RC);
