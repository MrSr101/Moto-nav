/* fuel.js — autonomia do depósito.
   Nas Definições dizes o consumo médio (L/100 km), quantos litros leva o depósito cheio e quantos tens agora
   (menu ☰ Viagem → "Atestei" põe os litros no máximo). Autonomia = litros que restam ÷ consumo × 100.
   A app soma os km que andas (GPS) e gasta os litros ao consumo médio; quando faltarem ~60, 30 e 15 km,
   quando faltarem ~60, 30 e 15 km, avisa por voz e diz onde fica a bomba mais próxima à frente
   (na rota, se houver; senão a mais perto na direção em que vais). Parado perto de uma bomba,
   pergunta se atestaste. */
"use strict";
(function (RC) {
  var S = RC.settings, KEY = "motonav_fuel_v1";
  var st = RC.load(KEY, { km: 0, warned: [] });
  var prev = null, stopSince = 0, askedHere = null, lastSave = 0;

  function num(v) { v = parseFloat(String(v == null ? "" : v).replace(",", ".")); return isFinite(v) && v > 0 ? v : 0; }
  function avg() { return num(S.fuelAvg); }      // L/100 km
  function cap() { return num(S.tankL); }        // litros com o depósito cheio
  function on() { return avg() > 0 && cap() > 0; }
  function capKm() { return on() ? cap() / avg() * 100 : 0; }
  // litros que restam: os que havia na última referência (atestei / escreveste) menos os km andados desde então
  function liters() { return Math.max(0, (st.L0 != null ? st.L0 : cap()) - st.km * avg() / 100); }
  function left() { return on() ? liters() / avg() * 100 : 0; }
  function save() { RC.save(KEY, st); }
  function fmtL(l) { return (Math.round(l * 10) / 10).toString().replace(".", ","); }

  function refuel() {
    st = { km: 0, L0: cap(), warned: [], lastPos: st.lastPos, lastT: st.lastT }; save();
    RC.toast(on() ? "⛽ Depósito cheio (" + fmtL(cap()) + " L) — autonomia de " + Math.round(capKm()) + " km" : "⛽ Escreve nas Definições o consumo e os litros do depósito.", 4000);
    RC.fuel.render();
  }

  // bomba mais próxima à frente: { name, dist } ou null
  function nextStation(latlng) {
    var prog = RC.nav.progress(), maxKm = Math.max(5, left() + 10);
    return RC.poi.rowsNear(latlng, 2).then(function (rows) {
      var fuel = rows.filter(function (r) { return r.type === "amenity=fuel"; });
      if (!fuel.length) return null;
      if (prog) {
        // na rota: bombas a menos de 250 m do caminho que falta
        var ahead = [], k = 0;
        while (k < prog.cum.length - 1 && prog.cum[k] < prog.along) k++;
        var rest = prog.coords.slice(k), P = RC.resample(rest, 50), grid = RC.SpatialGrid(P, 260), best = null;
        fuel.forEach(function (r) {
          var h = grid.near([r.lat, r.lon], 250);
          if (h) ahead.push({ r: r, dist: h.i * 50 + h.d });
        });
        ahead.forEach(function (a) { if (a.dist / 1000 <= maxKm && (!best || a.dist < best.dist)) best = a; });
        if (best) return { name: best.r.name || best.r.brand || "bomba", dist: best.dist, onRoute: true };
      }
      // sem rota: a mais perto, preferindo as que ficam à frente
      var h0 = RC.state.lastGoodHeading, cand = null;
      fuel.forEach(function (r) {
        var d = RC.fastDist(latlng, [r.lat, r.lon]);
        if (h0 !== null && Math.abs(RC.angleDiff(h0, RC.bearingOf(latlng, [r.lat, r.lon]))) > 100) d *= 2.5;
        if (!cand || d < cand.score) cand = { r: r, score: d, dist: RC.fastDist(latlng, [r.lat, r.lon]) };
      });
      return cand ? { name: cand.r.name || cand.r.brand || "bomba", dist: cand.dist, onRoute: false } : null;
    }).catch(function () { return null; });
  }

  function warn(latlng, level) {
    nextStation(latlng).then(function (b) {
      var msg = "Restam mais ou menos " + Math.round(left()) + " quilómetros de autonomia.";
      if (b) msg += " A bomba mais próxima" + (b.onRoute ? " na rota" : "") + " fica a " + RC.sayDist(b.dist) + ", " + b.name + ".";
      else msg += " Não encontrei bombas por perto.";
      RC.speak(msg, { urgent: level <= 15 });
      RC.toast("⛽ " + Math.round(left()) + " km de autonomia" + (b ? " · bomba a " + RC.fmtDist(b.dist) : ""), 6000);
    });
  }

  /* Os km feitos desde que atestaste ficam guardados no telemóvel e só voltam a zero quando dizes
     que atestaste. Conta também os buracos de GPS (ecrã desligado, túnel): se o salto for possível
     a andar (< 160 km/h), soma a distância em linha reta + 20% (as estradas não são retas). */
  var asked = false;
  function onPosition(latlng, kmh, acc) {
    if (!on() || acc > 35) return;
    var now = Date.now();
    if (!prev && st.lastPos && !asked) {
      // app aberta noutro sítio: andaste sem a app? pergunta antes de descontar
      asked = true;
      var gap = RC.fastDist(st.lastPos, latlng) * 1.2 / 1000;
      // andaste com a app fechada: conta logo (mesmo sem viagem) e deixa anular, se foi de carro, por exemplo
      if (gap > 2 && gap < 400) {
        st.km += gap; save(); RC.fuel.render();
        RC.ask("⛽ Contei ~" + Math.round(gap) + " km que andaste com a app fechada · faltam ~" + Math.round(left()) + " km", [
          ["OK"], ["Não contar", function () { st.km = Math.max(0, st.km - gap); save(); RC.fuel.render(); }]], 12000);
      }
    }
    if (prev) {
      var d = RC.fastDist(prev.p, latlng), dt = Math.max(1, (now - prev.t) / 1000);
      if (d < 600) { if (kmh > 3 || d > 30) st.km += d / 1000; }
      else if (d / dt * 3.6 < 160) st.km += d * 1.2 / 1000;
    }
    prev = { p: latlng, t: now };
    st.lastPos = latlng; st.lastT = now;
    if (now - lastSave > 10000) { save(); lastSave = now; }

    [60, 30, 15].forEach(function (lvl) {
      if (on() && left() <= lvl && left() > 0 && st.warned.indexOf(lvl) === -1 && capKm() > lvl * 1.5) {
        st.warned.push(lvl); save(); warn(latlng, lvl);
      }
    });

    // parado mais de um minuto junto a uma bomba: pergunta se atestou
    if (kmh < 3) {
      if (!stopSince) stopSince = Date.now();
      if (Date.now() - stopSince > 60000 && st.km > 20 && (!askedHere || RC.fastDist(askedHere, latlng) > 300)) {
        askedHere = latlng;
        RC.poi.rowsNear(latlng, 0).then(function (rows) {
          var near = rows.some(function (r) { return r.type === "amenity=fuel" && RC.fastDist(latlng, [r.lat, r.lon]) < 70; });
          if (near) RC.ask("⛽ Atestaste o depósito?", [["Sim, atestei", refuel], ["Não"]], 60000);
        });
      }
    } else stopSince = 0;
  }

  RC.fuel = {
    onPosition: onPosition, refuel: refuel, left: left, enabled: on, liters: liters, capKm: capKm,
    setUsed: function (km) { st.km = km; st.L0 = cap(); st.warned = []; save(); RC.fuel.render(); },
    render: function () {
      var el = RC.$("fuel-status");
      if (!el) return;
      el.textContent = on() ? "~" + Math.round(left()) + " km · " + fmtL(liters()) + " L" : "";
      var li = RC.$("tank-now"); if (li && document.activeElement !== li) li.value = on() ? fmtL(liters()) : "";
    },
    init: function () {
      // guarda já ao sair da app (não espera pelos 10 s)
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") save(); });
      window.addEventListener("pagehide", save);
      var avgInp = RC.$("fuel-avg"), capInp = RC.$("tank-l"), nowInp = RC.$("tank-now");
      avgInp.value = S.fuelAvg ? String(S.fuelAvg).replace(".", ",") : "";
      capInp.value = S.tankL ? String(S.tankL).replace(".", ",") : "";
      function changed() { RC.saveSettings(); RC.fuel.render(); }
      avgInp.addEventListener("change", function () { S.fuelAvg = num(avgInp.value); changed(); });
      capInp.addEventListener("change", function () {
        var had = cap(); S.tankL = num(capInp.value);
        if (!had && S.tankL && st.L0 == null) st.L0 = S.tankL; // primeira vez: assume cheio até dizeres outra coisa
        save(); changed();
      });
      // litros que tens agora (corrigir à mão)
      nowInp.addEventListener("change", function () {
        var v = parseFloat(String(nowInp.value).replace(",", "."));
        if (!(v >= 0)) return;
        st.L0 = Math.min(v, cap() || v); st.km = 0; st.warned = []; save(); RC.fuel.render();
        if (on()) RC.toast("⛽ " + fmtL(st.L0) + " L — autonomia de ~" + Math.round(left()) + " km", 3000);
      });
      RC.fuel.render();
    }
  };
})(window.RC);
