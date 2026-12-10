"""Sonda os tempos das rotas na app publicada (servidores reais): para cada pedido mostra km, tempo da app,
tempo do servidor, km de terra e velocidade média. Serve para afinar o eta.js. Uso: python3 tools/sondar.py"""
import json, sys
from playwright.sync_api import sync_playwright

SITE = "https://mrsr101.github.io/Moto-nav/index.html"
MAFRA, SINTRA, LISBOA = [38.9369, -9.3276], [38.7979, -9.3880], [38.7253, -9.1500]
JOBS = [("loop", MAFRA, "dirt", 3600), ("loop", MAFRA, "curvy", 3600), ("loop", SINTRA, "fast", 3600),
        ("route", LISBOA, SINTRA, "fast"), ("route", MAFRA, [38.9630, -9.4150], "offroad")]
with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={"width": 412, "height": 860}, is_mobile=True)
    for job in JOBS:
        page = ctx.new_page(); page.on("dialog", lambda d: d.dismiss())
        page.goto(SITE); page.wait_for_function("window.RC && RC.nav && RC.map", timeout=30000); page.wait_for_timeout(1200)
        page.evaluate("RC.speak = function () {}; RC.lastChoices = null")
        page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 0}})", job[1])
        if job[0] == "loop":
            page.evaluate("([p, s, t]) => RC.requestLoop(p, 12, s, t)", [job[1], job[2], job[3]])
        else:
            page.evaluate("([a, z, s]) => RC.requestRoute(a, z, 'X', s)", [job[1], job[2], job[3]])
        try:
            page.wait_for_function("RC.lastChoices || RC.nav.active()", timeout=180000)
        except Exception:
            print(job, "sem resposta"); continue
        res = page.evaluate("""() => (RC.lastChoices || [RC.nav.progress() && RC.nav.progress().c]).filter(Boolean).map(c => ({
          titulo: c.title, km: +(c.distance / 1000).toFixed(1), min_app: Math.round(c.duration / 60), min_servidor: Math.round((c.rawDuration || c.duration) / 60),
          terra_km: +((c.unpavedM || 0) / 1000).toFixed(1), kmh_app: +(c.distance / 1000 / (c.duration / 3600)).toFixed(1),
          kmh_terra_servidor: c.eta ? (() => { let m = 0, s = 0; (c.unpaved || []).forEach(r => c.eta.segs.forEach(sg => { const o = Math.max(0, Math.min(sg[1], r.to) - Math.max(sg[0], r.from)); if (o > 0) { m += o; s += sg[4] * o / Math.max(1, sg[1] - sg[0]); } })); return s ? +(m / 1000 / (s / 3600)).toFixed(1) : null; })() : null,
          servidor: RC.routingServer() }))""")
        print(json.dumps({"pedido": [job[0], job[2] if job[0] == "loop" else job[3]], "opcoes": res}, ensure_ascii=False))
        page.close()
    b.close()
