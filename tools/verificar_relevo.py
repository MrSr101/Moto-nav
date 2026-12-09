"""Calibrar a inclinação da estrada (grade.js) com um sítio onde o David mediu: Bombacias, Estrada do Casal
Sequeiro / Rua dos Casais, com 23% de inclinação (a app dizia 16%).
Vai buscar a estrada ao OpenStreetMap (Overpass), pede o relevo ao Open-Meteo de 10 em 10 m e mostra a
inclinação máxima que se obtém com várias amostragens/janelas (a que a app usa e outras)."""
import json, math, time, urllib.parse, urllib.request

UA = "RotaCurva/1.0 (+https://github.com/MrSr101/Moto-nav)"

def get(url, data=None, tries=4):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.loads(r.read())
        except Exception as e:  # noqa: BLE001
            if k == tries - 1: raise
            print("  (falhou, tento outra vez:", str(e)[:80], ")"); time.sleep(4)

def dist(a, b):
    return math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * math.cos(math.radians(a[0])))

loc = get("https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + urllib.parse.quote("Bombacias, Portugal"))
lat, lon = float(loc[0]["lat"]), float(loc[0]["lon"])
print("Bombacias:", lat, lon, loc[0].get("display_name"))
q = '[out:json][timeout:60];way(around:2000,%f,%f)["highway"]["name"~"Casal Sequeiro|Rua dos Casais"];out geom;' % (lat, lon)
d = None
for attempt in range(6):
    for host in ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"):
        try:
            d = get(host, ("data=" + urllib.parse.quote(q)).encode()); break
        except Exception as e:  # noqa: BLE001
            print("overpass falhou:", host, e); time.sleep(5)
    if d: break
ways = d.get("elements", [])
print("estradas encontradas:", [(w.get("tags", {}).get("name"), len(w.get("geometry", []))) for w in ways])
for w in ways:
    pts = [(g["lat"], g["lon"]) for g in w["geometry"]]
    # reamostrar de 10 em 10 m
    P, acc = [pts[0]], 0.0
    for a, b in zip(pts, pts[1:]):
        L = dist(a, b); n = max(1, int(L // 10))
        for k in range(1, n + 1):
            P.append((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n))
    if sum(dist(a, b) for a, b in zip(pts, pts[1:])) < 250: continue  # bocados pequenos não dão para medir
    E = []
    for i in range(0, len(P), 100):
        part = P[i:i + 100]
        url = "https://api.open-meteo.com/v1/elevation?latitude=" + ",".join("%.5f" % p[0] for p in part) + "&longitude=" + ",".join("%.5f" % p[1] for p in part)
        E += get(url)["elevation"]; time.sleep(0.3)
    cum = [0.0]
    for a, b in zip(P, P[1:]): cum.append(cum[-1] + dist(a, b))
    def at(x):
        for k in range(1, len(cum)):
            if cum[k] >= x:
                f = (x - cum[k - 1]) / max(1e-6, cum[k] - cum[k - 1]); return E[k - 1] + (E[k] - E[k - 1]) * f
        return E[-1]
    print("\n==", w.get("tags", {}).get("name"), "%.0f m" % cum[-1], "altitudes %.0f..%.0f m" % (min(E), max(E)))
    for step in (10, 40, 100):
        for win in (60, 120, 200):
            # como a app: amostras de 'step' em 'step' m, inclinação numa janela 'win'
            xs = [k * step for k in range(int(cum[-1] // step) + 1)]
            es = [at(x) for x in xs]
            def g(x):
                a0, a1 = max(0, x - win * 0.35), min(cum[-1], x + win * 0.65)
                i0, i1 = a0 / step, a1 / step
                def ip(t):
                    j = min(len(es) - 2, int(t)); f = t - j; return es[j] + (es[j + 1] - es[j]) * f
                return (ip(i1) - ip(i0)) / max(1, a1 - a0) * 100
            gm = max((abs(g(x)) for x in range(0, int(cum[-1]), 10)), default=0)
            print("  amostra %3d m, janela %3d m: inclinação máx. %.1f%%" % (step, win, gm))
