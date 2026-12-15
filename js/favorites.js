/* favorites.js — sítios favoritos (casa, trabalho, …): botões na pesquisa, estrelas no mapa e lista nas definições. */
"use strict";
(function (RC) {
  var KEY = "motonav_favorites_v1";
  var favorites = RC.load(KEY, []); // [{id, name, lat, lon}]
  var layer = null;

  function save() { RC.save(KEY, favorites); renderAll(); }

  /* Símbolo de cada favorito: escolhido por ti (toque no símbolo na lista) ou adivinhado pelo nome. */
  var SYMBOLS = ["★", "🏠", "🏡", "💼", "🏢", "🎓", "📚", "🏫", "❤️", "👥", "🥊", "🏋️", "⚽", "💅", "💈", "⛽", "🔧", "🏍️", "🛵",
    "☕", "🍴", "🍕", "🍺", "🛒", "🏪", "💊", "🏥", "🦷", "👓", "🐶", "🏦", "⛪", "🅿️", "🏖️", "⛰️", "🌲", "🏞️", "🏰", "🎣",
    "🚉", "✈️", "📍"];
  // pela ordem: o primeiro que bater ganha (mais específico primeiro)
  var GUESS = [
    [/casa (de ferias|da praia|da aldeia|do campo|da serra|dos avos)|segunda casa|quinta|aldeia|monte\b|retiro/, "🏡"],
    [/\b(casa|home|lar)\b/, "🏠"],
    [/boxe|box\b|muay|kickbox|jiu|mma|luta|artes marciais|ginasio|\bgym\b/, "🥊"], [/fitness|crossfit|treino|academia|musculacao/, "🏋️"],
    [/escola basica|\beb\b|\beb ?[0-9]|primaria|basica|jardim de infancia|infantario|creche/, "📚"],
    [/escola secundaria|\bes\b|liceu|colegio/, "🏫"],
    [/facul|univers|essl|estesl|instituto|politecnico|\bise|\bfc\b|\bist\b|aulas?\b|escola/, "🎓"],
    [/estetica|beleza|unhas|manicure|spa\b|depila|cabeleireir|salao/, "💅"], [/barbe/, "💈"],
    [/escritorio|empresa|office|sede\b/, "🏢"], [/trabalh|emprego/, "💼"],
    [/\b(mae|pai|avo|avos|tia|tio|familia|namorad|sogr|irma|primo|prima)/, "❤️"], [/amig|malta|grupo/, "👥"],
    [/futebol|campo de jogos|estadio|pavilhao|padel|tenis/, "⚽"],
    [/bomba|combust|gasolin|galp|repsol|\bbp\b|cepsa|prio|shell/, "⛽"], [/oficina|mecanic|pneu|revis|inspe/, "🔧"],
    [/scooter|lambreta|\bvespa/, "🛵"], [/\bmota|moto|cfmoto|stand|concession/, "🏍️"],
    [/pizza/, "🍕"], [/\bbar\b|cervej|pub\b|tasca/, "🍺"], [/cafe|pastelar|padaria/, "☕"], [/restaur|almoc|jantar|churrasq|marisq/, "🍴"],
    [/super|mercado|continente|pingo|lidl|intermarch|aldi|minipreco|shopping/, "🛒"], [/loja|mercearia/, "🏪"],
    [/farmac/, "💊"], [/dentist|clinica dentaria/, "🦷"], [/otica|oculos/, "👓"], [/veterin|\bvet\b/, "🐶"],
    [/hospital|clinic|centro de saude|urgencia/, "🏥"], [/banco|multibanco|\batm\b/, "🏦"], [/igreja|capela|santuario|mosteiro/, "⛪"],
    [/estacionamento|parque de estac|garagem/, "🅿️"], [/praia|mar\b|costa/, "🏖️"], [/castelo|forte\b|palacio/, "🏰"],
    [/pesca|barragem|albufeira|lagoa|rio\b/, "🎣"], [/estacao|comboio|metro\b|cp\b/, "🚉"], [/aeroporto/, "✈️"],
    [/serra|miradouro|alto\b|pico|cabo da roca/, "⛰️"], [/cascata|parque natural|vale\b/, "🏞️"], [/mata|floresta|parque|trilho|pinhal/, "🌲"]
  ];
  function iconOf(f) {
    if (f.icon) return f.icon;
    var n = RC.norm(f.name || "");
    for (var i = 0; i < GUESS.length; i++) if (GUESS[i][0].test(n)) return GUESS[i][1];
    return "★";
  }
  RC.favIcon = iconOf;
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
      b.textContent = iconOf(f) + " " + f.name;
      b.addEventListener("click", function () { go(f); });
      el.appendChild(b);
    });
  }
  function renderMarkers() {
    layer.clearLayers();
    favorites.forEach(function (f) {
      var ic = iconOf(f);
      L.marker([f.lat, f.lon], { icon: L.divIcon({ className: "", html: '<div class="fav-pin' + (ic === "★" ? " star" : "") + '"><span>' + RC.escHtml(ic) + "</span></div>", iconSize: [24, 24], iconAnchor: [12, 12] }) })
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
      row.innerHTML = '<button class="fav-sym" aria-label="Símbolo, ordem e Casa">' + RC.escHtml(iconOf(f)) + '</button><span class="nm">' + RC.escHtml(f.name) +
        (isHome(f) ? ' <small class="fav-home">Casa</small>' : "") + (isSlot("work", f) ? ' <small class="fav-home">Trabalho</small>' : "") + "</span>";
      // tocar no símbolo: escolher outro
      row.querySelector(".fav-sym").addEventListener("click", function () {
        var open = row.nextSibling && row.nextSibling.classList && row.nextSibling.classList.contains("fav-sym-pick");
        el.querySelectorAll(".fav-sym-pick").forEach(function (x) { x.remove(); });
        if (open) return;
        var pick = document.createElement("div");
        pick.className = "fav-sym-pick";
        SYMBOLS.forEach(function (sy) {
          var b = document.createElement("button");
          b.textContent = sy;
          if (sy === iconOf(f)) b.className = "on";
          b.addEventListener("click", function () { f.icon = sy; save(); RC.toast("Símbolo alterado."); });
          pick.appendChild(b);
        });
        // mais opções: mudar a ordem (a mesma nos atalhos) e escolher qual é a Casa (menu 🏠 Casa)
        var idx = favorites.indexOf(f), more = document.createElement("div");
        more.className = "fav-more";
        [["↑ Subir", idx > 0, function () { favorites.splice(idx, 1); favorites.splice(idx - 1, 0, f); }],
         ["↓ Descer", idx < favorites.length - 1, function () { favorites.splice(idx, 1); favorites.splice(idx + 1, 0, f); }],
         [isHome(f) ? "🏠 É a Casa" : "🏠 Casa", !isHome(f), function () { setHome(f); }],
         [isSlot("work", f) ? "💼 É o Trabalho" : "💼 Trabalho", !isSlot("work", f), function () { setSlot("work", f); }]].forEach(function (o) {
          var b = document.createElement("button");
          b.textContent = o[0]; b.disabled = !o[1];
          // o painel fica aberto (podes subir ou descer várias vezes seguidas)
          b.addEventListener("click", function () { o[2](); reopenId = f.id; save(); });
          more.appendChild(b);
        });
        pick.appendChild(more);
        row.parentNode.insertBefore(pick, row.nextSibling);
      });
      // tocar no nome: ir para lá. Mudar o nome: no lápis
      function rename() {
        RC.prompt("Nome do favorito", f.name).then(function (n) {
          if (n && n.trim()) { f.name = n.trim(); save(); RC.toast("Nome alterado."); }
        });
      }
      // a escolher a Casa (menu 🏠 Casa sem casa definida): tocar no nome escolhe-a e vai para lá
      row.querySelector(".nm").addEventListener("click", function () {
        if (choosing) {
          var k = choosing; choosing = null; setSlot(k, f); save();
          RC.toast(SLOT[k].emoji + " " + SLOT[k].name + ": " + f.name, 2500); RC.ui.closeAll(); goSlot(k); return;
        }
        go(f);
      });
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
        RC.confirm('Remover "' + f.name + '" dos favoritos?', { ok: "Remover", danger: true }).then(function (ok) {
          if (!ok) return;
          favorites = favorites.filter(function (x) { return x.id !== f.id; });
          save();
        });
      });
      row.appendChild(goBtn); row.appendChild(delBtn);
      el.appendChild(row);
    });
    if (reopenId) { var again = reopenId; reopenId = null; var rows = el.querySelectorAll(".fav-list-item"); favorites.forEach(function (f, k) { if (f.id === again && rows[k]) rows[k].querySelector(".fav-sym").click(); }); }
  }
  /* Casa e Trabalho/Escola (menu): o favorito que escolheste (settings.homeFavId / workFavId); sem escolha, o
     único com o símbolo 🏠 (ou 💼/🎓/🏫). Com mais de um, ou nenhum, pergunta qual é. */
  var SLOT = { home: { key: "homeFavId", icons: ["🏠"], name: "Casa", emoji: "🏠" },
               work: { key: "workFavId", icons: ["💼", "🎓", "🏫", "🏢"], name: "Trabalho/Escola", emoji: "💼" } };
  var choosing = null, reopenId = null;
  function slotFav(k) {
    var s = SLOT[k], h = favorites.filter(function (f) { return f.id === RC.settings[s.key]; })[0];
    if (h) return h;
    var c = favorites.filter(function (f) { return s.icons.indexOf(iconOf(f)) !== -1; });
    return c.length === 1 ? c[0] : null;
  }
  function home() { return slotFav("home"); }
  function isSlot(k, f) { var h = slotFav(k); return !!h && h.id === f.id; }
  function isHome(f) { return isSlot("home", f); }
  function setSlot(k, f) { RC.settings[SLOT[k].key] = f.id; RC.saveSettings(); }
  function setHome(f) { setSlot("home", f); }
  function chooseSlot(k) {
    if (!favorites.length) { RC.toast("Guarda primeiro esse sítio nos favoritos (☆ Favorito).", 4000); return; }
    choosing = k;
    RC.ui.closeAll(); RC.ui.open("fav-sheet"); renderList();
    RC.toast(SLOT[k].emoji + " Toca no favorito que é " + (k === "home" ? "a tua casa." : "o teu trabalho/escola."), 5000);
  }
  function chooseHome() { chooseSlot("home"); }
  function goSlot(k) {
    var h = slotFav(k);
    if (!h) { chooseSlot(k); return; }
    if (!RC.state.lastLatLng) { RC.toast("Espera pela localização GPS."); return; }
    RC.ui.closeAll();
    RC.requestRoute(RC.state.lastLatLng, [h.lat, h.lon], h.name || SLOT[k].name, RC.settings.lastMode || "fast", { auto: true });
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
      save();
    } else {
      RC.prompt("Nome do favorito", dest.label || "Local").then(function (name) {
        if (name === null) return;
        favorites.push({ id: "f" + Date.now(), name: name.trim() || dest.label || "Local", lat: dest.latlng[0], lon: dest.latlng[1] });
        RC.toast("Guardado nos favoritos.");
        save();
      });
    }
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
    home: home, chooseHome: chooseHome, slot: slotFav, goSlot: goSlot, chooseSlot: chooseSlot, list: function () { return favorites.slice(); },
    init: function () {
      layer = L.layerGroup().addTo(RC.map);
      RC.$("btn-fav-toggle").addEventListener("click", toggle);
      renderAll();
    },
    updateToggle: updateToggle
  };
})(window.RC);
