"""Diagnóstico: evitar praças de portagem no Valhalla público funciona? (exclude_locations vs exclude_polygons)"""
import json, math, urllib.parse, urllib.request
V = "https://valhalla1.openstreetmap.de/route"
LIS, VIS = {"lat": 38.7369, "lon": -9.1427}, {"lat": 40.6448, "lon": -7.9097}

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
            d = {"error": f"HTTP {e.code}"}
    t = d.get("trip") or {}
    names = []
    for m in (t.get("legs") or [{}])[0].get("maneuvers", []):
        for n in m.get("street_names") or []:
            if n.startswith("A") and n not in names:
                names.append(n)
    print(label, "->", json.dumps({"err": d.get("error"), "km": t.get("summary", {}).get("length"), "min": round(t.get("summary", {}).get("time", 0) / 60), "toll": t.get("summary", {}).get("has_toll"), "A": names[:12]}, ensure_ascii=False))

def dist(a, b):
    return math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * math.cos(math.radians(a[0])))

d = json.load(open("data/toll/points.json"))
refs = d["refs"]
pts = [(p[0] / 1e5, p[1] / 1e5, refs[p[2]] if p[2] >= 0 else "") for p in d["p"]]
a1 = [p for p in pts if p[2] == "A1" and 38.75 < p[0] < 40.7]
print("praças da A1 entre Lisboa e Viseu:", len(a1))
# grupos (praça com várias cabines = um grupo)
groups = []
for p in a1:
    g = next((g for g in groups if dist(g[0], p) < 300), None)
    (g.append(p) if g else groups.append([p]))
print("grupos:", len(groups))
def sq(g, m=40):
    la = [p[0] for p in g]; lo = [p[1] for p in g]
    a, b = m / 111320, m / 111320 / 0.77
    r = lambda v: round(v, 5)
    return [[r(min(lo) - b), r(min(la) - a)], [r(max(lo) + b), r(min(la) - a)], [r(max(lo) + b), r(max(la) + a)], [r(min(lo) - b), r(max(la) + a)], [r(min(lo) - b), r(min(la) - a)]]
base = {"locations": [LIS, VIS], "costing": "motorcycle", "costing_options": {"motorcycle": {"use_tolls": 1, "use_ferry": 0}}}
q(base, "normal (use_tolls 1)")
q(dict(base, costing_options={"motorcycle": {"use_tolls": 0}}), "use_tolls 0")
q(dict(base, exclude_locations=[{"lat": round(p[0], 5), "lon": round(p[1], 5)} for p in a1[:50]]), f"exclude_locations ({min(50, len(a1))} cabines)")
q(dict(base, exclude_polygons=[sq(g) for g in groups[:20]]), f"exclude_polygons ({min(20, len(groups))} praças)")
