/* conta.js — conta da Rota Curva: os mesmos dados em vários aparelhos do David (diário de viagens, favoritos,
   radares marcados, rotas guardadas, segmentos e definições).
   - Guardados num Gist SECRETO do GitHub do próprio, cifrados no aparelho (gzip + AES-256-GCM). O GitHub só vê
     texto ilegível. Cada pessoa tem a sua conta (o seu GitHub e a sua chave): nunca se misturam.
   - Código da conta: "rc1:<gist>:<token>:<chave>". Criar no 1.º aparelho (pede um token do GitHub só com "gist");
     nos outros, ler o QR ou colar o código. O código fica só em localStorage (nunca vai nas definições).
   - Juntar a três: o que mudou aqui desde a última vez ganha; o resto vem da conta. Apagar num aparelho apaga
     nos outros (compara com o que estava na última sincronização).
   - Se vierem dados novos da conta, a app recarrega para os mostrar, mas NUNCA a meio de uma viagem.
   Também o depósito (litros) e a ligação ao LOCK Down (o código ld1 e "Dar pontos"): todos os aparelhos da conta
   dão pontos ao mesmo LOCK Down. Fica de fora o que é deste aparelho: partilha ao vivo, grupo e a própria conta.
   Sincroniza sempre ao entrar na app e ao sair dela. */
