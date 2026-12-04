"""Verifica a app com os servidores REAIS (OSRM, Valhalla, dados de Portugal), no GitHub Actions.
Abre a app servida da pasta do repositório, pede rotas reais e escreve no registo as opções que aparecem
(título, tempo, km, portagem, ferry, terra). Serve para confirmar o que o David vê no telemóvel."""
import json, sys, time
from playwright.sync_api import sync_playwright

CASOS = [
    # (nome, origem, destino, preferência de portagens, modo)
    ("Lisboa -> Decathlon Viseu (sem portagens)", [38.7369, -9.1427], [40.6448, -7.9097], "without", "fast"),
    ("Lisboa -> Decathlon Viseu (com portagens)", [38.7369, -9.1427], [40.6448, -7.9097], "with", "fast"),
    ("Lisboa -> Esposende (sem portagens)", [38.7369, -9.1427], [41.5330, -8.7810], "without", "fast"),
    ("Setúbal -> Soltroia (sem portagens)", [38.5244, -8.8882], [38.3920, -8.8460], "without", "fast"),
    ("Amadora -> Pontinha (sem portagens)", [38.7590, -9.2390], [38.7680, -9.1990], "without", "fast"),
    ("Lisboa -> Guarda (sem portagens)", [38.7369, -9.1427], [40.5373, -7.2676], "without", "fast"),
    ("Lisboa -> Decathlon Viseu MAIS CURTA (sem portagens)", [38.7369, -9.1427], [40.6448, -7.9097], "without", "shortest"),
    ("Lisboa -> Decathlon Viseu CURVAS (sem portagens)", [38.7369, -9.1427], [40.6448, -7.9097], "without", "curvy"),
    ("Lisboa -> Esposende MAIS CURTA (com portagens)", [38.7369, -9.1427], [41.5330, -8.7810], "with", "shortest"),
    ("Volta com curvas 20 km (São João das Lampas)", [38.8700, -9.3300], None, "without", "loop:curvy:20"),
    ("Volta rápida 40 km (São João das Lampas)", [38.8700, -9.3300], None, "without", "loop:fast:40"),
]

def main(base):
    out = []
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(geolocation={"latitude": 38.7369, "longitude": -9.1427}, permissions=["geolocation"], viewport={"width": 412, "height": 860})
        page = ctx.new_page()
        logs = []
        page.on("console", lambda m: logs.append(m.text) if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: logs.append("ERRO: " + str(e)))
        for nome, o, d, pref, mode in CASOS:
            page.goto(base + "/index.html"); page.wait_for_timeout(4000)
            page.evaluate("(a) => { RC.settings.tollPref = a[0]; RC.settings.surface = 'paved'; RC.saveSettings(); RC.state.lastLatLng = a[1]; }", [pref, o])
            t0 = time.time()
            if mode.startswith("loop:"):
                _, style, km = mode.split(":")
                page.evaluate("(a) => RC.requestLoop(a[0], a[1], a[2])", [o, int(km), style])
            else:
                page.evaluate("(a) => RC.requestRoute(a[0], a[1], 'Teste', a[2])", [o, d, mode])
            # espera pela escolha de rotas ou por uma rota ativa
            for _ in range(240):
                page.wait_for_timeout(500)
                if page.evaluate("document.getElementById('route-choices-sheet').classList.contains('open') || RC.nav.active()"):
                    break
            page.wait_for_timeout(500)
            info = page.evaluate("""() => {
              const opts = [...document.querySelectorAll('#route-choices-list .sheet-opt')].map(e => e.innerText.replace(/\\n/g, ' | '));
              return { opts, active: RC.nav.active(), chip: document.getElementById('search-sub').textContent, label: document.getElementById('search-label').textContent,
                       dbg: (window.__rcDebug || []).slice(-40) };
            }""")
            info["secs"] = round(time.time() - t0, 1)
            print("\n=== " + nome + " (" + str(info["secs"]) + " s)")
            for x in info["opts"]: print("  - " + x)
            if info["active"]: print("  (rota única ativa) " + info["label"] + " · " + info["chip"])
            for x in info["dbg"]:
                if x["w"] != "collect": print("    dbg: " + json.dumps(x, ensure_ascii=False)[:900])
            page.screenshot(path="verificar_%d.png" % len(out))
            out.append({"caso": nome, **info})
            if page.evaluate("RC.nav.active()"): page.evaluate("RC.nav.clear()")
        print("\nerros na consola:", logs[:30])
        b.close()
    json.dump(out, open("verificar.json", "w"), ensure_ascii=False, indent=1)

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000")
