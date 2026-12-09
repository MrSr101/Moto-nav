/* offline.js — usar a app sem rede.
   Tudo o que vês no mapa fica guardado sozinho (sw.js). Aqui: "Guardar mapa" descarrega de uma vez
   o mapa à volta da rota ativa (ou da zona que estás a ver), mais os locais, as estradas de terra e as
   curvas dessa zona. Sem rede, a navegação continua na rota já calculada (só não dá para recalcular).
   O número de quadrados é limitado para não abusar dos servidores gratuitos de mapas. */
"use strict";
(function (RC) {
  var MAX = 3000, busy = false;

  function tileXY(lat, lon, z) {
    var n = Math.pow(2, z), r = RC.toRad(lat);
    return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)];
  }

  // quadrados ao longo de uma linha: zooms baixos com uma margem, zooms altos só o corredor
  function routeTiles(coords, zMax) {
    var set = {}, list = [];
    for (var z = 9; z <= zMax; z++) {
      var step = 40075000 * Math.cos(RC.toRad(coords[0][0])) / Math.pow(2, z) / 2; // meio quadrado
      var ring = z <= 13 ? 1 : 0;
      RC.resample(coords, Math.max(20, step)).forEach(function (p) {
        var t = tileXY(p[0], p[1], z);
        for (var dx = -ring; dx <= ring; dx++) for (var dy = -ring; dy <= ring; dy++) {
          var k = z + "/" + (t[0] + dx) + "/" + (t[1] + dy);
          if (!set[k]) { set[k] = 1; list.push([z, t[0] + dx, t[1] + dy]); }
        }
      });
    }
    return list;
  }
  function areaTiles(bounds, zMax) {
    var list = [];
    for (var z = 9; z <= zMax; z++) {
      var a = tileXY(bounds.getNorth(), bounds.getWest(), z), b = tileXY(bounds.getSouth(), bounds.getEast(), z);
      for (var x = a[0]; x <= b[0]; x++) for (var y = a[1]; y <= b[1]; y++) list.push([z, x, y]);
    }
    return list;
  }

  // zonas da base de dados por onde a linha passa
  function dataFiles(points) {
    return RC.poi.index().then(function (idx) {
      if (!idx) return [];
      var keys = {};
      points.forEach(function (p) {
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++)
          keys[(Math.floor(p[0] / idx.tile) + dy) + "_" + (Math.floor(p[1] / idx.tile) + dx)] = 1;
      });
      var files = ["data/index.json", "data/radars.json"];
      Object.keys(keys).forEach(function (k) {
        if (idx.tiles[k]) files.push("data/poi/" + k + ".json");
        if (idx.unpaved && idx.unpaved[k]) files.push("data/unpaved/" + k + ".json");
        if (idx.curvy && idx.curvy[k]) files.push("data/curvy/" + k + ".json");
      });
      return files;
    });
  }

  // descarrega 4 de cada vez (o service worker guarda cada resposta)
  function run(urls, label, quiet) {
    var finished = 0, failed = 0, i = 0, total = urls.length;
    return new Promise(function (resolve) {
      if (!total) return resolve(0);
      function next() {
        if (i >= total) return;
        var u = urls[i++];
        fetch(u, { mode: "cors", credentials: "omit" }).then(function (r) { if (!r.ok) failed++; }, function () { failed++; }).then(function () {
          finished++;
          if (!quiet && finished % 25 === 0) RC.toast("🗺️ " + label + "… " + Math.round(finished / total * 100) + "%", 4000);
          if (finished === total) resolve(failed); else setTimeout(next, 40);
        });
      }
      for (var k = 0; k < 4; k++) next();
    });
  }

  function save(quiet) {
    quiet = quiet === true;
    if (busy) { if (!quiet) RC.toast("Já estou a guardar o mapa."); return; }
    if (!navigator.onLine) { if (!quiet) RC.toast("Precisas de rede para guardar o mapa."); return; }
    var prog = RC.nav.progress(), zMax = Math.min(16, RC.tileMaxZoom()), tiles, pts, label;
    if (prog) {
      var k = 0; while (k < prog.cum.length - 1 && prog.cum[k] < prog.along) k++;
      pts = prog.coords.slice(k);
      tiles = routeTiles(pts, zMax);
      while (tiles.length > MAX && zMax > 13) tiles = routeTiles(pts, --zMax);
      label = "A guardar o mapa da rota";
    } else {
      var b = RC.map.getBounds(), z0 = RC.map.getZoom();
      zMax = Math.min(zMax, Math.max(13, Math.round(z0) + 3));
      tiles = areaTiles(b, zMax);
      while (tiles.length > MAX && zMax > 10) tiles = areaTiles(b, --zMax);
      pts = [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()], [b.getCenter().lat, b.getCenter().lng]];
      label = "A guardar o mapa desta zona";
    }
    if (tiles.length > MAX) { if (!quiet) RC.toast("Zona demasiado grande — aproxima o mapa e tenta de novo."); return; }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    busy = true;
    if (!quiet) RC.toast("🗺️ " + label + " (" + tiles.length + " quadrados)…", 4000);
    RC.offline.lastCount = tiles.length;
    dataFiles(pts).then(function (files) {
      var urls = tiles.map(function (t) { return RC.tileUrl(t[0], t[1], t[2]); }).concat(files);
      return run(urls, label, quiet);
    }).then(function (failed) {
      busy = false;
      if (quiet) { if (failed < tiles.length * 0.5) RC.toast("🗺️ Mapa da rota guardado (funciona sem rede).", 3000); return; }
      if (failed > tiles.length * 0.5)
        return RC.toast("🗺️ Este estilo de mapa não deixa guardar quadrados. Em Definições → Estilo do mapa escolhe \"Ruas\" ou \"Relevo\" e guarda outra vez.", 9000);
      RC.toast(failed ? "🗺️ Mapa guardado, mas " + failed + " partes falharam. Podes tentar outra vez." : "🗺️ Mapa guardado — já dá para usar sem rede.", 6000);
    }, function () { busy = false; });
  }

  /* Guardar automático: ao começar uma rota, guarda sozinho (em fundo, sem avisos pelo meio) o mapa ao
     longo dela, no estilo que estás a usar. Por omissão só no Wi-Fi (para não gastar os dados móveis);
     nas Definições: "Sempre" ou "Não". */
  function auto() {
    var m = RC.settings.autoSave || "wifi", c = navigator.connection || {};
    if (m === "off" || !RC.nav.progress()) return false;
    if (m === "wifi" && (c.type === "cellular" || c.saveData)) return false;
    save(true);
    return true;
  }
  RC.offline = {
    save: save, auto: auto, tileXY: tileXY, routeTiles: routeTiles,
    init: function () {
      function badge() { document.body.classList.toggle("offline", !navigator.onLine); }
      window.addEventListener("online", badge); window.addEventListener("offline", function () {
        badge(); RC.toast("Sem rede — o mapa guardado continua a funcionar. A rota não pode ser recalculada até voltar a rede.", 6000);
      });
      badge();
    }
  };
})(window.RC);
