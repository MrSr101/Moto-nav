/* voicecmd.js — comandos de voz.
   Como se ouve: na app Android, o botão do assistente do intercomunicador (Cardo: carregar e manter a roda) ou
   manter o dedo no painel dos números chamam RCAndroid.listen(): abre o microfone do capacete, bip, ouve uma
   frase e devolve as hipóteses a RC.voiceCmd.run. No Chrome usa o reconhecimento de voz do navegador.
   O que se diz (basta a palavra, em qualquer ponto da frase):
     gasolina / bomba → bomba mais perto (à frente, se vais a andar)   café / pausa → café mais perto
     casa / trabalho → Casa ou Trabalho/Escola                          repete → a próxima indicação outra vez
     quanto falta → km, tempo e hora de chegada                         polícia → marca polícia aqui
     tempo / chuva → a meteorologia do caminho                         cancelar / terminar → acaba a viagem
     atestei → depósito cheio (zera o tanque)                          supermercado → supermercado mais perto
     trânsito → onde começa a fila, quanto te atrasa e quanto falta para chegar
     abrir mapa / abre a app → mostra o mapa (a app vem para a frente com o botão do Cardo)
     google / assistente, ou qualquer outra coisa → passa ao assistente da Google (na app Android)
   Com uma pergunta no ecrã (ponto bonito, "abasteceste?"…): "sim"/"ir" aceita e "não" recusa.
   Responde sempre por voz (curta), para saberes o que fez sem olhar. */
