/* photos.js — fotos no mapa (menu ☰ Viagem → Camadas → 📷 Fotos e "＋ Adicionar foto").
   Escolhes uma foto (câmara ou galeria). O sítio sai, por esta ordem: do GPS gravado na própria foto (EXIF),
   da hora da foto cruzada com as voltas gravadas (±3 min), ou de onde estás agora. Fica um pin com a
   miniatura no mapa; ao tocar abre a foto (com "Ir lá" e apagar). Guardadas no telemóvel (IndexedDB "photos"),
   reduzidas a 1600 px (JPEG) para não encher a memória. */
"use strict";
(function (RC) {
  var S = RC.settings, layer = null;

  /* ---------- EXIF: GPS e hora (só JPEG) ---------- */
  function exif(buf) {
    var v = new DataView(buf), out = {};
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return out;
    var off = 2;
    while (off + 4 < v.byteLength) {
      var mk = v.getUint16(off), len = v.getUint16(off + 2);
      if (mk === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) { parseTiff(v, off + 10, out); break; }
      if ((mk & 0xFF00) !== 0xFF00) break;
      off += 2 + len;
    }
    return out;
  }
  function parseTiff(v, t, out) {
    var le = v.getUint16(t) === 0x4949;
    function u16(o) { return v.getUint16(t + o, le); }
    function u32(o) { return v.getUint32(t + o, le); }
    function tags(ifd) {
      var n = u16(ifd), r = {};
      for (var i = 0; i < n; i++) { var e = ifd + 2 + i * 12; r[u16(e)] = { type: u16(e + 2), count: u32(e + 4), at: e + 8 }; }
      return r;
    }
    function val(tg) {
      if (!tg) return null;
      if (tg.type === 2) { var p = tg.count > 4 ? u32(tg.at) : tg.at, s = ""; for (var i = 0; i < tg.count - 1; i++) s += String.fromCharCode(v.getUint8(t + p + i)); return s; }
      if (tg.type === 5) { var q = u32(tg.at), a = []; for (var j = 0; j < tg.count; j++) a.push(u32(q + j * 8) / Math.max(1, u32(q + j * 8 + 4))); return a; }
      if (tg.type === 3) return u16(tg.at);
      if (tg.type === 4) return u32(tg.at);
      return null;
    }
    var ifd0 = tags(u32(4));
    var ex = ifd0[0x8769] ? tags(val(ifd0[0x8769])) : {}, dt = val(ex[0x9003]) || val(ifd0[0x0132]); // hora em que foi tirada
    if (dt) out.date = dt;
    if (ifd0[0x8825]) {
      var g = tags(val(ifd0[0x8825])), la = val(g[2]), lo = val(g[4]);
      if (la && lo) {
        var lat = la[0] + la[1] / 60 + la[2] / 3600, lon = lo[0] + lo[1] / 60 + lo[2] / 3600;
        if (val(g[1]) === "S") lat = -lat;
        if (val(g[3]) === "W") lon = -lon;
        if (isFinite(lat) && isFinite(lon) && (lat || lon)) out.ll = [lat, lon];
      }
    }
    return out;
  }
  // "2026:12:10 14:32:05" (hora local do telemóvel) → ms
  function exifTime(s) {
    var m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
  }
  // onde estavas a essa hora, pelas voltas gravadas (±3 min)
  function placeAt(t) {
    return RC.db.all("trips").then(function (list) {
      var best = null, bd = 180;
      list.forEach(function (tr) {
        if (!tr.pts || tr.start > t + 3e5 || (tr.end || tr.start) < t - 3e5) return;
        tr.pts.forEach(function (p) { var d = Math.abs(p[2] - t / 1000); if (d < bd) { bd = d; best = [p[0], p[1]]; } });
      });
      return best;
    }).catch(function () { return null; });
  }

  /* ---------- reduzir ---------- */
  function shrink(file, max, q) {
    return new Promise(function (res, rej) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement("canvas");
        cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        cv.toBlob(function (b) { res({ blob: b, w: cv.width, h: cv.height, thumb: max <= 200 ? cv.toDataURL("image/jpeg", q) : null }); }, "image/jpeg", q);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error("imagem")); };
      img.src = url;
    });
  }

  function add(file) {
    if (!file) return Promise.resolve(null);
    var info = {};
    return file.slice(0, 256 * 1024).arrayBuffer().then(function (buf) {
      try { info = exif(buf); } catch (e) { info = {}; }
      var t = exifTime(info.date) || file.lastModified || Date.now();
      var where = info.ll ? Promise.resolve({ ll: info.ll, how: "gps" }) :
        placeAt(t).then(function (ll) { return ll ? { ll: ll, how: "volta" } : { ll: RC.state.lastLatLng || RC.refPoint(), how: "aqui" }; });
      return Promise.all([where, shrink(file, 1600, 0.82), shrink(file, 160, 0.7)]).then(function (r) {
        var id = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        var rec = { id: id, t: t, lat: r[0].ll[0], lon: r[0].ll[1], how: r[0].how, blob: r[1].blob, w: r[1].w, h: r[1].h, thumb: r[2].thumb };
        return RC.db.set("photos", id, rec).then(function () { return rec; });
      });
    }).then(function (rec) {
      RC.toast(rec.how === "aqui" ? "📷 A foto não tinha localização: ficou onde estás." : "📷 Foto guardada no mapa.", 3500);
      if (!S.layerPhotos) set(true); else draw();
      RC.follow.on = false;
      RC.programmatic(function () { RC.map.setView([rec.lat, rec.lon], Math.max(RC.map.getZoom(), 15)); });
      return rec;
    }).catch(function () { RC.toast("Não consegui abrir esta foto."); return null; });
  }
  function pick() {
    var i = document.createElement("input");
    i.type = "file"; i.accept = "image/*";
    i.onchange = function () { RC.ui.closeAll(); add(i.files && i.files[0]); };
    i.click();
  }

  /* ---------- camada e visualizador ---------- */
  function draw() {
    if (!layer) return Promise.resolve();
    return RC.db.all("photos").then(function (list) {
      if (!layer) return;
      layer.clearLayers();
      list.forEach(function (p) {
        L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "photo-pin", iconSize: [46, 46], iconAnchor: [23, 23], html: '<img alt="" src="' + p.thumb + '">' }) })
          .on("click", function () { show(p); }).addTo(layer);
      });
    }).catch(function () {});
  }
  function set(on) {
    S.layerPhotos = on; RC.saveSettings();
    var b = RC.$("btn-layer-photos"); if (b) b.classList.toggle("active", on);
    if (layer) { RC.map.removeLayer(layer); layer = null; }
    if (!on) return Promise.resolve();
    layer = L.layerGroup().addTo(RC.map);
    return draw();
  }
  var shownUrl = null;
  function show(p) {
    if (shownUrl) URL.revokeObjectURL(shownUrl);
    shownUrl = URL.createObjectURL(p.blob);
    RC.$("photo-img").src = shownUrl;
    var d = new Date(p.t);
    RC.$("photo-when").textContent = d.toLocaleDateString("pt-PT", { day: "numeric", month: "long", year: "numeric" }) + " · " + RC.sun.hhmm(p.t);
    RC.$("btn-photo-go").onclick = function () { RC.ui.close("photo-sheet"); if (RC.nav.active()) RC.nav.detour([p.lat, p.lon], "a foto"); else RC.ui.chooseDest([p.lat, p.lon], "Foto de " + d.toLocaleDateString("pt-PT")); };
    RC.$("btn-photo-del").onclick = function () {
      RC.confirm("Apagar esta foto?", { ok: "Apagar", danger: true }).then(function (ok) {
        if (ok) RC.db.del("photos", p.id).then(function () { RC.ui.close("photo-sheet"); draw(); });
      });
    };
    RC.ui.open("photo-sheet");
  }

  RC.photos = {
    add: add, set: set, _exif: exif, _exifTime: exifTime,
    init: function () {
      RC.$("btn-layer-photos").addEventListener("click", function () { set(!S.layerPhotos); });
      RC.$("btn-photo-add").addEventListener("click", pick);
      RC.$("btn-photo-close").addEventListener("click", function () { RC.ui.close("photo-sheet"); });
      if (S.layerPhotos) set(true);
    }
  };
})(window.RC);
