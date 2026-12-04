"""Diagnóstico: o Valhalla público aceita exclude_polygons / exclude_locations / use_ferry? Quantos?"""
import json, urllib.parse, urllib.request
V = "https://valhalla1.openstreetmap.de/route"
A, B = {"lat": 38.7369, "lon": -9.1427}, {"lat": 41.5330, "lon": -8.7810}

def q(body, label):
    url = V + "?json=" + urllib.parse.quote(json.dumps(body))
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "RotaCurva-diag"}), timeout=60) as r:
            d = json.loads(r.read())
    except urllib.error.HTTPError as e:
        raw = e.read() or b"{}"
        try:
            d = json.loads(raw)
        except ValueError:
            d = {"error": f"HTTP {e.code} {raw[:80]!r}"}
    print(label, "->", json.dumps({"err": d.get("error"), "code": d.get("error_code"), "km": (d.get("trip") or {}).get("summary", {}).get("length"), "url_len": len(url)}))

def sq(la, lo, m=30):
    a, b = m / 111320, m / 111320 / 0.77
    r = lambda v: round(v, 5)
    return [[r(lo - b), r(la - a)], [r(lo + b), r(la - a)], [r(lo + b), r(la + a)], [r(lo - b), r(la + a)], [r(lo - b), r(la - a)]]

base = {"locations": [A, B], "costing": "motorcycle", "costing_options": {"motorcycle": {"use_tolls": 1, "use_ferry": 0}}}
q(base, "sem exclusões")
for n in (20, 30, 40, 60):
    q(dict(base, exclude_polygons=[sq(39.0 + i * 0.05, -8.9) for i in range(n)]), f"{n} quadrados de 60 m")
q(dict(base, exclude_locations=[{"lat": 39.0 + i * 0.05, "lon": -8.9} for i in range(10)]), "10 exclude_locations")
q(dict(base, exclude_locations=[{"lat": 39.0 + i * 0.02, "lon": -8.9} for i in range(50)]), "50 exclude_locations")
q(dict(base, exclude_polygons=[sq(39.0 + i * 0.05, -8.9, 300) for i in range(10)]), "10 quadrados de 600 m")
q(dict(base, exclude_polygons=[sq(39.0 + i * 0.05, -8.9, 1000) for i in range(5)]), "5 quadrados de 2 km")
# passar a A1 de Lisboa ao Porto: excluir a praça de Alverca/Castanheira obriga a outro caminho?
q(dict(base, exclude_polygons=[sq(38.988, -8.985, 150)]), "praça de portagem perto de Alverca (A1)")