"use strict";
(function (RC) {
  function say(t) { RC.speak(t, { urgent: true, cmd: true }); }
  var CMDS = [
    { k: "map", re: /\b(abr(e|ir)( o| a)? (mapa|app|aplicacao|rota curva)|mostra( o)? mapa|volta(r)? (ao|para o) mapa|rota curva)\b/ },
    { k: "google", re: /\b(google|assistente)\b/ },
    { k: "refuel", re: /\b(atestei|abasteci|enchi|deposito cheio|tanque cheio)\b/ },
    { k: "market", re: /\b(supermercado|supermercados|mercado|mercearia|minimercado|compras)\b/ },
    { k: "traffic", re: /\b(transito|fila|filas|engarrafamento|trafego)\b/ },
    { k: "fuel", re: /\b(gasolina|gasoleo|bomba|bombas|combustivel|abastecer|atestar|posto)\b/ },
    { k: "cafe", re: /\b(cafe|pausa|pastelaria|comer|lanche)\b/ },
    { k: "home", re: /\b(casa)\b/ },
    { k: "work", re: /\b(trabalho|escola)\b/ },
    { k: "repeat", re: /\b(repete|repetir|outra vez|nao ouvi)\b/ },
    { k: "left", re: /(quanto falta|falta quanto|a que horas|chegada|quando chego|faltam)/ },
    { k: "police", re: /\b(policia|gnr|psp|operacao stop|brigada)\b/ },
    { k: "weather", re: /\b(tempo|chuva|meteorologia)\b/ },
    { k: "cancel", re: /\b(cancelar|cancela|terminar|termina|acabar|acaba)\b/ }
  ];
  // pergunta no ecrã (ponto bonito, abasteceste?, estrada cortada…): "sim"/"ir" carrega no 1.º botão, "não" no de recusar
  var YES = /\b(sim|ir|vamos|aceito|aceitar|bora|pode ser|claro|quero)\b/, NO = /\b(nao|recuso|recusar|ignora|ignorar|deixa|dispenso|continuar)\b/;
  function answerAsk(list) {
    var bar = RC.$("ask-bar");
    if (!bar || !bar.classList.contains("show")) return false;
    var btns = [].slice.call(bar.querySelectorAll("button"));
    if (!btns.length) return false;
    for (var i = 0; i < list.length; i++) {
      var t = RC.norm(list[i]), short = t.trim().split(/\s+/).length <= 3, yes = short && YES.test(t), no = short && NO.test(t); // frases curtas: "vai para casa" não é um "sim"
      if (no) {
        var b = btns.find(function (x) { return /^(Não|Continuar|✕)$/.test(x.textContent.trim()); }) || btns[btns.length - 1];
        b.click(); say("Está bem."); return true;
      }
      if (yes) { var first = btns[0], lbl = first.textContent.trim(); first.click(); if (!/^Ir$/.test(lbl)) say("Está bem: " + lbl + "."); return true; }
    }
    return false;
  }
  /* Pedido de rota dito por inteiro: "rota mais rápida sem portagens para o Forum Sintra", "leva-me a Sintra
     pelas curvas", "faz-me uma volta de terra de uma hora", "rota circular off-road de 50 km".
     Devolve { loop, mode/style, toll, dest, km, min } ou null. O destino sai do texto original (com acentos). */
  var NUM = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, meia: 0.5 };
  function num(s) { s = RC.norm(s); return NUM[s] != null ? NUM[s] : parseFloat(s.replace(",", ".")); }
  function routeAsk(text) {
    var t = RC.norm(text);
    var loop = /\b(circular|voltinha|passeio)\b|\b(uma|faz|faz-me|da|dar|quero) volta\b|\bvolta (de|com|pela|pelas|off|em)\b/.test(t);
    var dirt = /\b(terra|off ?-?road|fora de estrada|trilhos?|todo o terreno)\b/.test(t);
    var curvy = /\bcurvas?\b/.test(t), tight = /\b(muitas|mais|apertadas) curvas\b/.test(t);
    var toll = /\bsem portage(m|ns)\b/.test(t) ? "without" : /\bcom portage(m|ns)\b/.test(t) ? "with" : null;
    if (loop) {
      var km = /(\d+(?:[.,]\d+)?)\s*(km|quilometros?)\b/.exec(t), h = /\b(\d+(?:[.,]\d+)?|uma|duas|tres|meia)\s*horas?\b/.exec(t),
        mi = /\b(\d+)\s*min(utos)?\b/.exec(t), mins = (h ? num(h[1]) * 60 : 0) + (mi ? +mi[1] : 0) + (/\be meia\b/.test(t) ? 30 : 0);
      return { loop: true, style: dirt ? "dirt" : curvy ? "curvy" : "fast", toll: toll, km: km ? num(km[1]) : 0, min: mins };
    }
    if (!/\b(rota|caminho|leva-me|levar-me|leva me|levame|vai para|vamos para|vamos a|vamos ao|ir para|ir ate|ir a|ir ao|navega|navegar|direcoes|quero ir|como chego|destino)\b/.test(t)) return null;
    // o destino: o que vem depois do último "para"/"até"/"ao"/"à"…, sem os pedidos de estilo e portagens
    var src = " " + text.replace(/^.*?\b(rota|caminho|leva-me|levar-me|leva me|vai|vamos|ir|navega|navegar|direções|direcoes|quero ir|chego|destino)(?=\s|$)/i, "") + " ";
    var li = Math.max(src.lastIndexOf(" para "), src.lastIndexOf(" até "), src.lastIndexOf(" ate "));
    var m = li >= 0 ? [0, src.slice(li).replace(/^\s*\S+\s+/, "")] : (/(?:^|\s)(?:ao|à|aos|às|a)\s+(.+)$/i.exec(src) || (/\bdestino\b/i.test(text) ? [0, src.trim()] : null));
    var dest = m ? m[1].replace(/^(o|a|os|as|ao|à)\s+/i, "") : "";
    dest = dest.replace(/\b(sem|com) portage(m|ns)\b/ig, "").replace(/\b(pel[oa]s?|por|com|de)\s+(estradas? de )?(terra|off ?-?road|curvas|muitas curvas|caminho mais (rápido|curto)|autoestrada)\b/ig, "")
      .replace(/(\bo )?\b(mais rápid[oa]|mais depressa|depressa|mais curt[oa]|rápid[oa]|off ?-?road|fora de estrada)( possível)?/ig, "").replace(/^(para|até|ao|à|a|o)\s+/i, "").replace(/[\s,.]+$/, "").trim();
    if (!dest) return null;
    // "leva-me à gasolina", "leva-me a um café", "vai para casa": são os comandos curtos (o mais perto / Casa)
    if (dest.split(/\s+/).length <= 3 && /^(fuel|cafe|market|home|work)$/.test(match([dest]) || "")) return null;
    var mode = dirt ? "offroad" : curvy ? (tight ? "curvy_tight" : "curvy") : /\bmais curt[oa]|menos (km|quilometros)\b/.test(t) ? "shortest" : "fast"; // "mais rápido/rápida", "depressa" ou nada → a mais rápida
    return { loop: false, mode: mode, toll: toll, dest: dest };
  }
  var MODE_SAY = { fast: "mais rápida", curvy: "com curvas", curvy_tight: "com muitas curvas", shortest: "mais curta", offroad: "de terra" };
  function goRoute(r) {
    var at = RC.state.lastLatLng;
    if (!at) { say("Ainda não tenho a tua posição."); return; }
    // por voz é SEMPRE sem portagens, a não ser que digas "com portagens"; vale só para esta viagem
    // (também nos recálculos) e no fim volta o que tens nas Definições (nav.js, clear)
    var want = r.toll || "without", S = RC.settings;
    if (RC.tollAfterTrip) { S.tollPref = RC.tollAfterTrip; RC.tollAfterTrip = null; }
    if (S.tollPref !== want) { RC.tollAfterTrip = S.tollPref; S.tollPref = want; }
    var tollSay = want === "with" ? ", com portagens" : ", sem portagens";
    if (r.loop) {
      var KMH = { fast: 40, curvy: 34, dirt: 24 }, km = r.km || (r.min ? Math.round(KMH[r.style] * r.min / 60) : 20);
      say((r.style === "dirt" ? "Volta de terra" : r.style === "curvy" ? "Volta com curvas" : "Volta") + " de " + (r.min && !r.km ? Math.round(r.min) + " minutos" : km + " quilómetros") + (want === "with" ? tollSay : "") + ". A preparar.");
      RC.nav.active() && RC.nav.stop(true);
      RC.requestLoop(at, km, r.style, r.min && !r.km ? r.min * 60 : 0, { auto: true });
      return;
    }
    var d = RC.norm(r.dest);
    if (/^(casa|minha casa)$/.test(d) || /^(trabalho|escola)$/.test(d)) { var k = /casa/.test(d) ? "home" : "work"; say(k === "home" ? "A caminho de casa." : "A caminho do trabalho."); RC.favorites.goSlot(k); return; }
    var fav = RC.favorites.list().find(function (f) { return RC.norm(f.name) === d; });
    (fav ? Promise.resolve({ latlng: [fav.lat, fav.lon], label: fav.name }) : RC.geocodeSmart(r.dest)).then(function (g) {
      if (!g) { say("Não encontrei " + r.dest + "."); return; }
      var name = (g.label || r.dest).split(",")[0];
      say("Rota " + MODE_SAY[r.mode] + tollSay + " para " + name + ".");
      RC.requestRoute(at, g.latlng, name, r.mode, { auto: true });
    }).catch(function () { say("Não consegui procurar " + r.dest + "."); });
  }

  function match(list) {
    for (var i = 0; i < list.length; i++) {
      var t = RC.norm(list[i]);
      for (var j = 0; j < CMDS.length; j++) if (CMDS[j].re.test(t)) return CMDS[j].k;
    }
    return null;
  }

  // o sítio da categoria mais perto; a andar, só os que ficam à frente (±70° do teu rumo)
  function goNearest(cat, what) {
    var at = RC.state.lastLatLng;
    if (!at) { say("Ainda não tenho a tua posição."); return Promise.resolve(); }
    var moving = (RC.state.lastSpeedKmh || 0) > 15 && RC.state.lastGoodHeading != null;
    return RC.poi.searchCategory(cat).then(function (items) {
      var best = null;
      (items || []).forEach(function (it) {
        var d = RC.fastDist(at, [it.lat, it.lon]);
        if (d > 20000) return;
        if (moving && d > 300 && Math.abs(RC.angleDiff(RC.state.lastGoodHeading, RC.bearingOf(at, [it.lat, it.lon]))) > 70) return;
        if (!best || d < best.d) best = { lat: it.lat, lon: it.lon, name: it.name || what, d: d };
      });
      if (!best) { say("Não encontrei " + what + " perto."); return; }
      var wasNav = RC.nav.active();
      RC.nav.detour([best.lat, best.lon], best.name);
      if (!wasNav) say("A caminho de " + best.name + ", a " + RC.sayDist(Math.round(best.d / 100) * 100) + ".");
    }).catch(function () { say("Não consegui procurar " + what + "."); });
  }

  function left() {
    var p = RC.nav.progress();
    if (!p) { say("Não há nenhuma rota."); return; }
    var m = document.querySelectorAll("#status-pod .route-metric .n"), tm = m[1] ? m[1].textContent.replace(/\s+/g, "") : "", eta = m[2] ? m[2].textContent.trim() : "";
    var h = /(\d+)h(\d+)?/.exec(tm), mi = /(\d+)min/.exec(tm), time = "";
    if (h) time = h[1] + (h[1] === "1" ? " hora" : " horas") + (h[2] && +h[2] ? " e " + (+h[2]) + " minutos" : "");
    else if (mi) time = mi[1] + (mi[1] === "1" ? " minuto" : " minutos");
    say("Faltam " + RC.sayDist(Math.max(0, Math.round((p.total - p.along) / 100) * 100)) + (time ? ", cerca de " + time : "") +
      (/^\d\d?:\d\d$/.test(eta) ? ". Chegas às " + eta : "") + ".");
  }

  function run(list) {
    list = (list || []).filter(Boolean);
    if (answerAsk(list)) return;
    for (var i = 0; i < list.length; i++) { var ra = routeAsk(list[i]); if (ra) { if (RC.diag) RC.diag.ev("voz", [list[i], "rota"]); return goRoute(ra); } }
    var k = match(list);
    if (RC.diag) RC.diag.ev("voz", [list[0] || "", k || "?"]);
    // o botão e o "OK Google" do Cardo vêm os dois ter aqui: o que não é para a Rota Curva vai para a Google
    var android = window.RCAndroid && window.RCAndroid.assistant;
    if (android && (k === "google" || !k)) {
      say("Passo ao Google. Diz outra vez.");
      setTimeout(function () { window.RCAndroid.assistant(); }, 1600);
      return;
    }
    switch (k) {
      case "google": return say("O assistente da Google só se chama na app Android.");
      case "fuel": return goNearest("fuel", "uma bomba");
      case "cafe": return goNearest("cafe", "um café");
      case "market": return goNearest("market", "um supermercado");
      // o botão do Cardo já trouxe a app para a frente: mostra o mapa (fecha painéis e volta a seguir-te)
      case "map": RC.ui.closeAll(); RC.recenter(); return say("Mapa aberto.");
      case "refuel":
        RC.fuel.refuel();
        return say(RC.fuel.enabled() ? "Depósito cheio. Dá para " + Math.round(RC.fuel.capKm()) + " quilómetros." : "Depósito cheio. Para contar a autonomia, escreve o consumo e os litros nas Definições.");
      case "traffic": return say(RC.traffic ? RC.traffic.sayAhead() : "Não tenho informação de trânsito.");
      case "home": case "work":
        var f = RC.favorites.slot(k);
        if (!f) { say(k === "home" ? "Ainda não escolheste a Casa." : "Ainda não escolheste o Trabalho."); RC.favorites.goSlot(k); return; }
        say(k === "home" ? "A caminho de casa." : "A caminho do trabalho."); RC.favorites.goSlot(k); return;
      case "repeat": return say(RC.nav.nextSay() || RC.voiceLast || "Não há nada para repetir.");
      case "left": return left();
      case "police":
        RC.police.report(RC.state.lastLatLng, (RC.state.lastSpeedKmh || 0) >= 8 ? RC.state.lastGoodHeading : null);
        return say("Polícia marcada aqui.");
      case "weather":
        var w = RC.$("wx-body") && RC.$("wx-body").dataset.say;
        return say(w || "Ainda não tenho a meteorologia do caminho.");
      case "cancel":
        if (!RC.nav.active()) return say("Não há nenhuma rota.");
        RC.nav.stop(true); return say("Viagem terminada.");
    }
    say("Não percebi" + (list[0] ? " " + list[0] : "") + ". Podes dizer gasolina, atestei, café, supermercado, casa, trabalho, repete, quanto falta, trânsito, polícia, tempo ou cancelar.");
  }
  // códigos do reconhecimento do Android (o número vai no aviso escrito, para se perceber o que falhou)
  function fail(code) {
    var t = code === 6 || code === 7 ? "Não ouvi nada. Fala logo a seguir ao bip." :
      code === -1 ? "Este telemóvel não tem reconhecimento de voz." :
      code === 9 ? "Falta a licença do microfone." :
      code === 1 || code === 2 ? "Sem rede para perceber a voz. Instala o português sem rede no reconhecimento de voz da Google." :
      code === 12 || code === 13 ? "O reconhecimento de voz não tem português de Portugal instalado." :
      code === 3 ? "Não consegui abrir o microfone." :
      code === -2 ? "Não consegui abrir o assistente da Google." : "Não consegui ouvir.";
    say(t);
    RC.toast("🎙️ " + t + (code != null ? " (código " + code + ")" : ""), 5000);
  }
  function listening(on) { if (on) RC.toast("🎙️ A ouvir…", 4000); }

  // pedir para ouvir: app Android (microfone do capacete) ou o reconhecimento do Chrome
  function listen() {
    if (window.RCAndroid && window.RCAndroid.listen) { window.RCAndroid.listen(); return; }
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { RC.toast("Este navegador não tem reconhecimento de voz.", 3500); return; }
    var r = new SR(), done = false;
    r.lang = "pt-PT"; r.maxAlternatives = 5; r.interimResults = false;
    r.onresult = function (e) { done = true; var a = []; for (var i = 0; i < e.results[0].length; i++) a.push(e.results[0][i].transcript); run(a); };
    r.onerror = function (e) { if (!done) { done = true; fail(e.error === "no-speech" ? 6 : e.error === "not-allowed" ? 9 : 5); } };
    try { r.start(); listening(true); } catch (e) { fail(5); }
  }

  RC.voiceCmd = {
    run: run, fail: fail, listening: listening, listen: listen, _match: match, _route: routeAsk,
    init: function () {
      // manter o dedo no painel dos números (~0,6 s) → ouvir; o toque curto continua a abrir o menu
      var dash = document.querySelector(".hud-bottom"), timer = null, eat = false;
      if (!dash) return;
      var x0 = 0, y0 = 0;
      dash.addEventListener("pointerdown", function (e) {
        if (e.target.closest("button") || !e.isPrimary || document.hidden) return;
        clearTimeout(timer); x0 = e.clientX; y0 = e.clientY;
        timer = setTimeout(function () { timer = null; eat = true; setTimeout(function () { eat = false; }, 1500); if (RC.haptic) RC.haptic(); RC.voiceCmd.listen(); }, 600);
      });
      ["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) { dash.addEventListener(ev, function () { clearTimeout(timer); timer = null; }); });
      // o dedo mexeu (arrastar o mapa, o telemóvel a abanar no suporte): não é um "manter carregado"
      dash.addEventListener("pointermove", function (e) { if (timer && Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > 40) { clearTimeout(timer); timer = null; } });
      document.addEventListener("visibilitychange", function () { clearTimeout(timer); timer = null; });
      document.addEventListener("click", function (e) {
        if (eat && dash.contains(e.target)) { eat = false; e.stopPropagation(); e.preventDefault(); }
      }, true);
    }
  };
})(window.RC);
