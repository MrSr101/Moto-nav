// v10 — para a app abrir depressa e funcionar sem rede:
// - a app (SHELL) vem do que está guardado nesta versão: abre logo, mesmo com rede fraca. Antes vinha da rede
//   primeiro e, com pouco sinal, cada um dos ~55 ficheiros ficava à espera da rede (às vezes demorava muito a abrir).
//   Versão nova: o telemóvel vê que o sw.js mudou, guarda a versão nova inteira em fundo e a página recarrega quando
//   não há viagem (main.js, controllerchange). Tudo da mesma versão, nunca ficheiros misturados;
// - as bibliotecas (Leaflet, letra) ficam guardadas para sempre (têm versão fixa);
// - os quadrados do mapa que vês (ou que guardas no menu Viagem) ficam guardados e servem sem rede;
// - a base de dados (data/) vem do cache primeiro e atualiza em fundo.
const CACHE = "motonav-shell-v102";
const DATA = "motonav-data-v1";
const LIBS = "motonav-libs-v1";
const TILES = "motonav-tiles-v1";
const KEEP = [CACHE, DATA, LIBS, TILES];
const MAX_TILES = 30000; // ~300–600 MB no máximo; os mais antigos saem primeiro

const SHELL = [
  "./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png", "./css/app.css", "./css/look.css",
  "./js/core.js", "./js/voice.js", "./js/map.js", "./js/curves.js", "./js/surface.js", "./js/turns.js", "./js/routing.js",
  "./js/nav.js", "./js/radars.js", "./js/roadfx.js", "./js/poi.js", "./js/favorites.js", "./js/lean.js", "./js/sun.js", "./js/weather.js", "./js/plancheck.js", "./js/traffic.js", "./js/incidents.js", "./js/keys.js", "./js/dialog.js", "./js/sights.js", "./js/grade.js", "./js/eta.js", "./js/gmaps.js",
  "./js/speedlimit.js", "./js/fuel.js", "./js/ldlink.js", "./js/conta.js", "./js/trips.js", "./js/curvymap.js", "./js/layers.js", "./js/stats.js", "./js/replay.js", "./js/myroutes.js", "./js/reach.js", "./js/police.js", "./js/power.js", "./js/segments.js", "./js/manut.js", "./js/photos.js", "./js/group.js", "./js/android.js", "./js/voicecmd.js", "./js/diag.js", "./js/offline.js", "./js/offmap.js", "./js/backup.js", "./js/live.js", "./js/crash.js",
  "./js/ui.js", "./js/main.js"
];
const BASE = new URL("./", self.location).pathname; // "/Moto-nav/"
const SHELL_PATHS = new Set(SHELL);
const LIB_URLS = [
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js",
  "https://unpkg.com/leaflet-rotate@0.6.2/dist/leaflet-rotate.js",
  "https://unpkg.com/pmtiles@4.5.0/dist/pmtiles.js",
  "https://unpkg.com/protomaps-leaflet@5.1.0/dist/protomaps-leaflet.js"
];
const LIB_HOSTS = ["cdnjs.cloudflare.com", "unpkg.com", "fonts.googleapis.com", "fonts.gstatic.com"];
const TILE_HOSTS = ["a.tile.openstreetmap.fr", "b.tile.openstreetmap.fr", "c.tile.openstreetmap.fr", "tile.openstreetmap.fr", "server.arcgisonline.com",
  "services.arcgisonline.com", "tiles.stadiamaps.com", "tile.openstreetmap.de"];

self.addEventListener("install", (e) => {
  e.waitUntil(Promise.all([
    // "reload": ignora a cache do navegador (o GitHub Pages guarda 10 min) para não guardar ficheiros antigos.
    // Se falhar (sem rede), a instalação falha e fica a versão anterior; o telemóvel tenta outra vez mais tarde.
    caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))),
    caches.open(LIBS).then((c) => c.addAll(LIB_URLS)).catch(() => {})
  ]));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => KEEP.indexOf(k) === -1).map((k) => caches.delete(k)))));
  self.clients.claim();
});

