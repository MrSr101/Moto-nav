/* poi.js — pesquisa de locais.
   Fonte principal: a base de dados de Portugal que vem com a app (pasta data/, gerada todos os meses a
   partir do OpenStreetMap por tools/build_data.py). Está dividida em zonas de ~25 km; a app só descarrega
   as zonas à tua volta e o telemóvel guarda-as, por isso as categorias respondem quase na hora.
   Moradas e localidades: Photon + Nominatim (internet). Sem a base de dados: Overpass (mais lento). */
"use strict";
(function (RC) {

  /* ---------- Overpass (reserva) ---------- */
  RC.overpass = function (q, timeoutMs) {
    var opts = function () { return { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" } }; };
    return RC.fetchJson("https://overpass-api.de/api/interpreter", opts(), timeoutMs || 12000)
      .catch(function () { return RC.fetchJson("https://overpass.kumi.systems/api/interpreter", opts(), timeoutMs || 12000); });
  };

  /* ---------- Categorias (botões) ---------- */
  var CATS = {
    fuel:     { n: "Combustível", t: ["amenity=fuel"], ov: ['["amenity"="fuel"]'] },
    market:   { n: "Supermercado", t: ["shop=supermarket", "shop=convenience", "shop=general"], boost: { "shop=supermarket": 0.5 }, ov: ['["shop"~"^(supermarket|convenience)$"]'] },
    pharmacy: { n: "Farmácia", t: ["amenity=pharmacy"], ov: ['["amenity"="pharmacy"]'] },
    cafe:     { n: "Café", t: ["amenity=cafe", "shop=bakery", "shop=pastry"], ov: ['["amenity"="cafe"]'] },
    food:     { n: "Restaurante", t: ["amenity=restaurant", "amenity=fast_food"], ov: ['["amenity"~"^(restaurant|fast_food)$"]'] },
    moto:     { n: "Motas", t: ["shop=motorcycle", "shop=motorcycle_repair"], ov: ['["shop"~"^(motorcycle|motorcycle_repair)$"]'] },
    repair:   { n: "Oficina", t: ["shop=car_repair", "shop=motorcycle_repair", "shop=tyres", "craft=mechanic"], ov: ['["shop"~"^(car_repair|motorcycle_repair|tyres)$"]'] },
    atm:      { n: "Multibanco", t: ["amenity=atm", "amenity=bank"], ov: ['["amenity"~"^(atm|bank)$"]'] },
    hospital: { n: "Saúde", t: ["amenity=hospital", "amenity=clinic", "amenity=doctors"], boost: { "amenity=hospital": 0.25 }, ov: ['["amenity"~"^(hospital|clinic)$"]'] },
    view:     { n: "Miradouro", t: ["tourism=viewpoint", "natural=peak", "natural=waterfall"], ov: ['["tourism"="viewpoint"]'] },
    hotel:    { n: "Alojamento", t: ["tourism=hotel", "tourism=guest_house", "tourism=hostel", "tourism=motel", "tourism=apartment", "tourism=chalet", "tourism=camp_site"], ov: ['["tourism"~"^(hotel|guest_house|hostel|motel)$"]'] }
  };
  // palavras que, escritas sozinhas, abrem a categoria ("bombas", "farmacia", …)
  var SYNONYMS = {
    fuel: ["bomba", "bombas", "gasolina", "gasoleo", "combustivel", "posto", "postos", "abastecer", "gasolineira"],
    market: ["supermercado", "supermercados", "mercado", "mercados", "mercearia", "minimercado"],
    pharmacy: ["farmacia", "farmacias"],
    cafe: ["cafe", "cafes", "pastelaria", "pastelarias", "padaria", "padarias"],
    food: ["restaurante", "restaurantes", "comer", "almocar", "jantar", "comida", "tasca", "tascas"],
    moto: ["mota", "motas", "moto", "motos", "stand de motas", "loja de motas"],
    repair: ["oficina", "oficinas", "mecanico", "pneus", "pneu"],
    atm: ["multibanco", "atm", "banco", "bancos", "dinheiro"],
    hospital: ["hospital", "hospitais", "urgencia", "urgencias", "clinica", "centro de saude", "saude"],
    view: ["miradouro", "miradouros", "vista", "paisagem"],
    hotel: ["hotel", "hoteis", "alojamento", "dormir", "pensao", "hostel", "residencial"]
  };
  var TYPE_LABELS = {
    "amenity=fuel": "Combustível", "amenity=pharmacy": "Farmácia", "amenity=cafe": "Café", "amenity=restaurant": "Restaurante",
    "amenity=fast_food": "Comida rápida", "amenity=bar": "Bar", "amenity=pub": "Bar", "amenity=atm": "Multibanco", "amenity=bank": "Banco",
    "amenity=hospital": "Hospital", "amenity=clinic": "Clínica", "amenity=doctors": "Médico", "amenity=dentist": "Dentista",
    "amenity=police": "Polícia", "amenity=school": "Escola", "amenity=post_office": "Correios", "amenity=place_of_worship": "Igreja",
    "amenity=charging_station": "Carregamento elétrico", "amenity=car_wash": "Lavagem", "amenity=townhall": "Câmara / Junta",
    "amenity=marketplace": "Mercado", "amenity=fire_station": "Bombeiros", "amenity=veterinary": "Veterinário",
    "shop=supermarket": "Supermercado", "shop=convenience": "Mercearia", "shop=bakery": "Padaria", "shop=pastry": "Pastelaria",
    "amenity=motorcycle_parking": "Parque de motas", "shop=motorcycle": "Loja de motas", "shop=motorcycle_repair": "Oficina de motas", "shop=car_repair": "Oficina",
    "shop=tyres": "Pneus", "shop=hairdresser": "Cabeleireiro", "shop=clothes": "Roupa", "shop=butcher": "Talho",
    "shop=greengrocer": "Frutaria", "shop=hardware": "Ferragens", "shop=doityourself": "Bricolage", "shop=car": "Stand de automóveis",
    "shop=car_parts": "Peças auto", "shop=optician": "Ótica", "shop=florist": "Florista", "shop=kiosk": "Quiosque",
    "shop=mobile_phone": "Telemóveis", "shop=electronics": "Eletrónica", "shop=furniture": "Móveis", "shop=beauty": "Estética",
    "shop=shoes": "Sapataria", "shop=books": "Livraria", "shop=sports": "Desporto", "shop=department_store": "Grande armazém",
    "shop=mall": "Centro comercial", "shop=general": "Loja", "shop=newsagent": "Papelaria", "shop=stationery": "Papelaria",
    "shop=chemist": "Drogaria", "shop=pet": "Animais", "shop=bicycle": "Bicicletas", "shop=wine": "Garrafeira",
    "tourism=hotel": "Hotel", "tourism=guest_house": "Alojamento local", "tourism=hostel": "Hostel", "tourism=motel": "Motel",
    "tourism=apartment": "Apartamento", "tourism=camp_site": "Parque de campismo", "tourism=viewpoint": "Miradouro",
    "tourism=museum": "Museu", "tourism=attraction": "Atração", "historic=castle": "Castelo", "historic=monument": "Monumento",
    "historic=church": "Igreja", "historic=ruins": "Ruínas", "natural=peak": "Pico", "natural=beach": "Praia",
    "natural=waterfall": "Cascata", "leisure=park": "Parque", "leisure=sports_centre": "Pavilhão", "leisure=stadium": "Estádio",
    "leisure=marina": "Marina", "leisure=fitness_centre": "Ginásio", "craft=mechanic": "Mecânico"
  };
  function typeLabel(t) {
    if (TYPE_LABELS[t]) return TYPE_LABELS[t];
    var v = t.split("=")[1] || t;
    return v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, " ");
  }

  /* ---------- Base de dados local ---------- */
  var index = null, indexP = null, tileCache = {}, tileOrder = [];
  function loadIndex() {
    if (!indexP) indexP = RC.fetchJson("data/index.json", null, 10000).then(function (d) { index = d; return d; }).catch(function () { indexP = null; return null; });
    return indexP;
  }
  function loadTile(key) {
    if (tileCache[key]) return tileCache[key];
    var p = RC.fetchJson("data/poi/" + key + ".json", null, 20000).then(function (d) {
      var labels = d.t.map(typeLabel);
      return d.p.map(function (r) {
        return { lat: r[0] / 1e5, lon: r[1] / 1e5, type: d.t[r[2]], name: r[3], brand: r[4] || "", label: labels[r[2]] };
      });
    }).catch(function () { delete tileCache[key]; return []; });
    tileCache[key] = p; tileOrder.push(key);
    if (tileOrder.length > 40) delete tileCache[tileOrder.shift()]; // não encher a memória
    return p;
  }
  // zonas num quadrado de (2*ring+1)^2 à volta do ponto (ring 1 ≈ 75 km de lado)
  /* Os teus locais (toque longo no mapa → "⛽ Bomba"): para o que falta no OpenStreetMap (ex.: a bomba do
     Intermarché da Terrugem). Guardados no telemóvel e juntos a todas as procuras. */
  var MINE_KEY = "motonav_mypoi_v1", mine = RC.load(MINE_KEY, []);
  var MINE_LABEL = { "amenity=fuel": "Bomba de gasolina" };
  function mineRows() { return mine.map(function (m) { return { lat: m.lat, lon: m.lon, type: m.type, name: m.name, brand: m.name, label: MINE_LABEL[m.type] || "Local", mine: true }; }); }
  function rowsAround(ref, ring) {
    var size = index.tile, ty = Math.floor(ref[0] / size), tx = Math.floor(ref[1] / size), keys = [];
    for (var dy = -ring; dy <= ring; dy++) for (var dx = -ring; dx <= ring; dx++) {
      var k = (ty + dy) + "_" + (tx + dx);
      if (index.tiles[k]) keys.push(k);
    }
    // a zona onde estás primeiro
    keys.sort(function (a, b) { return Math.abs(a.split("_")[0] - ty) + Math.abs(a.split("_")[1] - tx) - (Math.abs(b.split("_")[0] - ty) + Math.abs(b.split("_")[1] - tx)); });
    return Promise.all(keys.map(loadTile)).then(function (parts) { return [].concat.apply([], parts).concat(mineRows()); });
  }

  function toItem(row, ref) {
    var sub = row.label + (row.brand ? " · " + row.brand : "");
    return { lat: row.lat, lon: row.lon, name: row.name || row.label, sub: sub, d: RC.fastDist(ref, [row.lat, row.lon]) };
  }

  function localCategory(key) {
    var ref = RC.refPoint(), set = {}, boost = CATS[key].boost || {};
    CATS[key].t.forEach(function (t) { set[t] = true; });
    function run(ring) {
      return rowsAround(ref, ring).then(function (rows) {
        return rows.filter(function (r) { return set[r.type]; }).map(function (r) {
          var it = toItem(r, ref); it.score = it.d * (boost[r.type] || 1); return it; // ex.: hospitais antes de clínicas
        });
      });
    }
    return run(1).then(function (list) { return list.length >= 8 ? list : run(3); }).then(function (list) {
      list.sort(function (a, b) { return a.score - b.score; });
      return list.slice(0, 80);
    });
  }

  function localText(q) {
    var ref = RC.refPoint(), tokens = RC.norm(q).split(/\s+/).filter(Boolean), qn = tokens.join(" ");
    function run(ring) {
      return rowsAround(ref, ring).then(function (rows) {
        var out = [];
        rows.forEach(function (r) {
          var hay = r._h || (r._h = RC.norm(r.name + " " + r.brand + " " + r.label));
          for (var i = 0; i < tokens.length; i++) if (hay.indexOf(tokens[i]) === -1) return;
          var it = toItem(r, ref);
          it.score = (RC.norm(r.name).indexOf(qn) === 0 ? 0 : 1) * 30000 + it.d; // nome a começar pelo texto sobe
          out.push(it);
        });
        return out;
      });
    }
    return run(1).then(function (list) { return list.length >= 5 ? list : run(2); }).then(function (list) {
      list.sort(function (a, b) { return a.score - b.score; });
      return list.slice(0, 25);
    });
  }

  /* ---------- Localidade de cada resultado ("Continente · Mem Martins") ----------
     data/places/<zona>.json: localidades do OpenStreetMap com um nível (0 cidade … 5 sítio). Escolhe a mais
     perto (até 4 km), preferindo vilas e bairros conhecidos a lugarejos. */
  var placeCache = {}, PLACE_W = [0.55, 0.65, 0.8, 0.8, 1, 1.1, 1.5, 1.8];
  function loadPlaces(key) {
    if (!placeCache[key]) placeCache[key] = (index && index.places && index.places[key]
      ? RC.fetchJson("data/places/" + key + ".json", null, 15000).then(function (d) {
          return d.p.map(function (r) { return { lat: r[0] / 1e5, lon: r[1] / 1e5, name: r[2], rank: r[3] }; });
        }).catch(function () { delete placeCache[key]; return []; })
      : Promise.resolve([]));
    return placeCache[key];
  }
  function addPlaces(items) {
    if (!items.length || !index || !index.places) return Promise.resolve(items);
    var size = index.tile, keys = {};
    items.forEach(function (it) {
      [[-0.04, -0.04], [-0.04, 0.04], [0.04, -0.04], [0.04, 0.04], [0, 0]].forEach(function (o) {
        keys[Math.floor((it.lat + o[0]) / size) + "_" + Math.floor((it.lon + o[1]) / size)] = 1;
      });
    });
    return Promise.all(Object.keys(keys).map(loadPlaces)).then(function (parts) {
      var all = [].concat.apply([], parts);
      if (!all.length) return items;
      var grid = {}, C = 0.02;
      all.forEach(function (pl) { var k = Math.floor(pl.lat / C) + ":" + Math.floor(pl.lon / C); (grid[k] || (grid[k] = [])).push(pl); });
      items.forEach(function (it) {
        var cy = Math.floor(it.lat / C), cx = Math.floor(it.lon / C), best = null, bs = Infinity;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) (grid[(cy + dy) + ":" + (cx + dx)] || []).forEach(function (pl) {
          var d = RC.fastDist([it.lat, it.lon], [pl.lat, pl.lon]);
          if (d > 4000) return;
          var sc = (d + 150) * PLACE_W[pl.rank || 0];
          if (sc < bs) { bs = sc; best = pl; }
        });
        if (best && !it.where && RC.norm(it.name).indexOf(RC.norm(best.name)) === -1) { // (só uma vez por resultado)
          it.where = best.name;
          it.sub = (it.sub ? it.sub + " · " : "") + best.name;
        }
      });
      return items;
    }).catch(function () { return items; });
  }

  /* ---------- Internet: moradas, localidades, sítios fora da zona ---------- */
  function photon(q) {
    var c = RC.refPoint();
    return RC.fetchJson("https://photon.komoot.io/api/?q=" + encodeURIComponent(q) + "&limit=12&lat=" + c[0] + "&lon=" + c[1], null, 8000)
      .then(function (j) {
        return (j.features || []).map(function (f) {
          var p = f.properties || {}, g = f.geometry && f.geometry.coordinates;
          if (!g || (p.countrycode && p.countrycode !== "PT")) return null;
          var parts = [p.street ? p.street + (p.housenumber ? " " + p.housenumber : "") : null, p.city || p.town || p.village || p.district, p.county || p.state].filter(Boolean);
          return { lat: g[1], lon: g[0], name: p.name || parts[0] || "Local", sub: parts.join(", ") };
        }).filter(Boolean);
      }).catch(function () { return []; });
  }
  function nominatim(q) {
    var c = RC.refPoint(), d = 0.5, vb = (c[1] - d) + "," + (c[0] + d) + "," + (c[1] + d) + "," + (c[0] - d);
    return RC.fetchJson("https://nominatim.openstreetmap.org/search?format=jsonv2&q=" + encodeURIComponent(q) + "&limit=8&countrycodes=pt&viewbox=" + vb, null, 8000)
      .then(function (j) {
        return (j || []).map(function (it) {
          var dn = it.display_name || "";
          return { lat: +it.lat, lon: +it.lon, name: it.name || dn.split(",")[0], sub: dn.split(",").slice(1, 4).join(",").trim() };
        });
      }).catch(function () { return []; });
  }
  // TomTom (moradas e lojas com dados comerciais: encontra o que o OpenStreetMap não tem). Dentro do orçamento
  // diário (RC.tomtom.get); sem chave/pedidos fica só o resto.
  function tomtom(q) {
    if (!RC.tomtom || !RC.tomtom.on() || q.length < 3) return Promise.resolve([]);
    var c = RC.refPoint();
    return RC.tomtom.get("https://api.tomtom.com/search/2/search/" + encodeURIComponent(q.replace(/[\/?#]/g, " ")) + ".json?countrySet=PT&language=pt-PT&limit=10&typeahead=true&lat=" +
      c[0].toFixed(4) + "&lon=" + c[1].toFixed(4), null, 8000).then(function (d) {
      return ((d && d.results) || []).map(function (r) {
        var a = r.address || {}, p = r.position || {}, poi = r.poi;
        var street = a.streetName ? a.streetName + (a.streetNumber ? " " + a.streetNumber : "") : "";
        var place = a.municipalitySubdivision || a.municipality || "";
        var name = poi ? poi.name : street || a.freeformAddress || place;
        var sub = poi ? [street, place].filter(Boolean).join(", ") : [place !== name ? place : "", a.countrySecondarySubdivision].filter(Boolean).join(", ");
        return name && isFinite(p.lat) ? { lat: p.lat, lon: p.lon, name: name, sub: sub } : null;
      }).filter(Boolean);
    }).catch(function () { return []; });
  }
  RC.geocodeOne = function (q) {
    return Promise.all([tomtom(q), photon(q), nominatim(q)]).then(function (r) {
      var it = r[0][0] || r[1][0] || r[2][0];
      return it ? { latlng: [it.lat, it.lon], label: it.name } : null;
    });
  };
  function remoteText(q) {
    var ref = RC.refPoint(), jobs = [photon(q), nominatim(q), tomtom(q)];
    // morada copiada do Google ("R. Augusta 100, 1100-053 Lisboa"): procura também a versão por extenso e sem código postal
    var clean = RC.cleanAddress ? RC.cleanAddress(q).replace(/\b\d{4}-\d{3}\b/g, "").replace(/\s*,\s*,/g, ",").replace(/[\s,]+$/, "") : q;
    if (clean && clean !== q) jobs.push(photon(clean), nominatim(clean));
    if (RC.gmaps) jobs.push(RC.gmaps.special(q).then(function (it) { return it ? [it] : []; }).catch(function () { return []; }));
    return Promise.all(jobs).then(function (r) {
      // TomTom e pesquisas especiais primeiro (mais certas), depois Photon e Nominatim
      return [].concat.apply([], r.slice(2).concat([r[0], r[1]])).filter(function (it) { return isFinite(it.lat) && isFinite(it.lon); })
        .map(function (it) { it.d = RC.fastDist(ref, [it.lat, it.lon]); return it; });
    });
  }
  function overpassCategory(key) {
    var c = RC.refPoint(), cat = CATS[key];
    function run(radius) {
      var q = "[out:json][timeout:10];(" + cat.ov.map(function (f) { return "nwr" + f + "(around:" + radius + "," + c[0] + "," + c[1] + ");"; }).join("") + ");out center 60;";
      return RC.overpass(q, 12000).then(function (d) {
        return (d.elements || []).map(function (el) {
          var lat = el.lat || (el.center && el.center.lat), lon = el.lon || (el.center && el.center.lon), t = el.tags || {};
          if (!lat) return null;
          return { lat: lat, lon: lon, name: t.name || t.brand || cat.n, sub: cat.n + (t.brand && t.brand !== t.name ? " · " + t.brand : ""), d: RC.fastDist(c, [lat, lon]) };
        }).filter(Boolean);
      });
    }
    return run(5000).then(function (l) { return l.length >= 4 ? l : run(25000); })
      .then(function (l) { return l.sort(function (a, b) { return a.d - b.d; }); });
  }

  // junta listas sem repetir o mesmo sítio
  function merge(a, b) {
    var out = a.slice();
    b.forEach(function (it) {
      var n = RC.norm(it.name);
      if (!out.some(function (o) { return RC.norm(o.name) === n && RC.fastDist([o.lat, o.lon], [it.lat, it.lon]) < 200; })) out.push(it);
    });
    return out;
  }

  /* ---------- API usada pela interface ---------- */
  RC.poi = {
    categories: CATS,
    index: loadIndex,
    // devolve a chave da categoria se o texto for só um nome de categoria ("bombas", "farmácia")
    categoryFor: function (q) {
      var n = RC.norm(q).trim();
      return Object.keys(SYNONYMS).find(function (k) { return SYNONYMS[k].indexOf(n) !== -1; }) || null;
    },
    searchCategory: function (key) {
      return loadIndex().then(function (idx) { return idx ? localCategory(key).then(addPlaces) : overpassCategory(key); });
    },
    // onPartial recebe os resultados locais logo que existam (antes de chegar a internet)
    searchText: function (q, onPartial) {
      var remote = remoteText(q);
      return loadIndex().then(function (idx) {
        var local = idx ? localText(q).then(addPlaces) : Promise.resolve([]);
        return local.then(function (l) {
          if (l.length && onPartial) onPartial(l);
          return remote.then(function (r) {
            // perto (<30 km) primeiro; locais da base de dados antes dos da internet
            var near = function (it) { return it.d < 30000; };
            return merge(l.filter(near), r.filter(near)).concat(merge(l.filter(function (x) { return !near(x); }), r.filter(function (x) { return !near(x); }))).slice(0, 30);
          });
        });
      });
    },
    status: function () {
      return loadIndex().then(function (idx) {
        return idx ? "Base de dados de Portugal: " + idx.total.toLocaleString("pt-PT") + " locais e " + idx.radars + " radares, atualizada a " + idx.built + "."
                   : "Base de dados de Portugal ainda não disponível — a pesquisa usa a internet (mais lenta).";
      });
    },
    // linhas da base local à volta de um ponto (para a autonomia procurar bombas)
    addMine: function (type, latlng, name) { mine.push({ type: type, lat: latlng[0], lon: latlng[1], name: name || "" }); RC.save(MINE_KEY, mine); },
    mine: function () { return mine.slice(); },
    removeMine: function (i) { mine.splice(i, 1); RC.save(MINE_KEY, mine); },
    rowsNear: function (center, ring) { return loadIndex().then(function (idx) { return idx ? rowsAround(center, ring) : []; }); },
    /* linhas das zonas por onde passa uma linha (bombas e locais bonitos no caminho); no máximo `max` zonas */
    rowsAlong: function (coords, max) {
      return loadIndex().then(function (idx) {
        if (!idx) return [];
        var keys = {}, n = 0, size = idx.tile;
        RC.resample(coords, 2000).forEach(function (p) {
          var k = Math.floor(p[0] / size) + "_" + Math.floor(p[1] / size);
          if (!keys[k] && idx.tiles[k] && n < (max || 30)) { keys[k] = 1; n++; }
        });
        return Promise.all(Object.keys(keys).map(loadTile)).then(function (parts) { return [].concat.apply([], parts).concat(mineRows()); });
      });
    },
    typeLabel: typeLabel,
    preload: function () { return loadIndex().then(function (idx) { if (idx) rowsAround(RC.refPoint(), 1); }); }
  };
})(window.RC);
