/* gmaps.js — importar do Google Maps: rotas (links de "Direções") e sítios para os favoritos.
   Funciona com links colados ou com "Partilhar → Rota Curva" no Google Maps (a app está registada no
   manifest.json como destino de partilha). Os links curtos (maps.app.goo.gl) não trazem a localização e o
   navegador não os consegue abrir por dentro, mas a partilha do Maps junta o nome e a morada do sítio,
   que a app procura sozinha. */
"use strict";
(function (RC) {
  var NUM = "(-?\\d{1,3}\\.\\d+)";

  function dec(t) { try { return decodeURIComponent(String(t).replace(/\+/g, " ")).trim(); } catch (e) { return String(t).trim(); } }
  function coordsIn(text) {
    var m = text.match(new RegExp("!3d" + NUM + "!4d" + NUM)) ||                       // posição exata do sítio
            text.match(new RegExp("[?&](?:q|query|ll|center|destination)=" + NUM + "(?:,|%2C)\\s*" + NUM)) ||
            text.match(new RegExp("@" + NUM + "," + NUM)) ||                             // centro do mapa
            text.match(new RegExp("^\\s*" + NUM + "\\s*,\\s*" + NUM + "\\s*$"));         // "38.7, -9.1" escrito à mão
    if (!m) return null;
    var lat = +m[1], lon = +m[2];
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
  }
  // graus, minutos e segundos (como o Google copia: 38°42'36.4"N 9°08'11.8"W)
  function dmsIn(text) {
    var m = text.match(/(\d{1,3})°\s*(\d{1,2})['′]\s*([\d.,]+)["″]?\s*([NS])[\s,]+(\d{1,3})°\s*(\d{1,2})['′]\s*([\d.,]+)["″]?\s*([EWO])/i);
    if (!m) return null;
    function v(d, mi, se, h) { var x = +d + +mi / 60 + parseFloat(se.replace(",", ".")) / 3600; return /[SWO]/i.test(h) ? -x : x; }
    return [v(m[1], m[2], m[3], m[4]), v(m[5], m[6], m[7], m[8])];
  }

  /* ---------- Plus Codes do Google (ex.: "8CCG+2R Lisboa") ---------- */
  var OLC = "23456789CFGHJMPQRVWX", PAIR_RES = [20, 1, 0.05, 0.0025, 0.000125];
  function olcDecode(code) {
    code = code.replace("+", "").toUpperCase();
    var lat = -90, lng = -180, latRes = 20, lngRes = 20, i;
    for (i = 0; i < Math.min(code.length, 10); i += 2) {
      latRes = lngRes = PAIR_RES[i / 2];
      lat += OLC.indexOf(code[i]) * latRes;
      if (code[i + 1]) lng += OLC.indexOf(code[i + 1]) * lngRes;
    }
    for (i = 10; i < code.length; i++) {
      latRes /= 5; lngRes /= 4;
      var d = OLC.indexOf(code[i]);
      lat += Math.floor(d / 4) * latRes; lng += (d % 4) * lngRes;
    }
    return [lat + latRes / 2, lng + lngRes / 2];
  }
  function olcPrefix(lat, lng, n) {
    lat = Math.min(89.9999, Math.max(-90, lat)) + 90; lng = ((lng + 180) % 360 + 360) % 360;
    var out = "";
    for (var i = 0; out.length < n; i++) {
      var r = PAIR_RES[i], a = Math.floor(lat / r), b = Math.floor(lng / r);
      out += OLC[a] + OLC[b]; lat -= a * r; lng -= b * r;
    }
    return out.slice(0, n);
  }
  // código curto (ex.: "8CCG+2R") + ponto de referência perto → posição completa
  function olcRecover(short, ref) {
    var sep = short.indexOf("+");
    if (sep >= 8) return olcDecode(short);
    var pad = 8 - sep, res = Math.pow(20, 2 - pad / 2), half = res / 2;
    var p = olcDecode(olcPrefix(ref[0], ref[1], pad) + short);
    if (ref[0] + half < p[0] && p[0] - res >= -90) p[0] -= res; else if (ref[0] - half > p[0] && p[0] + res <= 90) p[0] += res;
    if (ref[1] + half < p[1]) p[1] -= res; else if (ref[1] - half > p[1]) p[1] += res;
    return p;
  }
  function plusCode(text) {
    var m = text.match(/(?:^|\s)([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,3})(?=\s|,|$)/i);
    if (!m) return null;
    var code = m[1].toUpperCase(), place = text.replace(m[0], " ").replace(/^[\s,]+|[\s,]+$/g, "");
    if (code.indexOf("+") >= 8) return Promise.resolve(olcDecode(code));
    var ref = place ? RC.geocodeOne(place).then(function (r) { return r ? r.latlng : RC.refPoint(); }) : Promise.resolve(RC.refPoint());
    return ref.then(function (r) { return olcRecover(code, r); });
  }

  /* ---------- Moradas portuguesas copiadas do Google Maps ----------
     O Google abrevia ("R.", "Av.", "Pç.") e junta o código postal, o que baralha os motores de pesquisa
     gratuitos. Experimenta várias versões, da mais exata à mais aproximada. */
  var ABBR = [[/\bR\.\s*/g, "Rua "], [/\bAv\.\s*/g, "Avenida "], [/\bAl\.\s*/g, "Alameda "], [/\bLg\.?\s+/g, "Largo "],
    [/\bP[çc]\.?\s+/g, "Praça "], [/\bTv\.?\s+/g, "Travessa "], [/\bTrav\.\s*/g, "Travessa "], [/\bEstr\.\s*/g, "Estrada "],
    [/\bCalç\.\s*/g, "Calçada "], [/\bQta\.?\s+/g, "Quinta "], [/\bUrb\.\s*/g, "Urbanização "], [/\bB\.?º\s*/g, "Bairro "],
    [/\bN\.?º\s*/g, ""], [/\bS\.\s+/g, "São "], [/\bSta\.?\s+/g, "Santa "], [/\bSto\.?\s+/g, "Santo "],
    [/\bDr\.\s*/g, "Doutor "], [/\bEng\.\s*/g, "Engenheiro "], [/\bProf\.\s*/g, "Professor "], [/\bCel\.\s*/g, "Coronel "], [/\bGen\.\s*/g, "General "]];
  RC.cleanAddress = function (q) {
    var s = String(q).replace(/\s*,?\s*Portugal\s*$/i, "").replace(/\s+/g, " ").trim();
    ABBR.forEach(function (a) { s = s.replace(a[0], a[1]); });
    return s.trim();
  };
  function variants(q) {
    var v0 = String(q).replace(/\s*,?\s*Portugal\s*$/i, "").trim(), v1 = RC.cleanAddress(v0);
    var v2 = v1.replace(/\b\d{4}-\d{3}\b/g, "").replace(/\s*,\s*,/g, ",").replace(/,\s*$/, "").replace(/\s+/g, " ").trim();
    var v3 = v2.replace(/(^|,|\s)\d+[A-Za-z]?(?=\s*(,|$))/g, "$1").replace(/\s*,\s*,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").trim();
    var out = [];
    [v0, v1, v2, v3].forEach(function (v) { if (v && out.indexOf(v) === -1) out.push(v); });
    return out;
  }
  function postalCode(q) {
    var m = String(q).match(/\b(\d{4}-\d{3})\b/);
    if (!m) return Promise.resolve(null);
    return RC.fetchJson("https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=pt&postalcode=" + m[1], null, 8000)
      .then(function (j) { return j && j[0] ? [+j[0].lat, +j[0].lon] : null; }).catch(function () { return null; });
  }

  /* Encontra a posição de qualquer coisa colada: link, coordenadas, Plus Code ou morada.
     Devolve { latlng, label, approx } ou null. */
  function geocodeSmart(q) {
    q = String(q || "").trim();
    var c = coordsIn(q) || dmsIn(q);
    if (c) return Promise.resolve({ latlng: c, label: q });
    var pc = plusCode(q);
    if (pc) return pc.then(function (ll) { return { latlng: ll, label: q }; });
    var vs = variants(q);
    function next(i) {
      if (i >= vs.length) return postalCode(q).then(function (ll) { return ll ? { latlng: ll, label: q, approx: true } : null; });
      return RC.geocodeOne(vs[i]).then(function (r) { return r ? { latlng: r.latlng, label: r.label, approx: i === vs.length - 1 && i > 1 } : next(i + 1); });
    }
    return next(0);
  }
  RC.geocodeSmart = geocodeSmart;

  // um ponto de "Direções": coordenadas ou texto para procurar
  function resolvePoint(t) { return geocodeSmart(t); }

  /* Link de "Direções" do Google Maps → todos os pontos, por ordem: [{ text, latlng?, here? }].
     /maps/dir/<origem>/<paragem>/…/<destino>/@…/data=…!1d<lon>!2d<lat>… : os sítios com nome têm as coordenadas
     exatas no "data" (pela mesma ordem); um ponto vazio ou "A sua localização" é onde estás. */
  var HERE = /^(a sua localiza|minha localiza|your location|my location|localiza[cç][aã]o atual)/i;
  function dirPoints(text) {
    var m = text.match(/\/maps\/dir\/([^?\s]*)/);
    if (m) {
      var path = m[1], cut = path.search(/\/(@|data=|am=)/);
      if (cut >= 0) path = path.slice(0, cut);
      var segs = path.split("/").map(dec);
      while (segs.length && !segs[segs.length - 1]) segs.pop();
      /* No "data" há dois tipos de coordenadas, pela ordem da rota:
         "!2m2!1d<lon>!2d<lat>" é a posição de um sítio com nome (paragem ou destino), e
         "!3m4!1m2!1d<lon>!2d<lat>" é um ponto por onde arrastaste a rota no Google Maps (passagem).
         As passagens ficam no ponto que vem antes delas: a rota sai desse ponto, passa por elas e segue. */
      var pairs = [], re = /(!3m\d+!1m2)?!1d(-?\d+\.\d+)!2d(-?\d+\.\d+)/g, x, seq = [];
      while ((x = re.exec(text))) seq.push({ via: !!x[1], ll: [+x[3], +x[2]] });
      seq.forEach(function (t) { if (!t.via) pairs.push(t.ll); });
      var k = 0, pts = segs.map(function (s) {
        if (!s || HERE.test(s)) return { here: true, text: "" };
        var c = coordsIn(s);
        if (c) return { text: s, latlng: c };
        var pt = { text: s, latlng: pairs[k] || null, pair: pairs[k] ? k : -1 };
        k++;
        return pt;
      });
      // cada passagem vai para depois do último sítio cuja posição já apareceu (ou do primeiro ponto)
      var seen = -1;
      seq.forEach(function (t) {
        if (!t.via) { seen++; return; }
        var at = 0;
        for (var i = 0; i < pts.length; i++) if (pts[i].pair >= 0 && pts[i].pair <= seen) at = i;
        if (at >= pts.length - 1) return; // depois do destino não faz sentido
        (pts[at].vias || (pts[at].vias = [])).push(t.ll);
      });
      pts.forEach(function (p) { delete p.pair; });
      return pts.length >= 2 ? pts : null;
    }
    var api = text.match(/[?&]destination=([^&\s]+)/);
    if (!api) return null;
    var o = text.match(/[?&]origin=([^&\s]+)/), w = text.match(/[?&]waypoints=([^&\s]+)/);
    var list = [o ? dec(o[1]) : ""].concat(w ? dec(w[1]).split("|") : [], [dec(api[1])]);
    return list.map(function (s) { var c = coordsIn(s); return !s || HERE.test(s) ? { here: true, text: "" } : { text: s, latlng: c }; });
  }

  /* Analisa o texto partilhado/colado. Devolve
     { kind: "route", points, from, to } | { kind: "place", name, latlng?, address? } | { kind: "short", url } | null */
  function parse(text) {
    text = String(text || "").trim();
    if (!text) return null;
    var pts = dirPoints(text);
    if (pts) return { kind: "route", points: pts, from: pts[0].text, to: pts[pts.length - 1].text };

    var lines = text.split(/\n+/).map(function (l) { return l.trim(); }).filter(function (l, i, a) { return l && a.indexOf(l) === i; });
    var words = lines.filter(function (l) { return !/https?:\/\//.test(l); });
    var url = (text.match(/https?:\/\/\S+/) || [""])[0];
    // partilha de uma rota ("Itinerário partilhado" + link curto): não é um sítio com esse nome
    if (/goo\.gl|g\.co/.test(url) && /^(itiner|rota\b|percurso|dire[cç]|route|directions|trajeto)/i.test(words[0] || "")) return { kind: "short", url: url };
    var place = url.match(/\/place\/([^\/@?]+)/);
    var name = place ? dec(place[1]) : (words[0] || "");
    var latlng = coordsIn(text) || dmsIn(text);
    var address = words.slice(place ? 0 : 1).join(", ");
    if (latlng || name || address) return { kind: "place", name: name || "Favorito", latlng: latlng, address: address };
    if (/goo\.gl|g\.co/.test(url)) return { kind: "short", url: url };
    return null;
  }

  function placeLatLng(p) {
    if (p.latlng) return Promise.resolve(p.latlng);
    var tries = [p.address, p.address && p.name + ", " + p.address, p.name].filter(Boolean);
    function next(i) {
      if (i >= tries.length) return Promise.resolve(null);
      return geocodeSmart(tries[i]).then(function (r) {
        if (!r) return next(i + 1);
        if (r.approx) RC.toast("Posição aproximada (pelo código postal). Confirma no mapa.", 5000);
        return r.latlng;
      });
    }
    return next(0);
  }

  var SHORT_MSG = "Esse link curto não traz a localização. No Google Maps toca em Partilhar e escolhe \"Rota Curva\", ou copia o texto completo da partilha (com o nome e a morada).";

  /* A rota que fizeste no Google Maps: sai de onde estás (ou da origem do link, sem GPS), passa pelas paragens
     pela ordem e vai ao destino. Sem paragens: as opções normais até lá (com as tuas regras de portagens e terra). */
  function importRoute(p) {
    RC.toast("A importar a rota do Google Maps…", 5000);
    var pts = p.points || [{ text: p.from }, { text: p.to }];
    return Promise.all(pts.map(function (pt) {
      if (pt.here) return Promise.resolve(RC.state.lastLatLng ? { latlng: RC.state.lastLatLng, label: "Aqui" } : null);
      if (pt.latlng) return Promise.resolve({ latlng: pt.latlng, label: pt.text });
      return resolvePoint(pt.text);
    })).then(function (res) {
      for (var i = 0; i < res.length; i++) if (!res[i] && !(i === 0 && pts[0].here)) {
        RC.toast('Não consegui localizar "' + pts[i].text + '". Tenta um nome mais específico.', 6000); return false;
      }
      var start = RC.state.lastLatLng || (res[0] && res[0].latlng);
      if (!start) { RC.toast("Espera pela localização GPS.", 4000); return false; }
      var dest = res[res.length - 1], stops = res.slice(1, -1).map(function (r) { return r.latlng; });
      var name = (pts[pts.length - 1].text || dest.label || "Destino").split(",")[0];
      // a rota completa: cada ponto seguido das passagens por onde a arrastaste no Google Maps (mesmas ruas)
      var through = [start], nVia = 0;
      pts.forEach(function (pt, i) {
        if (i > 0) through.push(res[i].latlng);
        (pt.vias || []).forEach(function (v) { through.push(v); nVia++; });
      });
      RC.ui.closeAll();
      // abre com as opções minimizadas: tocar numa estrada põe a rota a passar por lá ("Passar por aqui"),
      // tocar na rota (ou no painel) arranca
      RC.toast("Toca numa estrada para a rota passar por lá, ou na rota para ir.", 5000);
      if (!stops.length && !nVia) { RC.requestRoute(start, dest.latlng, name, RC.settings.lastMode || "fast", { mini: true }); return true; }
      var free = RC.settings.tollPref === "without", paved = RC.surface.avoid();
      return RC.quickRoute(through, { free: free, paved: paved }).then(function (c) {
        if (!c) { RC.toast("Não consegui calcular a rota com as paragens.", 5000); return false; }
        var np = stops.length ? stops.length + (stops.length === 1 ? " paragem" : " paragens") : "as mesmas ruas";
        c.fixed = stops;
        c.gvias = through.filter(function (v, i) { return i > 0 && i < through.length - 1 && stops.indexOf(v) < 0; });
        c.title = "Rota do Google Maps (" + np + ")";
        c.subtitle = RC.fmtDist(c.distance) + " · " + RC.fmtDur(c.duration) + " · " + RC.curveSummary(c.meta) + RC.tollText(c.toll, c.ferry) + RC.surface.text(c.unpavedM);
        RC.showRouteChoices([c], { dest: dest.latlng, label: name, mode: "fast", mini: true, intro: "Rota do Google Maps, com " + np + "." });
        return true;
      });
    });
  }
  function importPlace(p, ask) {
    // se for só uma morada, o nome sugerido é a rua por extenso (sem código postal)
    if (!p.address && /\d{4}-\d{3}|,/.test(p.name) && !/\+/.test(p.name)) { p.address = p.name; p.name = RC.cleanAddress(p.name).split(",")[0]; }
    RC.toast("A procurar \"" + p.name + "\"…", 5000);
    return placeLatLng(p).then(function (latlng) {
      if (!latlng) { RC.toast("Não consegui encontrar a localização de \"" + p.name + "\".", 6000); return false; }
      return (ask ? RC.prompt("Nome do favorito", p.name) : Promise.resolve(p.name)).then(function (n) {
        if (n === null) return false;
        var name = n.trim() || p.name;
        RC.favorites.add(name, latlng);
        RC.toast("★ Guardado nos favoritos: " + name, 4000);
        RC.ui.chooseDest(latlng, name);
        return true;
      });
    });
  }

  // texto partilhado ou colado: decide sozinho se é rota ou sítio
  /* Links curtos (maps.app.goo.gl): o navegador não os consegue abrir por dentro, mas a app Android consegue
     (segue os redirecionamentos fora da página) → o link completo, com a rota ou o sítio exatos. */
  var expandCb = {}, expandN = 0;
  function expand(url) {
    var A = window.RCAndroid;
    if (!A || !A.expand) return Promise.resolve("");
    return new Promise(function (ok) {
      var id = "x" + (++expandN);
      expandCb[id] = ok;
      setTimeout(function () { if (expandCb[id]) { delete expandCb[id]; ok(""); } }, 15000);
      try { A.expand(url, id); } catch (e) { delete expandCb[id]; ok(""); }
    });
  }
  function importText(text, ask, expanded) {
    var short = !expanded && String(text || "").match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\/\S+/);
    if (short && window.RCAndroid && window.RCAndroid.expand) {
      RC.toast("A abrir o link do Google Maps…", 4000);
      return expand(short[0]).then(function (long) { return importText(long ? long + "\n" + text : text, ask, true); });
    }
    var p = parse(text);
    if (!p) { RC.toast("Não reconheci nenhum sítio do Google Maps nesse texto.", 5000); return Promise.resolve(false); }
    if (p.kind === "short") { RC.toast(SHORT_MSG, 9000); return Promise.resolve(false); }
    return p.kind === "route" ? importRoute(p) : importPlace(p, ask);
  }

  RC.gmaps = {
    parse: parse, importText: importText, geocode: geocodeSmart,
    _expanded: function (id, url) { var f = expandCb[id]; if (f) { delete expandCb[id]; f(url || ""); } },
    // coordenadas, graus/minutos ou Plus Code escritos na pesquisa
    special: function (q) {
      var c = coordsIn(q) || dmsIn(q);
      if (c) return Promise.resolve({ lat: c[0], lon: c[1], name: "Coordenadas", sub: c[0].toFixed(5) + ", " + c[1].toFixed(5) });
      var pc = plusCode(q);
      return pc ? pc.then(function (ll) { return { lat: ll[0], lon: ll[1], name: "Plus Code " + q.split(/\s/)[0].toUpperCase(), sub: q }; }) : Promise.resolve(null);
    },
    init: function () {
      // tenta ler o que copiaste; se o telemóvel não deixar, pede para colar
      function fromClipboard(question, ask) {
        var cb = navigator.clipboard && navigator.clipboard.readText ? navigator.clipboard.readText().catch(function () { return ""; }) : Promise.resolve("");
        cb.then(function (clip) {
          clip = (clip || "").trim();
          RC.prompt(question, clip.length < 600 ? clip : "", { ok: "Importar", placeholder: "Cola aqui" }).then(function (t) { if (t) importText(t, ask); });
        });
      }
      RC.$("btn-import-gmaps").addEventListener("click", function () {
        fromClipboard("Link de Direções do Google Maps (com origem e destino)", false);
      });
      RC.$("btn-import-fav").addEventListener("click", function () {
        fromClipboard("O que copiaste do Google Maps (link, morada, coordenadas ou Plus Code)", true);
      });
      // aberta a partir de "Partilhar" noutra app (ex.: Google Maps)
      var q = new URLSearchParams(location.search);
      var shared = [q.get("title"), q.get("text"), q.get("url")].filter(Boolean).join("\n");
      if (shared) {
        history.replaceState(history.state, "", location.pathname);
        setTimeout(function () { importText(shared, false); }, 300);
      }
    }
  };
})(window.RC);
