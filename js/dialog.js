/* dialog.js — perguntas da própria app (em vez das caixas cinzentas do navegador, que denunciavam "página web"):
   RC.confirm(texto, { ok: "Apagar", danger: true }) → Promise<true|false>
   RC.prompt(título, valor, { ok: "Guardar", placeholder, type: "text"|"number" }) → Promise<texto|null>
   RC.showText(título, texto) → mostra um texto com "Copiar" (links para enviar a alguém)
   Uma de cada vez; "voltar" do Android ou tocar fora = cancelar. */
"use strict";
(function (RC) {
  var scrim, box, pending = null;

  function build() {
    if (box) return;
    scrim = document.createElement("div"); scrim.className = "dlg-scrim";
    box = document.createElement("div"); box.className = "dlg"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true");
    document.body.appendChild(scrim); document.body.appendChild(box);
    scrim.addEventListener("click", function () { close(); });
  }
  function open(html, onOk, focusSel) {
    build();
    if (pending) close();
    box.innerHTML = html;
    scrim.classList.add("open"); box.classList.add("open");
    var resolve;
    var p = new Promise(function (r) { resolve = r; });
    pending = { resolve: resolve, ok: onOk };
    box.querySelector(".dlg-cancel") && box.querySelector(".dlg-cancel").addEventListener("click", function () { close(); });
    box.querySelector(".dlg-ok").addEventListener("click", function () { var v = onOk(); finish(v); });
    var f = focusSel && box.querySelector(focusSel);
    if (f) setTimeout(function () { f.focus(); if (f.select) f.select(); }, 60);
    if (RC.haptic) RC.haptic();
    return p;
  }
  function finish(v) {
    if (!pending) return;
    var r = pending.resolve; pending = null;
    scrim.classList.remove("open"); box.classList.remove("open");
    var a = document.activeElement; if (a && a.blur) a.blur();
    r(v);
  }
  // cancelar (voltar, tocar fora, Cancelar); devolve true se havia alguma coisa aberta
  function close() { if (!pending) return false; finish(pending.cancel !== undefined ? pending.cancel : null); return true; }
  function esc(s) { return RC.escHtml(String(s == null ? "" : s)); }

  RC.confirm = function (text, o) {
    o = o || {};
    var p = open('<p class="dlg-text">' + esc(text) + '</p><div class="dlg-btns"><button class="dlg-cancel">' + esc(o.cancel || "Cancelar") +
      '</button><button class="dlg-ok' + (o.danger ? " danger" : "") + '">' + esc(o.ok || "OK") + "</button></div>", function () { return true; });
    pending.cancel = false;
    return p;
  };
  RC.prompt = function (title, value, o) {
    o = o || {};
    var p = open('<h4 class="dlg-title">' + esc(title) + '</h4><input class="dlg-input" type="' + (o.type === "number" ? "number" : "text") + '" inputmode="' + (o.type === "number" ? "numeric" : "text") +
      '" value="' + esc(value) + '" placeholder="' + esc(o.placeholder || "") + '" enterkeyhint="done"><div class="dlg-btns"><button class="dlg-cancel">Cancelar</button><button class="dlg-ok">' +
      esc(o.ok || "Guardar") + "</button></div>", function () { return box.querySelector(".dlg-input").value; }, ".dlg-input");
    box.querySelector(".dlg-input").addEventListener("keydown", function (e) { if (e.key === "Enter") box.querySelector(".dlg-ok").click(); });
    return p;
  };
  RC.showText = function (title, text) {
    var p = open('<h4 class="dlg-title">' + esc(title) + '</h4><textarea class="dlg-input dlg-area" readonly>' + esc(text) +
      '</textarea><div class="dlg-btns"><button class="dlg-cancel">Fechar</button><button class="dlg-ok">Copiar</button></div>', function () {
      var t = box.querySelector(".dlg-area"); t.select();
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { RC.toast("Copiado.", 2000); }, function () {});
      else try { document.execCommand("copy"); RC.toast("Copiado.", 2000); } catch (e) { /* sem cópia */ }
      return true;
    });
    return p;
  };
  RC.dialog = { close: close, isOpen: function () { return !!pending; } };
})(window.RC);
