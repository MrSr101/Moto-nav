/* offmap.js — mapa de TODO Portugal sem rede, sem fazer nada.
   O GitHub gera todos os meses um mapa vetorial de Portugal (continente, Madeira e Açores; ver o workflow
   "dados.yml"), dividido em bocados de 40 MB num ramo à parte do repositório. Ao abrir a app, ela
   descarrega esses bocados sozinha (no Wi-Fi; nos dados móveis pergunta uma vez) e guarda-os no telemóvel.
   Depois, sempre que não houver rede ou os mapas da internet falharem, desenha este mapa por baixo, e
   também o podes escolher em Definições → Estilo do mapa → "Sem rede".
   Bibliotecas: pmtiles (lê o ficheiro aos bocados) e protomaps-leaflet (desenha), carregadas só quando é preciso. */
"use strict";
(function (RC) {
  var S = RC.settings;
  var LIBS = ["https://unpkg.com/pmtiles@4.5.0/dist/pmtiles.js", "https://unpkg.com/protomaps-leaflet@5.1.0/dist/protomaps-leaflet.js"];
  var info = null, ready = false, busy = false, done = 0, layer = null, blobs = {}, libsP = null;

  function mb(b) { return Math.round(b / 1048576); }
  function part(i) { return info.build + ":" + i; }
  function url(i) { return "https://raw.githubusercontent.com/" + info.repo + "/" + info.sha + "/pt.pmtiles." + (i < 10 ? "0" : "") + i; }

  function status() {
    var t;
    if (!info) t = "Mapa de Portugal sem rede: ainda a ser preparado.";
    else if (ready) t = "🗺️ Mapa de Portugal guardado no telemóvel (" + mb(info.size) + " MB, " + info.build.slice(6, 8) + "/" + info.build.slice(4, 6) + "/" + info.build.slice(0, 4) + "). Funciona sem rede.";
    else if (busy) t = "🗺️ A descarregar o mapa de Portugal… " + Math.round(done / info.chunks * 100) + "%";
    else t = "🗺️ Mapa de Portugal sem rede: por descarregar (" + mb(info.size) + " MB).";
    var el = RC.$("offmap-status"); if (el) el.textContent = t;
    var tile = RC.$("btn-offline"); if (tile) tile.textContent = "🗺️ " + (ready ? "Mapa sem rede: pronto" : busy ? "Mapa sem rede: " + Math.round(done / info.chunks * 100) + "%" : "Descarregar mapa sem rede");
    return t;
  }

  function loadLibs() {
    if (!libsP) libsP = LIBS.reduce(function (p, src) {
      return p.then(function () {
        return new Promise(function (res, rej) {
          var s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = function () { libsP = null; rej(new Error("biblioteca do mapa")); };
          document.head.appendChild(s);
        });
      });
    }, Promise.resolve());
    return libsP;
  }

  /* ---------- Descarga (retoma onde ficou) ---------- */
  function download(force) {
    if (!info || ready || busy) return;
    var c = navigator.connection;
    if (!force && c && (c.type === "cellular" || c.saveData) && !S.mapCellOk) {
      RC.ask("🗺️ Descarregar o mapa de Portugal (" + mb(info.size) + " MB) para usar sem rede?", [
        ["Agora", function () { S.mapCellOk = true; RC.saveSettings(); download(true); }], ["Só no Wi-Fi"]], 30000);
      return;
    }
    busy = true;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    RC.db.keys("map").then(function (keys) {
      var have = {};
      keys.forEach(function (k) { have[k] = 1; });
      // apaga bocados de versões antigas
      keys.forEach(function (k) { if (String(k).split(":")[0] !== info.build) RC.db.del("map", k); });
      var i = 0;
      done = Object.keys(have).filter(function (k) { return k.split(":")[0] === info.build; }).length;
      function next() {
        if (i >= info.chunks) return finish();
        var k = part(i), idx = i++;
        if (have[k]) return next();
        return fetch(url(idx)).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); })
          .then(function (b) { return RC.db.set("map", k, b); })
          .then(function () { done++; status(); return next(); });
      }
      return next();
    }).catch(function () {
      busy = false; status();
      setTimeout(function () { if (navigator.onLine) download(); }, 120000); // tenta outra vez mais tarde
    });
  }
  function finish() {
    busy = false; ready = true;
    RC.save("motonav_offmap", info.build);
    status();
    loadLibs().catch(function () {}); // fica guardada para quando não houver rede
    RC.toast("🗺️ Mapa de Portugal guardado — já funciona sem rede.", 5000);
    update();
    prefetchData();
  }
  /* Também guarda a base de dados toda (locais, radares, limites, terra, curvas: ~16 MB), para a pesquisa
     e os avisos funcionarem sem rede. Uma vez por cada atualização dos dados. */
  function prefetchData() {
    RC.poi.index().then(function (idx) {
      if (!idx || RC.load("motonav_dataprefetch", "") === idx.built) return;
      var files = ["data/radars.json"].concat(idx.tollpts ? ["data/toll/points.json"] : []);
      [["tiles", "poi"], ["unpaved", "unpaved"], ["curvy", "curvy"], ["speed", "speed"], ["toll", "toll"]].forEach(function (g) {
        Object.keys(idx[g[0]] || {}).forEach(function (k) { files.push("data/" + g[1] + "/" + k + ".json"); });
      });
      var i = 0, fails = 0;
      function next() {
        if (i >= files.length) { if (!fails) RC.save("motonav_dataprefetch", idx.built); return; }
        fetch(files[i++]).then(function (r) { if (!r.ok) fails++; }, function () { fails++; }).then(function () { setTimeout(next, 30); });
      }
      next();
    });
  }

  /* ---------- Leitura: o ficheiro é lido aos bocados, diretamente do telemóvel ---------- */
  var source = {
    getKey: function () { return "pt-" + (info ? info.build : ""); },
    getBytes: function (offset, length) {
      // como num pedido por partes à internet: o que passar do fim do ficheiro simplesmente não vem
      var C = info.chunk, end0 = Math.min(offset + length, info.size), i0 = Math.floor(offset / C), i1 = Math.floor((end0 - 1) / C), jobs = [];
      length = end0 - offset;
      for (var i = i0; i <= i1; i++) {
        (function (i) {
          jobs.push((blobs[i] ? Promise.resolve(blobs[i]) : RC.db.get("map", part(i)).then(function (b) { blobs[i] = b; return b; })).then(function (b) {
            if (!b) throw new Error("mapa incompleto");
            var start = Math.max(offset, i * C) - i * C, end = Math.min(offset + length, (i + 1) * C) - i * C;
            return b.slice(start, end);
          }));
        })(i);
      }
      return Promise.all(jobs).then(function (parts) { return new Blob(parts).arrayBuffer(); }).then(function (data) { return { data: data }; });
    }
  };

  // mostrar o mapa guardado? sem rede, mapas da internet a falhar, ou escolhido nas Definições
  function wanted() { return ready && (S.mapStyle === "pt" || !navigator.onLine || (RC.tilesFailing && RC.tilesFailing())); }
  function update() {
    if (wanted() && !layer) {
      loadLibs().then(function () {
        if (layer || !wanted()) return;
        layer = window.protomapsL.leafletLayer({ url: new window.pmtiles.PMTiles(source), flavor: "light", lang: "pt", maxDataZoom: info.maxzoom || 14, zIndex: 0 });
        layer.addTo(RC.map);
      }).catch(function () {});
    } else if (!wanted() && layer) {
      RC.map.removeLayer(layer); layer = null;
    }
  }

  RC.offmap = {
    status: status, download: download, update: update, ready: function () { return ready; }, source: source,
    menu: function () {
      if (ready) { RC.toast(status(), 6000); return; }
      if (!info) { RC.toast("O mapa de Portugal ainda está a ser preparado no servidor. Tenta mais logo.", 5000); return; }
      if (busy) { RC.toast(status(), 4000); return; }
      download(true);
    },
    init: function () {
      window.addEventListener("online", update);
      window.addEventListener("offline", update);
      setInterval(update, 10000);
      // só começa uns segundos depois de abrir, para não atrasar o arranque
      setTimeout(function () {
        RC.fetchJson("data/map.json", null, 10000).then(function (d) {
          info = d;
          return RC.db.keys("map").then(function (keys) {
            var n = keys.filter(function (k) { return String(k).split(":")[0] === d.build; }).length;
            ready = n >= d.chunks;
            status();
            if (ready && S.mapStyle === "pt") RC.setMapStyle("pt"); else update();
            if (!ready) download(); else prefetchData();
          });
        }).catch(function () { status(); });
      }, 4000);
    }
  };
})(window.RC);
