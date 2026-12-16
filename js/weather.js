/* weather.js — meteorologia ao longo da rota, à hora a que vais passar em cada sítio, e o dia no destino.
   Fonte: Open-Meteo (gratuito, sem chave; usa os modelos do IPMA/ECMWF para Portugal).
   A API de meteorologia da Google exige chave paga, por isso não é usada. */
"use strict";
(function (RC) {
  var layer = null, last = null, seq = 0;

  var WMO = {
    0: ["☀️", "céu limpo"], 1: ["🌤️", "pouco nublado"], 2: ["⛅", "parcialmente nublado"], 3: ["☁️", "nublado"],
    45: ["🌫️", "nevoeiro"], 48: ["🌫️", "nevoeiro com geada"],
    51: ["🌦️", "chuvisco fraco"], 53: ["🌦️", "chuvisco"], 55: ["🌧️", "chuvisco forte"], 56: ["🌧️", "chuvisco gelado"], 57: ["🌧️", "chuvisco gelado"],
    61: ["🌧️", "chuva fraca"], 63: ["🌧️", "chuva"], 65: ["🌧️", "chuva forte"], 66: ["🌧️", "chuva gelada"], 67: ["🌧️", "chuva gelada forte"],
    71: ["🌨️", "neve fraca"], 73: ["🌨️", "neve"], 75: ["❄️", "neve forte"], 77: ["🌨️", "grãos de neve"],
    80: ["🌦️", "aguaceiros fracos"], 81: ["🌧️", "aguaceiros"], 82: ["⛈️", "aguaceiros fortes"], 85: ["🌨️", "aguaceiros de neve"], 86: ["🌨️", "aguaceiros de neve fortes"],
    95: ["⛈️", "trovoada"], 96: ["⛈️", "trovoada com granizo"], 99: ["⛈️", "trovoada com granizo forte"]
  };
  // de noite não há sol: céu limpo passa a lua
  function wmo(code, night) {
    var w = WMO[code] || ["🌡️", "tempo incerto"];
    if (night && code <= 2) return [code === 2 ? "☁️" : "🌙", code === 0 ? "noite limpa" : code === 1 ? "noite com poucas nuvens" : "noite parcialmente nublada"];
    return w;
  }
  function hhmm(t) { var d = new Date(t * 1000); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
  function hourWord(t) { var h = new Date(t * 1000).getHours(); return h === 1 ? "à uma hora" : h === 0 ? "à meia-noite" : h === 12 ? "ao meio-dia" : "às " + h + " horas"; }

  /* Pontos onde ver o tempo: início, de ~5 em ~5 km (no máximo 9) e o fim */
  function samples(coords, cum, total, duration) {
    var step = Math.max(5000, total / 8), out = [], k = 0, now = Date.now() / 1000;
    for (var along = 0; along < total - step / 3; along += step) {
      while (k < cum.length - 1 && cum[k] < along) k++;
      out.push({ p: coords[k], along: along });
    }
    out.push({ p: coords[coords.length - 1], along: total });
    out.forEach(function (s) { s.eta = now + duration * (s.along / Math.max(1, total)); });
    return out;
  }

  function fetchFor(points) {
    var url = "https://api.open-meteo.com/v1/forecast?latitude=" + points.map(function (s) { return s.p[0].toFixed(3); }).join(",") +
      "&longitude=" + points.map(function (s) { return s.p[1].toFixed(3); }).join(",") +
      "&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,is_day" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_gusts_10m_max" +
      "&timezone=auto&timeformat=unixtime&forecast_days=3";
    return RC.fetchJson(url, null, 12000).then(function (d) { return Array.isArray(d) ? d : [d]; });
  }

  function atHour(h, t) {
    var best = 0, bd = Infinity;
    for (var i = 0; i < h.time.length; i++) { var dd = Math.abs(h.time[i] - t); if (dd < bd) { bd = dd; best = i; } }
    return {
      t: h.time[best], temp: h.temperature_2m[best], prob: h.precipitation_probability[best] || 0, mm: h.precipitation[best] || 0,
      code: h.weather_code[best], wind: h.wind_speed_10m[best], gust: h.wind_gusts_10m[best],
      night: h.is_day ? h.is_day[best] === 0 : false
    };
  }
  function dayOf(daily, t) {
    var i = 0;
    while (i < daily.time.length - 1 && daily.time[i + 1] <= t) i++;
    return {
      i: i, code: daily.weather_code[i], max: daily.temperature_2m_max[i], min: daily.temperature_2m_min[i],
      prob: daily.precipitation_probability_max[i] || 0, gust: daily.wind_gusts_10m_max[i]
    };
  }

  /* ---------- Texto falado ---------- */
  function spoken(res, label, loop) {
    var pts = res.points, temps = pts.map(function (s) { return Math.round(s.w.temp); });
    var lo = Math.min.apply(null, temps), hi = Math.max.apply(null, temps), parts = [];
    parts.push("Tempo pelo caminho: " + (lo === hi ? lo + " graus" : "entre " + lo + " e " + hi + " graus") + ".");
    var wet = pts.slice().sort(function (a, b) { return b.w.prob - a.w.prob; })[0];
    if (wet.w.prob >= 40) {
      parts.push("Há " + wet.w.prob + " por cento de probabilidade de " + (wet.w.code >= 95 ? "trovoada" : "chuva") +
        (pts.length > 2 ? (wet.along < 1000 ? " logo à saída" : " por volta do quilómetro " + Math.round(wet.along / 1000)) : "") + ", " + hourWord(wet.w.t) + ".");
    } else parts.push("Sem chuva prevista.");
    var windy = pts.slice().sort(function (a, b) { return b.w.gust - a.w.gust; })[0];
    if (windy.w.gust >= 50) parts.push("Cuidado com rajadas de vento até " + Math.round(windy.w.gust) + " quilómetros por hora.");
    if (pts.some(function (s) { return s.w.code === 45 || s.w.code === 48; })) parts.push("Pode haver nevoeiro.");
    var d = res.day, when = d.i === 0 ? "hoje" : d.i === 1 ? "amanhã" : "depois de amanhã", arr = pts[pts.length - 1].w;
    parts.push((loop ? "Quando voltares" : "Quando chegares a " + label) + ", " + hourWord(arr.t) + ": " + wmo(arr.code, arr.night)[1] + ", " + Math.round(arr.temp) + " graus.");
    parts.push("Para o dia de " + when + (loop ? "" : " no destino") + ": " + wmo(d.code)[1] + ", máxima de " + Math.round(d.max) +
      " e mínima de " + Math.round(d.min) + " graus" + (d.prob >= 20 ? ", " + d.prob + " por cento de probabilidade de chuva" : "") + ".");
    // vais apanhar a noite pelo caminho?
    // com a hora exata de chegada (não a hora cheia da previsão) e o pôr do sol calculado para o destino
    var now = Date.now(), endP = pts[pts.length - 1], arrive = endP.eta * 1000, sun = RC.sun.times(endP.p, now);
    if (now < sun.set && arrive > sun.set) parts.push("Atenção, o sol põe-se às " + RC.sun.hhmm(sun.set).replace(":", " e ").replace(/ e 00$/, "") + ", vais chegar " + (arrive > sun.dusk ? "já de noite." : "ao anoitecer."));
    return parts.join(" ");
  }

  /* ---------- Mapa e painel ---------- */
  function render(res, label, loop) {
    layer.clearLayers();
    res.points.forEach(function (s, i) {
      var w = s.w, ic = wmo(w.code, w.night);
      if (i > 0 && i < res.points.length - 1 && res.points.length > 6 && i % 2) return; // não encher o mapa
      L.marker(s.p, { interactive: true, icon: L.divIcon({ className: "", html: '<div class="wx-pin">' + ic[0] + "<b>" + Math.round(w.temp) + "°</b></div>", iconSize: [46, 20], iconAnchor: [23, 26] }) })
        .bindPopup("<b>" + hhmm(w.t) + "</b> · " + ic[1] + "<br>" + Math.round(w.temp) + "° · chuva " + w.prob + "% · vento " + Math.round(w.wind) + " km/h (rajadas " + Math.round(w.gust) + ")")
        .addTo(layer);
    });
    // ícone do canto: o tempo à hora de chegada (de noite mostra a lua), com a máxima e mínima do dia
    var d = res.day, dic = wmo(d.code), arr = res.points[res.points.length - 1].w, aic = wmo(arr.code, arr.night), chip = RC.$("wx-chip");
    chip.innerHTML = aic[0] + " <b>" + Math.round(arr.temp) + "°</b><small>" + Math.round(d.min) + "–" + Math.round(d.max) + "°</small>";
    chip.classList.add("show");
    var html = '<div class="wx-day"><span class="wx-big">' + dic[0] + "</span><div><b>" + RC.escHtml(loop ? "Aqui" : label) + "</b> · " + (d.i === 0 ? "hoje" : d.i === 1 ? "amanhã" : "depois de amanhã") +
      "<br>" + dic[1] + " · " + Math.round(d.min) + "° a " + Math.round(d.max) + "° · chuva " + d.prob + "% · rajadas " + Math.round(d.gust) + " km/h</div></div>";
    html += '<div class="wx-rows">';
    res.points.forEach(function (s) {
      var w = s.w, ic = wmo(w.code, w.night);
      html += '<div class="wx-row"><span class="hud-num">' + hhmm(w.t) + '</span><span>' + (s.along < 100 ? "Partida" : RC.fmtDist(s.along)) + "</span><span>" + ic[0] + " " + Math.round(w.temp) + "°</span>" +
        '<span class="' + (w.prob >= 40 ? "wx-wet" : "") + '">💧 ' + w.prob + "%</span><span>💨 " + Math.round(w.gust) + "</span></div>";
    });
    RC.$("wx-body").innerHTML = html + "</div>";
  }

  function forRoute(coords, cum, total, duration, label, loop, speakIt) {
    var my = ++seq, pts = samples(coords, cum, total, duration);
    return fetchFor(pts).then(function (list) {
      if (my !== seq) return null;
      pts.forEach(function (s, i) { s.w = atHour(list[i].hourly, s.eta); });
      var res = { points: pts, day: dayOf(list[list.length - 1].daily, pts[pts.length - 1].eta) };
      last = res;
      render(res, label, loop);
      var text = spoken(res, label, loop);
      RC.$("wx-body").dataset.say = text;
      if (speakIt) RC.speak(text);
      return text;
    }).catch(function () { if (my === seq) RC.toast("Não consegui obter a meteorologia (sem rede?).", 3500); return null; });
  }

  function clear() { seq++; last = null; zones = []; rainSeq++; if (layer) layer.clearLayers(); RC.$("wx-chip").classList.remove("show"); }

  /* Em viagens longas: de 30 em 30 minutos volta a ver o tempo no caminho que falta e avisa
     se vier chuva na próxima hora (só uma vez por cada aviso). */
  var alerted = {};
  function refresh() {
    var p = RC.nav.progress();
    if (!p || !navigator.onLine) return;
    var remainS = p.info.duration * (1 - p.along / Math.max(1, p.total));
    if (remainS < 30 * 60) return;
    var k = 0; while (k < p.cum.length - 1 && p.cum[k] < p.along) k++;
    var coords = p.coords.slice(k), cum = RC.cumDist(coords), total = cum[cum.length - 1];
    var my = ++seq, pts = samples(coords, cum, total, remainS);
    fetchFor(pts).then(function (list) {
      if (my !== seq) return;
      pts.forEach(function (s, i) { s.w = atHour(list[i].hourly, s.eta); });
      var res = { points: pts, day: dayOf(list[list.length - 1].daily, pts[pts.length - 1].eta) };
      last = res; render(res, p.target.label, p.target.mode === "loop");
      var now = Date.now() / 1000; // a chuva tem aviso próprio, em km (rain abaixo)
      var gust = pts.find(function (s) { return s.w.gust >= 60 && s.eta - now < 3600; });
      if (gust && !alerted["g" + gust.w.t]) { alerted["g" + gust.w.t] = true; RC.speak("Cuidado, rajadas de vento até " + Math.round(gust.w.gust) + " quilómetros por hora na próxima hora."); }
    }).catch(function () {});
  }

  /* ---------- chuva à frente, em quilómetros ----------
     De 10 em 10 min (e 20 s depois de arrancar) vê o caminho que falta (até 90 km / 80 min), de 3 em 3 km, à hora
     a que lá passas: precipitação de 15 em 15 min do Open-Meteo (e a probabilidade horária). Os troços seguidos
     com chuva são uma "zona". Diz uma vez quando a encontra ("Chuva à frente, daqui a cerca de 20 quilómetros") e
     outra ao chegar perto (~2 min antes, mín. 3 km). Se já estás a apanhar chuva, não insiste. */
  var zones = [], rainSaid = {}, rainSeq = 0, rainLast = 0;
  function rainCheck() {
    var p = RC.nav.progress();
    if (!p || !navigator.onLine) return;
    rainLast = Date.now();
    var k = 0; while (k < p.cum.length - 1 && p.cum[k] < p.along) k++;
    var base = p.cum[k], coords = p.coords.slice(k), cum = RC.cumDist(coords), total = cum[cum.length - 1];
    if (total < 3000) return;
    var spd = p.info.duration > 0 ? p.total / p.info.duration : 15; // m/s médios da rota
    var span = Math.min(total, 90000, spd * 80 * 60), pts = [], j = 0, now = Date.now() / 1000;
    for (var a = 0; a <= span; a += 3000) {
      while (j < cum.length - 1 && cum[j] < a) j++;
      pts.push({ p: coords[j], along: base + a, eta: now + a / Math.max(3, spd) });
    }
    var my = ++rainSeq;
    var url = "https://api.open-meteo.com/v1/forecast?latitude=" + pts.map(function (s) { return s.p[0].toFixed(3); }).join(",") +
      "&longitude=" + pts.map(function (s) { return s.p[1].toFixed(3); }).join(",") +
      "&minutely_15=precipitation&hourly=precipitation_probability,precipitation&forecast_hours=4&forecast_minutely_15=12&timezone=auto&timeformat=unixtime";
    RC.fetchJson(url, null, 12000).then(function (d) {
      if (my !== rainSeq) return;
      var list = Array.isArray(d) ? d : [d];
      pts.forEach(function (s, i) {
        var r = list[i] || {}, m = r.minutely_15, h = r.hourly, wet = false;
        if (m && m.time && m.precipitation) {
          var bi = 0; m.time.forEach(function (t, q) { if (Math.abs(t - s.eta) < Math.abs(m.time[bi] - s.eta)) bi = q; });
          wet = Math.abs(m.time[bi] - s.eta) <= 1800 && (m.precipitation[bi] || 0) >= 0.2;
        }
        if (!wet && h && h.time) {
          var hi = 0; h.time.forEach(function (t, q) { if (Math.abs(t - s.eta) < Math.abs(h.time[hi] - s.eta)) hi = q; });
          wet = (h.precipitation_probability[hi] || 0) >= 70 && (h.precipitation[hi] || 0) >= 0.3;
        }
        s.wet = wet;
      });
      zones = [];
      pts.forEach(function (s, i) {
        if (!s.wet) return;
        var z = zones[zones.length - 1];
        if (z && pts[i - 1] && pts[i - 1].wet) z.to = s.along + 1500;
        else zones.push({ from: Math.max(p.along, s.along - 1500), to: s.along + 1500, now: i === 0 });
      });
      var here = (RC.nav.progress() || p).along;
      zones.forEach(function (z) {
        var d = z.from - here, id = "r" + Math.round(z.from / 5000);
        if (z.now || d < rainLead() || rainSaid[id]) return;
        rainSaid[id] = true;
        RC.speak("Chuva à frente, daqui a cerca de " + RC.sayDist(Math.round(d / 1000) * 1000) + ".");
        RC.toast("🌧️ Chuva daqui a ~" + RC.fmtDist(Math.round(d / 1000) * 1000), 6000);
      });
    }).catch(function () {});
  }
  function rainLead() { return Math.max(3000, (RC.state.lastSpeedKmh || 0) / 3.6 * 120); }
  function onPosition() {
    var p = RC.nav.progress();
    if (!p) return;
    if (Date.now() - rainLast > 10 * 60000) rainCheck();
    zones.forEach(function (z) {
      var d = z.from - p.along, id = "n" + Math.round(z.from / 5000);
      if (z.now || rainSaid[id] || d < 200 || d > rainLead()) return;
      rainSaid[id] = true;
      RC.speak("Chuva daqui a " + RC.sayDist(Math.round(d / 500) * 500) + ".", { urgent: true });
    });
  }
  function rainBegin(silent) {
    zones = []; rainSeq++;
    if (!silent) rainSaid = {};
    rainLast = Date.now() - 10 * 60000 + 20000; // primeira vista 20 s depois de arrancar (ou do recálculo)
  }

  RC.weather = {
    forRoute: forRoute, clear: clear, refresh: refresh, onPosition: onPosition, rainBegin: rainBegin, _zones: function () { return zones; }, _rainCheck: rainCheck,
    init: function () {
      setInterval(refresh, 30 * 60000);
      layer = L.layerGroup().addTo(RC.map);
      RC.$("wx-chip").addEventListener("click", function () { if (last) RC.ui.open("weather-sheet"); });
      RC.$("btn-wx-say").addEventListener("click", function () { if (last) RC.speak(RC.$("wx-body").dataset.say || ""); });
    },
    _spoken: spoken
  };
})(window.RC);
