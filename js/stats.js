/* stats.js — menu ☰ Viagem → "Resumo": km, horas a andar, voltas, dias, maior volta, velocidade e ângulo máximos
   do mês (‹ ›) ou do ano, com o desenho de todos os trajetos. "Partilhar" faz uma imagem (1080×1350) e abre a
   partilha do telemóvel (WhatsApp, Instagram…); sem partilha, descarrega a imagem.
   Conta as voltas gravadas e as viagens; uma viagem que coincide no tempo com uma volta gravada não conta duas vezes. */
"use strict";
(function (RC) {
  var MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  var view = { year: 0, month: 0, whole: false }, last = null;

  function rides() {
    return RC.db.all("trips").then(function (list) {
      var voltas = list.filter(function (t) { return t.kind !== "nav"; }), out = voltas.slice();
      list.forEach(function (n) {
        if (n.kind === "nav" && !voltas.some(function (v) { return v.start < n.end && n.start < v.end; })) out.push(n);
      });
      return out;
    });
  }
  function label() { return view.whole ? String(view.year) : MONTHS[view.month].replace(/^./, function (c) { return c.toUpperCase(); }) + " " + view.year; }
  function inPeriod(t) { var d = new Date(t.start); return d.getFullYear() === view.year && (view.whole || d.getMonth() === view.month); }

  function summarize(list) {
    var s = { km: 0, secs: 0, n: list.length, days: {}, longest: 0, vmax: 0, lean: 0, tracks: [] };
    list.forEach(function (t) {
      s.km += t.km || 0; s.secs += t.moving || 0;
      s.days[new Date(t.start).toDateString()] = 1;
      s.longest = Math.max(s.longest, t.km || 0); s.vmax = Math.max(s.vmax, t.vmax || 0);
      s.lean = Math.max(s.lean, t.leanL || 0, t.leanR || 0);
      if (t.pts && t.pts.length > 1) s.tracks.push(t.pts);
    });
    s.nDays = Object.keys(s.days).length;
    return s;
  }
  function kmTxt(v) { return v >= 100 ? Math.round(v).toLocaleString("pt-PT") : v.toFixed(1).replace(".", ","); }
  function hoursTxt(secs) { var m = Math.round(secs / 60); return Math.floor(m / 60) + "h" + ("0" + (m % 60)).slice(-2); }
  function cells(s) {
    return [["Distância", kmTxt(s.km) + " km"], ["A andar", hoursTxt(s.secs)], [s.n === 1 ? "Volta" : "Voltas", String(s.n)], ["Dias", String(s.nDays)],
      ["Maior volta", kmTxt(s.longest) + " km"], ["Máxima", Math.round(s.vmax) + " km/h"]].concat(s.lean ? [["Ângulo máx.", Math.round(s.lean) + "°"]] : []);
  }

  /* desenha os trajetos num retângulo do canvas (projeção simples, norte para cima) */
  function drawTracks(ctx, tracks, x, y, w, h, color, width) {
    var minLa = 90, maxLa = -90, minLo = 180, maxLo = -180;
    tracks.forEach(function (pts) { pts.forEach(function (p) { minLa = Math.min(minLa, p[0]); maxLa = Math.max(maxLa, p[0]); minLo = Math.min(minLo, p[1]); maxLo = Math.max(maxLo, p[1]); }); });
    if (minLa > maxLa) return;
    var k = Math.cos((minLa + maxLa) / 2 * Math.PI / 180), sw = Math.max(1e-4, (maxLo - minLo) * k), sh = Math.max(1e-4, maxLa - minLa);
    var sc = Math.min(w / sw, h / sh) * 0.9, ox = x + (w - sw * sc) / 2, oy = y + (h - sh * sc) / 2;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = "round"; ctx.lineCap = "round";
    tracks.forEach(function (pts) {
      ctx.beginPath();
      pts.forEach(function (p, i) {
        var px = ox + (p[1] - minLo) * k * sc, py = oy + (maxLa - p[0]) * sc;
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      });
      ctx.stroke();
    });
  }

  function render() {
    RC.$("stats-period").textContent = label();
    return rides().then(function (all) {
      var s = summarize(all.filter(inPeriod));
      last = s;
      RC.$("stats-body").innerHTML = s.n ? cells(s).map(function (c) {
        return "<div><span>" + c[0] + "</span><b>" + RC.escHtml(c[1]) + "</b></div>";
      }).join("") : '<div class="note">Sem voltas neste período.</div>';
      var cv = RC.$("stats-canvas"), ctx = cv.getContext("2d"), r = window.devicePixelRatio || 1, w = cv.clientWidth || 300, h = cv.clientHeight || 160;
      cv.width = w * r; cv.height = h * r; ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, w, h);
      drawTracks(ctx, s.tracks, 6, 6, w - 12, h - 12, "#A994FF", 2);
      cv.style.display = s.tracks.length ? "" : "none";
      RC.$("btn-stats-share").disabled = !s.n;
    });
  }

  /* imagem para partilhar */
  function image(s) {
    var cv = document.createElement("canvas"), W = 1080, H = 1350, ctx = cv.getContext("2d");
    cv.width = W; cv.height = H;
    ctx.fillStyle = "#0B1215"; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#A994FF"; ctx.font = "700 44px 'Barlow Condensed', sans-serif"; ctx.fillText("ROTA CURVA", 70, 110);
    ctx.fillStyle = "#F2F5F4"; ctx.font = "700 80px 'Barlow Condensed', sans-serif"; ctx.fillText(label(), 70, 200);
    ctx.fillStyle = "#16242A"; ctx.fillRect(70, 250, W - 140, 560);
    drawTracks(ctx, s.tracks, 90, 270, W - 180, 520, "#A994FF", 5);
    cells(s).forEach(function (c, i) {
      var col = i % 2, row = Math.floor(i / 2), x = 70 + col * 480, y = 900 + row * 110;
      ctx.fillStyle = "#8FA3A8"; ctx.font = "500 30px Barlow, sans-serif"; ctx.fillText(c[0], x, y);
      ctx.fillStyle = "#F2F5F4"; ctx.font = "700 58px 'Barlow Condensed', sans-serif"; ctx.fillText(c[1], x, y + 58);
    });
    return new Promise(function (res) { cv.toBlob(res, "image/png"); });
  }
  function share() {
    if (!last || !last.n) return;
    var name = "rota-curva-" + label().toLowerCase().replace(/\s+/g, "-").normalize("NFD").replace(/[̀-ͯ]/g, "") + ".png";
    var text = "Rota Curva · " + label() + ": " + kmTxt(last.km) + " km em " + hoursTxt(last.secs) + " a andar, " + last.n + (last.n === 1 ? " volta" : " voltas") + ".";
    image(last).then(function (blob) {
      var file = blob && typeof File !== "undefined" ? new File([blob], name, { type: "image/png" }) : null;
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: "Rota Curva", text: text }).catch(function () {});
      if (navigator.share) return navigator.share({ title: "Rota Curva", text: text }).catch(function () {});
      if (blob) { var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000); }
    });
  }

  function move(step) {
    if (view.whole) view.year += step;
    else { view.month += step; if (view.month < 0) { view.month = 11; view.year--; } if (view.month > 11) { view.month = 0; view.year++; } }
    render();
  }

  RC.stats = {
    open: function () { var d = new Date(); view.year = d.getFullYear(); view.month = d.getMonth(); RC.ui.open("stats-sheet"); return render(); },
    _view: view, _rides: rides, _summarize: summarize,
    init: function () {
      RC.$("btn-stats").addEventListener("click", function () { view.whole = false; paintSeg(); RC.stats.open(); });
      RC.$("btn-stats-prev").addEventListener("click", function () { move(-1); });
      RC.$("btn-stats-next").addEventListener("click", function () { move(1); });
      RC.$("btn-stats-share").addEventListener("click", share);
      var seg = RC.$("stats-seg");
      function paintSeg() { seg.querySelectorAll("button").forEach(function (b) { b.classList.toggle("active", (b.dataset.v === "year") === view.whole); }); }
      seg.addEventListener("click", function (e) { var b = e.target.closest("button"); if (!b) return; view.whole = b.dataset.v === "year"; paintSeg(); render(); });
      paintSeg();
    }
  };
})(window.RC);
