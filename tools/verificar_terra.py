"""Verifica a fundo a deteção de terra da app (data/unpaved + comparação com a rota), no GitHub Actions.

Para rotas REAIS (pedidas pela própria app aos servidores), cada troço que a app marca como terra é
conferido de duas formas independentes:
  1) Valhalla trace_attributes: que estradas (way_id do OSM) a rota usa nesse troço e o piso que o Valhalla
     lhes dá (surface / unpaved);
  2) API do OpenStreetMap: as etiquetas reais dessas estradas (highway, surface, tracktype, access).
Também procura o contrário em rotas curtas: estradas sem alcatrão por onde a rota passa e que a app NÃO marcou.
Escreve um resumo no registo e em terra.json."""
import json, sys, time, urllib.request, urllib.parse

UA = "RotaCurva/1.0 (+https://github.com/MrSr101/Moto-nav)"
VAL = "https://valhalla1.openstreetmap.de/trace_attributes"
OSM = "https://api.openstreetmap.org/api/0.6/ways.json?ways="
HOME = [38.8700, -9.3300]          # São João das Lampas
ESSL = [38.7713, -9.0989]          # Escola Superior de Saúde de Lisboa (Parque das Nações)
CASOS = [
    ("Casa -> ESSL rápida (só alcatrão)", HOME, ESSL, "fast", "paved"),
    ("Casa -> ESSL mais curta (só alcatrão)", HOME, ESSL, "shortest", "paved"),
    ("Casa -> Mafra rápida (só alcatrão)", HOME, [38.9369, -9.3276], "fast", "paved"),
    ("Casa -> Sintra curvas (só alcatrão)", HOME, [38.8029, -9.3817], "curvy", "paved"),
    ("Casa -> Ericeira off-road", HOME, [38.9630, -9.4150], "offroad", "any"),
    ("Casa -> Montelavar off-road", HOME, [38.8480, -9.2780], "offroad", "any"),
    ("Volta de terra 40 km", HOME, None, "loop:dirt:40", "any"),
    ("Volta de terra 25 km", HOME, None, "loop:dirt:25", "any"),
    ("Volta de terra 40 km (Montemor-o-Novo)", [38.6480, -8.2130], None, "loop:dirt:40", "any"),
    ("Volta rápida 40 km (só alcatrão)", HOME, None, "loop:fast:40", "paved"),
]

