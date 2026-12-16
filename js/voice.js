/* voice.js — assistente de voz (português de Portugal).
   O navegador só pode usar as vozes instaladas no telemóvel. A app escolhe a mais natural que houver
   (português de Portugal, de rede/"natural" primeiro) e fala em frases curtas, como uma pessoa. */
"use strict";
(function (RC) {
  var voices = [], speakingLong = false;

  function scoreVoice(v) {
    var s = 0, n = v.name.toLowerCase(), lang = (v.lang || "").toLowerCase().replace("_", "-");
    if (lang === "pt-pt") s += 30;        // sotaque de Portugal acima de tudo
    else if (lang.indexOf("pt") === 0) s += 10;
    if (/natural|neural|wavenet|enhanced|premium|online|studio|journey/.test(n)) s += 12;
    if (!v.localService) s += 5;          // vozes de rede costumam soar mais humanas
    if (/google/.test(n)) s += 4;
    if (/compact|espeak|robot/.test(n)) s -= 15;
    return s;
  }

  function refreshVoiceList() {
    if (!("speechSynthesis" in window)) return;
    voices = window.speechSynthesis.getVoices()
      .filter(function (v) { return v.lang && v.lang.toLowerCase().indexOf("pt") === 0; })
      .sort(function (a, b) { return scoreVoice(b) - scoreVoice(a); });
    var sel = RC.$("voice-select");
    sel.innerHTML = '<option value="auto">Automático (a mais natural disponível)</option>';
    voices.forEach(function (v) {
      var opt = document.createElement("option");
      opt.value = v.voiceURI;
      opt.textContent = v.name + (v.lang.toLowerCase().replace("_", "-") === "pt-pt" ? " · Portugal" : " · " + v.lang) + (v.localService ? "" : " · internet");
      sel.appendChild(opt);
    });
    var uri = RC.settings.voiceURI;
    sel.value = uri && voices.some(function (v) { return v.voiceURI === uri; }) ? uri : "auto";
  }

  function chosenVoice() {
    var uri = RC.settings.voiceURI;
    if (uri && uri !== "auto") {
      var found = voices.find(function (v) { return v.voiceURI === uri; });
      if (found) return found;
    }
    return voices[0] || null;
  }

  /* opts.urgent: avisos de estrada (curvas, viragens, radares) cortam o que estiver a ser dito (no Android também: QUEUE_FLUSH) */
  // calar já (cancelar a rota, ou sair da app quando NÃO há viagem a decorrer)
  RC.stopSpeech = function () {
    speakingLong = false;
    if ("speechSynthesis" in window && window.speechSynthesis.cancel) window.speechSynthesis.cancel();
  };
  // a meio de uma viagem continua a falar: podes ter saído sem querer ou estar numa chamada
  function leaving() { if (!(RC.nav && RC.nav.active())) RC.stopSpeech(); }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") leaving(); });
  window.addEventListener("pagehide", leaving);

  RC.speak = function (text, opts) {
    if (!RC.settings.voiceOn || !("speechSynthesis" in window) || !text) return;
    opts = opts || {};
    if (!opts.cmd) RC.voiceLast = String(text); // para o comando de voz "repete"
    var synth = window.speechSynthesis;
    if (opts.urgent && synth.cancel && (speakingLong || synth.speaking || synth.pending)) synth.cancel(); // um aviso de estrada corta o anterior
    var u = new SpeechSynthesisUtterance(text);
    var v = chosenVoice();
    u.lang = v ? v.lang : "pt-PT";
    if (v) u.voice = v;
    u.rate = RC.settings.voiceRate || 1.0;
    u.pitch = 1.0;
    var long = text.length > 90;
    if (long) { speakingLong = true; u.onend = u.onerror = function () { speakingLong = false; }; }
    synth.speak(u);
  };

  /* ---------- Números ditos como uma pessoa diria ---------- */
  RC.sayDist = function (m) {
    if (m < 950) return Math.max(10, Math.round(m / (m < 200 ? 10 : 50)) * (m < 200 ? 10 : 50)) + " metros";
    var km = m / 1000;
    if (km < 1.25) return "um quilómetro";
    if (km < 10) {
      var half = Math.round(km * 2) / 2, whole = Math.floor(half);
      if (whole === 1) return "um quilómetro e meio";
      return whole + (half % 1 ? " quilómetros e meio" : " quilómetros");
    }
    return Math.round(km) + " quilómetros";
  };
  RC.sayDur = function (s) {
    var h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    if (m === 60) { h++; m = 0; }
    var hs = h === 1 ? "uma hora" : h + " horas", ms = m === 1 ? "um minuto" : m + " minutos";
    if (!h) return ms;
    return m ? hs + " e " + ms : hs;
  };

  RC.initVoice = function () {
    if ("speechSynthesis" in window) {
      refreshVoiceList();
      window.speechSynthesis.onvoiceschanged = refreshVoiceList;
    }
    RC.$("voice-select").addEventListener("change", function (e) { RC.settings.voiceURI = e.target.value; RC.saveSettings(); });
    RC.$("btn-voice-test").addEventListener("click", function () {
      var was = RC.settings.voiceOn; RC.settings.voiceOn = true;
      RC.speak("Olá! Daqui a 300 metros, curva apertada à direita. Depois segue em frente uns dois quilómetros.");
      RC.settings.voiceOn = was;
    });
  };
})(window.RC);
