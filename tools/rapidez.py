"""Mede a rapidez da app publicada (servidores reais): quanto demora a abrir e a planear rotas/voltas, quanto desse
tempo é a app a pensar (JavaScript) e quanto é à espera de cada servidor. Uso: python3 tools/rapidez.py
Corre em .github/workflows/rapidez.yml. Mostra por pedido: total, CPU da página, e por servidor n.º de pedidos,
soma e o mais lento."""
import json, sys, time
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

SITE = "https://mrsr101.github.io/Moto-nav/index.html"
MAFRA, SINTRA, LISBOA, ERICEIRA = [38.9369, -9.3276], [38.7979, -9.3880], [38.7253, -9.1500], [38.9630, -9.4150]
JOBS = [("rota rápida Lisboa → Sintra", "route", LISBOA, SINTRA, "fast"),
        ("rota com curvas Mafra → Sintra", "route", MAFRA, SINTRA, "curvy"),
        ("off-road Mafra → Ericeira", "route", MAFRA, ERICEIRA, "offroad"),
        ("volta de 1 h com curvas (Mafra)", "loop", MAFRA, "curvy", 3600),
        ("volta de terra de 1 h (Mafra)", "loop", MAFRA, "dirt", 3600)]


def metric(cdp, name):
    return next(m["value"] for m in cdp.send("Performance.getMetrics")["metrics"] if m["name"] == name)


with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={"width": 412, "height": 860}, is_mobile=True)
    # abrir: 1.ª vez (tudo da rede) e 2.ª vez (do service worker)
    for vez in ("1.ª vez", "2.ª vez"):
        page = ctx.new_page(); t0 = time.time()
        page.goto(SITE); page.wait_for_function("window.RC && RC.nav && RC.map", timeout=60000)
        print("abrir (%s): %.2f s até a app estar pronta" % (vez, time.time() - t0))
        page.wait_for_timeout(4000); page.close()
    ctx.close()
    for job in JOBS:
        ctx = b.new_context(viewport={"width": 412, "height": 860}, is_mobile=True)
        # sem o mapa de Portugal sem rede (descarrega 40 MB à primeira e baralhava as contas)
        ctx.route("**/raw.githubusercontent.com/**", lambda r: r.abort())
        page = ctx.new_page(); page.on("dialog", lambda d: d.dismiss())
        page.goto(SITE); page.wait_for_function("window.RC && RC.nav && RC.map", timeout=60000); page.wait_for_timeout(3000)
        page.evaluate("RC.speak = function () {}; RC.lastChoices = null")
        page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 0}})", job[2])
        page.wait_for_timeout(1500)
        reqs = []
        page.on("requestfinished", lambda r: reqs.append(r))
        cdp = page.context.new_cdp_session(page); cdp.send("Performance.enable")
        cpu0 = metric(cdp, "ScriptDuration")
        t0 = time.time()
        if job[1] == "loop":
            page.evaluate("([p, s, t]) => RC.requestLoop(p, 12, s, t)", [job[2], job[3], job[4]])
        else:
            page.evaluate("([a, z, s]) => RC.requestRoute(a, z, 'X', s)", [job[2], job[3], job[4]])
        try:
            page.wait_for_function("(RC.lastChoices && RC.lastChoices.length) || RC.nav.active()", timeout=180000, polling=100)
        except Exception:
            print(job[0], ": sem resposta em 3 min"); ctx.close(); continue
        total = time.time() - t0
        cpu = metric(cdp, "ScriptDuration") - cpu0
        hosts = {}
        for r in reqs:
            t = r.timing
            if t.get("responseEnd", -1) < 0: continue
            h = hosts.setdefault(urlparse(r.url).hostname, [0, 0.0, 0.0])
            h[0] += 1; h[1] += t["responseEnd"] / 1000; h[2] = max(h[2], t["responseEnd"] / 1000)
        n = page.evaluate("(RC.lastChoices || []).length")
        page.wait_for_timeout(3000)  # o que a app ainda faz depois de mostrar as opções (trânsito, tempo, relevo…)
        hosts_late = len(reqs)
        print("\n%s: %.1f s no total, %.1f s de JavaScript, %d opções" % (job[0], total, cpu, n))
        for k, v in sorted(hosts.items(), key=lambda x: -x[1][1]):
            print("   %-32s %3d pedidos  soma %5.1f s  o mais lento %4.1f s" % (k, v[0], v[1], v[2]))
        ctx.close()
    b.close()
