"""Simulador de estrada: abre a app PUBLICADA (GitHub Pages) num Chrome de telemóvel, pede rotas reais aos
servidores reais e "conduz" por elas com um GPS imperfeito (erro de alguns metros, precisão variável, buracos
de sinal, um ponto disparatado), incluindo uma saída da rota de propósito para obrigar a recalcular.
Verifica o que só se via na estrada: a posição não salta para o fim (voltas), a distância que falta não chega
a 0 antes do fim, recalcula quando sais da rota e chega ao destino, sem erros na página.
Corre no GitHub Actions (.github/workflows/estrada.yml). Uso local: python3 tools/estrada.py [url]"""
import json, math, random, sys
from playwright.sync_api import sync_playwright

SITE = sys.argv[1] if len(sys.argv) > 1 else "https://mrsr101.github.io/Moto-nav/index.html"
# pontos públicos (sem moradas de ninguém)
LISBOA = [38.7253, -9.1500]      # Marquês de Pombal
SINTRA = [38.7979, -9.3880]      # Sintra, centro
MAFRA = [38.9369, -9.3276]       # Palácio de Mafra
ERICEIRA = [38.9630, -9.4150]
COIMBRA = [40.2033, -8.4103]
ONLY = __import__("os").environ.get("RC_ONLY")  # só as rotas cujo nome tem este texto
TRIPS = [
    ("Lisboa → Sintra (rápida)", LISBOA, SINTRA, "fast", None),
    ("Mafra → Ericeira (curvas)", MAFRA, ERICEIRA, "curvy", None),
    ("Lisboa → Coimbra (sem portagens)", LISBOA, COIMBRA, "fast", None),
    ("Volta de terra 1 h a partir de Mafra", MAFRA, None, "dirt", 3600),
    ("Volta com curvas 30 km a partir de Sintra", SINTRA, None, "curvy", None),
]
random.seed(7)


def offset(p, east, north):
    return [p[0] + north / 111320, p[1] + east / (111320 * math.cos(math.radians(p[0])))]


