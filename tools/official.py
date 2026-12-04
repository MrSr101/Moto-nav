"""
Fontes oficiais usadas pelo gerador (tools/build_data.py), descarregadas a cada atualização:

- Infraestruturas de Portugal, mapa "Portagens" (ArcGIS, serviço pttolls): linhas das autoestradas com
  portagem tradicional (camada 4) e eletrónica (camada 0). É a lista oficial de onde se paga HOJE (já sem as
  ex-SCUT que deixaram de pagar em 2025). Serve para limpar as portagens do OpenStreetMap, que às vezes
  ainda marcam estradas que já não se pagam.
- ANSR, "Radares à Vista" (radaresavista.pt): os locais de controlo de velocidade do SINCRO com
  coordenadas, estrada, sentido, tipo (instantânea/média) e limite.

Se uma fonte falhar, o gerador continua só com o OpenStreetMap (como antes).
"""
import json
import math
import urllib.request

UA = "RotaCurva/1.0 (+https://github.com/MrSr101/Moto-nav)"
IP_TOLLS = "https://utility.arcgis.com/usrsvcs/servers/98e22e48f7f84361b6428537ce9b017b/rest/services/webapps/pttolls/MapServer"
ANSR = "https://radaresavista.pt/wp-content/themes/ansr-radares/dataTest.json"


def _get(url, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def dist_m(a, b):
    return math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * math.cos(math.radians(a[0])))


def bearing(a, b):
    return (math.degrees(math.atan2((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0])) + 360) % 360


def angle_diff(a, b):
    return abs((b - a + 540) % 360 - 180)


def seg_near(p, a, b):
    """distância (m) de p ao segmento ab e o ponto mais próximo"""
    k = math.cos(math.radians(p[0]))
    ax, ay = (a[1] - p[1]) * k, a[0] - p[0]
    bx, by = (b[1] - p[1]) * k, b[0] - p[0]
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / l2)) if l2 > 0 else 0.0
    px, py = ax + dx * t, ay + dy * t
    return math.hypot(px, py) * 111320, (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), t


class SegGrid:
    """grelha de segmentos (células de ~cell_m) para perguntar 'há uma linha destas a menos de X m?'"""

    def __init__(self, cell_m=200):
        self.cell = cell_m / 111320
        self.g = {}

    def add_line(self, pts, data):
        for a, b in zip(pts, pts[1:]):
            n = max(1, int(dist_m(a, b) / (self.cell * 111320 / 2)) + 1)
            seen = set()
            for i in range(n + 1):
                la = a[0] + (b[0] - a[0]) * i / n
                lo = a[1] + (b[1] - a[1]) * i / n
                k = (int(la // self.cell), int(lo // self.cell))
                if k not in seen:
                    seen.add(k)
                    self.g.setdefault(k, []).append((a, b, data))

    def all_near(self, p, max_m):
        """[(distância, dados, ponto, a, b)] de todos os segmentos até max_m"""
        cy, cx = int(p[0] // self.cell), int(p[1] // self.cell)
        r = int(max_m / (self.cell * 111320)) + 1
        out, seen = [], set()
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                for a, b, data in self.g.get((cy + dy, cx + dx), ()):
                    key = (a, b, id(data) if not isinstance(data, (int, tuple)) else data)
                    if key in seen:
                        continue
                    seen.add(key)
                    d, q, _ = seg_near(p, a, b)
                    if d <= max_m:
                        out.append((d, data, q, a, b))
        out.sort(key=lambda x: x[0])
        return out

    def near(self, p, max_m):
        """(distância, dados, ponto) do segmento mais perto até max_m, ou None"""
        cy, cx = int(p[0] // self.cell), int(p[1] // self.cell)
        r = int(max_m / (self.cell * 111320)) + 1
        best = None
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                for a, b, data in self.g.get((cy + dy, cx + dx), ()):
                    d, q, _ = seg_near(p, a, b)
                    if d <= max_m and (best is None or d < best[0]):
                        best = (d, data, q, a, b)
        return best


def norm_ref(r):
    """'A 9;A 16' -> 'A9'; 'EN 223' / 'N223' -> 'N223'; 'IC 19' -> 'IC19'"""
    r = (r or "").split(";")[0].strip().upper().replace(" ", "")
    if r.startswith("EN"):
        r = "N" + r[2:]
    return r


def ip_paid_tolls():
    """[(estrada, [(lat, lon), ...])] das autoestradas onde hoje se paga (portagem tradicional ou eletrónica)"""
    out = []
    for layer in (4, 0):
        off = 0
        while True:
            url = (f"{IP_TOLLS}/{layer}/query?where=1%3D1&outFields=roadnumber,portagem&outSR=4326"
                   f"&maxAllowableOffset=0.00003&f=geojson&resultOffset={off}&resultRecordCount=100")
            d = json.loads(_get(url))
            feats = d.get("features") or []
            for f in feats:
                g = f.get("geometry") or {}
                lines = g.get("coordinates") or []
                if g.get("type") == "LineString":
                    lines = [lines]
                for line in lines:
                    pts = [(c[1], c[0]) for c in line]
                    if len(pts) >= 2:
                        out.append((norm_ref((f.get("properties") or {}).get("roadnumber")), pts))
            if len(feats) < 100:
                break
            off += 100
    if len(out) < 20:
        raise RuntimeError(f"poucas linhas de portagem oficiais ({len(out)})")
    return out


CARD = {"Norte-Sul": 180, "Sul-Norte": 0, "Este-Oeste": 270, "Oeste-Este": 90}


def ansr_radars():
    """[{ref, lat, lon, kind (0 instantânea, 1 média), dir (graus do sentido ou -1), ms, len_m}]"""
    d = json.loads(_get(ANSR))
    out = []
    for x in d:
        try:
            c = x["Coordenada"].replace("°", "").replace("Â", "").split(",")
            lat, lon = float(c[0]), float(c[1])
            if lon > 0:
                lon = -lon
        except (KeyError, ValueError, IndexError):
            continue
        kind = 1 if (x.get("Tipo") or "").upper() == "VM" else 0
        try:
            L = abs(float(x.get("Km Final")) - float(x.get("Km Inicial"))) * 1000
        except (TypeError, ValueError):
            L = 0
        ms = int(float(x.get("Velocidade") or 0))
        out.append({"ref": norm_ref(x.get("Estrada")), "lat": lat, "lon": lon, "kind": kind,
                    "dir": CARD.get((x.get("Sentido") or "").strip(), -1), "ms": ms, "len": L})
    if len(out) < 50:
        raise RuntimeError(f"poucos radares oficiais ({len(out)})")
    return out


# preço por km (classe 1) de cada autoestrada: soma das tarifas de 2024 do relatório do IMT
# (DL 38/2025, art. 28.º) a dividir pelo comprimento oficial com portagem, +5% (subidas de 2025 e 2026)
RATE = {"A1": .081, "A2": .094, "A3": .095, "A4": .087, "A5": .092, "A6": .091, "A7": .105, "A8": .089,
        "A9": .10, "A10": .10, "A11": .098, "A12": .097, "A13": .10, "A14": .07, "A15": .10, "A16": .105,
        "A17": .10, "A19": .085, "A21": .104, "A28": .07, "A29": .072, "A32": .105, "A33": .05, "A41": .074,
        "A42": .08, "A43": .10, "A44": .09}
# pontes do Tejo: valor fixo, só no sentido sul -> norte (a praça fica desse lado)
BRIDGES = [((38.6760, -9.1740), "Ponte 25 de Abril", 2.2), ((38.7200, -8.9587), "Ponte Vasco da Gama", 3.35)]
