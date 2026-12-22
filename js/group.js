/* group.js — menu ☰ Viagem → "Grupo": andar com amigos, cada um com a Rota Curva no seu telemóvel.
   Pelo ntfy.sh (como a partilha ao vivo, live.js), num canal do grupo com nome aleatório: quem tem o link
   (#grupo=<canal>) entra. Cada um publica a posição de 20 em 20 s e vê os outros no mapa (🏍️ + nome).
   "Enviar a minha rota" manda a rota que estás a fazer (destino + 25 pontos), SEM parar a tua navegação.
   Quem a recebe vê "Seguir" — só muda de rota se tocar (passa pelos mesmos pontos: RC.routeThrough).
   Mensagens: { k: "p", id, n, lat, lon, v, t } posição · { k: "r", id, n, label, w: [[lat, lon]…], loop } rota ·
   { k: "a", w: "pol", lat, lon, hd, t } aviso de polícia (police.js).
   Fica ligado se a app recarregar (settings.groupTopic) até saíres do grupo. */
"use strict";
(function (RC) {
  var S = RC.settings, NTFY = "https://ntfy.sh/", es = null, timer = null, layer = null, members = {}, seenRoutes = {};

  function me() { if (!S.riderId) { S.riderId = Math.random().toString(36).slice(2, 10); RC.saveSettings(); } return S.riderId; }
  function name() { return S.riderName || "Motard"; }
  function link() { return location.origin + location.pathname + "#grupo=" + S.groupTopic + (S.groupKey ? "." + S.groupKey : ""); }
  // tudo o que vai para o grupo vai cifrado com a chave do link (grupos antigos, sem chave: texto simples)
  function gSend(obj, opts) {
    var t = S.groupTopic, k = S.groupKey;
    return (k ? RC.box.seal(k, obj) : Promise.resolve(JSON.stringify(obj))).then(function (txt) { return RC.ntfy(t, txt, opts); });
  }
  function inGroup() { return !!S.groupTopic; }

  function publish() {
    var st = RC.state;
    if (!inGroup() || !st.lastLatLng || !navigator.onLine) return;
    gSend({ k: "p", id: me(), n: name(), lat: +st.lastLatLng[0].toFixed(5), lon: +st.lastLatLng[1].toFixed(5),
      v: Math.round(st.lastSpeedKmh || 0), t: Math.round(Date.now() / 1000) }, { priority: "min", cache: "yes" }).catch(function () {});
  }
  function pin(m) {
    var html = '<div class="group-pin' + (Date.now() / 1000 - m.t > 600 ? " old" : "") + '">🏍️<span>' + RC.escHtml(m.n) + "</span></div>";
    layer = layer || L.layerGroup().addTo(RC.map);
    if (!m.mk) m.mk = L.marker([m.lat, m.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: "", html: html, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(layer);
    else { m.mk.setLatLng([m.lat, m.lon]); m.mk.setIcon(L.divIcon({ className: "", html: html, iconSize: [36, 36], iconAnchor: [18, 18] })); }
  }
  function onMessage(d) {
    if (!d || d.id === me()) return;
    if (d.k === "p" && isFinite(d.lat)) {
      var m = members[d.id] || (members[d.id] = {});
      setTimeout(function () { moved(d.id); }, 0); // se estás a ir ter com ele, a rota acompanha-o
      m.n = d.n; m.lat = d.lat; m.lon = d.lon; m.v = d.v; m.t = d.t || Date.now() / 1000;
      pin(m);
      if (RC.$("group-sheet").classList.contains("open")) render();
    } else if (d.k === "a" && d.w === "pol" && RC.police) {
      RC.police.add({ id: d.id + d.t, lat: d.lat, lon: d.lon, hd: d.hd, t: (d.t || 0) * 1000, n: d.n }, true);
    } else if (d.k === "r" && d.w && d.w.length > 1) {
      var key = d.id + d.t;
      if (seenRoutes[key] || Date.now() / 1000 - (d.t || 0) > 1800) return;
      seenRoutes[key] = true;
      RC.ask("🧭 " + d.n + " enviou a rota" + (d.label ? " para " + d.label : ""), [["Seguir", function () { follow(d); }], ["Não"]], 60000);
    }
  }
  function connect() {
    if (es) es.close();
    layer = layer || L.layerGroup().addTo(RC.map);
    es = new EventSource(NTFY + S.groupTopic + "/sse?since=10m");
    var k = S.groupKey, mine = es;
    es.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      (k ? RC.box.open(k, m.message) : Promise.resolve().then(function () { return JSON.parse(m.message); }))
        .then(function (d) { if (es === mine && d) onMessage(d); }, function () {});
    };
    clearInterval(timer); timer = setInterval(publish, 20000); publish();
    RC.$("live-dot").classList.add("show");
  }
  function leave() {
    if (es) es.close(); es = null; clearInterval(timer);
    if (layer) { RC.map.removeLayer(layer); layer = null; }
    members = {}; S.groupTopic = null; delete S.groupKey; RC.saveSettings();
    if (!RC.live.active()) RC.$("live-dot").classList.remove("show");
    render();
  }
  // o teu nome no grupo (só pergunta uma vez) → Promise<true|false>
  function askName() {
    if (S.riderName) return Promise.resolve(true);
    return RC.prompt("O teu nome no grupo", "", { ok: "Continuar", placeholder: "Ex.: David" }).then(function (n) {
      if (n == null) return false;
      S.riderName = n.trim().slice(0, 20) || "Motard"; RC.saveSettings();
      return true;
    });
  }
  function invite() {
    var url = link(), text = "Anda comigo na Rota Curva (grupo):";
    if (navigator.share) navigator.share({ title: "Rota Curva · grupo", text: text, url: url }).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { RC.toast("Link copiado — envia-o ao grupo.", 4000); }, function () {});
  }
  function create() {
    askName().then(function (ok) {
      if (!ok) return;
      var a = crypto.getRandomValues(new Uint8Array(16)), c = "abcdefghijkmnpqrstuvwxyz23456789", id = "";
      for (var i = 0; i < a.length; i++) id += c[a[i] % c.length];
      S.groupTopic = "rc-g-" + id; S.groupKey = RC.box.key(); RC.saveSettings();
      connect(); render(); invite();
    });
  }
  function join(topic, key) {
    if (S.groupTopic === topic && (S.groupKey || null) === (key || null)) return;
    RC.ask("👥 Entrar no grupo?", [["Entrar", function () {
      askName().then(function (ok) {
        if (!ok) return;
        if (S.groupTopic) leave();
        S.groupTopic = topic; if (key) S.groupKey = key; else delete S.groupKey; RC.saveSettings(); connect();
        RC.toast("👥 Estás no grupo. Os outros aparecem no mapa.", 4000);
      });
    }], ["Não"]], 60000);
  }

  /* rota: destino + 25 pontos dela (a tua navegação continua igual) */
  function sendRoute() {
    var p = RC.nav.progress();
    if (!p) { RC.toast("Começa uma rota primeiro."); return; }
    var w = RC.resample(p.coords, Math.max(200, p.total / 24)).map(function (q) { return [+q[0].toFixed(5), +q[1].toFixed(5)]; });
    gSend({ k: "r", id: me(), n: name(), label: p.target.label, loop: p.target.mode === "loop", w: w, t: Math.round(Date.now() / 1000) }, { cache: "yes" })
      .then(function () { RC.toast("🧭 Rota enviada ao grupo.", 3000); }, function () { RC.toast("Não consegui enviar. Verifica a internet."); });
  }
  function follow(d) {
    var at = RC.state.lastLatLng;
    if (!at) { RC.toast("Espera pela localização GPS."); return; }
    // começa no ponto da rota mais perto de ti e segue pelos mesmos pontos
    var k = 0, bd = Infinity;
    d.w.forEach(function (q, i) { var x = RC.fastDist(at, q); if (x < bd) { bd = x; k = i; } });
    var pts = [at].concat(d.w.slice(Math.min(k + 1, d.w.length - 1)));
    RC.$("search-label").textContent = "A preparar a rota do grupo…";
    RC.routeThrough(pts).then(function (c) {
      if (!c) { RC.toast("Não consegui calcular a rota do grupo."); return; }
      if (RC.nav.active()) RC.nav.clear();
      RC.nav.start(c, { dest: d.loop ? null : d.w[d.w.length - 1], label: (d.label || "Rota do grupo") + " · " + d.n, mode: "gpx" });
    });
  }

  /* 🧭 Ir ter com alguém do grupo: rota até onde está agora. Enquanto lá vais, se ele andar mais de 400 m,
     a rota acompanha-o (no máximo de 2 em 2 min, sem falar); quando estás a menos de 150 m, chegaste. */
  var following = null, followAt = 0;
  function goTo(id) {
    var m = members[id], at = RC.state.lastLatLng;
    if (!m) return;
    if (!at) { RC.toast("Espera pela localização GPS."); return; }
    following = id; followAt = Date.now();
    RC.ui.closeAll();
    RC.requestRoute(at, [m.lat, m.lon], m.n || "Amigo", S.lastMode || "fast", { auto: true, follow: id });
  }
  function moved(id) {
    var m = members[id], p = RC.nav.progress();
    if (id !== following || !m || !p || !p.target || p.target.follow !== id) return;
    if (RC.fastDist(p.target.dest, [m.lat, m.lon]) < 400 || Date.now() - followAt < 120000) return;
    followAt = Date.now();
    var at = RC.state.lastLatLng; if (!at) return;
    RC.quickRoute([at, [m.lat, m.lon]], { free: S.tollPref === "without", heading: (RC.state.lastSpeedKmh || 0) >= 12 ? RC.state.lastGoodHeading : null }).then(function (c) {
      var now = RC.nav.progress();
      if (!c || !now || now.target.follow !== id) return;
      var t = Object.assign({}, now.target, { dest: [m.lat, m.lon] });
      RC.nav.start(c, t, "", "quiet");
    }).catch(function () {});
  }
  function render() {
    var body = RC.$("group-body");
    if (!body) return;
    if (!inGroup()) {
      body.innerHTML = '<button class="btn-primary" id="btn-group-create">👥 Criar grupo e convidar</button>';
      RC.$("btn-group-create").onclick = create;
      return;
    }
    var now = Date.now() / 1000, at = RC.state.lastLatLng, ids = Object.keys(members);
    var html = '<div class="near-title">No grupo</div><div class="near-row"><span class="near-ic">🏍️</span><span>' + RC.escHtml(name()) + " (tu)</span><small></small></div>";
    ids.forEach(function (id) {
      var m = members[id], ago = Math.round((now - m.t) / 60);
      html += '<div class="near-row"><span class="near-ic">🏍️</span><span>' + RC.escHtml(m.n) + "</span><small>" + (at ? RC.fmtDist(RC.fastDist(at, [m.lat, m.lon])) + " · " : "") +
        (ago < 1 ? "agora" : "há " + ago + " min") + '</small><button class="group-go" data-id="' + RC.escHtml(id) + '">🧭 Ir</button></div>';
    });
    if (!ids.length) html += '<div class="note">À espera dos outros… envia-lhes o convite.</div>';
    html += '<div class="arrival-btns"><button class="btn-secondary" id="btn-group-invite">📤 Convidar</button>' +
      (RC.nav.active() ? '<button class="btn-secondary" id="btn-group-route">🧭 Enviar a minha rota</button>' : "") +
      '<button class="btn-secondary" id="btn-group-leave">Sair</button></div>';
    body.innerHTML = html;
    body.querySelectorAll(".group-go").forEach(function (b) { b.onclick = function () { goTo(b.dataset.id); }; });
    RC.$("btn-group-invite").onclick = invite;
    RC.$("btn-group-leave").onclick = leave;
    if (RC.$("btn-group-route")) RC.$("btn-group-route").onclick = sendRoute;
  }

  RC.group = {
    active: inGroup, _onMessage: onMessage, _members: function () { return members; },
    // manda uma mensagem ao grupo (avisos); false se não estiveres num grupo
    send: function (msg) {
      if (!inGroup()) return false;
      msg.id = me(); msg.n = name();
      gSend(msg, { cache: "yes" }).catch(function () {});
      return true;
    },
    init: function () {
      RC.$("btn-group").addEventListener("click", function () { RC.ui.open("group-sheet"); render(); });
      function check() {
        var m = location.hash.match(new RegExp("^#grupo=([a-z0-9-]{6,64})(?:\\.(" + RC.box.RE + "))?$"));
        if (!m) return;
        history.replaceState(history.state, "", location.pathname);
        join(m[1], m[2]);
      }
      check();
      window.addEventListener("hashchange", check);
      if (S.groupTopic) connect();
    }
  };
})(window.RC);
