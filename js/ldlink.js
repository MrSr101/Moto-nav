/* ldlink.js — ligar este dispositivo ao LOCK Down de OUTRO telemóvel do David (tablet na mota, segundo telemóvel,
   o site no computador). O LOCK Down mostra um código "ld1:<canal>:<chave>" (QR ou link …#ld=ld1:…); aqui cola-se
   o código, lê-se o QR com a câmara (Definições › Ligações) ou abre-se o link. As viagens vão cifradas (AES-256-GCM com a chave do código)
   pelo relé ntfy.sh, no canal <canal>; o LOCK Down responde cifrado em <canal>-r. Sem a chave ninguém consegue dar
   pontos nem ler nada. No mesmo telemóvel do LOCK Down continua a ligação local (LockDown.java), sem rede.
   Formato completo: docs/LIGACOES.md do repositório LOCK-DOWN (versão "ld1").
   A fila fica em localStorage até haver resposta; volta a mandar de hora a hora (o ntfy.sh só guarda 12 h);
   viagens com mais de 7 dias saem da fila (o LOCK Down já não as aceita). */
"use strict";
(function (RC) {
  var S = RC.settings, NTFY = "https://ntfy.sh/", FILA = "motonav_ld_fila";
  var REENVIO = 3600e3, SETE_DIAS = 7 * 864e5, keyCache = null, timer = null;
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
      return RC.ntfyPost(NTFY + c.canal + "?cache=yes", txt);
    });
  }
  function flush() {
    var c = cur(); if (!c || !navigator.onLine) return Promise.resolve();
    var agora = Date.now(), velha = function (x) { return agora - (x.o.fim || 0) >= SETE_DIAS; }, envios = [], ok = {};
    fila().forEach(function (x) {
      if (velha(x) || (x.sent && agora - x.sent < REENVIO)) return;
      envios.push(post(c, x.o).then(function () { ok[x.o.id] = 1; }).catch(function () {}));
    });
    // voltar a ler a fila no fim: entretanto pode ter entrado uma viagem nova (send) ou saído uma aceite (replies)
    return Promise.all(envios).then(function () {
      guardar(fila().filter(function (x) { return !velha(x); }).map(function (x) { if (ok[x.o.id]) x.sent = agora; return x; }));
      if (envios.length) later(30e3);
    });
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
            if (o.tipo === "estado") {
              S.ldState = o.estado; mudou = true;
              if (S.ldTestAt && Date.now() - S.ldTestAt < 15 * 60e3) { delete S.ldTestAt; RC.toast(o.estado === "desligada" ? "🔒 O LOCK Down respondeu: este aparelho está desligado lá." : "🔒 O LOCK Down respondeu: ligado ✓", 5000); }
              return;
            }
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
    RC.toast("🔗 Ligado ao LOCK Down", 3000);
    return true;
  }
  function unpair() {
    delete S.ldCode; delete S.ldPaired; delete S.ldState; delete S.ldLast;
    RC.saveSettings(); guardar([]); clearTimeout(timer);
  }

  // "Testar": manda um ping, confirma que ficou guardado no relé (lê o próprio canal) e fica atento à resposta do
  // LOCK Down durante uns minutos (ele lê o canal ao abrir e de 15 em 15 min). Assim dá para saber de que lado é a falha.
  function test() {
    var c = cur(); if (!c) return Promise.resolve();
    var n = Math.random().toString(36).slice(2, 10), t0 = Math.floor(Date.now() / 1000) - 10, A = window.RCAndroid;
    S.ldTestAt = Date.now();
    return post(c, { v: 1, tipo: "ping", disp: disp(), n: n }).then(function () {
      RC.toast("Teste mandado. A confirmar no relé…", 3000);
      return new Promise(function (ok) { setTimeout(ok, 4000); })
        .then(function () { return fetch(NTFY + c.canal + "/json?poll=1&since=" + t0).then(function (r) { return r.ok ? r.text() : ""; }); })
        .then(function (txt) {
          var ms = txt.split("\n").map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } }).filter(function (m) { return m && m.event === "message"; });
          return Promise.all(ms.map(function (m) { return open(c, m.message); }));
        })
        .then(function (os) { return os.some(function (o) { return o && o.n === n; }); }, function () { return null; })
        .then(function (found) {
          RC.toast(found ? "✓ O teste chegou ao relé (código " + c.canal.slice(0, 4) + "…). Abre o LOCK Down: em Outros dispositivos deve aparecer \"" + disp() + "\"."
            : found === false ? "O teste não ficou no relé. Tenta outra vez daqui a pouco." : "Mandado, mas não consegui confirmar no relé.", 8000);
          [15e3, 45e3, 120e3, 300e3, 600e3].forEach(function (ms) { setTimeout(replies, ms); });
        });
    }, function (e) { RC.toast(/403/.test(e && e.message) || (navigator.onLine && !(A && A.post)) ? "O relé do LOCK Down não aceita mensagens do navegador: usa a app Rota Curva 3.2 ou mais recente." : "Sem rede para o teste.", 6000); });
  }

  /* ---------- ler o QR com a câmara ---------- */
  // BarcodeDetector do Chrome; senão o jsQR (só é carregado quando é preciso)
  var JSQR = "https://unpkg.com/jsqr@1.4.0/dist/jsQR.js";
  // impressão digital do ficheiro: se o unpkg servir outra coisa, o navegador não a corre (a página tem as chaves)
  var JSQR_SRI = "sha384-b5Ya4Bq3qCyz39m2ISh+4DxjAIljdeFwK/BsXLuj9gugaNwAcj/ia15fxNZL9Nlx";
  function decoder() {
    if ("BarcodeDetector" in window) {
      var det = new window.BarcodeDetector({ formats: ["qr_code"] });
      return Promise.resolve(function (video) { return det.detect(video).then(function (r) { return r.map(function (x) { return x.rawValue; }); }); });
    }
    return new Promise(function (ok, no) {
      if (window.jsQR) return ok();
      var sc = document.createElement("script"); sc.src = JSQR; sc.integrity = JSQR_SRI; sc.crossOrigin = "anonymous"; sc.onload = function () { ok(); }; sc.onerror = no;
      document.head.appendChild(sc);
    }).then(function () {
      var cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
      return function (video) {
        var w = video.videoWidth, h = video.videoHeight; if (!w) return Promise.resolve([]);
        cv.width = w; cv.height = h; cx.drawImage(video, 0, 0, w, h);
        var r = window.jsQR(cx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
        return Promise.resolve(r ? [r.data] : []);
      };
    });
  }
  // abre a câmara por cima de tudo (pf = que códigos aceita; por omissão os do LOCK Down); devolve o código lido, null (cancelado) ou false (sem câmara)
  function scan(pf) {
    pf = pf || parse;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.resolve(false);
    var box = document.createElement("div"), stream = null, done = false, finish;
    box.className = "ld-scan";
    box.innerHTML = '<video playsinline muted></video><div class="ld-scan-frame"></div><button class="btn-secondary ld-scan-x">Cancelar</button>';
    document.body.appendChild(box);
    var video = box.querySelector("video");
    var p = new Promise(function (ok) { finish = ok; });
    function end(v) {
      if (done) return; done = true;
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      box.remove(); finish(v);
    }
    box.querySelector(".ld-scan-x").addEventListener("click", function () { end(null); });
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }).then(function (st) {
      stream = st; if (done) { end(null); return; }
      video.srcObject = st;
      return video.play().then(decoder).then(function (read) {
        (function loop() {
          if (done) return;
          read(video).then(function (vals) {
            var hit = vals.map(pf).filter(Boolean)[0];
            if (hit) end(hit.code); else setTimeout(loop, 150);
          }, function () { setTimeout(loop, 300); });
        })();
      });
    }).catch(function () { end(false); });
    return p;
  }

  // o LOCK Down está neste mesmo telemóvel (app Android): aí a ligação é local, sem rede
  function local() {
    var A = window.RCAndroid, st = "sem";
    if (A && A.lockdownState) try { st = A.lockdownState() || "sem"; } catch (e) { /* app antiga */ }
    return st;
  }

  // sono da última noite contado pelo LOCK Down deste telemóvel: {horas, acordou} ou null (sem LOCK Down, versão
  // antiga dele, ou dado com mais de 20 h — já não é desta noite)
  function sleep() {
    var A = window.RCAndroid, o = null;
    if (!A || !A.lockdownSleep) return null;
    try { o = JSON.parse(A.lockdownSleep() || "null"); } catch (e) { return null; }
    if (!o || !isFinite(o.horas) || o.horas <= 0 || !o.acordou || Date.now() - o.acordou > 20 * 3600e3) return null;
    return o;
  }

  RC.ldlink = {
    parse: parse, sleep: sleep, seal: seal, open: open, pair: pair, unpair: unpair, test: test, scan: scan, local: local, flush: flush, replies: replies,
    linked: function () { return !!cur(); }, name: disp,
    canal: function () { var c = cur(); return c ? c.canal : ""; },
    queue: fila,
    // há para onde mandar as viagens? (LOCK Down neste telemóvel, ou código de outro)
    can: function () { var A = window.RCAndroid; return !!cur() || !!(A && A.lockdown); },
    /** o = {id, inicio, fim, minutos, km?}. Neste telemóvel vai pela ligação local; senão pelo relé. */
    send: function (o) {
      var A = window.RCAndroid;
      if (A && A.lockdown && (local() !== "sem" || !cur())) { try { A.lockdown(JSON.stringify(o)); } catch (e) { /* app antiga */ } return; }
      if (!cur() || o.inicio < (S.ldPaired || 0)) return; // só contam viagens depois de ligar o código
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
