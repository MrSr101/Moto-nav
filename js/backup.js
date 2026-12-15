/* backup.js — passar os favoritos para outro telemóvel e cópia de segurança.
   - "Enviar favoritos": cria um link com os favoritos lá dentro. Abres esse link no outro telemóvel
     (WhatsApp, email…) e a app pergunta se queres juntá-los. Não passa por servidor nenhum.
   - "Guardar cópia": um ficheiro com favoritos, radares marcados por ti e definições.
   - "Restaurar cópia": escolhe esse ficheiro e junta tudo. */
"use strict";
(function (RC) {
  var FAV = "motonav_favorites_v1", RAD = "motonav_radars_v1";

  function b64enc(str) { return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function b64dec(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return decodeURIComponent(escape(atob(s))); }
  function appUrl() { return location.origin + location.pathname; }

  function shareFavs() {
    var favs = RC.load(FAV, []);
    if (!favs.length) { RC.toast("Ainda não tens favoritos para enviar."); return; }
    var data = favs.map(function (f) { return [f.name, Math.round(f.lat * 1e5), Math.round(f.lon * 1e5)]; });
    var url = appUrl() + "#fav=" + b64enc(JSON.stringify(data));
    var text = "Os meus " + favs.length + " favoritos da Rota Curva. Abre este link no telemóvel onde os queres:";
    if (navigator.share) navigator.share({ title: "Favoritos Rota Curva", text: text, url: url }).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { RC.toast("Link copiado — cola-o no outro telemóvel.", 5000); }, function () { RC.showText("Copia este link e abre-o no outro telemóvel", url); });
    else RC.showText("Copia este link e abre-o no outro telemóvel", url);
  }

  function receiveFavs(code) {
    var data;
    try { data = JSON.parse(b64dec(code)); } catch (e) { RC.toast("Este link de favoritos está estragado."); return; }
    if (!Array.isArray(data) || !data.length) return;
    RC.confirm("Juntar " + data.length + " favoritos aos teus?", { ok: "Juntar" }).then(function (ok) {
      if (!ok) return;
      data.forEach(function (d) { RC.favorites.add(String(d[0]), [d[1] / 1e5, d[2] / 1e5]); });
      RC.toast("★ " + data.length + " favoritos importados.", 4000);
    });
  }

  function saveFile() {
    var data = { app: "rota-curva", v: 1, date: new Date().toISOString(), favorites: RC.load(FAV, []), radars: RC.load(RAD, []), settings: RC.settings };
    RC.download("rota-curva-copia-" + new Date().toISOString().slice(0, 10) + ".json", JSON.stringify(data), "application/json");
    RC.toast("Cópia guardada na pasta Transferências.", 4000);
  }

  function restoreFile() {
    RC.pickFile(".json,application/json").then(function (f) {
      if (!f) return;
      var d;
      try { d = JSON.parse(f.text); } catch (e) { d = null; }
      if (!d || d.app !== "rota-curva") { RC.toast("Este ficheiro não é uma cópia da Rota Curva."); return; }
      var nf = (d.favorites || []).length, nr = (d.radars || []).length;
      return RC.confirm("Juntar " + nf + " favoritos e " + nr + " radares, e repor as definições desta cópia?", { ok: "Restaurar" }).then(function (ok) {
        if (!ok) return;
        (d.favorites || []).forEach(function (x) { RC.favorites.add(x.name, [x.lat, x.lon]); });
        var mine = RC.load(RAD, []), ids = {};
        mine.forEach(function (r) { ids[r.id] = 1; });
        (d.radars || []).forEach(function (r) { if (!ids[r.id]) mine.push(r); });
        RC.save(RAD, mine);
        if (d.settings) { Object.assign(RC.settings, d.settings); RC.saveSettings(); }
        RC.toast("Cópia restaurada. A recarregar…", 2500);
        setTimeout(function () { location.reload(); }, 1500);
      });
    });
  }

  RC.backup = {
    shareFavs: shareFavs, saveFile: saveFile, restoreFile: restoreFile, encode: b64enc,
    init: function () {
      RC.$("btn-fav-share").addEventListener("click", shareFavs);
      RC.$("btn-backup-save").addEventListener("click", saveFile);
      RC.$("btn-backup-restore").addEventListener("click", restoreFile);
      function check() {
        var m = location.hash.match(/^#fav=(.+)$/);
        if (m) { history.replaceState(history.state, "", location.pathname); setTimeout(function () { receiveFavs(m[1]); }, 600); }
      }
      check();
      window.addEventListener("hashchange", check);
    }
  };
})(window.RC);
