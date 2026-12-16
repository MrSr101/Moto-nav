"""Testa (no GitHub Actions) se o script da app (android/.../assets/gmaps-tracado.js) consegue ler o traçado
da página do Google Maps. Uso: python tools/gmaps_tracado.py"""
import json, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

JS = Path(__file__).resolve().parent.parent.joinpath("android/app/src/main/assets/gmaps-tracado.js").read_text()
CASOS = [
    ("Lisboa → Sintra", [38.7139, -9.1394], [38.8029, -9.3817], []),
    ("Mafra → Ericeira", [38.9369, -9.3317], [38.9640, -9.4170], []),
    ("Lisboa → Coimbra (paragem em Leiria)", [38.7139, -9.1394], [40.2033, -8.4103], [[39.7436, -8.8071]]),
]
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
falhas = 0
with sync_playwright() as p:
    b = p.chromium.launch()
    for nome, a, z, mids in CASOS:
        ctx = b.new_context(user_agent=UA, locale="pt-PT", viewport={"width": 1280, "height": 900})
        ctx.add_init_script(JS)
        page = ctx.new_page()
        pts = [a] + mids + [z]
        url = "https://www.google.com/maps/dir/" + "/".join("%.6f,%.6f" % tuple(q) for q in pts) + "/data=!4m2!4m1!3e0?hl=pt-PT"
        t0 = time.time()
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        res = []
        for _ in range(30):
            page.wait_for_timeout(1000)
            try:
                res = json.loads(page.evaluate("(a) => window.__rcTracado ? window.__rcTracado(a[0], a[1]) : '[]'", [a, z]))
            except Exception as e:
                res = []
            if res:
                break
        n = page.evaluate("window.__rcT ? window.__rcT.texts.length : -1")
        print(nome, "| respostas apanhadas:", n, "| url final:", page.url[:90])
        if not res and "--dump" in sys.argv:
            import re
            tx = page.evaluate("window.__rcT.texts.concat([document.documentElement.innerHTML])")
            urls = page.evaluate("performance.getEntriesByType('resource').map(e => e.name).filter(u => /maps\\/(preview|rpc)|direction/.test(u)).slice(0, 12)")
            print("   pedidos:", [u[:110] for u in urls])
            durl = [u for u in urls if "preview/directions" in u]
            if durl:
                import base64, zlib, gzip
                b64 = page.evaluate("""(u) => fetch(u, {credentials: 'include'}).then(r => r.arrayBuffer()).then(b => { let s = ''; const a = new Uint8Array(b); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); })""", durl[0])
                raw = base64.b64decode(b64)
                print("   direções: %d bytes, início %r" % (len(raw), raw[:24]))
                for nome_d, f in [("zlib", lambda d: zlib.decompress(d)), ("raw", lambda d: zlib.decompress(d, -15)), ("gzip", lambda d: gzip.decompress(d)),
                                  ("zlib+1", lambda d: zlib.decompress(d[1:])), ("raw+1", lambda d: zlib.decompress(d[1:], -15)), ("raw+5", lambda d: zlib.decompress(d[5:], -15))]:
                    try:
                        out = f(raw)
                        print("      %s → %d bytes: %r" % (nome_d, len(out), out[:300]))
                    except Exception as e:
                        print("      %s: %s" % (nome_d, str(e)[:60]))
                try:
                    import brotli
                    out = brotli.decompress(raw); print("      brotli → %d: %r" % (len(out), out[:300]))
                except Exception as e:
                    print("      brotli:", str(e)[:60])
            for k, t in enumerate(tx):
                longs = re.findall(r'"((?:[^"\\]|\\.){60,})"', t)
                print("   texto %d: %d car., %d textos longos; início: %r" % (k, len(t), len(longs), t[:160]))
                for key in ["%.2f" % z[0], "%.2f" % a[0], str(int(z[0] * 1e7))[:5]]:
                    i = t.find(key)
                    if i >= 0: print("      perto de %s: %r" % (key, t[max(0, i - 120):i + 200]))
                for L in sorted(longs, key=len, reverse=True)[:2]:
                    print("      longo (%d): %r" % (len(L), L[:150]))
        if not res:
            falhas += 1
            print("   NADA ENCONTRADO", round(time.time() - t0, 1), "s")
            page.screenshot(path="gmaps_%d.png" % falhas)
        for r in res:
            print("   rota: %.1f km, %d pontos, começa %s acaba %s" % (r["m"] / 1000, len(r["pts"]), r["pts"][0], r["pts"][-1]))
        ctx.close()
    b.close()
sys.exit(1 if falhas else 0)