last = [0.0]
def get(url, body=None, wait=0):
    time.sleep(max(0, last[0] + wait - time.time()))
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None,
                                 headers={"User-Agent": UA, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except Exception as e:  # noqa: BLE001
        return {"erro": str(e)[:200]}
    finally:
        last[0] = time.time()

def trace(coords):
    body = {"shape": [{"lat": c[0], "lon": c[1]} for c in coords], "costing": "auto", "shape_match": "map_snap",
            "filters": {"attributes": ["edge.way_id", "edge.surface", "edge.unpaved", "edge.use", "edge.road_class", "edge.length", "edge.names"],
                        "action": "include"}}
    d = get(VAL, body, wait=1.2)
    return d.get("edges") or [], d.get("erro") or (d.get("error") if isinstance(d, dict) else None)

def osm_tags(ids):
    out = {}
    ids = sorted(set(i for i in ids if i))
    for k in range(0, len(ids), 100):
        d = get(OSM + ",".join(map(str, ids[k:k + 100])), wait=0.5)
        for e in d.get("elements") or []:
            out[e["id"]] = e.get("tags") or {}
    return out

def main(base):
    resumo = []
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(geolocation={"latitude": HOME[0], "longitude": HOME[1]}, permissions=["geolocation"], viewport={"width": 412, "height": 860})
        page = ctx.new_page()
        for nome, o, d, mode, surf in CASOS:
            page.goto(base + "/index.html"); page.wait_for_timeout(4000)
            page.evaluate("(a) => { window.__rcKeep = true; window.__rcCands = []; window.__rcDebug = []; RC.settings.tollPref = 'without'; RC.settings.surface = a[0]; RC.saveSettings(); RC.state.lastLatLng = a[1]; }", [surf, o])
            t0 = time.time()
            if mode.startswith("loop:"):
                _, style, km = mode.split(":")
                page.evaluate("(a) => RC.requestLoop(a[0], a[1], a[2])", [o, int(km), style])
            else:
                page.evaluate("(a) => RC.requestRoute(a[0], a[1], 'Teste', a[2])", [o, d, mode])
            for _ in range(300):
                page.wait_for_timeout(500)
                if page.evaluate("document.getElementById('route-choices-sheet').classList.contains('open') || RC.nav.active()"):
                    break
            page.wait_for_timeout(500)
            info = page.evaluate("""() => {
              const opts = [...document.querySelectorAll('#route-choices-list .sheet-opt')].map(e => e.innerText.replace(/\\n/g, ' | '));
              const seen = new Set(), cands = [];
              for (const c of (window.__rcCands || [])) {
                const key = Math.round(c.distance) + ':' + Math.round(c.duration);
                if (seen.has(key)) continue; seen.add(key);
                const cum = RC.cumDist(c.coords);
                const cut = (a, b) => c.coords.filter((_, i) => cum[i] >= a && cum[i] <= b);
                cands.push({ km: +(c.distance / 1000).toFixed(1), min: Math.round(c.duration / 60), eng: (c.raw && c.raw.engine) || 'osrm', terra: Math.round(c.unpavedM || 0),
                  runs: (c.unpaved || []).map(r => ({ len: Math.round(r.len), md: r.md, coords: cut(r.from - 20, r.to + 20) })),
                  coords: c.distance < 60000 ? RC.resample(c.coords, 25) : null });
              }
              const dbg = (window.__rcDebug || []).filter(x => x.w !== 'collect').map(x => x.w + ': ' + x.c.join(' | '));
              return { opts, active: RC.nav.active(), label: document.getElementById('search-label').textContent, cands, dbg };
            }""")
            print("\n=== %s (%.0f s)" % (nome, time.time() - t0))
            for x in info["opts"]: print("  opção: " + x)
            if info["active"]: print("  (rota única ativa) " + info["label"])
            for x in info["dbg"]: print("  dbg " + x[:600])
            caso = {"caso": nome, "opts": info["opts"], "runs": [], "falta": []}
            for c in info["cands"][:8]:
                print("  candidato %s %.1f km %d min, terra segundo a app: %d m em %d troços" % (c["eng"], c["km"], c["min"], c["terra"], len(c["runs"])))
                for r in c["runs"][:6]:
                    if len(r["coords"]) < 2: continue
                    edges, err = trace(r["coords"])
                    tags = osm_tags([e.get("way_id") for e in edges])
                    val_unp = sum(e.get("length", 0) * 1000 for e in edges if e.get("unpaved"))
                    ways = []
                    for e in edges:
                        t = tags.get(e.get("way_id"), {})
                        ways.append("%s %s surf=%s tt=%s val=%s/%s %.0fm" % (e.get("way_id"), t.get("highway", "?"), t.get("surface", "-"), t.get("tracktype", "-"),
                                    e.get("surface"), "terra" if e.get("unpaved") else "alc", e.get("length", 0) * 1000))
                    ok = val_unp >= 0.4 * r["len"]
                    print("    troço %d m, mediana %.1f m (%.5f,%.5f): Valhalla diz %d m sem alcatrão -> %s%s" % (r["len"], r.get("md") or 0, r["coords"][len(r["coords"]) // 2][0], r["coords"][len(r["coords"]) // 2][1],
                          val_unp, "CONFIRMADO" if ok else "FALSO POSITIVO?", (" erro: " + str(err)) if err else ""))
                    for w in ways[:8]: print("       " + w)
                    caso["runs"].append({"len": r["len"], "val_unp": val_unp, "ok": ok, "ways": ways, "erro": err})
                # ao contrário: terra por onde a rota passa e a app não viu (só rotas curtas)
                if c["coords"] and len(c["coords"]) > 2:
                    edges, err = trace(c["coords"])
                    unp = [e for e in edges if e.get("unpaved")]
                    if unp:
                        tags = osm_tags([e.get("way_id") for e in unp])
                        tot = sum(e.get("length", 0) * 1000 for e in unp)
                        print("    Valhalla: %d m sem alcatrão na rota inteira (app: %d m)" % (tot, c["terra"]))
                        for e in unp[:8]:
                            t = tags.get(e.get("way_id"), {})
                            print("       %s %s surf=%s tt=%s access=%s %.0fm" % (e.get("way_id"), t.get("highway", "?"), t.get("surface", "-"), t.get("tracktype", "-"), t.get("access", "-"), e.get("length", 0) * 1000))
                        caso["falta"].append({"val": tot, "app": c["terra"]})
                    elif err: print("    (rota inteira: erro %s)" % err)
            resumo.append(caso)
            if page.evaluate("RC.nav.active()"): page.evaluate("RC.nav.clear()")
        b.close()
    tot = [r for c in resumo for r in c["runs"]]
    print("\nRESUMO: %d troços marcados como terra, %d confirmados pelo Valhalla, %d possíveis falsos" % (len(tot), sum(r["ok"] for r in tot), sum(not r["ok"] for r in tot)))
    json.dump(resumo, open("terra.json", "w"), ensure_ascii=False, indent=1)

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000")
