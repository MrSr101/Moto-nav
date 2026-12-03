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
  // um ponto de "Direções": coordenadas ou texto para procurar
  function resolvePoint(t) {
    var c = coordsIn(t);
    if (c) return Promise.resolve({ latlng: c, label: t });
    return RC.geocodeOne(t);
  }

  /* Analisa o texto partilhado/colado. Devolve
     { kind: "route", from, to } | { kind: "place", name, latlng?, address? } | { kind: "short" } | null */
  function parse(text) {
    text = String(text || "").trim();
    if (!text) return null;
    var dir = text.match(/\/maps\/dir\/([^\/@?]+)\/([^\/@?]+)/);
    if (dir) return { kind: "route", from: dec(dir[1]), to: dec(dir[2]) };
    var api = text.match(/[?&]origin=([^&]+)/), apid = text.match(/[?&]destination=([^&]+)/);
    if (api && apid) return { kind: "route", from: dec(api[1]), to: dec(apid[1]) };

    var lines = text.split(/\n+/).map(function (l) { return l.trim(); }).filter(function (l, i, a) { return l && a.indexOf(l) === i; });
    var words = lines.filter(function (l) { return !/https?:\/\//.test(l); });
    var url = (text.match(/https?:\/\/\S+/) || [""])[0];
    var place = url.match(/\/place\/([^\/@?]+)/);
    var name = place ? dec(place[1]) : (words[0] || "");
    var latlng = coordsIn(text);
    var address = words.slice(place ? 0 : 1).join(", ");
    if (latlng || name || address) return { kind: "place", name: name || "Favorito", latlng: latlng, address: address };
    if (/goo\.gl|g\.co/.test(url)) return { kind: "short" };
    return null;
  }

  function placeLatLng(p) {
    if (p.latlng) return Promise.resolve(p.latlng);
    var tries = [p.address, p.address && p.name + ", " + p.address, p.name].filter(Boolean);
    function next(i) {
      if (i >= tries.length) return Promise.resolve(null);
      return RC.geocodeOne(tries[i]).then(function (r) { return r ? r.latlng : next(i + 1); });
    }
    return next(0);
  }

  var SHORT_MSG = "Esse link curto não traz a localização. No Google Maps toca em Partilhar e escolhe \"Rota Curva\", ou copia o texto completo da partilha (com o nome e a morada).";

  function importRoute(p) {
    RC.toast("A importar rota…", 5000);
    return Promise.all([resolvePoint(p.from), resolvePoint(p.to)]).then(function (res) {
      if (!res[0] || !res[1]) { RC.toast('Não consegui localizar "' + (res[0] ? p.to : p.from) + '". Tenta um nome mais específico.', 6000); return false; }
      RC.ui.closeAll();
      RC.requestRoute(res[0].latlng, res[1].latlng, res[1].label.split(",")[0], "fast");
      return true;
    });
  }
  function importPlace(p, ask) {
    RC.toast("A procurar \"" + p.name + "\"…", 5000);
    return placeLatLng(p).then(function (latlng) {
      if (!latlng) { RC.toast("Não consegui encontrar a localização de \"" + p.name + "\".", 6000); return false; }
      var name = ask ? (window.prompt("Nome para este favorito:", p.name) || p.name) : p.name;
      RC.favorites.add(name, latlng);
      RC.toast("★ Guardado nos favoritos: " + name, 4000);
      RC.ui.chooseDest(latlng, name);
      return true;
    });
  }

  // texto partilhado ou colado: decide sozinho se é rota ou sítio
  function importText(text, ask) {
    var p = parse(text);
    if (!p) { RC.toast("Não reconheci nenhum sítio do Google Maps nesse texto.", 5000); return Promise.resolve(false); }
    if (p.kind === "short") { RC.toast(SHORT_MSG, 9000); return Promise.resolve(false); }
    return p.kind === "route" ? importRoute(p) : importPlace(p, ask);
  }

  RC.gmaps = {
    parse: parse, importText: importText,
    init: function () {
      RC.$("btn-import-gmaps").addEventListener("click", function () {
        var t = window.prompt("Cola aqui o link de Direções do Google Maps (com origem e destino):", "");
        if (t) importText(t, false);
      });
      RC.$("btn-import-fav").addEventListener("click", function () {
        var t = window.prompt("Cola aqui o link ou o texto de partilha de um sítio do Google Maps:", "");
        if (t) importText(t, true);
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
