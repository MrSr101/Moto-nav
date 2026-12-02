/* voice.js — assistente de voz (português de Portugal). */
"use strict";
(function (RC) {
  var cachedVoices = [];

  function scoreVoice(v) {
    var s = 0, n = v.name.toLowerCase(), lang = (v.lang || "").toLowerCase();
    if (lang.indexOf("pt") === 0) s += 10;
    if (lang === "pt-pt" || lang === "pt_pt") s += 4;
    if (!v.localService) s += 6;
    if (/natural|neural|wavenet|enhanced|premium|online/.test(n)) s += 8;
    if (/google/.test(n)) s += 3;
    return s;
  }

  function refreshVoiceList() {
    if (!("speechSynthesis" in window)) return;
    cachedVoices = window.speechSynthesis.getVoices()
      .filter(function (v) { return v.lang && v.lang.toLowerCase().indexOf("pt") === 0; })
      .sort(function (a, b) { return scoreVoice(b) - scoreVoice(a); });
    var sel = RC.$("voice-select");
    sel.innerHTML = '<option value="auto">Automático (melhor disponível)</option>';
    cachedVoices.forEach(function (v) {
      var opt = document.createElement("option");
      opt.value = v.voiceURI; opt.textContent = v.name + " (" + v.lang + ")";
      sel.appendChild(opt);
    });
    var uri = RC.settings.voiceURI;
    sel.value = uri && cachedVoices.some(function (v) { return v.voiceURI === uri; }) ? uri : "auto";
  }

  function chosenVoice() {
    var uri = RC.settings.voiceURI;
    if (uri && uri !== "auto") {
      var found = cachedVoices.find(function (v) { return v.voiceURI === uri; });
      if (found) return found;
    }
    return cachedVoices[0] || null;
  }

  RC.speak = function (text) {
    if (!RC.settings.voiceOn || !("speechSynthesis" in window)) return;
    var u = new SpeechSynthesisUtterance(text);
    u.lang = "pt-PT"; u.rate = 0.98; u.pitch = 1.0;
    var v = chosenVoice();
    if (v) u.voice = v;
    window.speechSynthesis.speak(u);
  };

  RC.initVoice = function () {
    if ("speechSynthesis" in window) {
      refreshVoiceList();
      window.speechSynthesis.onvoiceschanged = refreshVoiceList;
    }
    RC.$("voice-select").addEventListener("change", function (e) { RC.settings.voiceURI = e.target.value; RC.saveSettings(); });
  };
})(window.RC);
