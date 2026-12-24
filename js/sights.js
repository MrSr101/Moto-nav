/* sights.js — locais bonitos e pausas (base local data/poi, sem rede).
   A andar (≥ 8 km/h): quando um castelo, miradouro, cascata… fica a ~1 km à tua frente (tempo para decidir),
   aparece um aviso pequeno ("🏰 Castelo de Almourol · 1 km à direita") com "Ir": vai lá sem perder a rota
   (RC.nav.detour) e depois continua. Sem voz, no máximo um por minuto e cada local uma vez.
   Desliga-se em Definições (settings.sights === false).
   Parado 2 min depois de andar ≥ 5 min: pergunta se queres ver sítios para uma pausa → painel "Perto de ti"
   (cafés e restaurantes até 3 km, locais bonitos até 10 km). O painel também abre no menu ☰ Viagem. */
"use strict";
(function (RC) {
  /* Cada local só é perguntado UMA vez (o David não quer os mesmos avisos sempre): fica guardado em
     motonav_sights_asked (chave do local → quando), também entre viagens. Os últimos 500. */
  var ASKED = "motonav_sights_asked", asked = RC.load(ASKED, {});
  function wasAsked(s) { return !!asked[key(s)]; }
  function markAsked(s) {
    asked[key(s)] = Date.now();
    var ks = Object.keys(asked);
    if (ks.length > 500) ks.sort(function (a, b) { return asked[a] - asked[b]; }).slice(0, ks.length - 500).forEach(function (k) { delete asked[k]; });
    RC.save(ASKED, asked);
  }
  var S = RC.settings, seen = {}, lastPop = 0, lastCheck = 0, movingSince = 0, stoppedSince = 0, ride = false, planned = [];
  function key(s) { return s.type + s.lat + s.lon; }

  /* Numa viagem com rota:
     - ao arrancar pergunta pelos locais que ficam FORA da rota (com desvio): "Passar lá? (+2 km)". Sim → a ~900 m
       a app faz o desvio sozinha e depois volta à rota.
     - Não (ou sem resposta) → quando lá passares (~1 km antes do ponto da rota mais perto) pergunta outra vez,
       com "Ir". Os que a rota atravessa não precisam de desvio (são só mostrados no mapa). */
  var routeSights = [], pins = [];
  function clearPins() { pins.forEach(function (m) { RC.map.removeLayer(m); }); pins = []; }
  /* Cansaço: numa volta de mais de 1 h 30, se o LOCK Down deste telemóvel disser que dormiste menos de 6 h,
     avisa ao arrancar e o lembrete de pausa passa a 1 h 30 (em vez de 2 h). Sem o LOCK Down, nada muda. */
  function tired(c) {
    var z = RC.ldlink && RC.ldlink.sleep && RC.ldlink.sleep();
    PAUSA = z && z.horas < 6 ? 90 * 60e3 : 2 * 3600e3;
    if (!z || z.horas >= 6 || !c || !(c.duration > 5400) || S.pause === false) return;
    var h = Math.round(z.horas * 2) / 2, ht = String(h).replace(".", ",");
    setTimeout(function () {
      if (!RC.nav.active()) return;
      RC.speak("Dormiste só " + (h === 1 ? "uma hora" : ht + " horas") + ". É uma volta longa: vou lembrar-te de fazer pausas.");
      RC.toast("😴 Dormiste " + ht + " h · pausas de 1 h 30 em 1 h 30", 6000);
    }, 3000);
  }
  function begin(c) {
    tired(c);
    planned = []; routeSights = []; clearPins();
    if (S.sights === false) return;
    var off = (c.sights || []).filter(function (s) { return s.named && s.detour && (s.score >= 4 || s.detour <= 1000) && !wasAsked(s); });
    off.forEach(function (s) { seen[key(s)] = true; }); // estes são tratados pela rota (não pelo aviso "à frente")
    routeSights = off.slice();
    var list = off.slice().sort(function (a, b) { return b.score - a.score || a.detour - b.detour; }).slice(0, 2);
    if (!list.length) return;
    list.forEach(markAsked);
    routeSights = routeSights.filter(function (s) { return list.indexOf(s) === -1; }); // já perguntados: não voltam
    var names = list.map(function (s) { return s.name + " (+" + RC.fmtDist(Math.max(200, s.detour)) + ")"; }).join(" e ");
    setTimeout(function () {
      if (!RC.nav.active()) return;
      say(list.map(function (s) { return s.name; }).join(" e ") + (list.length > 1 ? " ficam" : " fica") + " perto da rota. Queres passar lá?");
      RC.ask("📍 " + names + (list.length > 1 ? " ficam" : " fica") + " perto. Passar lá?", [
        ["Sim", function () {
          planned = list.slice();
          routeSights = routeSights.filter(function (s) { return planned.indexOf(s) === -1; });
          // só os que escolheste aparecem no mapa
          planned.forEach(function (s) {
            pins.push(L.marker([s.lat, s.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji sight-pin", iconSize: [22, 22], html: s.emoji }) }).addTo(RC.map));
          });
          RC.toast("📍 Vamos passar lá. Depois a rota continua.", 3000);
        }],
        ["Não"]], 30000);
    }, 8000);
  }
  // ~1 km antes do ponto da rota mais perto de um local fora da rota: pergunta outra vez (com "Ir")
  function askPassing(latlng) {
    if (!routeSights.length || !RC.nav.active() || RC.nav.onDetour() || Date.now() - lastPop < 30000) return;
    var s = routeSights.filter(function (x) { return RC.fastDist(latlng, x.anchor) < 1100; })[0];
    if (!s) return;
    routeSights.splice(routeSights.indexOf(s), 1);
    if (wasAsked(s)) return;
    markAsked(s);
    lastPop = Date.now();
    say(s.name + ", mais " + RC.sayDist(Math.round(Math.max(200, s.detour) / 100) * 100) + " de desvio. Queres ir?");
    RC.ask(s.emoji + " " + s.name + " · +" + RC.fmtDist(Math.max(200, s.detour)) + " de desvio", [["Ir", function () { RC.nav.detour([s.lat, s.lon], s.name); }], ["Não"]], 20000);
  }
  function goPlanned(latlng) {
    if (!planned.length || !RC.nav.active() || RC.nav.onDetour()) return;
    var s = planned.filter(function (x) { return RC.fastDist(latlng, [x.lat, x.lon]) < 900; })[0];
    if (!s) return;
    planned.splice(planned.indexOf(s), 1); seen[key(s)] = true;
    RC.nav.detour([s.lat, s.lon], s.name);
  }
  var FOOD = { "amenity=cafe": "☕", "shop=bakery": "🥐", "shop=pastry": "🥐", "amenity=restaurant": "🍽️", "amenity=fast_food": "🍔" };

  // os pontos bonitos também se dizem (responde com a roda do Cardo: "sim" ou "não")
  function say(t) { RC.speak(t); }
  function side(rel) { return Math.abs(rel) < 20 ? "em frente" : rel > 0 ? "à direita" : "à esquerda"; }

  function lookAhead(latlng, heading) {
    RC.poi.rowsNear(latlng, 0).then(function (rows) {
      var best = null, box = 0.012;
      rows.forEach(function (r) {
        if (Math.abs(r.lat - latlng[0]) > box || Math.abs(r.lon - latlng[1]) > box * 1.3) return;
        var s = RC.plancheck.sightOf(r);
        if (!s || s.score < 2) return;
        var k = key(s);
        if (seen[k] || asked[k]) return;
        var d = RC.fastDist(latlng, [s.lat, s.lon]);
        if (d > 1200 || d < 150) return; // ~1 km antes: dá tempo de pensar se vais
        var rel = RC.angleDiff(heading, RC.bearingOf(latlng, [s.lat, s.lon]));
        if (Math.abs(rel) > 50) return; // fica para trás ou muito para o lado
        s.key = k; s.d = d; s.rel = rel;
        if (!best || s.score > best.score || (s.score === best.score && d < best.d)) best = s;
      });
      if (!best || Date.now() - lastPop < 60000) return;
      seen[best.key] = true; lastPop = Date.now(); markAsked(best);
      var s = best;
      say(s.name + " " + side(s.rel) + ", a " + RC.sayDist(Math.round(s.d / 100) * 100) + ". Queres ir?");
      RC.ask(s.emoji + " " + s.name + " · " + RC.fmtDist(Math.round(s.d / 100) * 100) + " " + side(s.rel), [["Ir", function () { RC.nav.detour([s.lat, s.lon], s.name); }], ["Não"]], 15000);
    }).catch(function () {});
  }

  /* ---------- Lembrete de pausa ----------
     Ao fim de ~2 h a andar sem uma paragem a sério (≥ 10 min parado), procura um café, pastelaria ou bomba
     À FRENTE (na rota, entre 1,5 e 15 km; sem rota, no teu rumo até 8 km) e pergunta se queres parar lá.
     "Não" → volta a lembrar 30 min depois. Desliga-se em Definições (settings.pause === false). */
  var PAUSA = 2 * 3600e3, rideMs = 0, lastFix = 0, pauseNext = 0, pauseBusy = false;
  var STOP = { "amenity=cafe": "☕", "shop=bakery": "🥐", "shop=pastry": "🥐", "amenity=fuel": "⛽" };
  function pauseAhead(latlng, heading) {
    var p = RC.nav.active() && !RC.nav.onDetour() ? RC.nav.progress() : null, ahead = [], center = latlng;
    if (p && p.cum) {
      // pontos da rota de 1,5 a 15 km à frente (de ~250 em 250 m), e o do meio para procurar à volta
      for (var i = 0; i < p.coords.length; i++) {
        var a = p.cum[i] - p.along;
        if (a < 1500) continue;
        if (a > 15000) break;
        if (!ahead.length || a - ahead[ahead.length - 1].a >= 250) ahead.push({ ll: p.coords[i], a: a });
      }
      if (!ahead.length) return Promise.resolve(null);
      center = ahead[Math.floor(ahead.length / 2)].ll;
    } else if (heading == null) return Promise.resolve(null);
    return RC.poi.rowsNear(center, 1).then(function (rows) {
      var best = null;
      rows.forEach(function (r) {
        if (!STOP[r.type]) return;
        var it = { lat: r.lat, lon: r.lon, name: r.name || r.label, emoji: STOP[r.type], named: !!r.name }, ll2 = [r.lat, r.lon];
        if (ahead.length) {
          var near = null;
          ahead.forEach(function (q) { var d = RC.fastDist(q.ll, ll2); if (d < 400 && (!near || d < near.off)) near = { off: d, a: q.a }; });
          if (!near) return;
          it.d = near.a + near.off;
        } else {
          it.d = RC.fastDist(latlng, ll2);
          if (it.d < 1000 || it.d > 8000 || Math.abs(RC.angleDiff(heading, RC.bearingOf(latlng, ll2))) > 40) return;
        }
        // com nome primeiro (sabes para onde vais); depois o mais perto
        if (!best || (it.named && !best.named) || (it.named === best.named && it.d < best.d)) best = it;
      });
      return best;
    }).catch(function () { return null; });
  }
  function pauseCheck(latlng, kmh, heading, now) {
    if (lastFix) {
      var dt = now - lastFix;
      if (kmh >= 8 && dt < 60000) rideMs += dt;
    }
    lastFix = now;
    if (kmh < 3 && stoppedSince && now - stoppedSince > 10 * 60000) { rideMs = 0; pauseNext = 0; } // já descansaste
    if (S.pause === false || pauseBusy || kmh < 8 || rideMs < PAUSA || now < pauseNext) return;
    pauseBusy = true;
    pauseAhead(latlng, heading).then(function (it) {
      pauseBusy = false;
      pauseNext = Date.now() + (it ? 30 * 60000 : 5 * 60000); // sem nada à frente: volta a procurar daqui a 5 min
      if (!it) return;
      var h = Math.floor(rideMs / 3600e3), dist = Math.round(it.d / 100) * 100;
      say("Já levas " + (h === 1 ? "uma hora" : h + " horas") + " a andar. " + it.name + " a " + RC.sayDist(dist) + ". Queres parar lá?");
      RC.ask(it.emoji + " Pausa? " + it.name + " · " + RC.fmtDist(dist), [["Ir", function () { RC.nav.detour([it.lat, it.lon], it.name); }], ["Não"]], 30000);
    });
  }

  /* ---------- Parque de motas no destino ----------
     A ~1,5 km do fim (não nas voltas): o parque de motas mais perto do destino (até 400 m, da base local do OSM).
     Aparece no mapa e pergunta "Ir lá"; uma vez por rota. Sem nenhum, não diz nada. */
  var parkFor = null, parkPin = null;
  function parkClear() { if (parkPin) { RC.map.removeLayer(parkPin); parkPin = null; } }
  function parkCheck() {
    var p = RC.nav.active() && !RC.nav.onDetour() ? RC.nav.progress() : null;
    if (!p || !p.target || !p.target.dest || p.target.mode === "loop" || p.total - p.along > 1500) return;
    var dest = p.target.dest, k = dest[0] + "," + dest[1];
    if (parkFor === k) return;
    parkFor = k;
    RC.poi.rowsNear(dest, 1).then(function (rows) {
      var best = null;
      rows.forEach(function (r) {
        if (r.type !== "amenity=motorcycle_parking") return;
        var d = RC.fastDist(dest, [r.lat, r.lon]);
        if (d <= 400 && (!best || d < best.d)) best = { lat: r.lat, lon: r.lon, d: d, name: r.name || "Parque de motas" };
      });
      if (!best || !RC.nav.active()) return;
      parkClear();
      parkPin = L.marker([best.lat, best.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: "map-emoji", iconSize: [22, 22], html: "🅿️" }) }).addTo(RC.map);
      var dd = RC.fmtDist(Math.max(10, Math.round(best.d / 10) * 10));
      RC.ask("🅿️ " + best.name + " a " + dd + " do destino", [["Ir lá", function () { RC.nav.detour([best.lat, best.lon], best.name); }], ["Não"]], 30000);
    }).catch(function () {});
  }

  function onPosition(latlng, kmh, heading) {
    var now = Date.now();
    pauseCheck(latlng, kmh, heading, now);
    parkCheck();
    goPlanned(latlng);
    askPassing(latlng);
    if (kmh >= 8) {
      stoppedSince = 0;
      if (!movingSince) movingSince = now;
      if (now - movingSince > 5 * 60000) ride = true;
      if (S.sights !== false && heading != null && now - lastCheck > 4000) { lastCheck = now; lookAhead(latlng, heading); }
    } else if (kmh < 3) {
      if (!stoppedSince) stoppedSince = now;
      if (now - stoppedSince > 60000) movingSince = 0;
      if (ride && now - stoppedSince > 120000) {
        ride = false;
        if (RC.myRoutes) RC.myRoutes.park(latlng);
        if (S.sights !== false) RC.ask("☕ Pausa? Há sítios bons aqui perto", [["Ver", function () { openNearby(latlng); }], ["Não"]], 30000);
      }
    }
  }

  /* ---------- Painel "Perto de ti" ---------- */
  function openNearby(at) {
    at = at || RC.refPoint();
    var body = RC.$("near-body");
    body.innerHTML = '<div class="note">A procurar…</div>';
    RC.ui.open("near-sheet");
    RC.poi.rowsNear(at, 1).then(function (rows) {
      var food = [], see = [];
      rows.forEach(function (r) {
        var d = RC.fastDist(at, [r.lat, r.lon]);
        if (FOOD[r.type] && d <= 3000) food.push({ lat: r.lat, lon: r.lon, name: r.name || r.label, emoji: FOOD[r.type], d: d, named: !!r.name });
        else if (d <= 10000) {
          var s = RC.plancheck.sightOf(r);
          if (s && (s.named || s.score >= 4)) { s.d = d; see.push(s); }
        }
      });
      food.sort(function (a, b) { return (b.named - a.named) || a.d - b.d; });
      // interesse primeiro, mas um sítio muito longe perde para um bom mais perto
      see.sort(function (a, b) { return (b.score - b.d / 2500) - (a.score - a.d / 2500); });
      var html = "";
      function rows2(title, g, list) {
        if (!list.length) return;
        html += '<div class="near-title">' + title + "</div>";
        list.forEach(function (it, i) {
          html += '<button class="near-row" data-g="' + g + '" data-i="' + i + '"><span class="near-ic">' + it.emoji + "</span><span>" + RC.escHtml(it.name) +
            "</span><small>" + RC.fmtDist(Math.round(it.d / 50) * 50) + "</small></button>";
        });
      }
      food = food.slice(0, 4); see = see.slice(0, 6);
      rows2("Para comer", "f", food); rows2("Para ver", "s", see);
      body.innerHTML = html || '<div class="note">Não encontrei nada perto.</div>';
      body.querySelectorAll(".near-row").forEach(function (b) {
        var it = (b.dataset.g === "f" ? food : see)[+b.dataset.i];
        // a navegar: vai lá e depois continua a rota; sem rota: escolhe o caminho como um destino normal
        b.addEventListener("click", function () {
          RC.ui.close("near-sheet");
          if (RC.nav.active()) RC.nav.detour([it.lat, it.lon], it.name); else RC.ui.chooseDest([it.lat, it.lon], it.name);
        });
      });
    }).catch(function () { body.innerHTML = '<div class="note">Não consegui procurar.</div>'; });
  }

  RC.sights = {
    onPosition: onPosition, openNearby: openNearby, begin: begin, end: function () { clearPins(); parkClear(); parkFor = null; planned = []; routeSights = []; }, _pins: function () { return pins.length; },
    init: function () { RC.$("btn-near").addEventListener("click", function () { openNearby(); }); },
    _reset: function () { asked = {}; RC.save(ASKED, asked); parkClear(); parkFor = null; rideMs = 0; lastFix = 0; pauseNext = 0; pauseBusy = false; seen = {}; lastPop = 0; lastCheck = 0; movingSince = 0; stoppedSince = 0; ride = false; planned = []; routeSights = []; clearPins(); },
    _planned: function () { return planned; },
    _ride: function (ms) { rideMs = ms; lastFix = 0; } // testes
  };
})(window.RC);