"use strict";
(function (RC) {
  var S = RC.settings, API = "https://api.github.com/gists", FILE = "rota-curva.txt";
  var CODE = "motonav_conta", BASE = "motonav_conta_base", INFO = "motonav_conta_info";
  var OBJS = { fuel: "motonav_fuel_v1" }; // depósito: litros, km desde que atestaste
  var LISTS = { favs: "motonav_favorites_v1", radars: "motonav_radars_v1", routes: "motonav_myroutes_v1", segs: "motonav_segments_v1", segres: "motonav_segments_res" };
  var RE = /rc1:([0-9a-f]{20,64}):([A-Za-z0-9_]{20,255}):([A-Za-z0-9_-]{43})/;
  var busy = null, timer = null;

  // definições só deste aparelho. O código do LOCK Down e "Dar pontos" vão pela conta: todos os aparelhos da
  // conta dão pontos ao mesmo LOCK Down sem ler o QR em cada um
  function own(k) { return /^(ldState|ldLast|live|group|conta)/.test(k); }
  function parse(txt) { var m = RE.exec(String(txt || "")); return m ? { code: m[0], gist: m[1], token: m[2], chave: m[3] } : null; }
  function cur() { return parse(RC.load(CODE, "")); }
  function info(o) { if (o) RC.save(INFO, Object.assign(RC.load(INFO, {}), o)); return RC.load(INFO, {}); }

  /* ---------- cifra ---------- */
  function b64u(u8) {
    var s = "";
    for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64u(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
    var b = atob(s), out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
  }
  function pipe(u8, T) { return new Response(new Blob([u8]).stream().pipeThrough(new T("gzip"))).arrayBuffer().then(function (b) { return new Uint8Array(b); }); }
  function key(c) { return crypto.subtle.importKey("raw", unb64u(c.chave), "AES-GCM", false, ["encrypt", "decrypt"]); }
  function seal(c, obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return pipe(new TextEncoder().encode(JSON.stringify(obj)), CompressionStream).then(function (z) {
      return key(c).then(function (k) { return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, k, z); });
    }).then(function (ct) { var all = new Uint8Array(12 + ct.byteLength); all.set(iv); all.set(new Uint8Array(ct), 12); return b64u(all); });
  }
  function open(c, txt) {
    var all = unb64u(String(txt).trim());
    return key(c).then(function (k) { return crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, k, all.slice(12)); })
      .then(function (z) { return pipe(new Uint8Array(z), DecompressionStream); })
      .then(function (u8) { return JSON.parse(new TextDecoder().decode(u8)); });
  }

  /* ---------- GitHub ---------- */
  function gh(c, method, url, body) {
    // cache "no-store": o GitHub responde com max-age=60 e o navegador dava a versão de há 1 min — a viagem que
    // acabava de subir parecia "apagada noutro aparelho" e era apagada aqui (perdiam-se viagens ao chegar)
    return fetch(url, { method: method, cache: "no-store", headers: { Authorization: "Bearer " + c.token, Accept: "application/vnd.github+json" }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        if (r.status === 401 || r.status === 403) throw new Error("token");
        if (r.status === 404) throw new Error("gist");
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      });
  }
  function pull(c) {
    return gh(c, "GET", API + "/" + c.gist).then(function (g) {
      var f = g.files && g.files[FILE];
      if (!f) return null;
      // mais antigo do que o que este aparelho já subiu: é uma cópia velha, não serve para apagar nada
      if (info().pushed && g.updated_at && Date.parse(g.updated_at) < info().pushed) throw new Error("velha");
      var txt = f.truncated ? fetch(f.raw_url, { cache: "no-store" }).then(function (r) { return r.text(); }) : Promise.resolve(f.content);
      return txt.then(function (t) { return t && t.trim() ? open(c, t) : null; });
    });
  }
  // uma vez: junta os favoritos e radares de todas as versões antigas do Gist (a 1.ª versão da conta
  // sobrepunha favoritos; assim nada se perde)
  function history(c) {
    return gh(c, "GET", API + "/" + c.gist).then(function (g) {
      var vs = (g.history || []).map(function (h) { return h.version; });
      return Promise.all(vs.map(function (v) {
        return gh(c, "GET", API + "/" + c.gist + "/" + v).then(function (gv) {
          var f = gv.files && gv.files[FILE]; if (!f) return null;
          var txt = f.truncated ? fetch(f.raw_url).then(function (r) { return r.text(); }) : Promise.resolve(f.content);
          return txt.then(function (t) { return t && t.trim() ? open(c, t) : null; });
        }).catch(function () { return null; });
      }));
    });
  }
  function recover(c, mine) {
    if (info().rec2) return Promise.resolve(false);
    return history(c).then(function (docs) {
      var add = 0;
      mine.before = { favs: mine.favs, radars: mine.radars }; // o que está guardado cá (para escrever o que voltou)
      ["favs", "radars"].forEach(function (n) {
        mine[n] = mine[n].slice();
        var k = keyOf(n), have = {}; mine[n].forEach(function (x) { have[k(x)] = 1; });
        docs.forEach(function (d) { ((d && d[n]) || []).forEach(function (x) { if (!have[k(x)]) { have[k(x)] = 1; mine[n].push(x); add++; } }); });
      });
      info({ rec2: 1 });
      return add > 0;
    }).catch(function () { return false; });
  }
  function push(c, doc) {
    return seal(c, doc).then(function (t) { var files = {}; files[FILE] = { content: t }; return gh(c, "PATCH", API + "/" + c.gist, { files: files }); })
      .then(function (g) { if (g && g.updated_at) info({ pushed: Date.parse(g.updated_at) }); return g; });
  }

  /* ---------- dados deste aparelho ---------- */
  function idOf(x) { return x && x.id ? String(x.id) : JSON.stringify(x); }
  // favoritos e radares: o mesmo sítio (~10 m) é o mesmo, mesmo com ids diferentes (passados por link ou cópia)
  function keyOf(n) {
    if (n === "segres") return function (x) { return x.id + "|" + x.at; }; // uma passagem num percurso cronometrado
    return n === "favs" || n === "radars" ? function (x) { return x && isFinite(x.lat) && isFinite(x.lon) ? (+x.lat).toFixed(4) + "," + (+x.lon).toFixed(4) : idOf(x); } : idOf;
  }
  function local() {
    var d = { v: 1, settings: {}, trips: [] };
    Object.keys(S).forEach(function (k) { if (!own(k)) d.settings[k] = S[k]; });
    Object.keys(LISTS).forEach(function (n) { d[n] = RC.load(LISTS[n], []); });
    Object.keys(OBJS).forEach(function (n) { d[n] = RC.load(OBJS[n], {}); });
    return RC.db.all("trips").then(function (t) { d.trips = t || []; return d; }, function () { return d; });
  }

  /* junta a três: base = o que estava na última sincronização. Mudou aqui → fica o daqui; apagado aqui → sai;
     novo ou mudado na conta → vem da conta. */
  function mergeList(base, mine, theirs, idOf) {
    var b = {}, m = {}, out = [], seen = {}, gone = [];
    (base || []).forEach(function (id) { b[id] = 1; });
    mine.forEach(function (x) { m[idOf(x)] = x; });
    var t = {}; (theirs || []).forEach(function (x) { t[idOf(x)] = x; });
    mine.forEach(function (x) {
      var id = idOf(x); if (seen[id]) return; seen[id] = 1;
      if (b[id] && !t[id]) { gone.push(x); return; } // apagado noutro aparelho
      out.push(x);
    });
    (theirs || []).forEach(function (x) {
      var id = idOf(x); if (seen[id]) return; seen[id] = 1;
      if (b[id] && !m[id]) { gone.push(x); return; } // apagado aqui
      out.push(x);
    });
    // segurança: muitos apagados de uma vez é um engano (não alguém a apagar um a um): ficam todos
    return gone.length > 2 ? out.concat(gone) : out;
  }
  function merge(base, mine, theirs) {
    if (!theirs) return mine;
    var out = { v: 1, settings: {} }, bs = base.settings || {};
    Object.keys(LISTS).concat(["trips"]).forEach(function (n) { out[n] = mergeList(theirs[n] && base.keys && base.keys[n], mine[n] || [], theirs[n], keyOf(n)); }); // sem a lista na conta (app mais antiga) nada foi apagado
    out.settings = mergeObj(bs, mine.settings, theirs.settings, own);
    Object.keys(OBJS).forEach(function (n) { out[n] = mergeObj((base.objs || {})[n] || {}, mine[n] || {}, theirs[n], function () { return false; }); });
    return out;
  }
  // chave a chave: mudou aqui desde a última sincronização → fica a daqui; senão vem da conta
  function mergeObj(bs, mine, theirs, skip) {
    var out = {}, ks = {};
    theirs = theirs || {};
    Object.keys(mine).concat(Object.keys(theirs)).forEach(function (k) { ks[k] = 1; });
    Object.keys(ks).forEach(function (k) {
      if (skip(k)) return;
      var changedHere = JSON.stringify(mine[k]) !== JSON.stringify(bs[k]);
      var v = changedHere || !(k in theirs) ? mine[k] : theirs[k];
      if (v !== undefined) out[k] = v;
    });
    return out;
  }
  function snapshot(doc) {
    var keys = {};
    Object.keys(LISTS).concat(["trips"]).forEach(function (n) { keys[n] = (doc[n] || []).map(keyOf(n)); });
    var objs = {}; Object.keys(OBJS).forEach(function (n) { objs[n] = doc[n] || {}; });
    RC.save(BASE, { settings: doc.settings, keys: keys, objs: objs });
  }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  // escreve neste aparelho o que mudou; devolve true se mudou alguma coisa
  function apply(mine, doc) {
    var changed = false, jobs = [];
    Object.keys(LISTS).forEach(function (n) {
      var had = mine.before && mine.before[n] ? mine.before[n] : mine[n];
      if (!same(had, doc[n])) { RC.save(LISTS[n], doc[n]); changed = true; }
    });
    Object.keys(OBJS).forEach(function (n) { if (!same(mine[n], doc[n])) { RC.save(OBJS[n], doc[n]); changed = true; } });
    if (!same(mine.settings, doc.settings)) {
      Object.keys(S).forEach(function (k) { if (!own(k) && !(k in doc.settings)) delete S[k]; });
      Object.assign(S, doc.settings); RC.saveSettings(); changed = true;
    }
    if (changed && RC.segments && RC.segments.reload) RC.segments.reload();
    var had = {}; mine.trips.forEach(function (t) { had[t.id] = t; });
    var keep = {};
    doc.trips.forEach(function (t) { keep[t.id] = 1; if (!had[t.id] || !same(had[t.id], t)) { jobs.push(RC.db.set("trips", t.id, t)); changed = true; } });
    mine.trips.forEach(function (t) { if (!keep[t.id]) { jobs.push(RC.db.del("trips", t.id)); changed = true; } });
    return Promise.all(jobs).then(function () { return changed; });
  }

  /* mostrar os dados novos: recarrega a app, mas só quando não estás a fazer nada — nunca a meio de uma viagem,
     a gravar uma volta, com um painel aberto (o resumo da chegada!), escondida (LOCK Down por cima) ou logo a
     seguir a chegar. Antes recarregava ao sair para o LOCK Down e o resumo da viagem desaparecia. */
  var quietSince = 0;
  function idle() {
    if (document.hidden || (RC.nav && RC.nav.active && RC.nav.active())) return false;
    if (RC.trips && RC.trips.current && RC.trips.current()) return false;
    if (document.querySelector(".sheet.open, .dlg.open")) return false;
    return Date.now() - (RC.state.lastArrival || 0) > 10 * 60e3;
  }
  var waiting = 0;
  function refresh(again) {
    if (!again && waiting) return; // já há um à espera
    waiting = 1;
    var w = RC.conta._wait;
    if (!idle()) { quietSince = 0; setTimeout(refresh, w, 1); return; }
    if (!quietSince) { quietSince = Date.now(); setTimeout(refresh, w, 1); return; } // 30 s seguidos sem mexer
    quietSince = 0; waiting = 0;
    try { sessionStorage.setItem("motonav_conta_msg", "1"); } catch (e) { /* nada */ }
    RC.conta._reload();
  }

  function sync() {
    var c = cur();
    if (!c || !navigator.onLine) return Promise.resolve(false);
    if (busy) return busy;
    // a meio de uma viagem não mexe em nada (as funções guardam a sua cópia na memória): fica para depois
    if (RC.nav && RC.nav.active && RC.nav.active() || RC.trips && RC.trips.current && RC.trips.current()) { later(60e3); return Promise.resolve(false); }
    info({ state: "sync" }); status();
    busy = Promise.all([pull(c), local()]).then(function (r) {
      return recover(c, r[1]).then(function () { return r; });
    }).then(function (r) {
      var theirs = r[0], mine = r[1], base = RC.load(BASE, {});
      var doc = merge(base, mine, theirs);
      var write = !same(doc, theirs) ? push(c, doc) : Promise.resolve();
      return write.then(function () { return apply(mine, doc); }).then(function (changed) {
        snapshot(doc);
        info({ state: "ok", at: Date.now(), err: "" });
        if (changed) refresh();
        return changed;
      });
    }).catch(function (e) {
      if (e && e.message === "velha") { info({ state: "ok" }); return "velha"; } // o GitHub ainda não tem a última: tenta já a seguir
      info({ state: "erro", err: e && e.message === "token" ? "token" : e && e.message === "gist" ? "gist" : "rede" });
      return false;
    }).then(function (v) { busy = null; status(); later(v === "velha" ? 20e3 : 15 * 60e3); return v === true; });
    return busy;
  }
  function later(ms) { clearTimeout(timer); if (cur()) timer = setTimeout(sync, ms); }

  /* ---------- criar, entrar, sair ---------- */
  function create(token) {
    token = String(token || "").trim();
    if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) { RC.toast("Esse token não parece do GitHub."); return Promise.resolve(false); }
    var chave = b64u(crypto.getRandomValues(new Uint8Array(32)));
    var c0 = { token: token, chave: chave };
    return local().then(function (mine) {
      return seal(c0, mine).then(function (t) {
        var files = {}; files[FILE] = { content: t };
        return gh(c0, "POST", API, { description: "Rota Curva (cifrado)", public: false, files: files });
      }).then(function (g) {
        var code = "rc1:" + g.id + ":" + token + ":" + chave;
        RC.save(CODE, code); snapshot(mine); info({ state: "ok", at: Date.now(), err: "" });
        RC.toast("✓ Conta criada", 3000); status(); later(15 * 60e3);
        return true;
      });
    }).catch(function (e) { RC.toast(e && e.message === "token" ? "O GitHub recusou o token (precisa de \"gist\")." : "Sem ligação ao GitHub."); return false; });
  }
  function join(txt) {
    var c = parse(txt);
    if (!c) { RC.toast("Esse código não é de uma conta Rota Curva."); return Promise.resolve(false); }
    // a 1.ª vez neste aparelho: junta tudo (nada é apagado), daí a base vazia
    RC.save(CODE, c.code); RC.save(BASE, {}); info({ state: "sync", err: "" });
    return sync().then(function () { RC.toast("✓ Conta ligada", 3000); status(); return true; });
  }
  function leave() {
    localStorage.removeItem(CODE); localStorage.removeItem(BASE); localStorage.removeItem(INFO); clearTimeout(timer); status();
  }

  /* ---------- QR para mostrar o código ---------- */
  var QRLIB = "https://unpkg.com/qrcode-generator@1.4.4/qrcode.js";
  var QRLIB_SRI = "sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k"; // o código tem o token do GitHub: só corre o ficheiro certo
  function showCode() {
    var c = cur(); if (!c) return;
    new Promise(function (ok, no) {
      if (window.qrcode) return ok();
      var sc = document.createElement("script"); sc.src = QRLIB; sc.integrity = QRLIB_SRI; sc.crossOrigin = "anonymous"; sc.onload = function () { ok(); }; sc.onerror = no;
      document.head.appendChild(sc);
    }).then(function () {
      var q = window.qrcode(0, "L"); q.addData(c.code); q.make();
      var box = document.createElement("div");
      box.className = "ld-scan conta-qr";
      box.innerHTML = '<div class="conta-qr-card"><img alt="QR da conta"><div class="conta-qr-btns"><button class="btn-secondary thin conta-copy">Copiar código</button>' +
        '<button class="btn-secondary thin conta-x">Fechar</button></div></div>';
      box.querySelector("img").src = q.createDataURL(6, 12);
      document.body.appendChild(box);
      box.querySelector(".conta-x").addEventListener("click", function () { box.remove(); });
      box.querySelector(".conta-copy").addEventListener("click", function () { box.remove(); RC.showText("Código da conta", c.code); });
    }).catch(function () { RC.showText("Código da conta", c.code); });
  }

  /* ---------- Definições › Conta ---------- */
  function status() {
    var el = RC.$("conta-state"); if (!el) return;
    var c = cur(), i = info(), t = i.at ? new Date(i.at).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) : "";
    el.textContent = !c ? "Sem conta" : i.state === "sync" ? "A sincronizar…"
      : i.state === "erro" ? { token: "Token recusado", gist: "Conta apagada no GitHub", rede: "Sem rede" }[i.err] || "Erro"
      : "Sincronizado " + t + " ✓";
    RC.$("conta-off").style.display = c ? "none" : "";
    RC.$("conta-on").style.display = c ? "" : "none";
  }
  var TOKEN_URL = "https://github.com/settings/tokens/new?scopes=gist&description=Rota%20Curva";
  function askToken() {
    RC.confirm("Precisas de um token do GitHub só com \"gist\". Abrir o GitHub?", { ok: "Abrir", cancel: "Já tenho" }).then(function (go) {
      if (go) { if (RC.native) location.href = TOKEN_URL; else window.open(TOKEN_URL, "_blank"); }
      return RC.prompt("Token do GitHub", "", { ok: "Criar conta", placeholder: "ghp_…" });
    }).then(function (v) { if (v) create(v); });
  }
  function pasteCode() { RC.prompt("Código da conta", "", { ok: "Entrar", placeholder: "rc1:…" }).then(function (v) { if (v) join(v); }); }

  RC.conta = {
    parse: parse, merge: merge, seal: seal, open: open, sync: sync, create: create, join: join, leave: leave, status: status,
    linked: function () { return !!cur(); },
    _reload: function () { location.reload(); }, _wait: 30e3,
    init: function () {
      RC.$("btn-conta-new").addEventListener("click", askToken);
      RC.$("btn-conta-qr").addEventListener("click", function () {
        RC.ldlink.scan(parse).then(function (v) { if (v) join(v); else if (v === false) pasteCode(); });
      });
      RC.$("btn-conta-paste").addEventListener("click", pasteCode);
      RC.$("btn-conta-show").addEventListener("click", showCode);
      RC.$("btn-conta-sync").addEventListener("click", function () { sync(); });
      RC.$("btn-conta-out").addEventListener("click", function () {
        RC.confirm("Sair da conta neste aparelho? Os dados ficam cá e na conta.", { ok: "Sair", danger: true }).then(function (ok) { if (ok) leave(); });
      });
      status();
      try { if (sessionStorage.getItem("motonav_conta_msg")) { sessionStorage.removeItem("motonav_conta_msg"); RC.toast("☁ Dados da conta atualizados", 3500); } } catch (e) { /* nada */ }
      // ao sair da app (ou desligar o ecrã) manda o que mudou; ao voltar, vai buscar
      document.addEventListener("visibilitychange", function () { if (cur()) later(300); });
      window.addEventListener("online", function () { if (cur()) later(2000); });
      if (cur()) later(300); // ao entrar na app vai logo buscar o que mudou noutro aparelho
    }
  };
})(window.RC);
