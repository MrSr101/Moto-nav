/* ldlink.js — ligar este dispositivo ao LOCK Down de OUTRO telemóvel do David (tablet na mota, segundo telemóvel,
   o site no computador). O LOCK Down mostra um código "ld1:<canal>:<chave>" (QR ou link …#ld=ld1:…); aqui cola-se
   o código (Definições › Ligações) ou abre-se o link. As viagens vão cifradas (AES-256-GCM com a chave do código)
   pelo relé ntfy.sh, no canal <canal>; o LOCK Down responde cifrado em <canal>-r. Sem a chave ninguém consegue dar
   pontos nem ler nada. No mesmo telemóvel do LOCK Down continua a ligação local (LockDown.java), sem rede.
   Formato completo: docs/LIGACOES.md do repositório LOCK-DOWN (versão "ld1").
   A fila fica em localStorage até haver resposta; volta a mandar de 6 em 6 h (o ntfy.sh só guarda 12 h);
   viagens com mais de 7 dias saem da fila (o LOCK Down já não as aceita). */
"use strict";
(function (RC) {
  var S = RC.settings, NTFY = "https://ntfy.sh/", FILA = "motonav_ld_fila";
  var REENVIO = 6 * 3600e3, SETE_DIAS = 7 * 864e5, keyCache = null, timer = null;
  var RE = /ld1:([a-z2-7]{16,64}):([A-Za-z0-9_-]{43})/;

  /* ---------- código e chave ---------- */
  function parse(txt) { var m = RE.exec(String(txt || "")); return m ? { code: m[0], canal: m[1], chave: m[2] } : null; }
  function cur() { return parse(S.ldCode); }
  function b64u(bytes) {
    var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64u(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
    var b = atob(s), out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
  }
  function key(c) {
    if (keyCache && keyCache.chave === c.chave) return keyCache.p;
    var p = crypto.subtle.importKey("raw", unb64u(c.chave), "AES-GCM", false, ["encrypt", "decrypt"]);
    keyCache = { chave: c.chave, p: p };
    return p;
  }
  // texto = base64url( nonce de 12 bytes + AES-GCM(json) )
  function seal(c, obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return key(c).then(function (k) { return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, k, new TextEncoder().encode(JSON.stringify(obj))); })
      .then(function (ct) { var all = new Uint8Array(12 + ct.byteLength); all.set(iv); all.set(new Uint8Array(ct), 12); return b64u(all); });
  }
  function open(c, txt) {
    var all;
    try { all = unb64u(String(txt || "").trim()); } catch (e) { return Promise.resolve(null); }
    if (all.length < 29) return Promise.resolve(null);
    return key(c).then(function (k) { return crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, k, all.slice(12)); })
      .then(function (pt) { return JSON.parse(new TextDecoder().decode(pt)); })
      .catch(function () { return null; }); // não é da nossa chave: ignorar
  }

  // nome deste dispositivo para a lista do LOCK Down (modelo do Android, senão "computador")
  function disp() {
    var m = /Android[^;)]*;\s*([^;)]+?)(?:\sBuild\/[^;)]*)?[;)]/.exec(navigator.userAgent || "");
    return "Rota Curva · " + (m && m[1] !== "K" ? m[1].trim() : (/Mobi/.test(navigator.userAgent) ? "telemóvel" : "computador"));
  }

  /* ---------- fila ---------- */
  function fila() { try { return JSON.parse(localStorage.getItem(FILA)) || []; } catch (e) { return []; } }
  function guardar(f) { try { localStorage.setItem(FILA, JSON.stringify(f)); } catch (e) { /* sem espaço */ } }

  function post(c, obj) {
    return seal(c, obj).then(function (txt) {
      return fetch(NTFY + c.canal + "?cache=yes", { method: "POST", body: txt }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); });
    });
  }
  function flush() {
    var c = cur(); if (!c || !navigator.onLine) return Promise.resolve();
    var agora = Date.now(), f = fila().filter(function (x) { return agora - (x.o.fim || 0) < SETE_DIAS; }), envios = [];
    f.forEach(function (x) {
      if (x.sent && agora - x.sent < REENVIO) return;
      envios.push(post(c, x.o).then(function () { x.sent = agora; }).catch(function () {}));
    });
    return Promise.all(envios).then(function () { guardar(f); if (envios.length) later(30e3); });
  }

  // respostas do LOCK Down: viagem aceite/repetida/inválida (sai da fila) e o estado da ligação
  function replies() {
    var c = cur(); if (!c || !navigator.onLine) return Promise.resolve();
    var since = S.ldLast || Math.floor((S.ldPaired || Date.now()) / 1000) - 60;
    return fetch(NTFY + c.canal + "-r/json?poll=1&since=" + encodeURIComponent(since)).then(function (r) { return r.ok ? r.text() : ""; })
      .then(function (txt) {
        var msgs = txt.split("\n").map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } })
          .filter(function (m) { return m && m.event === "message"; });
        return Promise.all(msgs.map(function (m) { return open(c, m.message); })).then(function (os) {
          var agoraC = cur(); if (!agoraC || agoraC.code !== c.code) return; // desligado ou trocado entretanto
          var f = fila(), pontos = 0, mudou = false;
          os.forEach(function (o) {
            if (!o || o.v !== 1) return;
            if (o.tipo === "estado") { S.ldState = o.estado; mudou = true; return; }
            if (!o.id) return;
            var n = f.length;
            f = f.filter(function (x) { return x.o.id !== o.id; });
            if (f.length < n) { S.ldState = "ligada"; mudou = true; if (o.estado === "aceite") pontos += o.pontos || 0; }
          });
          if (msgs.length) { S.ldLast = msgs[msgs.length - 1].id; mudou = true; }
          if (mudou) { guardar(f); RC.saveSettings(); }
          if (pontos > 0) RC.toast("🔒 LOCK Down: +" + pontos + " pontos", 3500);
        });
      }).catch(function () {});
  }

  function tick() { return flush().then(replies).then(function () { if (fila().length || S.ldState === "espera") later(10 * 60e3); }); }
  function later(ms) { clearTimeout(timer); if (cur()) timer = setTimeout(tick, ms); }

  /* ---------- emparelhar ---------- */
  function pair(txt) {
    var c = parse(txt);
    if (!c) { RC.toast("Esse código não é do LOCK Down."); return false; }
    S.ldCode = c.code; S.ldPaired = Date.now(); S.ldState = "espera"; delete S.ldLast;
    // ligar o código é dizer que as viagens contam: os pontos ficam ligados a partir de agora (dá para desligar)
    if (!S.lockdownOn) { S.lockdownOn = true; S.lockdownSince = Date.now(); }
    RC.saveSettings();
    post(c, { v: 1, tipo: "ping", disp: disp() }).catch(function () {}).then(function () { later(20e3); });
    RC.toast("🔗 Código do LOCK Down guardado", 3000);
    return true;
  }
  function unpair() {
    delete S.ldCode; delete S.ldPaired; delete S.ldState; delete S.ldLast;
    RC.saveSettings(); guardar([]); clearTimeout(timer);
  }

  // o LOCK Down está neste mesmo telemóvel (app Android): aí a ligação é local, sem rede
  function local() {
    var A = window.RCAndroid, st = "sem";
    if (A && A.lockdownState) try { st = A.lockdownState() || "sem"; } catch (e) { /* app antiga */ }
    return st;
  }

  RC.ldlink = {
    parse: parse, seal: seal, open: open, pair: pair, unpair: unpair, local: local, flush: flush, replies: replies,
    linked: function () { return !!cur(); },
    queue: fila,
    // há para onde mandar as viagens? (LOCK Down neste telemóvel, ou código de outro)
    can: function () { var A = window.RCAndroid; return !!cur() || !!(A && A.lockdown); },
    /** o = {id, inicio, fim, minutos, km?}. Neste telemóvel vai pela ligação local; senão pelo relé. */
    send: function (o) {
      var A = window.RCAndroid;
      if (A && A.lockdown && (local() !== "sem" || !cur())) { try { A.lockdown(JSON.stringify(o)); } catch (e) { /* app antiga */ } return; }
      if (!cur()) return;
      var f = fila();
      if (f.some(function (x) { return x.o.id === o.id; })) return;
      o = Object.assign({ v: 1, tipo: "mota", disp: disp() }, o);
      f.push({ o: o, sent: 0 }); guardar(f);
      flush();
    },
    init: function () {
      function check() {
        var m = /^#ld=(.+)$/.exec(location.hash);
        if (!m) return;
        history.replaceState(history.state, "", location.pathname);
        var c = parse(decodeURIComponent(m[1]));
        if (!c || c.code === S.ldCode) return;
        if (!S.ldCode) { pair(c.code); return; }
        RC.confirm("Trocar a ligação ao LOCK Down por este código novo?", { ok: "Trocar" }).then(function (ok) { if (ok) pair(c.code); });
      }
      check();
      window.addEventListener("hashchange", check);
      window.addEventListener("online", function () { if (cur()) tick(); });
      document.addEventListener("visibilitychange", function () { if (!document.hidden && cur()) later(2000); });
      if (cur()) later(3000);
    }
  };
})(window.RC);
