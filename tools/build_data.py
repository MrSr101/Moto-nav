"""
Gera a base de dados de locais e radares de Portugal para a app, a partir do OpenStreetMap.

Corre automaticamente no GitHub (.github/workflows/dados.yml), uma vez por mês.
Entrada: um ficheiro .osm.pbf já filtrado com o osmium (ver o workflow).
Saída (pasta data/):
  data/index.json          -> lista de zonas, contagens e data de geração
  data/poi/<lat>_<lon>.json -> locais de cada zona de 0,25° x 0,25° (~25 km)
  data/radars.json         -> radares de velocidade
  data/unpaved/<lat>_<lon>.json -> estradas de terra/gravilha por onde o OSRM (carro) pode mandar a rota
  data/curvy/<lat>_<lon>.json   -> troços de estrada com muitas curvas (nível 1 a 3), para a camada "Estradas com curvas"
  data/speed/<lat>_<lon>.json   -> limites de velocidade por estrada (para pôr os km/h a vermelho quando passas)

Formato de cada zona:  {"t": ["amenity=fuel", ...], "p": [[latE5, lonE5, tipo, "nome", "marca"], ...]}
  latE5/lonE5 = coordenadas x 100000 (inteiros, para poupar espaço); "marca" só aparece se for útil.
"""
import json
import os
import shutil
import sys
import time
from collections import defaultdict

import osmium

TILE = 0.25

# Tipos que entram mesmo sem nome (são úteis só por existirem)
ESSENTIAL = {
    "amenity=fuel", "amenity=pharmacy", "amenity=hospital", "amenity=atm", "amenity=charging_station",
    "shop=motorcycle", "shop=motorcycle_repair", "tourism=viewpoint", "amenity=police",
}
# Tipos excluídos (demasiados e pouco úteis para navegar)
SKIP = {
    "amenity=parking", "amenity=parking_space", "amenity=parking_entrance", "amenity=bench", "amenity=waste_basket",
    "amenity=recycling", "amenity=vending_machine", "amenity=bicycle_parking", "amenity=drinking_water",
    "amenity=shelter", "amenity=telephone", "amenity=post_box", "amenity=hunting_stand", "amenity=grit_bin",
    "amenity=clock", "amenity=waste_disposal", "amenity=toilets", "amenity=bbq", "amenity=letter_box",
    "amenity=motorcycle_parking", "amenity=loading_dock", "amenity=watering_place", "amenity=fountain",
    "amenity=water_point", "amenity=give_box", "amenity=table", "amenity=lounger",
    "tourism=information", "tourism=artwork", "tourism=picnic_site", "leisure=pitch", "leisure=playground",
    "leisure=picnic_table", "leisure=swimming_pool", "leisure=garden", "leisure=common", "leisure=slipway",
    "leisure=outdoor_seating", "leisure=bleachers", "leisure=firepit", "leisure=fitness_station",
    "historic=boundary_stone", "historic=wayside_cross", "historic=memorial",
}
# Estradas sem alcatrão: só as classes onde o OSRM (perfil carro) circula (highway=track não é usado por ele)
ROAD_CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "service",
                "living_street", "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link", "road"}
UNPAVED = {"unpaved", "dirt", "gravel", "fine_gravel", "compacted", "ground", "earth", "grass", "sand", "mud",
           "pebblestone", "rock", "woodchips", "shells", "soil"}


NO_ACCESS = {"private", "no", "agricultural", "forestry", "delivery"}


def is_unpaved(tags):
    hw = tags.get("highway")
    if hw not in ROAD_CLASSES and hw != "track":
        return False
    # caminhos onde não se pode entrar de mota não interessam (nem para evitar nem para o modo off-road)
    if tags.get("access") in NO_ACCESS or tags.get("motor_vehicle") in NO_ACCESS or tags.get("motorcycle") in NO_ACCESS:
        return False
    surf = (tags.get("surface") or "").split(";")[0].strip()
    if surf:
        return surf in UNPAVED
    tt = tags.get("tracktype")
    if hw == "track":
        return tt != "grade1"  # caminho sem piso indicado: é de terra, salvo "grade1" (pavimentado)
    return tt in ("grade2", "grade3", "grade4", "grade5")


