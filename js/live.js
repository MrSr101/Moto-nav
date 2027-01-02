/* live.js — partilhar a posição ao vivo.
   Usa o ntfy.sh (serviço gratuito de mensagens, sem conta): a app publica a tua posição de 20 em 20 s
   num "canal" com um nome aleatório. Quem tiver o link abre a Rota Curva e vê-te no mapa, com a
   velocidade e, se tiveres rota, o destino e a hora de chegada. Só quem tem o link consegue ver.
   Também serve para o alerta de queda (crash.js), num canal à parte. */
"use strict";
(function (RC) {
  var S = RC.settings, NTFY = "https://ntfy.sh/";
  var on = false, timer = null, viewer = null;

  function rnd(n) { var c = "abcdefghijkmnpqrstuvwxyz23456789", s = ""; var a = crypto.getRandomValues(new Uint8Array(n)); for (var i = 0; i < n; i++) s += c[a[i] % c.length]; return s; }
  // canal + chave (a chave só vai no link: o ntfy.sh e quem souber só o canal não leem a posição)
  function topic() { if (!S.liveTopic || !S.liveKey) { S.liveTopic = "rc-" + rnd(18); S.liveKey = RC.box.key(); RC.saveSettings(); } return S.liveTopic; }
  RC.ntfyTopic = function (key) { if (!S[key]) { S[key] = "rc-" + rnd(18); RC.saveSettings(); } return S[key]; };
  // publicar sem cabeçalhos especiais (evita pedidos extra); opções vão no endereço
  RC.ntfy = function (t, body, opts) {
    var q = Object.keys(opts || {}).map(function (k) { return k + "=" + encodeURIComponent(opts[k]); }).join("&");
    return RC.ntfyPost(NTFY + t + (q ? "?" + q : ""), body);
  };

  function publish() {
    var st = RC.state;
    if (!on || !st.lastLatLng || !navigator.onLine) return;
    var msg = { lat: +st.lastLatLng[0].toFixed(5), lon: +st.lastLatLng[1].toFixed(5), v: Math.round(st.lastSpeedKmh || 0), h: st.lastGoodHeading === null ? null : Math.round(st.lastGoodHeading), t: Math.round(Date.now() / 1000) };
    var p = RC.nav.progress();
    if (p) {
      var remain = Math.max(0, p.total - p.along);
      msg.dest = p.target.label; msg.km = Math.round(remain / 100) / 10;
      msg.eta = Math.round(Date.now() / 1000 + p.info.duration * remain / Math.max(1, p.total));
    }
    var t = topic();
    RC.box.seal(S.liveKey, msg).then(function (txt) { return RC.ntfy(t, txt, { priority: "min", cache: "yes" }); }).catch(function () {});
  }
  function link() { var t = topic(); return location.origin + location.pathname + "#ver=" + t + "." + S.liveKey; }

  function set(v) {
    on = v; clearInterval(timer);
    // fica guardado: se a app recarregar (versão nova, falta de memória) a partilha continua
    S.liveOn = v; if (v) S.liveSince = Date.now(); RC.saveSettings();
    RC.$("live-dot").classList.toggle("show", v);
    var b = RC.$("btn-live"); if (b) b.classList.toggle("active", v);
    if (v) { publish(); timer = setInterval(publish, 20000); }
  }
  function toggle() {
    if (on) { set(false); RC.toast("Partilha da posição desligada."); return; }
    set(true);
    var url = link(), text = "Segue a minha volta de mota ao vivo:";
    if (navigator.share) navigator.share({ title: "Rota Curva ao vivo", text: text, url: url }).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { RC.toast("Link copiado — envia-o a quem te quiser seguir.", 5000); }, function () { RC.showText("Envia este link a quem te quiser seguir", url); });
    RC.toast("📡 A partilhar a tua posição de 20 em 20 segundos.", 4000);
  }

  /* ---------- Modo "ver alguém" (link #ver=...) ---------- */
  function startViewer(t, key) {
    var mk = null, trail = L.polyline([], { color: "#F472B6", weight: 4, opacity: 0.8 }).addTo(RC.map), lastT = 0, first = true;
    var bar = RC.$("viewer-bar");
    bar.classList.add("show");
    function age() {
      if (!lastT) { bar.querySelector("span").textContent = "📡 À espera da posição…"; return; }
      var s = Math.round(Date.now() / 1000 - lastT);
      bar.querySelector("span").textContent = "📡 " + (s < 60 ? "há " + s + " s" : "há " + Math.round(s / 60) + " min") + (viewer.info ? " · " + viewer.info : "");
    }
    var tick = setInterval(age, 1000);
    var es = new EventSource(NTFY + t + "/sse?since=2h");
    es.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      // link novo (com chave): só aceita mensagens cifradas com ela; link antigo: texto simples
      (key ? RC.box.open(key, m.message) : Promise.resolve().then(function () { return JSON.parse(m.message); }))
        .then(function (d) { if (viewer && viewer.es === es) show(m, d); }, function () {});
    };
    function show(m, d) {
      if (!d || !isFinite(d.lat)) return;
      var ll = [d.lat, d.lon];
      trail.addLatLng(ll);
      if (!mk) mk = L.marker(ll, { icon: L.divIcon({ className: "", html: '<div class="live-pin">🏍️</div>', iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(RC.map);
      else mk.setLatLng(ll);
      lastT = d.t || m.time;
      viewer.info = d.v + " km/h" + (d.dest ? " · " + d.dest + " · faltam " + String(d.km).replace(".", ",") + " km, chega às " + new Date(d.eta * 1000).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) : "");
      if (first || viewer.follow) { RC.follow.on = false; RC.programmatic(function () { RC.map.setView(ll, Math.max(RC.map.getZoom(), 13)); }); first = false; }
      age();
    }
    var before = RC.holdView();
    viewer = { es: es, trail: trail, tick: tick, follow: true, stop: function () {
      es.close(); clearInterval(tick); RC.map.removeLayer(trail); if (mk) RC.map.removeLayer(mk);
      bar.classList.remove("show"); viewer = null; RC.backToView(before);
    } };
    bar.querySelector("button").onclick = function () { viewer.stop(); };
    RC.map.on("dragstart", function () { if (viewer) viewer.follow = false; });
  }

  RC.live = {
    toggle: toggle, publish: publish, link: link, active: function () { return on; },
    init: function () {
      function check() {
        var m = location.hash.match(new RegExp("^#ver=([a-z0-9-]{6,64})(?:\\.(" + RC.box.RE + "))?$"));
        if (!m) return;
        history.replaceState(history.state, "", location.pathname);
        if (viewer) viewer.stop();
        startViewer(m[1], m[2]);
      }
      check();
      window.addEventListener("hashchange", check); // link aberto com a app já aberta
      // estava a partilhar antes de a app recarregar (há menos de 12 h): continua
      if (S.liveOn && Date.now() - (S.liveSince || 0) < 12 * 3600000) set(true);
      else if (S.liveOn) set(false);
    }
  };
})(window.RC);
