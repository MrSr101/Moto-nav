/* Corre DENTRO da página do Google Maps (num WebView escondido da app Android; e no teste tools/gmaps_tracado.py).
   Uso pessoal do David: a página calcula a rota como no telemóvel dele; daqui só se lê o traçado (as linhas
   codificadas no formato "polyline" da Google) para a Rota Curva seguir as MESMAS ruas.
   Não depende da estrutura dos dados da Google: procura em tudo o que a página recebeu (HTML inicial e respostas
   das "directions") textos que descodificam como uma linha que começa perto da partida e acaba perto do destino.
   Se a Google mudar o formato da linha (não a página), isto deixa de encontrar e a app usa o método antigo. */
(function () {
  if (window.__rcT) return;
  window.__rcT = { texts: [] };
  function keep(u, t) { try { if (/direction|\/maps\/(preview|rpc)/i.test(String(u || "")) && t && t.length > 200) window.__rcT.texts.push(String(t)); } catch (e) { /* nada */ } }
  try {
    var oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__rcu = u; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      var x = this;
      x.addEventListener("load", function () { try { keep(x.__rcu, x.responseText); } catch (e) { /* binário */ } });
      return os.apply(this, arguments);
    };
  } catch (e) { /* nada */ }
  try {
    var of = window.fetch;
    if (of) window.fetch = function (u) {
      return of.apply(this, arguments).then(function (r) {
        try { var url = u && u.url ? u.url : String(u); if (/direction|\/maps\/(preview|rpc)/i.test(url)) r.clone().text().then(function (t) { keep(url, t); }); } catch (e) { /* nada */ }
        return r;
      });
    };
  } catch (e) { /* nada */ }
  // aviso de cookies (UE): recusar tudo (o mais privado)
  setInterval(function () {
    var b = [].slice.call(document.querySelectorAll("button, input[type=submit]")).filter(function (x) {
      return /^(rejeitar tudo|recusar tudo|reject all)$/i.test((x.innerText || x.value || "").trim());
    })[0];
    if (b) b.click();
  }, 800);

  function decode(s) {
    var i = 0, lat = 0, lng = 0, out = [];
    while (i < s.length) {
      var v = [0, 0];
      for (var k = 0; k < 2; k++) {
        var b, sh = 0, r = 0;
        do {
          if (i >= s.length) return null;
          b = s.charCodeAt(i++) - 63;
          if (b < 0 || b > 63) return null;
          r |= (b & 31) << sh; sh += 5;
        } while (b >= 32);
        v[k] = (r & 1) ? ~(r >> 1) : (r >> 1);
      }
      lat += v[0]; lng += v[1];
      if (Math.abs(lat) > 9000000 || Math.abs(lng) > 18000000) return null;
      out.push([lat / 1e5, lng / 1e5]);
    }
    return out;
  }
  function dist(a, b) { var dx = (a[1] - b[1]) * 111320 * Math.cos(a[0] * Math.PI / 180), dy = (a[0] - b[0]) * 110540; return Math.sqrt(dx * dx + dy * dy); }
  function lenOf(p) { var t = 0; for (var i = 1; i < p.length; i++) t += dist(p[i - 1], p[i]); return t; }
  function strings(text) {
    var out = [], re = /"((?:[^"\\]|\\.){40,})"/g, m;
    while ((m = re.exec(text))) {
      var s = m[1];
      for (var k = 0; k < 3 && s.indexOf("\\") >= 0; k++) { try { s = JSON.parse('"' + s + '"'); } catch (e) { break; } }
      if (/^[\x3f-\x7e]+$/.test(s)) out.push(s);
    }
    return out;
  }
  /* from/to = [lat,lon]; devolve [{pts, m}] (até 3 rotas, pela ordem em que a página as tem: a 1.ª é a da Google) */
  window.__rcTracado = function (from, to) {
    var texts = window.__rcT.texts.slice();
    try { texts.push(document.documentElement.innerHTML); } catch (e) { /* nada */ }
    var routes = [], seen = {};
    texts.forEach(function (t) {
      strings(t).forEach(function (s) {
        if (seen[s]) return;
        seen[s] = 1;
        var p = decode(s);
        if (!p || p.length < 8) return;
        if (dist(p[0], from) > 2500 || dist(p[p.length - 1], to) > 2500) return;
        var m = lenOf(p);
        if (routes.some(function (r) { return Math.abs(r.m - m) < 50 && dist(r.pts[r.pts.length >> 1], p[p.length >> 1]) < 100; })) return;
        routes.push({ pts: p, m: Math.round(m) });
      });
    });
    return JSON.stringify(routes.slice(0, 3));
  };
})();
