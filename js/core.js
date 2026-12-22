/* core.js — base partilhada por todos os módulos.
   Tudo o que a app expõe fica em window.RC (um só "espaço de nomes"), para os ficheiros
   conseguirem chamar-se uns aos outros sem bibliotecas nem passo de compilação. */
"use strict";
window.RC = window.RC || {};
(function (RC) {

  /* ---------- Erros visíveis no ecrã (no telemóvel não há consola) ---------- */
  RC.showErr = function (msg) {
    var b = document.getElementById("err-banner");
    if (b) { b.textContent = "⚠ Erro: " + msg; b.style.display = "block"; }
  };
  window.addEventListener("error", function (e) {
    RC.showErr((e.message || "erro desconhecido") + (e.filename ? " (" + e.filename.split("/").pop() + ":" + e.lineno + ")" : ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    RC.showErr(e.reason && e.reason.message ? e.reason.message : String(e.reason));
  });

  RC.$ = function (id) { return document.getElementById(id); };
  // toque com resposta: vibração curtinha (só na app Android 1.7+, que a faz sem pedir licença)
  RC.haptic = function () { var A = window.RCAndroid; if (A && A.haptic) try { A.haptic(); } catch (e) { /* app antiga */ } };
  document.addEventListener("click", function (e) {
    if (e.target && e.target.closest && e.target.closest("button, .menu-tile, .sheet-opt, .near-row, .fav-sym")) RC.haptic();
  }, true);
  // muda o texto só se for diferente (escrever o mesmo obriga o navegador a refazer a página: gasta bateria)
  RC.setText = function (el, t) { if (el && el.textContent !== t) el.textContent = t; };

  /* ---------- Definições guardadas no telemóvel ---------- */
  var STORE_KEY = "motonav_settings_v1";
  RC.settings = Object.assign({
    theme: "dark", pinColor: "#A994FF", pinSize: 40, voiceOn: true, tollPref: "without",
    voiceURI: "auto", leanOn: false, mapStyle: "esri", radarShow: "route", surface: "paved"
  }, RC_load(STORE_KEY, {}));
  RC.saveSettings = function () { RC_save(STORE_KEY, RC.settings); };

  function RC_load(key, def) { try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? def : v; } catch (e) { return def; } }
  function RC_save(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  RC.load = RC_load;
  RC.save = RC_save;

  /* ---------- Estado partilhado (GPS) ---------- */
  RC.state = {
    lastLatLng: null,       // [lat, lon] da última posição
    lastSpeedKmh: 0,
    lastAccuracy: 0,
    lastGoodHeading: null,  // rumo em graus, só atualizado em andamento
    lastFixAt: 0
  };

  /* ---------- Geometria ---------- */
  var R = 6371000;
  function toRad(d) { return d * Math.PI / 180; }
  function toDeg(r) { return r * 180 / Math.PI; }
  RC.toRad = toRad;
  RC.toDeg = toDeg;
  RC.haversine = function (a, b) {
    var dLat = toRad(b[0] - a[0]), dLon = toRad(b[1] - a[1]);
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  };
  // Distância aproximada (plana) — muito mais rápida, ótima para distâncias até alguns km.
  RC.fastDist = function (a, b) {
    var x = (b[1] - a[1]) * Math.cos(toRad((a[0] + b[0]) / 2)), y = b[0] - a[0];
    return Math.sqrt(x * x + y * y) * 111320;
  };
  RC.bearingOf = function (a, b) {
    var lat1 = toRad(a[0]), lat2 = toRad(b[0]), dLon = toRad(b[1] - a[1]);
    var y = Math.sin(dLon) * Math.cos(lat2), x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  };
  RC.angleDiff = function (a, b) { return ((b - a) + 540) % 360 - 180; }; // -180..180
  RC.destPoint = function (origin, distKm, bearingDeg) {
    var brg = toRad(bearingDeg), lat1 = toRad(origin[0]), lon1 = toRad(origin[1]), d = distKm * 1000 / R;
    var lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
    var lon2 = lon1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    return [toDeg(lat2), toDeg(lon2)];
  };
  // distância acumulada ao longo de uma linha
  RC.cumDist = function (coords) {
    var cum = new Array(coords.length); cum[0] = 0;
    for (var k = 1; k < coords.length; k++) cum[k] = cum[k - 1] + RC.fastDist(coords[k - 1], coords[k]);
    return cum;
  };
  // pontos a cada `step` metros ao longo da linha
  RC.resample = function (coords, step) {
    var out = [coords[0]], carry = 0;
    for (var i = 1; i < coords.length; i++) {
      var a = coords[i - 1], b = coords[i], d = RC.fastDist(a, b), pos = step - carry;
      while (pos <= d) {
        var t = pos / d;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        pos += step;
      }
      carry = d - (pos - step);
    }
    var last = coords[coords.length - 1];
    if (out[out.length - 1] !== last) out.push(last);
    return out;
  };
  /* Grelha espacial: responde depressa a "há algum ponto desta linha a menos de X metros?".
     cellM = tamanho da célula em metros (deve ser >= ao raio que vais perguntar). */
  RC.SpatialGrid = function (points, cellM) {
    var cell = cellM / 111320, map = {};
    points.forEach(function (p, i) {
      var k = Math.floor(p[0] / cell) + ":" + Math.floor(p[1] / cell);
      (map[k] || (map[k] = [])).push(i);
    });
    return {
      near: function (q, radiusM) {
        var cy = Math.floor(q[0] / cell), cx = Math.floor(q[1] / cell), best = Infinity, bestI = -1;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var list = map[(cy + dy) + ":" + (cx + dx)];
          if (!list) continue;
          for (var j = 0; j < list.length; j++) {
            var d = RC.fastDist(q, points[list[j]]);
            if (d < best) { best = d; bestI = list[j]; }
          }
        }
        return best <= radiusM ? { d: best, i: bestI } : null;
      }
    };
  };
  // distância (m) do ponto p ao segmento a–b, e o ponto mais próximo no segmento
  RC.segNear = function (p, a, b) {
    var c = Math.cos(toRad(p[0])), ax = (a[1] - p[1]) * c, ay = a[0] - p[0], bx = (b[1] - p[1]) * c, by = b[0] - p[0];
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
    var x = ax + dx * t, y = ay + dy * t;
    return { d: Math.sqrt(x * x + y * y) * 111320, p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
  };
  // fração da linha A que coincide (a menos de 40 m) com a linha B — para saber se duas rotas são "a mesma"
  RC.overlap = function (coordsA, coordsB) {
    var a = RC.resample(coordsA, 40), grid = RC.SpatialGrid(RC.resample(coordsB, 20), 45), hit = 0;
    a.forEach(function (p) { if (grid.near(p, 40)) hit++; });
    return hit / a.length;
  };

  /* ---------- Formatação ---------- */
  RC.fmtDist = function (m) { return m >= 1000 ? (m / 1000).toFixed(m >= 100000 ? 0 : 1).replace(".", ",") + " km" : Math.round(m) + " m"; };
  RC.fmtDur = function (s) { var h = Math.floor(s / 3600), mnt = Math.round((s % 3600) / 60); return h > 0 ? (h + "h " + mnt + "min") : (mnt + " min"); };
  /* Nome curto de uma estrada para pôr por cima do mapa (ocupa pouco): "Estrada Nacional 247" → "N247",
     "Estrada Municipal 554" → "M554", "Avenida da República" → "Av. República", sem o concelho/freguesia
     que às vezes vem depois de uma vírgula ou hífen, e no máximo ~16 letras. */
  RC.shortRoad = function (name) {
    var n = String(name || "").split(/,| - | – /)[0].trim();
    if (!n) return "";
    var m = n.match(/^(Estrada\s+|Caminho\s+)?(Nacional|Municipal|Regional)\s+(?:n\.?º\s*)?(\d+[\w-]*)/i);
    if (m) return (/^Caminho/i.test(m[1] || "") ? "C" : "") + { nacional: "N", municipal: "M", regional: "R" }[m[2].toLowerCase()] + m[3];
    m = n.match(/^(EN|EM|ER)\s*(\d+[\w-]*)/i);
    if (m) return m[1].toUpperCase().slice(1) + m[2];
    var ab = [[/^Avenida\b/i, "Av."], [/^Rua\b/i, "R."], [/^Travessa\b/i, "Tv."], [/^Estrada\b/i, "Estr."], [/^Largo\b/i, "Lg."],
      [/^Praça\b/i, "Pç."], [/^Calçada\b/i, "Cç."], [/^Caminho\b/i, "Cam."], [/^Alameda\b/i, "Al."], [/^Beco\b/i, "Bc."],
      [/^Rotunda\b/i, "Rot."], [/^Azinhaga\b/i, "Az."], [/^Ponte\b/i, "Pte."], [/^Variante\b/i, "Var."], [/^Circular\b/i, "Circ."]];
    for (var i = 0; i < ab.length; i++) if (ab[i][0].test(n)) { n = n.replace(ab[i][0], ab[i][1]); break; }
    [[/\bProfessora?\b/gi, "Prof."], [/\bDoutora?\b/gi, "Dr."], [/\bEngenheir[oa]\b/gi, "Eng."], [/\bComandante\b/gi, "Cmdt."],
     [/\bGeneral\b/gi, "Gen."], [/\bAlmirante\b/gi, "Alm."], [/\bInfante\b/gi, "Inf."], [/\bDom\b|\bDona\b/gi, "D."],
     [/\bNossa Senhora\b/gi, "N.ª Sr.ª"], [/\bSant[oa]\b|\bSão\b/gi, "S."]].forEach(function (r) { n = n.replace(r[0], r[1]); });
    n = n.replace(/\s+(?:d[aoe]s?|de)\s+/gi, " ").replace(/\s+/g, " ");
    return n.length > 16 ? n.slice(0, 15).trim() + "…" : n;
  };
  RC.escHtml = function (t) {
    return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };
  // minúsculas e sem acentos, para comparar textos ("Farmácia" == "farmacia")
  RC.norm = function (s) { return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); };

  /* ---------- Avisos rápidos ---------- */
  var toastTimer = null;
  RC.toast = function (msg, ms) {
    var t = RC.$("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, ms || 3200);
  };

  /* ---------- Pedidos à internet com limite de tempo ---------- */
  RC.fetchJson = function (url, opts, timeoutMs) {
    opts = opts || {};
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ctrl) opts.signal = ctrl.signal;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 12000) : null;
    return fetch(url, opts).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  };

  /* ---------- Publicar no ntfy.sh (LOCK Down, ao vivo, grupo, alerta de queda) ----------
     O ntfy.sh recusa (403 "blocked") qualquer publicação que traga o cabeçalho Origin, ou seja, todas as que
     saem de uma página (verificado em dez. 2026 pelo workflow ligacao-ld.yml; ler continua a funcionar). Na app
     Android (3.2+) quem publica é a app, sem Origin; no navegador não há volta a dar. Devolve uma Promise que
     falha se não ficou publicado. */
  var postCb = {}, postN = 0;
  RC.ntfyPost = function (url, body) {
    var A = window.RCAndroid;
    if (A && A.post) return new Promise(function (ok, no) {
      var id = "p" + (++postN);
      postCb[id] = function (st) { if (st >= 200 && st < 300) ok(st); else no(new Error("HTTP " + st)); };
      setTimeout(function () { if (postCb[id]) { delete postCb[id]; no(new Error("tempo")); } }, 40000);
      try { A.post(url, String(body), id); } catch (e) { delete postCb[id]; no(e); }
    });
    return fetch(url, { method: "POST", body: body }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.status; });
  };
  /* Cifra ponta a ponta para o ntfy.sh (posição ao vivo e grupo): AES-256-GCM com uma chave que só vai no link
     (depois do #, por isso nunca chega a servidor nenhum). texto = base64url(nonce de 12 bytes + cifrado). */
  RC.box = (function () {
    var cache = {};
    function b64u(a) { var s = ""; for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
    function unb64u(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; var b = atob(s), o = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; }
    function k(key) { return cache[key] || (cache[key] = crypto.subtle.importKey("raw", unb64u(key), "AES-GCM", false, ["encrypt", "decrypt"])); }
    return {
      RE: "[A-Za-z0-9_-]{43}",
      key: function () { return b64u(crypto.getRandomValues(new Uint8Array(32))); },
      seal: function (key, obj) {
        var iv = crypto.getRandomValues(new Uint8Array(12));
        return k(key).then(function (kk) { return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, kk, new TextEncoder().encode(JSON.stringify(obj))); })
          .then(function (ct) { var a = new Uint8Array(12 + ct.byteLength); a.set(iv); a.set(new Uint8Array(ct), 12); return b64u(a); });
      },
      // null se não for desta chave (ou não for cifrado)
      open: function (key, txt) {
        var a; try { a = unb64u(String(txt || "").trim()); } catch (e) { return Promise.resolve(null); }
        if (a.length < 29) return Promise.resolve(null);
        return k(key).then(function (kk) { return crypto.subtle.decrypt({ name: "AES-GCM", iv: a.slice(0, 12) }, kk, a.slice(12)); })
          .then(function (pt) { return JSON.parse(new TextDecoder().decode(pt)); }).catch(function () { return null; });
      }
    };
  })();
  RC._posted = function (id, st) { var f = postCb[id]; if (f) { delete postCb[id]; f(st); } };

  /* ---------- Guardar coisas grandes (voltas gravadas) ----------
     IndexedDB: cabe muito mais do que no localStorage. RC.db.get/set/del/all("trips", ...) */
  var dbP = null;
  function db() {
    if (!dbP) dbP = new Promise(function (res, rej) {
      var r = indexedDB.open("rotacurva", 3);
      r.onupgradeneeded = function () {
        ["trips", "kv", "map", "photos"].forEach(function (n) { if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { dbP = null; rej(r.error); };
    });
    return dbP;
  }
  function tx(store, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, mode), out = fn(t.objectStore(store));
        t.oncomplete = function () { res(out && "result" in out ? out.result : undefined); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  RC.db = {
    get: function (store, key) { return tx(store, "readonly", function (s) { return s.get(key); }); },
    set: function (store, key, val) { return tx(store, "readwrite", function (s) { s.put(val, key); }); },
    del: function (store, key) { return tx(store, "readwrite", function (s) { s.delete(key); }); },
    all: function (store) { return tx(store, "readonly", function (s) { return s.getAll(); }); },
    keys: function (store) { return tx(store, "readonly", function (s) { return s.getAllKeys(); }); }
  };

  /* ---------- Descarregar um ficheiro (GPX, cópia de segurança) ---------- */
  RC.download = function (name, text, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type || "application/octet-stream" }));
    var a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
  };
  // escolher um ficheiro do telemóvel; devolve o texto
  RC.pickFile = function (accept) {
    return new Promise(function (res) {
      var i = document.createElement("input");
      i.type = "file"; i.accept = accept || "";
      i.onchange = function () {
        var f = i.files && i.files[0];
        if (!f) return res(null);
        var r = new FileReader();
        r.onload = function () { res({ name: f.name, text: String(r.result) }); };
        r.readAsText(f);
      };
      i.click();
    });
  };

  /* ---------- Pergunta discreta com botões (não bloqueia o ecrã) ----------
     RC.ask("Abasteceste?", [["Sim", fn], ["Não"]], 20000) */
  RC.ask = function (text, buttons, ms) {
    var el = document.getElementById("ask-bar");
    el.innerHTML = "<span>" + RC.escHtml(text) + "</span>";
    buttons.forEach(function (b) {
      var btn = document.createElement("button");
      btn.textContent = b[0];
      btn.addEventListener("click", function () { el.classList.remove("show"); if (b[1]) b[1](); });
      el.appendChild(btn);
    });
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove("show"); }, ms || 20000);
  };

  // ponto de referência para pesquisas: a tua posição, ou o centro do mapa se ainda não houver GPS
  RC.refPoint = function () {
    if (RC.state.lastLatLng) return RC.state.lastLatLng;
    var c = RC.map.getCenter();
    return [c.lat, c.lng];
  };

})(window.RC);
