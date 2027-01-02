/* reach.js — 🧭 Até onde chego (menu): a zona do mapa aonde chegas de mota a partir de onde estás
   (isócrona do Valhalla, Stadia primeiro): com o combustível que tens (autonomia − 10% de margem, até 200 km
   de estrada), em 30 min ou em 1 h. Pinta a zona e enquadra-a; "OK" tira-a do mapa. */
"use strict";
(function (RC) {
  var layer = null;

  function clear() { if (layer) { RC.map.removeLayer(layer); layer = null; } }
  function show(kind) {
    var here = RC.state.lastLatLng;
    if (!here) { RC.toast("Espera pela localização GPS."); return; }
    var contour, label;
    if (kind === "fuel") {
      var km = RC.fuel && RC.fuel.enabled() ? Math.floor(RC.fuel.left() * 0.9) : 0;
      if (km < 5) { RC.toast(RC.fuel && RC.fuel.enabled() ? "Com o que tens no depósito, convém abastecer já." : "⛽ Escreve nas Definições o consumo e os litros do depósito.", 4000); return; }
      km = Math.min(200, km);
      contour = { distance: km }; label = "⛽ Com o que tens no depósito (" + km + " km de estrada)";
    } else {
      contour = { time: kind }; label = "🕐 Em " + (kind >= 60 ? kind / 60 + " h" : kind + " min") + " de mota";
    }
    RC.ui.closeAll();
    RC.toast("A calcular até onde chegas…", 6000);
    var body = { locations: [{ lat: +here[0].toFixed(5), lon: +here[1].toFixed(5) }], costing: "motorcycle",
      costing_options: { motorcycle: { use_tolls: RC.settings.tollPref === "without" ? 0 : 0.5, use_trails: 0 } },
      contours: [contour], polygons: true, denoise: 0.4, generalize: 120 };
    RC.valhallaCall("isochrone", body).then(function (d) {
      var f = d && d.features && d.features.filter(function (x) { return x.geometry && /Polygon/.test(x.geometry.type); })[0];
      if (!f) throw new Error("sem zona");
      clear();
      layer = L.geoJSON(f, { interactive: false, style: { color: "#A994FF", weight: 3, opacity: 0.9, fillColor: "#A994FF", fillOpacity: 0.12 } }).addTo(RC.map);
      var before = RC.holdView();
      RC.fitTemporarily(layer.getBounds(), { padding: [40, 40] });
      RC.ask(label, [["OK", function () { clear(); RC.backToView(before); }]], 120000);
    }).catch(function () { RC.toast("Não consegui calcular a zona. Verifica a internet.", 4000); });
  }
  function open() {
    RC.ask("🧭 Até onde chego?", [["⛽ Depósito", function () { show("fuel"); }], ["30 min", function () { show(30); }], ["1 h", function () { show(60); }], ["✕"]], 30000);
  }

  RC.reach = {
    show: show, open: open, clear: clear,
    init: function () { RC.$("btn-reach").addEventListener("click", function () { RC.ui.closeAll(); open(); }); }
  };
})(window.RC);
