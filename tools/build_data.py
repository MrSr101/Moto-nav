"""
Gera a base de dados de locais e radares de Portugal para a app, a partir do OpenStreetMap.

Corre automaticamente no GitHub (.github/workflows/dados.yml), uma vez por mês.
Entrada: um ficheiro .osm.pbf já filtrado com o osmium (ver o workflow).
Saída (pasta data/):
  data/index.json          -> lista de zonas, contagens e data de geração
  data/poi/<lat>_<lon>.json -> locais de cada zona de 0,25° x 0,25° (~25 km)
  data/radars.json         -> radares de velocidade
  data/unpaved/<lat>_<lon>.json -> estradas de terra/gravilha por onde o OSRM (carro) pode mandar a rota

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


def is_unpaved(tags):
    if tags.get("highway") not in ROAD_CLASSES:
        return False
    surf = (tags.get("surface") or "").split(";")[0].strip()
    if surf:
        return surf in UNPAVED
    return tags.get("tracktype") in ("grade2", "grade3", "grade4", "grade5")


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

    def add(self, tags, lat, lon):
        if tags.get("highway") == "speed_camera" or tags.get("enforcement") == "maxspeed":
            ms = tags.get("maxspeed", "")
            self.radars.append((lat, lon, int(ms) if ms.isdigit() else 0))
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
        if is_unpaved(w.tags):
            pts = []
            for nd in w.nodes:
                try:
                    pts.append((nd.lat, nd.lon))
                except osmium.InvalidLocationError:
                    pass
            if len(pts) >= 2:
                self.unpaved.append(simplify(pts, 4))
        # áreas fechadas são tratadas em area(); aqui só linhas abertas com etiquetas úteis
        if w.is_closed():
            return
        self._centroid(w.tags, w.nodes)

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

    radars = sorted({(round(lat * 1e5), round(lon * 1e5), ms) for lat, lon, ms in h.radars})
    with open(os.path.join(out, "radars.json"), "w", encoding="utf-8") as f:
        json.dump({"r": [list(r) for r in radars]}, f, separators=(",", ":"))
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"tile": TILE, "built": time.strftime("%Y-%m-%d"), "total": sum(index.values()),
                   "radars": len(radars), "tiles": index, "unpaved": un_index,
                   "unpaved_km": round(un_km)}, f, separators=(",", ":"))
    print(f"estradas de terra: {len(h.unpaved)} ({un_km:.0f} km) em {len(un_index)} zonas")
    print(f"zonas: {len(index)}, locais: {sum(index.values())}, radares: {len(radars)}, "
          f"tamanho: {total_bytes / 1e6:.1f} MB, tempo total {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
