// v4 — a app vem SEMPRE da rede primeiro, para cada versão nova chegar logo ao telemóvel;
// o cache só serve sem rede. A base de dados (data/) vem do cache primeiro e atualiza em fundo.
const CACHE = "motonav-shell-v7";
const DATA = "motonav-data-v1";
const SHELL = [
  "./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png", "./css/app.css",
  "./js/core.js", "./js/voice.js", "./js/map.js", "./js/curves.js", "./js/surface.js", "./js/routing.js", "./js/nav.js",
  "./js/radars.js", "./js/poi.js", "./js/favorites.js", "./js/lean.js", "./js/weather.js", "./js/gmaps.js", "./js/ui.js", "./js/main.js"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== DATA).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // mapas, rotas, pesquisas: rede

  if (url.pathname.includes("/data/")) {
    // índice: rede primeiro (diz se há dados novos). zonas: cache primeiro, atualiza em fundo.
    const isIndex = url.pathname.endsWith("/index.json");
    e.respondWith(caches.open(DATA).then((c) => c.match(e.request).then((hit) => {
      const net = fetch(e.request).then((resp) => { if (resp.ok) c.put(e.request, resp.clone()); return resp; });
      if (isIndex) return net.catch(() => hit || Response.error());
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    })));
    return;
  }

  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        const copy = resp.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(e.request).then((cached) => cached || caches.match("./index.html")))
  );
});