let puts = 0, trimming = false;
// arrumar a cache é pesado (lista dezenas de milhares de quadrados): só de 3000 em 3000 quadrados novos, um de cada
// vez, e tira de uma vez 10% a mais (assim não volta a ser preciso logo a seguir). Antes era de 300 em 300 e o mapa
// ficava à espera enquanto arrumava.
function trimTiles() {
  if (trimming) return;
  trimming = true;
  caches.open(TILES).then((c) => c.keys().then((keys) => {
    const extra = keys.length - MAX_TILES * 0.9;
    const jobs = [];
    for (let i = 0; i < extra; i++) jobs.push(c.delete(keys[i]));
    return Promise.all(jobs);
  })).catch(() => {}).then(() => { trimming = false; });
}
const corsOk = {}; // por servidor: aceita pedidos CORS? (sem CORS não se pode guardar sem gastar espaço enorme)

function tile(req, host) {
  return caches.open(TILES).then((c) => c.match(req.url).then((hit) => {
    if (hit) return hit;
    const plain = () => fetch(req);
    if (corsOk[host] === false) return plain();
    return fetch(req.url, { mode: "cors", credentials: "omit" }).then((resp) => {
      corsOk[host] = true;
      if (resp.ok) {
        c.put(req.url, resp.clone());
        if (++puts % 3000 === 0) setTimeout(trimTiles, 5000);
      }
      return resp;
    }, () => {
      if (corsOk[host] === undefined) corsOk[host] = false;
      return plain();
    });
  }));
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (TILE_HOSTS.indexOf(url.hostname) !== -1) { e.respondWith(tile(req, url.hostname)); return; }

  if (LIB_HOSTS.indexOf(url.hostname) !== -1) {
    e.respondWith(caches.open(LIBS).then((c) => c.match(req).then((hit) => hit || fetch(req).then((resp) => {
      if (resp.ok || resp.type === "opaque") c.put(req, resp.clone());
      return resp;
    }))));
    return;
  }

  if (url.origin !== location.origin) return; // rotas, pesquisas, tempo: sempre da rede

  if (url.pathname.includes("/data/")) {
    // índice: rede primeiro (diz se há dados novos). zonas: cache primeiro, atualiza em fundo.
    const isIndex = url.pathname.endsWith("/index.json");
    e.respondWith(caches.open(DATA).then((c) => c.match(req).then((hit) => {
      const net = fetch(req).then((resp) => { if (resp.ok) c.put(req, resp.clone()); return resp; });
      // índice: com rede fraca não fica à espera mais de 3 s se já houver um guardado
      if (isIndex) return hit ? Promise.race([net, new Promise((ok) => setTimeout(() => ok(hit), 3000))]).catch(() => hit) : net;
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    })));
    return;
  }

  // ficheiros da app: o que está guardado nesta versão primeiro (abre logo); o resto vem da rede
  if (SHELL_PATHS.has(url.pathname.replace(BASE, "./"))) {
    e.respondWith(caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true }))
      .then((hit) => hit || fromNet()));
    return;
  }
  e.respondWith(fromNet());
  function fromNet() {
    // "no-cache": pergunta ao servidor (o GitHub Pages diz aos navegadores para guardar 10 min)
    return fetch(req, { cache: "no-cache" })
      .then((resp) => {
        if (resp.ok && !url.search) { const copy = resp.clone(); caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}); }
        return resp;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((cached) => cached || caches.match("./index.html")));
  }
});

// notificação "a navegar": tocar volta à app (abre-a se estiver fechada)
// notificação "toca para voltar": se a afastares sem querer enquanto a app está em segundo plano, volta a aparecer
self.addEventListener("notificationclose", (e) => {
  const n = e.notification;
  if (!n.data || !n.data.keep) return;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    if (!list.length || list.some((c) => c.visibilityState === "visible")) return null;
    return self.registration.showNotification(n.title, { body: n.body, tag: n.tag, silent: true, requireInteraction: true,
      icon: n.icon, badge: n.badge, actions: n.actions, data: n.data });
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) return c.focus();
    return self.clients.openWindow ? self.clients.openWindow(url) : null;
  }));
});