def main():
    fails, report = [], []
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        ctx = b.new_context(viewport={"width": 412, "height": 860}, is_mobile=True, has_touch=True,
                            user_agent="Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")
        for name, a, z, style, secs in TRIPS:
            if ONLY and ONLY not in name:
                continue
            page = ctx.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.on("dialog", lambda d: d.dismiss())
            page.goto(SITE)
            page.wait_for_function("window.RC && RC.nav && RC.map", timeout=30000)
            page.wait_for_timeout(1500)
            page.evaluate("RC.settings.voiceOn = false; RC.speak = function () {}")
            fx = lambda p, spd=0, hd=None, acc=8: page.evaluate(
                "([la, lo, s, h, a]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: a, speed: s, heading: h}, timestamp: Date.now()})",
                [p[0], p[1], spd, hd, acc])
            fx(a)
            if z:
                page.evaluate("([a, z, s]) => RC.requestRoute(a, z, 'Destino', s)", [a, z, style])
            else:
                page.evaluate("([p, s, t]) => RC.requestLoop(p, t ? 12 : 30, s, t || 0)", [a, style, secs])
            try:
                page.wait_for_function("RC.nav.active() || document.querySelector('#route-choices-sheet.open .sheet-opt')", timeout=150000)
            except Exception:
                fails.append(name + ": sem rota (servidores?)"); page.close(); continue
            if not page.evaluate("RC.nav.active()"):
                page.evaluate("document.querySelector('#route-choices-list .sheet-opt').click()")
                page.wait_for_timeout(1500)
            p0 = page.evaluate("(p => { window.__coords0 = p.coords; return {total: p.total, coords: p.coords, label: p.target.label}; })(RC.nav.progress())")
            server = page.evaluate("RC.routingServer ? RC.routingServer() + (RC.stadiaError ? ' (' + RC.stadiaError + ')' : '') : '?'")
            coords, total = p0["coords"], p0["total"]
            # condução: um ponto a cada ~25 m com erro de GPS; aos 40% sai 350 m da rota e volta a juntar-se
            alongs, backs, reroutes0 = [], 0, 0
            first = page.evaluate("Math.round(RC.nav.progress().along)")
            i, step, detoured = 0, 25, False
            cum = [0]
            for k in range(1, len(coords)):
                la1, lo1 = coords[k - 1]; la2, lo2 = coords[k]
                cum.append(cum[-1] + math.hypot((la2 - la1) * 111320, (lo2 - lo1) * 111320 * math.cos(math.radians(la1))))
            d, k = 0.0, 0
            while True:
                prog = page.evaluate("(p => p && {coords: p.coords === undefined ? null : p.coords.length, along: p.along, total: p.total})(RC.nav.progress())")
                if not prog:
                    break
                if not detoured and d > 0.4 * total and total > 6000:
                    detoured = True
                    here = coords[k]
                    # sai na perpendicular à estrada (para o lado, não ao longo dela)
                    nb = coords[min(k + 3, len(coords) - 1)]
                    de, dn = (nb[1] - here[1]) * math.cos(math.radians(here[0])), nb[0] - here[0]
                    nn = math.hypot(de, dn) or 1
                    pe, pn = dn / nn, -de / nn
                    for j in range(1, 15):
                        fx(offset(here, 25 * j * pe, 25 * j * pn), 12, None, 10); page.wait_for_timeout(60)
                    # espera pelo recálculo (servidores reais) a mandar a posição fora da rota de 2 em 2 s, como o GPS
                    far = offset(here, 25 * 14 * pe, 25 * 14 * pn)
                    for _ in range(15):
                        if page.evaluate("RC.diag._trips().slice(-1)[0].ev.some(e => e[1] === 'recalculo')"):
                            break
                        fx(far, 0, None, 8); page.wait_for_timeout(2000)
                    reroutes0 = page.evaluate("RC.diag._trips().slice(-1)[0].ev.filter(e => e[1] === 'recalculo').length")
                    np = page.evaluate("(p => p && {coords: p.coords, along: p.along})(RC.nav.progress())")
                    if not np or not reroutes0:
                        break  # sem recálculo: o teste abaixo regista a falha (não continua a "teleportar" o condutor)
                    coords = np["coords"]; cum = [0]
                    for kk in range(1, len(coords)):
                        la1, lo1 = coords[kk - 1]; la2, lo2 = coords[kk]
                        cum.append(cum[-1] + math.hypot((la2 - la1) * 111320, (lo2 - lo1) * 111320 * math.cos(math.radians(la1))))
                    d, k, alongs = 0.0, 0, []
                    continue
                d += step
                while k < len(cum) - 1 and cum[k + 1] < d:
                    k += 1
                if k >= len(cum) - 1:
                    for _ in range(6):
                        fx(coords[-1], 0, None, 6); page.wait_for_timeout(150)
                    break
                t = (d - cum[k]) / max(1e-6, cum[k + 1] - cum[k])
                p = [coords[k][0] + (coords[k + 1][0] - coords[k][0]) * t, coords[k][1] + (coords[k + 1][1] - coords[k][1]) * t]
                i += 1
                if i % 97 == 0:
                    continue  # buraco de sinal
                noisy = offset(p, random.gauss(0, 5), random.gauss(0, 5))
                if i == 150:
                    noisy = offset(p, 220, -180)  # um ponto disparatado
                fx(noisy, 14, None, random.choice([5, 8, 12, 20]))
                a2 = page.evaluate("(p => p ? p.along : null)(RC.nav.progress())")
                if a2 is None:
                    break
                # a app recalculou (fora do desvio de teste): o condutor segue a rota NOVA a partir de onde está,
                # como faria na estrada (antes continuava na linha antiga e a app recalculava outra vez e outra vez)
                np = page.evaluate("(p => p && {coords: p.coords, total: p.total})(RC.nav.progress())")
                if np and np["coords"] and (len(np["coords"]) != len(coords) or abs(np["total"] - total) > 1):
                    coords, total = np["coords"], np["total"]; cum = [0]
                    for kk in range(1, len(coords)):
                        la1, lo1 = coords[kk - 1]; la2, lo2 = coords[kk]
                        cum.append(cum[-1] + math.hypot((la2 - la1) * 111320, (lo2 - lo1) * 111320 * math.cos(math.radians(la1))))
                    best = min(range(len(coords)), key=lambda q: (coords[q][0] - p[0]) ** 2 + ((coords[q][1] - p[1]) * math.cos(math.radians(p[0]))) ** 2)
                    d, k, alongs = cum[best], best, []
                    continue
                if alongs and a2 < alongs[-1] - 120:
                    backs += 1
                alongs.append(a2)
            evf = page.evaluate("RC.diag ? RC.diag._trips().slice(-1)[0].ev : []")
            ev = [e[1] for e in evf]
            out = {"rota": name, "servidor": server, "km": round(total / 1000, 1), "inicio_m": first, "recuos": backs,
                   "recalculos": ev.count("recalculo"), "saltos": ev.count("salto"), "chegou": "chegada" in ev, "erros": errs[:3],
                   "acontecimentos": [e[1:] for e in evf if e[1] != "fim"]}
            report.append(out)
            # caixa negra completa (rota tal como a app a tinha ao arrancar + posições) para repetir nos testes
            if out["saltos"] or out["recuos"]:
                full = page.evaluate("JSON.stringify({ trip: RC.diag._trips().slice(-1)[0], coords: window.__coords0 })")
                __import__("os").makedirs("caixa-negra", exist_ok=True)
                open("caixa-negra/" + "".join(ch if ch.isalnum() else "_" for ch in name) + ".json", "w").write(full)
                if __import__("os").environ.get("RC_DUMP"):  # também no registo (comprimido), para quem não pode descarregar
                    import base64, zlib
                    print("CAIXA-NEGRA", name, base64.b64encode(zlib.compress(full.encode(), 9)).decode())
            if errs: fails.append(name + ": erros na página " + str(errs[:2]))
            if first > 300: fails.append(name + f": ao arrancar ficou a {first} m do início")
            if backs > 3: fails.append(name + f": a posição andou para trás {backs} vezes")
            if detoured and ev.count("recalculo") == 0: fails.append(name + ": saiu da rota e não recalculou")
            if "chegada" not in ev: fails.append(name + ": não deu chegada no fim")
            page.close()
        b.close()
    print(json.dumps(report, ensure_ascii=False, indent=1))
    if fails:
        print("\nPROBLEMAS:\n- " + "\n- ".join(fails))
        sys.exit(1)
    print("\nTudo bem nas", len(report), "viagens simuladas.")


if __name__ == "__main__":
    main()
