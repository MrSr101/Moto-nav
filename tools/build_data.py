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

import official
from official import SegGrid, dist_m, bearing, angle_diff, norm_ref

TILE = 0.25
RADAR_ROADS = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
               "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"}
RCELL = 0.01  # células de ~1 km à volta dos radares oficiais (para guardar só as estradas de lá)

# Tipos que entram mesmo sem nome (são úteis só por existirem)
ESSENTIAL = {
    "amenity=fuel", "amenity=pharmacy", "amenity=hospital", "amenity=atm", "amenity=charging_station",
    "shop=motorcycle", "shop=motorcycle_repair", "tourism=viewpoint", "amenity=police",
    "amenity=motorcycle_parking",  # parque de motas no destino (sights.js)
}
# Tipos excluídos (demasiados e pouco úteis para navegar)
SKIP = {
    "amenity=parking", "amenity=parking_space", "amenity=parking_entrance", "amenity=bench", "amenity=waste_basket",
    "amenity=recycling", "amenity=vending_machine", "amenity=bicycle_parking", "amenity=drinking_water",
    "amenity=shelter", "amenity=telephone", "amenity=post_box", "amenity=hunting_stand", "amenity=grit_bin",
    "amenity=clock", "amenity=waste_disposal", "amenity=toilets", "amenity=bbq", "amenity=letter_box",
    "amenity=loading_dock", "amenity=watering_place", "amenity=fountain",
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


# qualidade da terra para a mota: 0 boa (gravilha, terra batida, "grade2"), 1 normal, 2 má (erva, areia, lama,
# pedra, "grade4/5", smoothness má, só 4x4). O modo off-road prefere a boa; a má quase não conta.
GOOD_SURF = {"compacted", "fine_gravel", "gravel"}
BAD_SURF = {"grass", "sand", "mud", "rock", "woodchips", "shells"}
BAD_SMOOTH = {"bad", "very_bad", "horrible", "very_horrible", "impassable"}


def dirt_quality(tags):
    surf = (tags.get("surface") or "").split(";")[0].strip()
    tt = tags.get("tracktype")
    if tags.get("smoothness") in BAD_SMOOTH or tags.get("4wd_only") == "yes" or surf in BAD_SURF or tt in ("grade4", "grade5"):
        return 2
    if surf in GOOD_SURF or tt == "grade2" or tags.get("smoothness") in ("good", "intermediate"):
        return 0
    return 1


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


# localidades (nós place=*): o nível diz quão "importante" é — a app escolhe a mais perto, preferindo
# vilas/bairros conhecidos a lugarejos
PLACE_RANK = {"city": 0, "town": 1, "suburb": 2, "village": 2, "quarter": 3, "neighbourhood": 3, "hamlet": 4, "locality": 5}


class Collector(osmium.SimpleHandler):
    def __init__(self, radar_cells=None):
        super().__init__()
        self.radar_cells = radar_cells or set()
        self.rroads = []    # estradas perto dos radares oficiais: {ref, oneway, ids, pts}
        self.pois = []      # (lat, lon, tipo, nome, marca)
        self.radars = []    # (lat, lon, limite)
        self.unpaved = []   # [(lat, lon), ...] por estrada
        self.roads = []     # (ids dos nós, pontos, nome/ref) das estradas para a camada de curvas
        self.tolls = []     # pontos das estradas com portagem (a OSRM pública não diz onde há portagens)
        self.tollpts = []   # sítios onde se paga: praças (barrier=toll_booth) e pórticos (highway=toll_gantry)
        self.speeds = []    # (limite no sentido do desenho, limite no sentido contrário, pontos)
        self.sections = []  # (nó de início, nó de fim, limite) dos controlos de velocidade média
        self.places = []    # (lat, lon, nome, nível) localidades, para dizer "Continente · Mem Martins"

    def add(self, tags, lat, lon):
        pl = tags.get("place")
        if pl in PLACE_RANK and tags.get("name"):
            self.places.append((lat, lon, tags.get("name")[:40], PLACE_RANK[pl]))
            return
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
                self.tolls.append((simplify(pts, 5), norm_ref(w.tags.get("ref"))))
        if is_unpaved(w.tags):
            pts = []
            for nd in w.nodes:
                try:
                    pts.append((nd.lat, nd.lon))
                except osmium.InvalidLocationError:
                    pass
            if len(pts) >= 2:
                self.unpaved.append((simplify(pts, 4), dirt_quality(w.tags)))
        hw = w.tags.get("highway")
        if hw in RADAR_ROADS and self.radar_cells:
            ids, pts, near = [], [], False
            for nd in w.nodes:
                try:
                    la, lo = nd.lat, nd.lon
                except osmium.InvalidLocationError:
                    continue
                pts.append((la, lo)); ids.append(nd.ref)
                if not near and (int(la // RCELL), int(lo // RCELL)) in self.radar_cells:
                    near = True
            if near and len(pts) >= 2:
                ow = w.tags.get("oneway")
                oneway = ow in ("yes", "true", "1", "-1") or (ow is None and hw in ("motorway", "motorway_link"))
                if ow == "-1":
                    pts.reverse(); ids.reverse()
                self.rroads.append({"ref": norm_ref(w.tags.get("ref")), "oneway": oneway, "ids": ids, "pts": pts})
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


LISBOA = (38.69, 38.80, -9.235, -9.085)          # cidade de Lisboa: radares da Câmara (não estão na lista da ANSR)
PONTE_VG = (38.69, 38.82, -9.10, -8.95)            # Ponte Vasco da Gama: velocidade média da GNR


def _inside(box, la, lo):
    return box[0] < la < box[1] and box[2] < lo < box[3]


def build_radars(h, ansr, osm_sections):
    """Radares para a app. Com a lista oficial da ANSR: os oficiais (postos em cima da estrada certa e da
    faixa do sentido controlado) + os da Câmara de Lisboa (do OpenStreetMap). Os outros radares do OSM
    (antigos, móveis, duplicados) ficam de fora. Sem a lista oficial: tudo do OpenStreetMap, como antes."""
    osm = sorted({(round(la * 1e5), round(lo * 1e5), ms, kind, dr) for la, lo, ms, kind, dr in h.radars})
    if not ansr:
        return osm, osm_sections

    roads = h.rroads
    grid = SegGrid(120)
    for wi, r in enumerate(roads):
        for si, (a, b) in enumerate(zip(r["pts"], r["pts"][1:])):
            grid.add_line([a, b], (wi, si))
    by_node = defaultdict(list)
    for wi, r in enumerate(roads):
        for k, nid in enumerate(r["ids"]):
            by_node[nid].append((wi, k))

    def snap(o, max_m=90):
        """ponto na estrada (e na faixa do sentido): (ponto, rumo do sentido ou None, wi, si)"""
        cands = grid.all_near((o["lat"], o["lon"]), max_m)
        best, bscore = None, 1e18
        for d, (wi, si), q, a, b in cands:
            r = roads[wi]
            brg = bearing(a, b)
            score = d + (0 if not o["ref"] or r["ref"] == o["ref"] else 60)
            travel = brg
            if o["dir"] >= 0:
                if r["oneway"]:
                    if angle_diff(brg, o["dir"]) > 95:
                        score += 400   # faixa do outro sentido
                else:
                    travel = brg if angle_diff(brg, o["dir"]) <= 90 else (brg + 180) % 360
            if score < bscore:
                bscore, best = score, (q, travel if o["dir"] >= 0 else None, wi, si, brg)
        return best

    def walk(wi, si, q, forward, length):
        """anda 'length' metros pela estrada a partir de q (no sentido do desenho se forward); devolve o ponto final"""
        cur, left, fwd, seen = q, length, forward, {wi}
        start = si + 1 if fwd else si
        while True:
            r = roads[wi]
            pts = r["pts"]
            order = range(start, len(pts)) if fwd else range(start, -1, -1)
            last = None
            for j in order:
                nxt = pts[j]
                d = dist_m(cur, nxt)
                if d >= left:
                    t = left / d if d else 0
                    return (cur[0] + (nxt[0] - cur[0]) * t, cur[1] + (nxt[1] - cur[1]) * t)
                left -= d
                cur, last = nxt, j
            if last is None:
                return cur
            # fim desta via: continua pela que sai do mesmo nó (de preferência a mesma estrada, a direito)
            before = pts[last - 1] if fwd and last > 0 else pts[last + 1] if not fwd and last + 1 < len(pts) else None
            prev_brg = bearing(before, cur) if before else None
            node = r["ids"][last]
            opts = []
            for wj, k in by_node.get(node, ()):
                if wj in seen:
                    continue
                rj = roads[wj]
                for f2 in (True, False):
                    if f2 and k >= len(rj["pts"]) - 1:
                        continue
                    if not f2 and (k == 0 or rj["oneway"]):
                        continue
                    nb = bearing(rj["pts"][k], rj["pts"][k + 1] if f2 else rj["pts"][k - 1])
                    pen = (angle_diff(prev_brg, nb) if prev_brg is not None else 0) + (0 if rj["ref"] == r["ref"] else 45)
                    opts.append((pen, wj, k, f2))
            if not opts:
                return cur
            pen, wj, k, f2 = min(opts)
            if pen > 120:
                return cur
            seen.add(wj)
            wi, fwd = wj, f2
            start = k + 1 if f2 else k - 1

    radars, sections, used_osm = [], [], set()
    for o in ansr:
        sp = snap(o)
        if o["kind"] == 0:
            if sp:
                q, travel = sp[0], sp[1]
                radars.append((round(q[0] * 1e5), round(q[1] * 1e5), o["ms"], 0, round(travel) % 360 if travel is not None else -1))
            else:
                radars.append((round(o["lat"] * 1e5), round(o["lon"] * 1e5), o["ms"], 0, o["dir"]))
            continue
        # velocidade média: primeiro o troço do OSM (se coincidir), senão anda pela estrada o comprimento oficial
        c = (o["lat"], o["lon"])
        match = None
        for i, x in enumerate(osm_sections):
            a, b = (x[0] / 1e5, x[1] / 1e5), (x[2] / 1e5, x[3] / 1e5)
            L = dist_m(a, b)
            if min(dist_m(c, a), dist_m(c, b)) < 1200 and (not o["len"] or 0.5 < L / o["len"] < 1.6):
                match = (i, a, b)
                break
        if match:
            used_osm.add(match[0])
            a, b = match[1], match[2]
        elif sp and o["len"]:
            q, travel, wi, si, brg = sp
            fwd = True if travel is None else angle_diff(brg, travel) <= 90
            a, b = q, walk(wi, si, q, fwd, o["len"])
            if travel is None:
                # nos dois sentidos e sem saber para que lado fica o fim: escolhe o lado com um radar do OSM perto
                other = walk(wi, si, q, not fwd, o["len"]) if not roads[wi]["oneway"] else None
                if other:
                    near_b = min((dist_m(b, (r[0] / 1e5, r[1] / 1e5)) for r in osm), default=1e9)
                    near_o = min((dist_m(other, (r[0] / 1e5, r[1] / 1e5)) for r in osm), default=1e9)
                    if near_o < near_b:
                        b = other
        else:
            continue
        if o["dir"] >= 0 and angle_diff(bearing(a, b), o["dir"]) > 90:
            a, b = b, a
        pair = [(a, b)] if o["dir"] >= 0 else [(a, b), (b, a)]
        for a2, b2 in pair:
            sections.append([round(a2[0] * 1e5), round(a2[1] * 1e5), round(b2[0] * 1e5), round(b2[1] * 1e5), o["ms"]])

    # Câmara de Lisboa (não estão na lista da ANSR): os do OpenStreetMap dentro da cidade
    off_pts = [(o["lat"], o["lon"]) for o in ansr]
    lis = 0
    for r in osm:
        p = (r[0] / 1e5, r[1] / 1e5)
        if _inside(LISBOA, *p) and min(dist_m(p, q) for q in off_pts) > 300:
            radars.append(r); lis += 1
    vg = 0
    for i, x in enumerate(osm_sections):
        if i not in used_osm and _inside(PONTE_VG, x[0] / 1e5, x[1] / 1e5):
            sections.append(x); vg += 1
    print(f"radares: {sum(1 for o in ansr if o['kind'] == 0)} oficiais (ANSR) + {lis} da Câmara de Lisboa; "
          f"{len(osm) - lis} do OSM fora; controlos de velocidade média: {len(sections)} ({vg} da Ponte Vasco da Gama)")
    return sorted(set(radars)), sections


def main(src, out):
    t0 = time.time()
    try:
        paid = official.ip_paid_tolls()
        print(f"portagens oficiais (IP): {len(paid)} linhas")
    except Exception as e:  # noqa: BLE001
        paid = None
        print(f"AVISO: sem as portagens oficiais da IP ({e}); fica só o OpenStreetMap")
    try:
        ansr = official.ansr_radars()
        print(f"radares oficiais (ANSR): {len(ansr)}")
    except Exception as e:  # noqa: BLE001
        ansr = None
        print(f"AVISO: sem a lista oficial de radares ({e}); fica só o OpenStreetMap")
    cells = set()
    for r in ansr or []:
        rad = 1 + int((r["len"] + 1500) / 1100) if r["kind"] == 1 else 1
        cy, cx = int(r["lat"] // RCELL), int(r["lon"] // RCELL)
        for dy in range(-rad, rad + 1):
            for dx in range(-rad, rad + 1):
                cells.add((cy + dy, cx + dx))
    h = Collector(cells)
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
    # formato: {"w": [[lat0E5, lon0E5, dlat, dlon, dlat, dlon, ...], ...], "q": [qualidade de cada uma]}
    # (diferenças em 1e-5 graus; qualidade 0 boa, 1 normal, 2 má — ver dirt_quality)
    un_dir = os.path.join(out, "unpaved")
    if os.path.isdir(un_dir):
        shutil.rmtree(un_dir)
    os.makedirs(un_dir)
    un_tiles = defaultdict(list)
    un_km = 0.0
    for pts, q in h.unpaved:
        enc = [round(pts[0][0] * 1e5), round(pts[0][1] * 1e5)]
        for a, b in zip(pts, pts[1:]):
            enc.append(round(b[0] * 1e5) - round(a[0] * 1e5))
            enc.append(round(b[1] * 1e5) - round(a[1] * 1e5))
            un_km += ((b[0] - a[0]) ** 2 + ((b[1] - a[1]) * 0.78) ** 2) ** 0.5 * 111.32
        for key in {(int(la // TILE), int(lo // TILE)) for la, lo in pts}:
            un_tiles[key].append((enc, q))
    un_index = {}
    for (ty, tx), ways in un_tiles.items():
        name = f"{ty}_{tx}"
        with open(os.path.join(un_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"w": [w for w, _ in ways], "q": [q for _, q in ways]}, f, separators=(",", ":"))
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
    # só as estradas onde HOJE se paga (lista oficial da IP); a estrada de cada troço vem da linha oficial
    tolls, tollpts, dropped = h.tolls, [(la, lo, "") for la, lo in h.tollpts], 0
    if paid:
        pg = SegGrid(250)
        for ref, pts in paid:
            pg.add_line(pts, ref)
        tolls = []
        for pts, ref in h.tolls:
            hits = [pg.near(p, 120) for p in pts[:: max(1, len(pts) // 12)]]
            ok = [x for x in hits if x]
            if len(ok) >= max(1, len(hits) // 2):
                refs = [x[1] for x in ok]
                tolls.append((pts, max(set(refs), key=refs.count)))
            else:
                dropped += 1
        tollpts = []
        for la, lo in h.tollpts:
            x = pg.near((la, lo), 150)
            if x:
                tollpts.append((la, lo, x[1]))
        print(f"portagens: {dropped} troços do OSM tirados (já não se paga ou não é autoestrada com portagem)")
    refs = sorted({r for _, r in tolls} | {r for _, _, r in tollpts})
    ridx = {r: i for i, r in enumerate(refs)}
    tl_tiles = defaultdict(list)
    tl_km = 0.0
    for pts, ref in tolls:
        enc = [round(pts[0][0] * 1e5), round(pts[0][1] * 1e5)]
        for a, b in zip(pts, pts[1:]):
            enc.append(round(b[0] * 1e5) - round(a[0] * 1e5))
            enc.append(round(b[1] * 1e5) - round(a[1] * 1e5))
            tl_km += ((b[0] - a[0]) ** 2 + ((b[1] - a[1]) * 0.78) ** 2) ** 0.5 * 111.32
        for key in {(int(la // TILE), int(lo // TILE)) for la, lo in pts}:
            tl_tiles[key].append((enc, ridx[ref]))
    tl_index = {}
    for (ty, tx), ways in tl_tiles.items():
        name = f"{ty}_{tx}"
        with open(os.path.join(tl_dir, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"w": [w for w, _ in ways], "r": [r for _, r in ways], "refs": refs}, f, separators=(",", ":"))
        tl_index[name] = len(ways)
    print(f"portagens: {len(tolls)} troços ({tl_km:.0f} km de faixa) em {len(tl_index)} zonas")
    # onde se paga mesmo: num sistema aberto (A9 CREL, A16...) há troços com portagem entre dois nós sem praça
    # nenhuma pelo meio; a app só conta a portagem se a rota passar por uma praça ou pórtico.
    # [latE5, lonE5, estrada, ponte] — ponte: índice em "bridges" (valor fixo) ou -1
    rows = set()
    for la, lo, ref in tollpts:
        br = next((i for i, (c, _, _) in enumerate(official.BRIDGES) if dist_m((la, lo), c) < 400), -1)
        rows.add((round(la * 1e5), round(lo * 1e5), ridx.get(ref, -1), br))
    tpts = sorted(rows)
    rates = {r: round(official.RATE[r] * 1.05, 4) for r in refs if r in official.RATE}
    with open(os.path.join(tl_dir, "points.json"), "w", encoding="utf-8") as f:
        json.dump({"p": [list(p) for p in tpts], "refs": refs, "rates": rates, "rate": 0.092,
                   "bridges": [[n, v] for _, n, v in official.BRIDGES], "official": bool(paid)}, f, separators=(",", ":"))
    print(f"praças e pórticos de portagem: {len(tpts)}")

    radars, sections = build_radars(h, ansr, sections)

    # localidades por zona: {"p": [[latE5, lonE5, nome, nível]]}
    pl_dir = os.path.join(out, "places")
    if os.path.isdir(pl_dir):
        shutil.rmtree(pl_dir)
    os.makedirs(pl_dir, exist_ok=True)
    pl_tiles = defaultdict(list)
    for lat, lon, name, rank in h.places:
        pl_tiles[(int(lat // TILE), int(lon // TILE))].append([round(lat * 1e5), round(lon * 1e5), name, rank])
    pl_index = {}
    for (ty, tx), rows in pl_tiles.items():
        with open(os.path.join(pl_dir, f"{ty}_{tx}.json"), "w", encoding="utf-8") as f:
            json.dump({"p": rows}, f, ensure_ascii=False, separators=(",", ":"))
        pl_index[f"{ty}_{tx}"] = len(rows)
    print(f"localidades: {len(h.places)} em {len(pl_index)} zonas")
    with open(os.path.join(out, "radars.json"), "w", encoding="utf-8") as f:
        json.dump({"r": [list(r) for r in radars], "s": sections}, f, separators=(",", ":"))
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"tile": TILE, "built": time.strftime("%Y-%m-%d"), "total": sum(index.values()),
                   "radars": len(radars), "tiles": index, "unpaved": un_index, "curvy": cv_index, "speed": sp_index, "toll": tl_index, "places": pl_index, "tollpts": len(tpts), "sections": len(sections),
                   "unpaved_km": round(un_km)}, f, separators=(",", ":"))
    print(f"estradas de terra: {len(h.unpaved)} ({un_km:.0f} km) em {len(un_index)} zonas")
    print(f"zonas: {len(index)}, locais: {sum(index.values())}, radares: {len(radars)}, "
          f"tamanho: {total_bytes / 1e6:.1f} MB, tempo total {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