def is_toll(tags):
    if tags.get("highway") not in SPEED_CLASSES:
        return False
    if tags.get("toll:motorcycle") == "no":
        return False  # isento para motas
    return any(tags.get(k) in ("yes", "true") for k in ("toll", "toll:motorcar", "toll:motorcycle"))


CARDINAL = {"N": 0, "NNE": 22, "NE": 45, "ENE": 67, "E": 90, "ESE": 112, "SE": 135, "SSE": 157, "S": 180, "SSW": 202,
            "SW": 225, "WSW": 247, "W": 270, "WNW": 292, "NW": 315, "NNW": 337}


def radar_direction(tags):
    """Sentido em que o radar controla (graus, 0 = norte) ou -1 se não se souber."""
    v = (tags.get("direction") or tags.get("camera:direction") or "").split(";")[0].strip().upper()
    if v in CARDINAL:
        return CARDINAL[v]
    try:
        return int(float(v)) % 360
    except ValueError:
        return -1


def simplify(pts, tol_m):
    """Douglas-Peucker em metros (aproximação plana), para os ficheiros ficarem pequenos."""
    if len(pts) < 3:
        return pts
    import math
    k = 111320.0
    c = math.cos(math.radians(pts[0][0]))
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a][1] * c * k, pts[a][0] * k
        bx, by = pts[b][1] * c * k, pts[b][0] * k
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy or 1e-9
        best, bi = -1, -1
        for i in range(a + 1, b):
            px, py = pts[i][1] * c * k, pts[i][0] * k
            t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L2))
            d = math.hypot(px - ax - t * dx, py - ay - t * dy)
            if d > best:
                best, bi = d, i
        if best > tol_m:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [p for p, kp in zip(pts, keep) if kp]


# Estradas sinuosas (método do projeto "curvature" de Adam Franco): cada troço pesa conforme o raio da curva
CURVY_CLASSES = {"trunk", "primary", "secondary", "tertiary", "unclassified"}
RADIUS_WEIGHTS = ((30, 2.0), (60, 1.6), (100, 1.3), (175, 1.0))  # raio < X m -> peso
WINDOW_M = 2000
LEVELS = (0.30, 0.50, 0.80)  # densidade de curvatura (curvatura / metro) para os níveis 1, 2, 3


def curvy_density(pts):
    """pts: [(lat, lon)] de uma estrada contínua -> (seg, cum, dens) com a densidade de curvatura de cada troço
    numa janela de 2 km centrada nele, ou None se a estrada for curta."""
    import math
    if len(pts) < 3:
        return None
    c = math.cos(math.radians(pts[0][0]))
    xy = [(p[1] * c * 111320.0, p[0] * 111320.0) for p in pts]
    n = len(xy)
    seg = [math.hypot(xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]) for i in range(n - 1)]
    rad = [float("inf")] * n
    for i in range(1, n - 1):
        a, b, cc = seg[i - 1], seg[i], math.hypot(xy[i + 1][0] - xy[i - 1][0], xy[i + 1][1] - xy[i - 1][1])
        area2 = abs((xy[i][0] - xy[i - 1][0]) * (xy[i + 1][1] - xy[i - 1][1]) - (xy[i + 1][0] - xy[i - 1][0]) * (xy[i][1] - xy[i - 1][1]))
        if area2 > 1e-6 and a > 1 and b > 1:
            rad[i] = a * b * cc / (2 * area2)
    cum, cw = [0.0], [0.0]
    for i in range(n - 1):
        r = min(rad[i], rad[i + 1])
        cum.append(cum[-1] + seg[i])
        cw.append(cw[-1] + next((wt for lim, wt in RADIUS_WEIGHTS if r < lim), 0.0) * seg[i])
    total = cum[-1]
    if total < 1000:
        return None
    dens = []
    lo = hi = 0
    for i in range(n - 1):
        mid = (cum[i] + cum[i + 1]) / 2
        a, b = max(0.0, mid - WINDOW_M / 2), min(total, mid + WINDOW_M / 2)
        while lo < n - 1 and cum[lo + 1] <= a:
            lo += 1
        while hi < n - 1 and cum[hi] < b:
            hi += 1
        dens.append((cw[hi] - cw[lo]) / max(1.0, cum[hi] - cum[lo]))
    return seg, cum, dens


