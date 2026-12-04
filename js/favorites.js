/* favorites.js — sítios favoritos (casa, trabalho, …): botões na pesquisa, estrelas no mapa e lista nas definições. */
"use strict";
(function (RC) {
  var KEY = "motonav_favorites_v1";
  var favorites = RC.load(KEY, []); // [{id, name, lat, lon}]
  var layer = null;

  function save() { RC.save(KEY, favorites); renderAll(); }
  function findFor(dest) {
    if (!dest) return null;
    return favorites.find(function (f) { return Math.abs(f.lat - dest.latlng[0]) < 0.0005 && Math.abs(f.lon - dest.latlng[1]) < 0.0005; });
  }
  function go(f) { RC.ui.chooseDest([f.lat, f.lon], f.name); }

  function renderChips() {
    var el = RC.$("fav-chips");
    el.innerHTML = "";
    el.style.display = favorites.length ? "flex" : "none";
    favorites.forEach(function (f) {
      var b = document.createElement("button");
      b.textContent = "★ " + f.name;
      b.addEventListener("click", function () { go(f); });
      el.appendChild(b);
    });
  }
  function renderMarkers() {
    layer.clearLayers();
    favorites.forEach(function (f) {
      L.marker([f.lat, f.lon], { icon: L.divIcon({ className: "", html: '<div class="fav-pin">★</div>', iconSize: [30, 30], iconAnchor: [15, 28] }) })
        .bindTooltip(f.name, { direction: "top", offset: [0, -26] })
        .on("click", function () { go(f); })
        .addTo(layer);
    });
  }
  function renderList() {
    var el = RC.$("fav-list"), cnt = RC.$("fav-count");
    if (cnt) cnt.textContent = favorites.length ? favorites.length + (favorites.length === 1 ? " sítio" : " sítios") : "";
    if (!favorites.length) { el.innerHTML = '<div class="fav-list-empty">Ainda sem favoritos. Escolhe um local e toca em "☆ Favorito".</div>'; return; }
    el.innerHTML = "";
    favorites.forEach(function (f) {
      var row = document.createElement("div");
      row.className = "fav-list-item";
      row.innerHTML = '<span class="nm">★ ' + RC.escHtml(f.name) + "</span>";
      // tocar no nome: ir para lá. Mudar o nome: no lápis
      function rename() {
        var n = window.prompt("Novo nome para este favorito:", f.name);
        if (n && n.trim()) { f.name = n.trim(); save(); RC.toast("Nome alterado."); }
      }
      row.querySelector(".nm").addEventListener("click", function () { go(f); });
      var editBtn = document.createElement("button");
      editBtn.className = "del fav-edit"; editBtn.textContent = "✎"; editBtn.setAttribute("aria-label", "Mudar o nome");
      editBtn.addEventListener("click", rename);
      row.appendChild(editBtn);
      var goBtn = document.createElement("button");
      goBtn.className = "del"; goBtn.style.color = "var(--accent)"; goBtn.textContent = "➤";
      goBtn.addEventListener("click", function () { go(f); });
      var delBtn = document.createElement("button");
      delBtn.className = "del"; delBtn.textContent = "✕";
      delBtn.addEventListener("click", function () {
        if (!window.confirm('Remover "' + f.name + '" dos favoritos?')) return;
        favorites = favorites.filter(function (x) { return x.id !== f.id; });
        save();
      });
      row.appendChild(goBtn); row.appendChild(delBtn);
      el.appendChild(row);
    });
  }
  function renderAll() { renderChips(); renderMarkers(); renderList(); updateToggle(); }

  // estrela no painel do destino
  function updateToggle() {
    var fav = findFor(RC.ui && RC.ui.pending());
    RC.$("btn-fav-star").textContent = fav ? "★" : "☆";
    RC.$("btn-fav-toggle").style.color = fav ? "var(--warn)" : "var(--muted)";
  }
  function toggle() {
    var dest = RC.ui.pending();
    if (!dest) return;
    var existing = findFor(dest);
    if (existing) {
      favorites = favorites.filter(function (f) { return f.id !== existing.id; });
      RC.toast("Removido dos favoritos.");
    } else {
      var name = window.prompt("Nome para este favorito:", dest.label || "Local") || dest.label || "Local";
      favorites.push({ id: "f" + Date.now(), name: name, lat: dest.latlng[0], lon: dest.latlng[1] });
      RC.toast("Guardado nos favoritos.");
    }
    save();
  }

  // acrescenta (ou atualiza, se já existir no mesmo sítio) um favorito
  function add(name, latlng) {
    var ex = findFor({ latlng: latlng });
    if (ex) ex.name = name;
    else favorites.push({ id: "f" + Date.now(), name: name, lat: latlng[0], lon: latlng[1] });
    save();
  }

  RC.favorites = {
    add: add,
    init: function () {
      layer = L.layerGroup().addTo(RC.map);
      RC.$("btn-fav-toggle").addEventListener("click", toggle);
      renderAll();
    },
    updateToggle: updateToggle
  };
})(window.RC);