def curvy_levels(all_dens):
    """Limiares escolhidos a partir dos próprios dados: nível 1 = 12% de km mais sinuosos de Portugal,
    nível 2 = 6%, nível 3 = 2,5% (com mínimos fixos, para nunca marcar estradas quase retas)."""
    items = sorted(all_dens)  # (densidade, comprimento)
    total = sum(l for _, l in items) or 1
    out, acc, k = [], 0.0, len(items)
    targets = [0.88, 0.94, 0.975]
    for d, l in items:
        acc += l
        while targets and acc / total >= targets[0]:
            out.append(d)
            targets.pop(0)
    while len(out) < 3:
        out.append(float("inf"))
    floors = (0.30, 0.50, 0.80)
    return tuple(max(o, f) for o, f in zip(out, floors))


def curvy_sections(pts, seg, cum, dens, levels):
    n = len(pts)
    lvl = [3 if d >= levels[2] else 2 if d >= levels[1] else 1 if d >= levels[0] else 0 for d in dens]
    out = []
    i = 0
    while i < n - 1:
        if not lvl[i]:
            i += 1
            continue
        j = i
        while j + 1 < n - 1 and lvl[j + 1]:
            j += 1
        length = cum[j + 1] - cum[i]
        if length >= 1500:
            lv = round(sum(lvl[k] * seg[k] for k in range(i, j + 1)) / length)
            out.append((max(1, lv), simplify(pts[i:j + 2], 5)))
        i = j + 1
    return out


def chain_roads(roads):
    """Junta os bocados de estrada do OSM (que são cortados em cada cruzamento) em estradas contínuas.
    roads: [(ids, pts, key)] -> [[(lat, lon), ...]]"""
    ends = defaultdict(list)
    for i, (ids, pts, key) in enumerate(roads):
        ends[ids[0]].append(i)
        ends[ids[-1]].append(i)
    used = [False] * len(roads)

    def pick(node, key):
        cands = [j for j in ends[node] if not used[j]]
        same = [j for j in cands if key and roads[j][2] == key]
        if same:
            return same[0]
        return cands[0] if len(cands) == 1 and len(ends[node]) == 2 else None

    chains = []
    for i in range(len(roads)):
        if used[i]:
            continue
        used[i] = True
        ids, pts, key = list(roads[i][0]), list(roads[i][1]), roads[i][2]
        for forward in (True, False):
            while True:
                node = ids[-1] if forward else ids[0]
                j = pick(node, key)
                if j is None:
                    break
                used[j] = True
                jids, jpts = list(roads[j][0]), list(roads[j][1])
                if (jids[0] == node) != forward:
                    jids.reverse()
                    jpts.reverse()
                if forward:
                    ids += jids[1:]
                    pts += jpts[1:]
                else:
                    ids = jids[:-1] + ids
                    pts = jpts[:-1] + pts
        chains.append(pts)
    return chains


# Limites de velocidade
SPEED_CLASSES = CURVY_CLASSES | {"motorway", "motorway_link", "trunk_link", "primary_link", "secondary_link",
                                 "tertiary_link", "residential", "living_street", "service", "road"}
ZONE_SPEEDS = {"PT:urban": 50, "PT:rural": 90, "PT:motorway": 120, "PT:trunk": 100, "PT:living_street": 20}


def parse_speed(v):
    if not v:
        return None
    v = v.split(";")[0].strip()
    if v in ZONE_SPEEDS:
        return ZONE_SPEEDS[v]
    num = "".join(ch for ch in v if ch.isdigit())
    if not num:
        return None
    n = int(num)
    if "mph" in v:
        n = round(n * 1.609)
    return n if 5 <= n <= 150 else None


KEYS = ("amenity", "shop", "tourism", "leisure", "craft", "historic", "natural")
NATURAL_OK = {"peak", "beach", "waterfall"}
LEISURE_OK = {"stadium", "sports_centre", "park", "golf_course", "marina", "water_park", "fitness_centre",
              "nature_reserve", "track", "ice_rink", "bowling_alley", "amusement_arcade", "dance"}


def classify(tags):
    for k in KEYS:
        v = tags.get(k)
        if not v or v in ("yes", "no"):
            continue
        t = k + "=" + v.split(";")[0].strip()
        if t in SKIP:
            return None
        if k == "natural" and v not in NATURAL_OK:
            continue
        if k == "leisure" and v not in LEISURE_OK:
            continue
        return t
    return None


class Collector(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.pois = []      # (lat, lon, tipo, nome, marca)
        self.radars = []    # (lat, lon, limite)
        self.unpaved = []   # [(lat, lon), ...] por estrada
        self.roads = []     # (ids dos nós, pontos, nome/ref) das estradas para a camada de curvas
        self.tolls = []     # pontos das estradas com portagem (a OSRM pública não diz onde há portagens)
        self.tollpts = []   # sítios onde se paga: praças (barrier=toll_booth) e pórticos (highway=toll_gantry)
        self.speeds = []    # (limite no sentido do desenho, limite no sentido contrário, pontos)
        self.sections = []  # (nó de início, nó de fim, limite) dos controlos de velocidade média

    def add(self, tags, lat, lon):
        if tags.get("barrier") == "toll_booth" or tags.get("highway") == "toll_gantry":
            self.tollpts.append((lat, lon))
            return
        if tags.get("highway") == "speed_camera" or tags.get("enforcement") in ("maxspeed", "average_speed"):
            ms = parse_speed(tags.get("maxspeed", "")) or 0
            avg = tags.get("enforcement") == "average_speed" or tags.get("speed_camera") in ("average", "average_speed", "section")
            self.radars.append((lat, lon, ms, 1 if avg else 0, radar_direction(tags)))
            return
        t = classify(tags)
        if not t:
            return
        name = tags.get("name") or ""
        brand = tags.get("brand") or ""
        if not name:
            name = brand or tags.get("operator") or ""
        if not name and t not in ESSENTIAL:
            return
        if brand and brand.lower() in name.lower():
            brand = ""
        self.pois.append((lat, lon, t, name[:80], brand[:40]))

    def node(self, n):
        if n.tags:
            self.add(n.tags, n.location.lat, n.location.lon)

    def way(self, w):
        if not w.tags:
            return
        if w.tags.get("barrier") == "toll_booth" or w.tags.get("highway") == "toll_gantry":
            try:
                self.tollpts.append((w.nodes[0].lat, w.nodes[0].lon))
            except (osmium.InvalidLocationError, IndexError):
                pass
        if is_toll(w.tags):
            pts = []
            for nd in w.nodes:
                try:
                    pts.append((nd.lat, nd.lon))
                except osmium.InvalidLocationError:
                    pass
            if len(pts) >= 2:
                self.tolls.append(simplify(pts, 5))
        if is_unpaved(w.tags):
            pts = []
            for nd in w.nodes:
                try:
                    pts.append((nd.lat, nd.lon))
                except osmium.InvalidLocationError:
                    pass
            if len(pts) >= 2:
                self.unpaved.append(simplify(pts, 4))
        hw = w.tags.get("highway")
        if hw in SPEED_CLASSES:
            base = parse_speed(w.tags.get("maxspeed"))
            f = parse_speed(w.tags.get("maxspeed:forward")) or base
            b = parse_speed(w.tags.get("maxspeed:backward")) or base
            if f is None and b is None and hw in ("motorway", "motorway_link"):
                f = b = 120 if hw == "motorway" else None
            ow = w.tags.get("oneway")
            if hw in ("motorway", "motorway_link") and ow is None:
                ow = "yes"
            if ow in ("yes", "true", "1"):
                b = None
            elif ow == "-1":
                f, b = b, None
            if f or b:
                pts = []
                for nd in w.nodes:
                    try:
                        pts.append((nd.lat, nd.lon))
                    except osmium.InvalidLocationError:
                        pass
                if len(pts) >= 2:
                    self.speeds.append((f or 0, b or 0, simplify(pts, 3)))
        if w.tags.get("highway") in CURVY_CLASSES and not is_unpaved(w.tags):
            ids, pts = [], []
            for nd in w.nodes:
                try:
                    pts.append((nd.lat, nd.lon))
                    ids.append(nd.ref)
                except osmium.InvalidLocationError:
                    pass
            if len(pts) >= 2:
                self.roads.append((ids, pts, w.tags.get("ref") or w.tags.get("name") or ""))
        # áreas fechadas são tratadas em area(); aqui só linhas abertas com etiquetas úteis
        if w.is_closed():
            return
        self._centroid(w.tags, w.nodes)

    def relation(self, r):
        # controlo de velocidade média: relação com nó de início ("from") e de fim ("to")
        if r.tags.get("type") != "enforcement" or r.tags.get("enforcement") != "average_speed":
            return
        fr = to = None
        for m in r.members:
            if m.type == "n" and m.role == "from":
                fr = m.ref
            elif m.type == "n" and m.role == "to":
                to = m.ref
        if fr and to:
            self.sections.append((fr, to, parse_speed(r.tags.get("maxspeed", "")) or 0))

    def area(self, a):
        if not a.tags:
            return
        try:
            ring = next(iter(a.outer_rings()))
        except StopIteration:
            return
        self._centroid(a.tags, ring)

    def _centroid(self, tags, nodes):
        if not any(k in tags for k in KEYS):
            return
        la = lo = 0.0
        c = 0
        for nd in nodes:
            try:
                la += nd.lat
                lo += nd.lon
                c += 1
            except osmium.InvalidLocationError:
                pass
        if c:
            self.add(tags, la / c, lo / c)


def main(src, out):
    t0 = time.time()
    h = Collector()
    h.apply_file(src, locations=True)
    print(f"lidos: {len(h.pois)} locais, {len(h.radars)} radares em {time.time() - t0:.0f}s")

    tiles = defaultdict(list)
    seen = set()
    for lat, lon, t, name, brand in h.pois:
        key = (round(lat, 4), round(lon, 4), t, name)
        if key in seen:
            continue
        seen.add(key)
        tiles[(int(lat // TILE), int(lon // TILE))].append((lat, lon, t, name, brand))

    poi_dir = os.path.join(out, "poi")
    if os.path.isdir(poi_dir):
        shutil.rmtree(poi_dir)
    os.makedirs(poi_dir)
    index = {}
    total_bytes = 0
    for (ty, tx), items in sorted(tiles.items()):
        types = sorted({it[2] for it in items})
        tidx = {t: i for i, t in enumerate(types)}
        rows = []
        for lat, lon, t, name, brand in items:
            row = [round(lat * 1e5), round(lon * 1e5), tidx[t], name]
            if brand:
                row.append(brand)
            rows.append(row)
        name = f"{ty}_{tx}"
        data = json.dumps({"t": types, "p": rows}, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(poi_dir, name + ".json"), "w", encoding="utf-8") as f:
            f.write(data)
        total_bytes += len(data.encode("utf-8"))
        index[name] = len(rows)

    # estradas de terra: cada estrada entra em todas as zonas por onde passa
    # formato: {"w": [[lat0E5, lon0E5, dlat, dlon, dlat, dlon, ...], ...]} (diferenças em 1e-5 graus)
    un_dir = os.path.join(out, "unpaved")
    if os.path.isdir(un_dir):
        shutil.rmtree(un_dir)
    os.makedirs(un_dir)
    un_tiles = defaultdict(list)
    un_km = 0.0
    for pts in h.unpaved:
        enc = [round(pts[0][0] * 1e5), round(pts[0][1] * 1e5)]
        for a, b in zip(pts, pts[1:]):
            enc.append(round(b[0] * 1e5) - round(a[0] * 1e5))
            enc.append(round(b[1] * 1e5) - round(a[1] * 1e5))
            un_km += ((b[0] - a[0]) ** 2 + ((b[1] - a[1]) * 0.78) ** 2) ** 0.5 * 111.32
        for key in {(int(la // TILE), int(lo // TILE)) for la, lo in pts}:
            un_tiles[key].append(enc)
    un_index = {}
    for (ty, tx), ways in un_tiles.items():
        name = f"{ty}_{tx}"
        with open(os.path.join(un_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"w": ways}, f, separators=(",", ":"))
        un_index[name] = len(ways)

    # estradas sinuosas
    cv_dir = os.path.join(out, "curvy")
    if os.path.isdir(cv_dir):
        shutil.rmtree(cv_dir)
    os.makedirs(cv_dir)
    cv_tiles = defaultdict(list)
    cv_km = [0.0, 0.0, 0.0]
    chains = chain_roads(h.roads)
    analysed = []
    all_dens = []
    for pts in chains:
        r = curvy_density(pts)
        if r:
            analysed.append((pts,) + r)
            all_dens.extend(zip(r[2], r[0]))
    levels = curvy_levels(all_dens) if all_dens else LEVELS
    print("limiares de curvatura (níveis 1, 2, 3):", ", ".join(f"{x:.2f}" for x in levels))
    for pts, seg, cum, dens in analysed:
        for lv, sec in curvy_sections(pts, seg, cum, dens, levels):
            enc = [lv, round(sec[0][0] * 1e5), round(sec[0][1] * 1e5)]
            for a, b in zip(sec, sec[1:]):
                enc.append(round(b[0] * 1e5) - round(a[0] * 1e5))
                enc.append(round(b[1] * 1e5) - round(a[1] * 1e5))
                cv_km[lv - 1] += ((b[0] - a[0]) ** 2 + ((b[1] - a[1]) * 0.78) ** 2) ** 0.5 * 111.32
            for key in {(int(la // TILE), int(lo // TILE)) for la, lo in sec}:
                cv_tiles[key].append(enc)
    cv_index = {}
    for (ty, tx), secs in cv_tiles.items():
        name = f"{ty}_{tx}"
        with open(os.path.join(cv_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"r": secs}, f, separators=(",", ":"))
        cv_index[name] = len(secs)
    print(f"estradas: {len(h.roads)} bocados -> {len(chains)} estradas; sinuosas: nível 1 {cv_km[0]:.0f} km, "
          f"nível 2 {cv_km[1]:.0f} km, nível 3 {cv_km[2]:.0f} km em {len(cv_index)} zonas")

    # limites de velocidade: {"w": [[limite_frente, limite_trás, lat0E5, lon0E5, dlat, dlon, ...]]} (0 = sem passagem/sem dado)
    sp_dir = os.path.join(out, "speed")
    if os.path.isdir(sp_dir):
        shutil.rmtree(sp_dir)
    os.makedirs(sp_dir)
    sp_tiles = defaultdict(list)
    for f_, b_, pts in h.speeds:
        enc = [f_, b_, round(pts[0][0] * 1e5), round(pts[0][1] * 1e5)]
        for a, b in zip(pts, pts[1:]):
            enc.append(round(b[0] * 1e5) - round(a[0] * 1e5))
            enc.append(round(b[1] * 1e5) - round(a[1] * 1e5))
        for key in {(int(la // TILE), int(lo // TILE)) for la, lo in pts}:
            sp_tiles[key].append(enc)
    sp_index = {}
    for (ty, tx), ways in sp_tiles.items():
        name = f"{ty}_{tx}"
        with open(os.path.join(sp_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"w": ways}, f, separators=(",", ":"))
        sp_index[name] = len(ways)
    print(f"limites de velocidade: {len(h.speeds)} estradas em {len(sp_index)} zonas")

    # controlos de velocidade média: falta saber onde ficam os nós de início e fim (segunda leitura)
    need = {n for fr, to, _ in h.sections for n in (fr, to)}
    where = {}
    if need:
        class Nodes(osmium.SimpleHandler):
            def node(self, n):
                if n.id in need:
                    where[n.id] = (n.location.lat, n.location.lon)
        Nodes().apply_file(src)
    sections = []
    for fr, to, ms in h.sections:
        if fr in where and to in where:
            a, b = where[fr], where[to]
            sections.append([round(a[0] * 1e5), round(a[1] * 1e5), round(b[0] * 1e5), round(b[1] * 1e5), ms])
    print(f"controlos de velocidade média: {len(sections)}")

    # radares: {"r": [[latE5, lonE5, limite, tipo (0 normal, 1 velocidade média)]], "s": [[início lat, lon, fim lat, lon, limite]]}
    # estradas com portagem: {"w": [[lat0E5, lon0E5, dlat, dlon, ...]]}
    tl_dir = os.path.join(out, "toll")
    if os.path.isdir(tl_dir):
        shutil.rmtree(tl_dir)
    os.makedirs(tl_dir)
    tl_tiles = defaultdict(list)
    tl_km = 0.0
    for pts in h.tolls:
        enc = [round(pts[0][0] * 1e5), round(pts[0][1] * 1e5)]
        for a, b in zip(pts, pts[1:]):
            enc.append(round(b[0] * 1e5) - round(a[0] * 1e5))
            enc.append(round(b[1] * 1e5) - round(a[1] * 1e5))
            tl_km += ((b[0] - a[0]) ** 2 + ((b[1] - a[1]) * 0.78) ** 2) ** 0.5 * 111.32
        for key in {(int(la // TILE), int(lo // TILE)) for la, lo in pts}:
            tl_tiles[key].append(enc)
    tl_index = {}
    for (ty, tx), ways in tl_tiles.items():
        name = f"{ty}_{tx}"
        with open(os.path.join(tl_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"w": ways}, f, separators=(",", ":"))
        tl_index[name] = len(ways)
    print(f"portagens: {len(h.tolls)} troços ({tl_km:.0f} km de faixa) em {len(tl_index)} zonas")
    # onde se paga mesmo: num sistema aberto (A9 CREL, A16...) há troços com portagem entre dois nós sem praça
    # nenhuma pelo meio; a app só conta a portagem se a rota passar por uma praça ou pórtico
    tpts = sorted({(round(lat * 1e5), round(lon * 1e5)) for lat, lon in h.tollpts})
    with open(os.path.join(tl_dir, "points.json"), "w", encoding="utf-8") as f:
        json.dump({"p": [list(p) for p in tpts]}, f, separators=(",", ":"))
    print(f"praças e pórticos de portagem: {len(tpts)}")

    radars = sorted({(round(lat * 1e5), round(lon * 1e5), ms, kind, dr) for lat, lon, ms, kind, dr in h.radars})
    with open(os.path.join(out, "radars.json"), "w", encoding="utf-8") as f:
        json.dump({"r": [list(r) for r in radars], "s": sections}, f, separators=(",", ":"))
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"tile": TILE, "built": time.strftime("%Y-%m-%d"), "total": sum(index.values()),
                   "radars": len(radars), "tiles": index, "unpaved": un_index, "curvy": cv_index, "speed": sp_index, "toll": tl_index, "tollpts": len(tpts), "sections": len(sections),
                   "unpaved_km": round(un_km)}, f, separators=(",", ":"))
    print(f"estradas de terra: {len(h.unpaved)} ({un_km:.0f} km) em {len(un_index)} zonas")
    print(f"zonas: {len(index)}, locais: {sum(index.values())}, radares: {len(radars)}, "
          f"tamanho: {total_bytes / 1e6:.1f} MB, tempo total {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
