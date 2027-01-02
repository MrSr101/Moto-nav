"""
Testes da app com o navegador Chromium (Playwright), sem internet: todos os servidores são simulados.

Correr:  python tests/test_app.py
Precisa de: pip install playwright pillow  e cópias locais do Leaflet 1.9.4 e leaflet-rotate 0.6.2
em $RC_LIBS (por omissão tests/libs/):  leaflet.js, leaflet.css, leaflet-rotate.js
(ex.: npm pack leaflet@1.9.4 leaflet-rotate@0.6.2 e copiar os ficheiros de dist/).
"""
import json, urllib.parse, math, random, math, os, sys
from urllib.parse import unquote_plus as unquote, parse_qs, urlparse
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIBS = os.environ.get("RC_LIBS", os.path.join(ROOT, "tests", "libs"))
OUT = os.environ.get("RC_OUT", os.path.join(ROOT, "tests", "out"))
os.makedirs(OUT, exist_ok=True)

LAT0, LON0 = 38.75, -9.25
COS0 = math.cos(math.radians(LAT0))
def open_menu(page):
    # parado há ☰; a andar não há botões: toca-se no painel dos números
    if page.is_visible("#btn-plan-trip"): page.click("#btn-plan-trip")
    else: page.click("#status-pod")


def open_settings(page, expand=True):
    # a andar não há botão das definições: aparece parado (≥ 5 s); nos testes força-se "parado"
    if not page.is_visible("#btn-settings"): page.evaluate("document.body.classList.add('halted')"); page.wait_for_timeout(50)
    page.click("#btn-settings")
    # as secções começam fechadas (toque no título): nos testes abrem-se todas para chegar às opções
    if expand: page.evaluate("document.querySelectorAll('#drawer details').forEach(d => d.open = true)")


def answer(page, value=None, wait=300):
    """Responde à pergunta da própria app (dialog.js): escreve o valor (se houver) e carrega no botão principal."""
    page.wait_for_selector(".dlg.open", timeout=5000)
    if value is not None:
        page.fill(".dlg.open .dlg-input", value)
    page.click(".dlg.open .dlg-ok"); page.wait_for_timeout(wait)


def ll(x, y):  # metros (x = este, y = norte) -> [lat, lon]
    return [LAT0 + y / 111320.0, LON0 + x / (111320.0 * COS0)]

class Path:
    def __init__(self, x=0.0, y=0.0, h=0.0):
        self.x, self.y, self.h, self.pts = x, y, h, [(x, y)]
    def straight(self, L, step=10):
        for _ in range(int(L / step)):
            self.x += step * math.sin(math.radians(self.h)); self.y += step * math.cos(math.radians(self.h)); self.pts.append((self.x, self.y))
        return self
    def arc(self, turn, radius, step=4):
        n = max(2, int(abs(math.radians(turn)) * radius / step)); L = abs(math.radians(turn)) * radius / n
        for _ in range(n):
            self.h += turn / n
            self.x += L * math.sin(math.radians(self.h)); self.y += L * math.cos(math.radians(self.h)); self.pts.append((self.x, self.y))
        return self
    def wiggle(self, L, amp, wave, step=10):  # estrada aos "S" (muitas curvas moderadas)
        x0, y0, h = self.x, self.y, math.radians(self.h)
        for i in range(1, int(L / step) + 1):
            s = i * step; off = amp * math.sin(2 * math.pi * s / wave)
            self.x = x0 + s * math.sin(h) + off * math.cos(h); self.y = y0 + s * math.cos(h) - off * math.sin(h)
            self.pts.append((self.x, self.y))
        return self
    def length(self):
        return sum(math.hypot(self.pts[i][0] - self.pts[i-1][0], self.pts[i][1] - self.pts[i-1][1]) for i in range(1, len(self.pts)))

def route(path, shift_x=0.0, speed=14.0, toll_km=0.0):
    geom = [[ll(px + shift_x, py)[1], ll(px + shift_x, py)[0]] for px, py in path.pts]
    dist = path.length()
    steps = [{"distance": dist - toll_km * 1000, "maneuver": {"type": "depart", "location": geom[0]}, "intersections": [{"classes": []}]}]
    if toll_km:
        steps.append({"distance": toll_km * 1000, "maneuver": {"type": "turn", "location": geom[len(geom)//2]}, "intersections": [{"classes": ["toll"]}]})
    return {"distance": dist, "duration": dist / speed, "geometry": {"type": "LineString", "coordinates": geom}, "legs": [{"steps": steps}]}

# rota base: reta N, curva 90° à direita, reta E, gancho de 175° (não é "ida e volta"!), reta W, curva leve, reta
BASE = Path().straight(600).arc(90, 20).straight(500).arc(-175, 15).straight(500).arc(15, 800, 20).straight(600)
R1 = route(BASE)
R2 = route(BASE, shift_x=400, speed=13.0)   # alternativa paralela, mais lenta
R3 = route(BASE, shift_x=-400, speed=12.5)
R_SAME = route(BASE, shift_x=5)             # igual à primeira: tem de ser ignorada
# caminho "sinuoso" para o modo sem desvios: reta aos S, poucos % mais comprido
STRAIGHT = Path().straight(3000)
R_STRAIGHT = route(STRAIGHT)
R_WIGGLY = route(Path().wiggle(3000, 14, 300), shift_x=150)   # estrada paralela aos S
R_TOO_LONG = route(Path().wiggle(3000, 40, 300), shift_x=-150)  # muitas curvas mas >5% mais longo
# percurso com um "ida e volta" no meio (sobe 200 m por uma rua e volta)
SPIKY = Path().straight(1000); SPIKY.h = 90; SPIKY.straight(200); SPIKY.h = 270; SPIKY.straight(200); SPIKY.h = 0; SPIKY.straight(1000)
R_SPIKY = route(SPIKY)
# portagens: a mais rápida paga 2 km, a alternativa pelo lado é grátis
R_TOLLR = route(STRAIGHT, shift_x=-3000, toll_km=2)
R_FREE = route(STRAIGHT, shift_x=-2200, speed=11.0)
# portagem só nos dados da app (a OSRM pública não marca portagens): autoestrada em x = 7000
R_TOLLD = route(STRAIGHT, shift_x=7000, speed=14.0)
R_FREE_NEAR = route(STRAIGHT, shift_x=7600, speed=9.0)    # 2 min mais lenta: com "Com portagens" ganha a grátis
R_FREE_SLOW = route(STRAIGHT, shift_x=7600, speed=4.0)    # muito mais lenta: aí vale a pena pagar
R_SILLY = route(BASE, shift_x=500, speed=9.0, toll_km=3)  # mais lenta, mais longa e com portagem: não faz sentido
R_LONGER = route(Path().wiggle(3000, 60, 400), shift_x=8000, speed=14.0)  # mais rápida mas com mais km
R_FERRY = None  # definido depois de with_step

state = {"mode": "base", "osrm": [], "overpass": 0}
def osrm_body(url):
    n_pts = url.split("/driving/")[1].split("?")[0].count(";") + 1
    if state["mode"] == "base":
        if "alternatives=3" in url: return [R1, R_SAME, R2, R3]
        return [R1]
    if state["mode"] == "single":
        return [R1]
    if state["mode"] == "turns":
        return [R_TURNS]
    if state["mode"] == "shortest":
        return [R_LONGER]
    if state["mode"] == "silly":
        return [R1, R_SILLY]
    if state["mode"] == "tollrule":
        return [R_TOLLD, R_FREE_NEAR]
    if state["mode"] == "tollrule2":
        return [R_TOLLD, R_FREE_SLOW]
    if state["mode"] == "freesearch":
        return [R_TOLLD]
    if state["mode"] == "relaxed":
        return [R1, route(BASE, shift_x=400, speed=9.0)]
    if state["mode"] == "ferry":
        return [with_step(R_TOLLD, mode="ferry", name="Ferry"), R_FREE_NEAR]
    if state["mode"] == "roadref":
        r = json.loads(json.dumps(R1)); r["legs"][0]["steps"][0].update({"ref": "A 1", "name": "Autoestrada do Norte"})
        return [r]
    if state["mode"] == "offroad":
        return [R_PAVED] if n_pts == 2 else [R_DIRT]
    if state["mode"] == "tight":
        if n_pts == 2: return [R_STRAIGHT]
        return [R_WIGGLY] if len(state["osrm"]) % 2 else [R_TOO_LONG]
    if state["mode"] == "loop":
        return [[R1, R2, R3][len(state["osrm"]) % 3]]
    if state["mode"] == "loopdirt":
        return [[R_DIRT, R1, R2, R3][len(state["osrm"]) % 4]]
    if state["mode"] == "dirt":
        return [R_DIRT] if n_pts == 2 else [R_PAVED]
    if state["mode"] == "spiky":
        return [R_SPIKY]
    return [R1]

# base de dados simulada (uma zona com bombas, farmácia, supermercado)
TILE_KEY = "%d_%d" % (math.floor(LAT0 / 0.25), math.floor(LON0 / 0.25))
def row(x, y, t, name, brand=None):
    p = ll(x, y); r = [round(p[0] * 1e5), round(p[1] * 1e5), t, name]
    if brand: r.append(brand)
    return r
TILE = {"t": ["amenity=fuel", "amenity=pharmacy", "shop=supermarket", "historic=castle", "amenity=cafe", "amenity=motorcycle_parking"],
        "p": [row(2000, 2000, 0, "Repsol Longe"), row(80, 60, 0, "Galp Perto", "Galp"), row(0, 300, 1, "Farmácia Central"),
              row(300, 0, 2, "Lidl Vila", "Lidl"), row(500, 500, 0, "", ),
              row(40, 1500, 3, "Castelo da Serra"), row(-60, 150, 4, "Tasca do Zé"), row(100, 3050, 5, "")]}
# estrada de terra: x = 2000, de y = 1000 a y = 1800 (a rota R_DIRT passa por cima dela)
R_DIRT = route(STRAIGHT, shift_x=2000)
R_PAVED = route(STRAIGHT, shift_x=2700, speed=12.0)   # alternativa toda em alcatrão, mais lenta
_a, _b = ll(2000, 1000), ll(2000, 1800)
_ea = [round(_a[0] * 1e5), round(_a[1] * 1e5)]; _eb = [round(_b[0] * 1e5), round(_b[1] * 1e5)]
UNPAVED_TILE = {"w": [[_ea[0], _ea[1], _eb[0] - _ea[0], _eb[1] - _ea[1]]]}
INDEX = {"tile": 0.25, "built": "2026-12-01", "total": 5, "radars": 2, "tiles": {TILE_KEY: 5}, "unpaved": {TILE_KEY: 1}, "curvy": {TILE_KEY: 1}, "speed": {TILE_KEY: 1}, "toll": {TILE_KEY: 1}, "places": {TILE_KEY: 2}}
_pm, _pv = ll(250, 50), ll(2100, 2100)
PLACES_TILE = {"p": [[round(_pm[0] * 1e5), round(_pm[1] * 1e5), "Mem Martins", 2], [round(_pv[0] * 1e5), round(_pv[1] * 1e5), "Mercês", 3]]}
_t0, _t1 = ll(7000, -10), ll(7000, 3010)
TOLL_TILE = {"w": [[round(_t0[0] * 1e5), round(_t0[1] * 1e5), round(_t1[0] * 1e5) - round(_t0[0] * 1e5), round(_t1[1] * 1e5) - round(_t0[1] * 1e5)]], "r": [0], "refs": ["A1"]}
# caminho com ferry (passo de barco a meio) e caminho com a estrada indicada (A1)
def with_step(r, **extra):
    r = json.loads(json.dumps(r)); n = len(r["legs"][0]["steps"])
    r["legs"][0]["steps"].insert(1, dict({"distance": 800, "maneuver": {"type": "notification", "location": r["geometry"]["coordinates"][len(r["geometry"]["coordinates"]) // 2]}, "intersections": [{"classes": []}]}, **extra))
    return r
_c0 = ll(1000, -1000); _cpts = [ll(1000 + 30 * math.sin(i / 3.0), -1000 + i * 20) for i in range(60)]
_enc = [3, round(_cpts[0][0] * 1e5), round(_cpts[0][1] * 1e5)]
for _a, _b in zip(_cpts, _cpts[1:]):
    _enc += [round(_b[0] * 1e5) - round(_a[0] * 1e5), round(_b[1] * 1e5) - round(_a[1] * 1e5)]
CURVY_TILE = {"r": [_enc]}
# passos da OSRM com uma viragem à direita e uma rotunda, para as indicações
def with_turns(r):
    g = r["geometry"]["coordinates"]
    r = json.loads(json.dumps(r))
    r["legs"][0]["steps"] = [
        {"distance": 600, "name": "", "maneuver": {"type": "depart", "location": g[0]}, "intersections": [{"classes": []}]},
        {"distance": 500, "name": "Rua Nova", "maneuver": {"type": "turn", "modifier": "right", "location": g[60]}, "intersections": [{"classes": []}]},
        {"distance": 500, "name": "", "ref": "N247", "maneuver": {"type": "roundabout", "modifier": "right", "exit": 2, "location": g[200]}, "intersections": [{"classes": []}]},
        {"distance": 0, "name": "", "maneuver": {"type": "arrive", "location": g[-1]}, "intersections": [{"classes": []}]}]
    return r
R_TURNS = with_turns(R1)

import time as _time
def weather_body(url):
    lats = url.split("latitude=")[1].split("&")[0].split(",")
    now = int(_time.time()) // 3600 * 3600
    out = []
    for i, _ in enumerate(lats):
        last = i == len(lats) - 1
        hours = [now + h * 3600 for h in range(72)]
        out.append({"hourly": {"time": hours, "temperature_2m": [12 + i for _ in hours], "precipitation_probability": [80 if last else 10 for _ in hours],
                               "precipitation": [1.2 if last else 0 for _ in hours], "weather_code": [61 if last else 0 for _ in hours],
                               "wind_speed_10m": [15 for _ in hours], "wind_gusts_10m": [30 for _ in hours], "is_day": [0 for _ in hours],
                               "visibility": [400 if last else 20000 for _ in hours]},
                    "daily": {"time": [now // 86400 * 86400 + d * 86400 for d in range(3)], "weather_code": [61, 3, 0], "temperature_2m_max": [17, 16, 18],
                              "temperature_2m_min": [9, 8, 10], "precipitation_probability_max": [80, 20, 0], "wind_gusts_10m_max": [45, 30, 20]}})
        if "minutely_15" in url:  # chuva de 15 em 15 min: só no último ponto
            q15 = int(_time.time()) // 900 * 900
            out[-1]["minutely_15"] = {"time": [q15 + k * 900 for k in range(16)], "precipitation": [0.6 if last else 0 for _ in range(16)]}
    return out if len(out) > 1 else out[0]
RADAR_ON = ll(0, 450); RADAR_OFF = ll(3000, 3000)
_sa, _sb = ll(5000, 1000), ll(5000, 3000)
_tw1, _tw2, _sb2 = ll(9008, 1500), ll(8992, 1500), ll(9000, 2500)
RADARS = {"r": [[round(RADAR_ON[0] * 1e5), round(RADAR_ON[1] * 1e5), 50, 0, -1], [round(RADAR_OFF[0] * 1e5), round(RADAR_OFF[1] * 1e5), 0, 0, -1],
                [round(_tw1[0] * 1e5), round(_tw1[1] * 1e5), 70, 0, -1], [round(_tw2[0] * 1e5), round(_tw2[1] * 1e5), 70, 0, -1],
                [round(_sb2[0] * 1e5), round(_sb2[1] * 1e5), 70, 0, 180],
                # na faixa do outro lado da rota (15 m à esquerda) e um que só controla o sentido oposto
                [round(ll(-15, 470)[0] * 1e5), round(ll(-15, 470)[1] * 1e5), 50, 0, -1], [round(ll(0, 520)[0] * 1e5), round(ll(0, 520)[1] * 1e5), 50, 0, 180]],
          "s": [[round(_sa[0] * 1e5), round(_sa[1] * 1e5), round(_sb[0] * 1e5), round(_sb[1] * 1e5), 100]]}
# limite: estrada em x = 5000, de y = -1000 a 3000: 90 no sentido norte, 50 no sentido sul
_la, _lb = ll(5000, 0), ll(5000, 4000)
SPEED_TILE = {"w": [[90, 50, round(_la[0] * 1e5), round(_la[1] * 1e5), round(_lb[0] * 1e5) - round(_la[0] * 1e5), round(_lb[1] * 1e5) - round(_la[1] * 1e5)]]}

def handle(rt):
    url = rt.request.url
    def js(o): return rt.fulfill(status=200, content_type="application/json", body=json.dumps(o))
    stadia = "api.stadiamaps.com" in url
    if stadia:
        state["stadia_calls"] = state.get("stadia_calls", 0) + 1
        if state.get("stadia_off"): return rt.fulfill(status=401, content_type="application/json", body="{}")
        # plano grátis do Stadia: relevo, isócronas e trace_route não estão incluídos
        if state.get("stadia_free") and any(k in url for k in ("/elevation", "/isochrone", "/trace_route")):
            return rt.fulfill(status=403, content_type="application/json", body="{}")
    if "api.stadiamaps.com/elevation" in url:
        if not stadia: return rt.fulfill(status=404, body="")
        sh = json.loads(rt.request.post_data)["shape"]
        state["stadia_elev"] = state.get("stadia_elev", 0) + 1
        return js({"height": [round(100 + (p["lat"] - LAT0) * 111320 * 0.06, 1) for p in sh]})
    if "api.stadiamaps.com/isochrone" in url or "valhalla1.openstreetmap.de/isochrone" in url:
        q = json.loads(rt.request.post_data); c = q["locations"][0]; state["iso"] = q["contours"]
        ring = [[c["lon"] + 0.05 * math.cos(a / 10), c["lat"] + 0.04 * math.sin(a / 10)] for a in range(0, 63)] 
        ring.append(ring[0])
        return js({"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]}, "properties": {}}]})
    if "valhalla1.openstreetmap.de/trace_route" in url or "api.stadiamaps.com/trace_route" in url:
        state["trace"] = state.get("trace", 0) + 1
        return js({"trip": valhalla_trip(STRAIGHT)})
    if "valhalla1.openstreetmap.de" in url or "api.stadiamaps.com/route" in url:
        q = json.loads(rt.request.post_data) if stadia else json.loads(unquote(url.split("json=", 1)[1]))
        state.setdefault("valhalla", []).append(q)
        if state["mode"] == "shortest":
            return js({"trip": valhalla_trip(STRAIGHT, shift_x=8000, speed=8.0)})
        if state["mode"] == "freesearch":
            # só encontra o caminho grátis quando lhe dizem para evitar a praça de portagem
            if q.get("exclude_polygons"):
                return js({"trip": valhalla_trip(STRAIGHT, shift_x=7600, speed=9.0)})
            return js({"trip": valhalla_trip(STRAIGHT, shift_x=7000, speed=14.0, toll=True)})
        return rt.fulfill(status=400, content_type="application/json", body=json.dumps({"error": "sem dados (teste)", "error_code": 442}))
    if "router.project-osrm.org" in url:
        state["osrm"].append(url)
        if state["mode"] == "tollx":
            # servidor que não aceita excluir portagens (responde 400 com explicação)
            if "exclude=toll" in url:
                return rt.fulfill(status=400, content_type="application/json", body=json.dumps({"code": "InvalidValue", "message": "Exclude flag combination is not supported."}))
            n = url.split("/driving/")[1].split("?")[0].count(";") + 1
            return js({"code": "Ok", "routes": [R_TOLLR] if n == 2 else [R_FREE]})
        return js({"code": "Ok", "routes": osrm_body(url)})
    if "overpass" in url:
        if "traffic_calming" not in (rt.request.post_data or ""): state["overpass"] += 1
        else:
            # avisos da estrada (roadfx.js): uma lomba e um túnel na rota, e uma ponte que só a cruza por cima
            state["roadfx"] = state.get("roadfx", 0) + 1
            g = lambda pts: [{"lat": ll(x, y)[0], "lon": ll(x, y)[1]} for x, y in pts]
            return js({"elements": [
                {"type": "node", "id": 1, "lat": ll(0, 400)[0], "lon": ll(0, 400)[1], "tags": {"traffic_calming": "hump"}},
                {"type": "way", "id": 2, "tags": {"highway": "secondary", "tunnel": "yes"}, "geometry": g([(150, 620), (250, 620), (350, 620)])},
                {"type": "way", "id": 3, "tags": {"highway": "primary", "bridge": "yes"}, "geometry": g([(450, 540), (450, 620), (450, 700)])},
                {"type": "node", "id": 4, "lat": ll(0, 540)[0], "lon": ll(0, 540)[1], "tags": {"railway": "level_crossing"}},
                {"type": "way", "id": 5, "tags": {"highway": "primary", "bridge": "yes", "surface": "metal_grid"}, "geometry": g([(0, 150), (0, 250)])},
                {"type": "node", "id": 6, "lat": ll(100, 620)[0], "lon": ll(100, 620)[1], "tags": {"railway": "tram_level_crossing"}},
                {"type": "node", "id": 7, "lat": ll(460, 620)[0], "lon": ll(460, 620)[1], "tags": {"railway": "tram_level_crossing"}}]})
        return js({"elements": []})
    if "ntfy.sh" in url:
        if rt.request.method == "POST":
            state.setdefault("ntfy", []).append((url, rt.request.post_data))
            return js({"id": "x", "event": "message"})
        if "/sse" in url:
            msg = json.dumps({"lat": LAT0 + 0.01, "lon": LON0 + 0.01, "v": 87, "t": int(_time.time()) - 5, "dest": "Sintra", "km": 12.5, "eta": int(_time.time()) + 900})
            msgs = [msg] if not state.get("sse_msg") else ([msg] if state.get("sse_plain_too") else []) + [state["sse_msg"]]
            body = "event: open\ndata: {}\n\n" + "".join("event: message\ndata: " + json.dumps({"event": "message", "time": int(_time.time()), "message": mm}) + "\n\n" for mm in msgs)
            return rt.fulfill(status=200, headers={"Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*"}, body=body)
    if "api.open-meteo.com/v1/elevation" in url:
        # relevo simulado: sobe 6% para norte
        q = parse_qs(urlparse(url).query)
        lats = [float(x) for x in q["latitude"][0].split(",")]
        state["elev"] = state.get("elev", 0) + 1
        return js({"elevation": [round(100 + (la - LAT0) * 111320 * state.get("elev_slope", 0.06), 1) for la in lats]})
    if "api.open-meteo.com" in url:
        state["weather"] = state.get("weather", 0) + 1
        return js(weather_body(url))
    if "photon.komoot.io" in url and "Augusta" in unquote(url):
        q = unquote(url).split("q=")[1].split("&")[0]
        state.setdefault("addr_q", []).append(q)
        if "Rua Augusta" in q and "1100" not in q:
            e = ll(500, 500)
            return js({"features": [{"geometry": {"coordinates": [e[1], e[0]]}, "properties": {"name": "Rua Augusta", "city": "Lisboa", "countrycode": "PT"}}]})
        return js({"features": []})
    if "nominatim" in url and "Augusta" in unquote(url):
        return js([])
    if "photon.komoot.io" in url:
        e = ll(-100, 2000)
        return js({"features": [{"geometry": {"coordinates": [e[1], e[0]]}, "properties": {"name": "Estádio Nacional", "city": "Oeiras", "countrycode": "PT"}},
                                {"geometry": {"coordinates": [2.35, 48.85]}, "properties": {"name": "Paris", "countrycode": "FR"}}]})
    if "nominatim" in url:
        if "/reverse" in url: return js({"name": "Sítio tocado", "display_name": "Sítio tocado, Sintra"})
        return js([])
    if url.endswith("leaflet.min.css"): return rt.fulfill(path=os.path.join(LIBS, "leaflet.css"), content_type="text/css")
    if url.endswith("leaflet.min.js"): return rt.fulfill(path=os.path.join(LIBS, "leaflet.js"), content_type="application/javascript")
    if "leaflet-rotate" in url: return rt.fulfill(path=os.path.join(LIBS, "leaflet-rotate.js"), content_type="application/javascript")
    if "unpkg.com/pmtiles@" in url: return rt.fulfill(path=os.path.join(LIBS, "pmtiles.js"), content_type="application/javascript")
    if "unpkg.com/protomaps-leaflet@" in url: return rt.fulfill(path=os.path.join(LIBS, "protomaps-leaflet.js"), content_type="application/javascript")
    if "raw.githubusercontent.com" in url and "/pt.pmtiles." in url:
        i = int(url.rsplit(".", 1)[1])
        state["mapchunks"] = state.get("mapchunks", 0) + 1
        return rt.fulfill(status=200, content_type="application/octet-stream", body=MAP_BYTES[i * MAP_CHUNK:(i + 1) * MAP_CHUNK])
    if "api.tomtom.com" in url:
        state.setdefault("tt", []).append(url.split("?")[0].replace("https://api.tomtom.com/", ""))
        if state.get("tt_limit"): return rt.fulfill(status=403, content_type="application/json", body='{"detailedError":{"message":"Over the limit"}}')
        if "/incidentDetails" in url: return js({"incidents": state.get("tt_inc", [])})
        if "/search/2/search/" in url:
            if "Terrugem" not in urllib.parse.unquote(url): return js({"results": []})
            return js({"results": [{"type": "POI", "poi": {"name": "Intermarché Terrugem"}, "position": {"lat": LAT0 + 0.02, "lon": LON0 + 0.01},
                                    "address": {"streetName": "Rua da Bomba", "streetNumber": "1", "municipality": "Sintra"}}]})
        if "snapToRoads" in url:
            pts = [f["geometry"]["coordinates"] for f in json.loads(rt.request.post_data)["points"]]
            return js({"route": [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": pts[i:i + 6]},
                                  "properties": {"speedLimits": {"value": 70, "unit": "kmph", "type": "Maximum"}}} for i in range(0, len(pts) - 1, 5)]})
        if "calculateRoute" in url:
            if rt.request.method == "POST":
                sp = json.loads(rt.request.post_data)["supportingPoints"]
                n = len(sp); jam = state.get("tt_jam")
                secs = [{"sectionType": "TRAFFIC", "startPointIndex": n // 3, "endPointIndex": n // 2, "delayInSeconds": jam, "effectiveSpeedInKmh": 8, "simpleCategory": "JAM"}] if jam else []
                return js({"routes": [{"summary": {"travelTimeInSeconds": 900 + (jam or 0), "trafficDelayInSeconds": jam or 0}, "legs": [{"points": sp}], "sections": secs}]})
            # caminho alternativo (mais rápido) — ao lado do nosso
            alt = [{"latitude": a, "longitude": b} for a, b in [ll(x, 1500 + 400 * (x / 3000)) for x in range(0, 3001, 100)]]
            return js({"routes": [{"summary": {"travelTimeInSeconds": state.get("tt_fast", 5000), "trafficDelayInSeconds": 0}, "legs": [{"points": alt}], "sections": []}]})
        return rt.fulfill(status=404, body="")
    if "tiles.stadiamaps.com" in url:
        state.setdefault("tiles", []).append(url)
        return rt.fulfill(status=200, content_type="image/png", body=TILE_PNG)
    if "arcgisonline" in url or "openstreetmap.fr" in url or "openstreetmap.de" in url or "basemaps.cartocdn.com" in url:
        state.setdefault("tiles", []).append(url)
        return rt.fulfill(status=200, content_type="image/png", body=TILE_PNG)
    if "app.test/" in url:
        name = url.split("app.test/")[1].split("?")[0] or "index.html"
        if name == "sem-app.html": return rt.fulfill(status=200, content_type="text/html", body="<!DOCTYPE html><title>fora da app</title>")
        if name == "data/index.json": return js(INDEX)
        if name == "data/radars.json": return js(RADARS)
        if name == "data/unpaved/%s.json" % TILE_KEY: return js(UNPAVED_TILE)
        if name == "data/curvy/%s.json" % TILE_KEY: return js(CURVY_TILE)
        if name == "data/speed/%s.json" % TILE_KEY: return js(SPEED_TILE)
        if name == "data/map.json": return js(MAP_JSON)
        if name == "data/toll/%s.json" % TILE_KEY: return js(TOLL_TILE)
        if name == "data/toll/points.json": return js({"p": state.get("tollpts", []), "refs": ["A1"], "rates": {"A1": 0.1}, "rate": 0.09, "bridges": [["Ponte 25 de Abril", 2.2]]})
        if name == "data/poi/%s.json" % TILE_KEY: return js(TILE)
        if name == "data/places/%s.json" % TILE_KEY: return js(PLACES_TILE)
        path = os.path.join(ROOT, name)
        if os.path.isfile(path):
            ct = {"html": "text/html", "js": "application/javascript", "css": "text/css", "json": "application/json", "png": "image/png"}[name.rsplit(".", 1)[1]]
            return rt.fulfill(path=path, content_type=ct)
        return rt.fulfill(status=404, body="")
    return rt.abort()

# mapa vetorial minúsculo para o "mapa sem rede" (dividido em bocados de 100 bytes)
import tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_test_map import main as _make_map
_mp = os.path.join(tempfile.gettempdir(), "rc_test.pmtiles"); _make_map(_mp)
MAP_BYTES = open(_mp, "rb").read(); MAP_CHUNK = 100
MAP_JSON = {"build": "20261201", "sha": "abc123", "size": len(MAP_BYTES), "chunks": (len(MAP_BYTES) + MAP_CHUNK - 1) // MAP_CHUNK,
            "chunk": MAP_CHUNK, "maxzoom": 2, "repo": "MrSr101/Moto-nav"}

import base64, io
from PIL import Image
_b = io.BytesIO(); Image.new("RGB", (256, 256), (236, 232, 224)).save(_b, "PNG"); TILE_PNG = _b.getvalue()

def enc6(pts):
    out, plat, plon = [], 0, 0
    for lat, lon in pts:
        for v, prev in ((round(lat * 1e6), plat), (round(lon * 1e6), plon)):
            d = v - prev
            d = ~(d << 1) if d < 0 else d << 1
            while d >= 0x20:
                out.append(chr((0x20 | (d & 0x1f)) + 63)); d >>= 5
            out.append(chr(d + 63))
        plat, plon = round(lat * 1e6), round(lon * 1e6)
    return "".join(out)

def valhalla_trip(path, shift_x=0.0, speed=14.0, toll=False):
    pts = [ll(px + shift_x, py) for px, py in path.pts]
    L = path.length()
    man = [{"type": 1, "begin_shape_index": 0, "length": 0.2, "street_names": ["Rua A"]},
           {"type": 10, "begin_shape_index": len(pts) // 3, "length": L / 2000, "street_names": ["N247"], "toll": toll},
           {"type": 26, "begin_shape_index": 2 * len(pts) // 3, "length": 0.3, "roundabout_exit_count": 3, "street_names": ["Rua B"]},
           {"type": 4, "begin_shape_index": len(pts) - 1, "length": 0}]
    return {"legs": [{"shape": enc6(pts), "maneuvers": man}], "summary": {"length": L / 1000, "time": L / speed, "has_toll": toll}}

INIT = """
window.RC = { valhallaGap: 30 };
// GPS simulado: o 1.º pedido dá uma posição; os seguintes (a app refaz o pedido quando não há posição) só se contam
window.__watches = 0;
navigator.geolocation.watchPosition = function (ok) {
  window.__watches++;
  if (window.__watches === 1) setTimeout(function () { ok({ coords: { latitude: %LAT0%, longitude: %LON0%, accuracy: 8, speed: null, heading: null, altitude: null }, timestamp: Date.now() }); }, 300);
  return window.__watches;
};
navigator.geolocation.clearWatch = function () {};
window.__spoken = [];
Object.defineProperty(document, 'visibilityState', { get: () => window.__vis || 'visible', configurable: true });
Object.defineProperty(window, 'speechSynthesis', { value: { speak: (u) => window.__spoken.push(u.text), getVoices: () => [], cancel: () => { window.__cancels = (window.__cancels || 0) + 1; }, onvoiceschanged: null }, configurable: true });
"""

results = []
QUIET = os.environ.get("RC_QUIET") == "1"  # só mostra as falhas (tools/check.sh)

def check(name, ok, info=""):
    results.append(bool(ok))
    if ok and QUIET:
        return
    print(("PASS " if ok else "FAIL ") + name + ((" — " + str(info)) if info and not ok else ""))

def drive(page, path, every=3, speed=14, keep_arrival=False):
    """simula andar pela rota: chama a função do GPS com posições ao longo do caminho"""
    pts = path.pts[::every]
    for i in range(1, len(pts)):
        (x0, y0), (x1, y1) = pts[i-1], pts[i]
        h = (math.degrees(math.atan2(x1 - x0, y1 - y0)) + 360) % 360
        p = ll(x1, y1)
        page.evaluate("([lat, lon, h, s]) => RC.onPosition({coords: {latitude: lat, longitude: lon, accuracy: 5, speed: s, heading: h}})", [p[0], p[1], h, speed])
    # fecha o resumo da chegada (para não tapar o resto dos testes)
    if not keep_arrival and page.evaluate("document.getElementById('arrival-sheet').classList.contains('open')"):
        page.evaluate("RC.ui.close('arrival-sheet')")

def visible_open(page, sel):
    return page.evaluate("(s) => document.querySelector(s).classList.contains('open')", sel)

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 860}, geolocation={"latitude": LAT0, "longitude": LON0, "accuracy": 8},
                              permissions=["geolocation", "accelerometer", "gyroscope"], service_workers="block")
    ctx.add_init_script(INIT.replace("%LAT0%", str(LAT0)).replace("%LON0%", str(LON0)))
    ctx.route("**/*", handle)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
    page.goto("https://app.test/index.html")
    page.wait_for_timeout(2000)

    # ---------- arranque ----------
    check("abre sem erros", not page.locator("#err-banner").is_visible() and not errors, errors)
    check("todos os módulos carregados", page.evaluate("['nav','radars','poi','favorites','lean','ui'].every(k => RC[k])"))
    check("marcador da mota", page.locator(".leaflet-marker-icon svg").count() >= 1)

    # ---------- radares: escondidos sem rota ----------
    n_circles = lambda: page.evaluate("RC.radars.shown()")
    check("radares carregados da base de dados", page.evaluate("RC.radars.count()") == 7)
    check("sem rota, radares não aparecem no mapa (por omissão)", n_circles() == 0, n_circles())

    # ---------- análise de geometria (unitários) ----------
    spikes_base = page.evaluate("(c) => RC.findSpikes(c).length", [[p[1], p[0]] for p in R1["geometry"]["coordinates"]])
    check("gancho de serra NÃO é tratado como ida e volta", spikes_base == 0, spikes_base)
    # cortar só se o troço passa por um ponto de passagem nosso (aqui: todos os pontos contam como "via")
    t = page.evaluate("(c) => { const r = RC.trimSpikes(c, c); return {fixed: r.fixed, removed: r.removedM, n: r.coords.length} }", [[p[1], p[0]] for p in R_SPIKY["geometry"]["coordinates"]])
    check("ida e volta no meio, por um ponto de passagem nosso, é cortada (~400 m)", t["fixed"] == 1 and 330 < t["removed"] < 470, t)
    t0 = page.evaluate("(c) => RC.trimSpikes(c).fixed", [[p[1], p[0]] for p in R_SPIKY["geometry"]["coordinates"]])
    check("ida e volta escolhida pelo servidor (sinais: sentido proibido, proibido virar) NÃO é cortada", t0 == 0, t0)
    loop = Path().straight(800); loop.h = 90; loop.straight(800); loop.h = 180; loop.straight(800); loop.h = 270; loop.straight(800)
    check("percurso circular não é cortado", page.evaluate("(c) => RC.findSpikes(c).length", [ll(x, y) for x, y in loop.pts]) == 0)
    lean = page.evaluate("RC.leanFromRate(20, 20)")
    check("fórmula da inclinação (72 km/h, 20°/s ≈ 35°: tg θ = v·ω/g)", 34 < lean < 37, lean)
    check("inclinação nunca passa de ~50° (rotação absurda = vibração)", page.evaluate("RC.leanFromRate(30, 120)") < 51)
    check("inclinação parado = 0", page.evaluate("RC.leanFromRate(1, 50)") == 0)

    # ---------- várias opções de rota ----------
    page.mouse.click(206, 500); page.wait_for_timeout(500)
    check("toque no mapa abre o painel do destino", visible_open(page, "#route-sheet"))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    opts = page.locator("#route-choices-list .sheet-opt b").all_inner_texts()
    check("mostra 3 opções distintas (a repetida é ignorada)", len(opts) == 3, opts)
    check("primeira é a mais rápida", opts and opts[0] == "Mais rápida", opts)
    sub = page.locator("#route-choices-list .sheet-opt span").first.inner_text()
    check("opções mostram número de curvas", "curvas" in sub, sub)
    page.screenshot(path=os.path.join(OUT, "opcoes.png"))

    # ---------- botão voltar: fecha a escolha ----------
    page.go_back(); page.wait_for_timeout(300)
    check("voltar fecha a escolha de rotas sem sair", not visible_open(page, "#route-choices-sheet") and "app.test" in page.url)
    check("voltar apagou as linhas de pré-visualização", page.evaluate("RC.previewCount()") == 0)

    # escolher de novo e confirmar a primeira
    page.mouse.click(206, 500); page.wait_for_timeout(300)
    page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    check("rota ativa depois de escolher", page.evaluate("RC.nav.active()"))
    page.evaluate("RC.radars.render()")
    check("com rota, só aparece o radar que está na rota (não os do sentido oposto)", n_circles() == 1, n_circles())

    # ---------- andar pela rota: curvas e radar por voz ----------
    page.wait_for_timeout(500)
    start_spoken = page.evaluate("window.__spoken")
    page.evaluate("window.__spoken = []")
    drive(page, BASE, keep_arrival=True)
    spoken = page.evaluate("window.__spoken")
    check("anuncia curva à direita", any("direita" in s.lower() for s in spoken), spoken)
    check("anuncia o gancho à esquerda (pelo nome, nos números)", any("gancho à esquerda" in s.lower() for s in spoken), spoken)
    check("avisa o radar da rota", any("radar" in s.lower() for s in spoken), spoken)
    check("avisos da estrada: lomba ao chegar perto (não no início)", any(s.startswith("Lomba a") for s in spoken) and not any(s.startswith("Lomba") for s in start_spoken), spoken)
    check("avisos da estrada: túnel na rota", any(s.startswith("Túnel a") for s in spoken), spoken)
    check("avisos da estrada: ponte que só passa por cima da rota não se diz", not any(s.startswith("Ponte a") for s in spoken), spoken)
    check("avisos da estrada: passagem de nível", any(s.startswith("Passagem de nível a") for s in spoken), spoken)
    check("avisos da estrada: carris de elétrico só da primeira vez na viagem", sum(s.startswith("Carris de elétrico a") for s in spoken) == 1, spoken)
    check("avisos da estrada: ponte com piso de grelha (como a 25 de Abril) num só aviso", sum(s.startswith("Ponte com piso de grelha a") for s in spoken) == 1 and not any(s.startswith("Piso de grelha") for s in spoken), spoken)
    # (o aviso à distância pode sair logo ao arrancar a rota, antes de começar a andar)
    rs = [t for t in start_spoken + spoken if t.startswith("Radar a")]
    check("radar avisado à distância e outra vez perto, sempre com o limite",
          any("450 metros" in t for t in rs) and any("120 metros" in t for t in rs) and all("limite 50" in t for t in rs), (rs, spoken))
    check("diz o tempo pelo caminho e no destino", any("Tempo pelo caminho" in s and ("máxima de 17" in s or "máxima de 16" in s) for s in start_spoken), start_spoken)
    check("aviso de chuva (80%) no fim do caminho", any("80 por cento" in s for s in start_spoken), start_spoken)
    check("ícone do tempo no ecrã", page.locator("#wx-chip").is_visible())
    check("anuncia a chegada", any("Chegaste" in s for s in spoken), spoken)
    ab = page.inner_text("#arrival-body")
    check("resumo no fim: curvas por número e a mais fechada", "curvas" in ab.lower() and "mais fechada" in ab.lower() and "Gancho à esquerda" in ab, ab)
    check("diz como correu a viagem (km, tempo, previsto)", any("Foram" in s and "previsto" in s for s in spoken), spoken)
    check("resumo da chegada no ecrã", visible_open(page, "#arrival-sheet") and "km" in page.locator("#arrival-body").inner_text(), page.locator("#arrival-body").inner_text())
    page.screenshot(path=os.path.join(OUT, "chegada.png"))
    page.click("#btn-arrival-close"); page.wait_for_timeout(5200)
    check("ao chegar, a navegação termina sozinha", not page.evaluate("RC.nav.active()"))
    state["mode"] = "single"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Outra')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    state["mode"] = "base"

    # ---------- voltar com rota ativa: pede confirmação ----------
    page.go_back(); page.wait_for_timeout(300)
    check("1.º voltar com rota não cancela", page.evaluate("RC.nav.active()"))
    page.go_back(); page.wait_for_timeout(300)
    check("2.º voltar cancela a rota", not page.evaluate("RC.nav.active()"))
    page.go_back(); page.wait_for_timeout(300)
    check("sem nada aberto, 1.º voltar não sai da app", "app.test" in page.url)
    page.wait_for_timeout(2800)

    # ---------- definições: mostrar todos os radares ----------
    open_settings(page); page.wait_for_timeout(300)
    page.click('#radar-seg button[data-v="all"]')
    check("opção 'Todos' mostra todos os radares", n_circles() == 7, n_circles())
    check("velocidade média desenhada como troço contínuo (não um ponto)", page.evaluate("document.querySelectorAll('path[stroke-dasharray=\"10 7\"]').length") >= 1)
    page.click('#radar-seg button[data-v="route"]')
    check("estado da base de dados nas definições", "5 locais" in page.locator("#data-status").inner_text(), page.locator("#data-status").inner_text())
    page.go_back(); page.wait_for_timeout(300)
    check("voltar fecha as definições", not visible_open(page, "#drawer"))

    # ---------- pesquisa local ----------
    page.click("#search-chip"); page.wait_for_timeout(200)
    page.click('#poi-chips button[data-k="fuel"]'); page.wait_for_timeout(600)
    titles = page.locator(".result-title").all_inner_texts()
    check("categoria Combustível: base local, mais perto primeiro", titles[:1] == ["Galp Perto"] and len(titles) == 3, titles)
    check("categorias não usam o Overpass", state["overpass"] == 0, state["overpass"])
    page.fill("#search-input", "bombas"); page.wait_for_timeout(800)
    check("escrever 'bombas' abre a categoria", page.locator(".result-title").first.inner_text() == "Galp Perto")
    page.fill("#search-input", "farmacia"); page.wait_for_timeout(800)
    check("'farmacia' sem acento encontra a farmácia", "Farmácia Central" in page.locator(".result-title").all_inner_texts())
    page.fill("#search-input", "lidl"); page.wait_for_timeout(800)
    check("pesquisa por marca/nome na base local", page.locator(".result-title").first.inner_text() == "Lidl Vila")
    page.fill("#search-input", "estadio"); page.wait_for_timeout(1000)
    res = page.locator(".result-title").all_inner_texts()
    check("moradas/sítios vêm da internet (só Portugal)", "Estádio Nacional" in res and "Paris" not in res, res)
    page.screenshot(path=os.path.join(OUT, "pesquisa.png"))
    page.go_back(); page.wait_for_timeout(300)
    check("voltar fecha a pesquisa", not visible_open(page, "#search-overlay"))

    # ---------- sinuosa sem desvios ----------
    state["mode"] = "tight"; state["osrm"] = []
    page.evaluate("RC.state.lastLatLng = [%f, %f]" % tuple(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="curvy_tight"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(3000)
    opts = page.locator("#route-choices-list .sheet-opt b").all_inner_texts()
    check("sinuosa sem desvios: a com mais curvas primeiro", bool(opts) and opts[0].startswith("Mais curvas"), opts)
    check("sinuosa sem desvios: rejeita caminhos >5% mais longos", len(opts) == 2, opts)
    page.go_back(); page.wait_for_timeout(300)

    # ---------- rota com ida e volta do servidor: fica como está (pode ser por causa dos sinais) ----------
    state["mode"] = "spiky"
    page.evaluate("window.__spoken = []")
    page.evaluate("RC.ui.chooseDest(%s, 'Teste')" % json.dumps(ll(0, 2000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    spoken = page.evaluate("window.__spoken")
    check("não fala em idas e voltas corrigidas", not any("ida e volta" in s for s in spoken), spoken)
    n = page.evaluate("RC.nav.coords().length")
    check("a rota do servidor fica inteira (não corta contra os sinais)", n >= len(R_SPIKY["geometry"]["coordinates"]) - 2, n)
    page.evaluate("RC.nav.clear()")

    # ---------- estradas de terra ----------
    state["mode"] = "dirt"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(2000, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste terra')" % json.dumps(ll(2000, 3000)))
    page.click('#surface-seg button[data-v="paved"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
    active = page.evaluate("RC.nav.active()")
    subs = [] if active else page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
    shown = page.inner_text("#search-sub") if active else " ".join(subs)
    check("só alcatrão: havendo caminho sem terra, os com terra nem aparecem", "terra" not in shown and (active or subs), (active, shown))
    if active: page.evaluate("RC.nav.clear()")
    else: page.go_back()
    page.wait_for_timeout(300)
    page.evaluate("RC.ui.chooseDest(%s, 'Teste terra')" % json.dumps(ll(2000, 3000)))
    page.click('#surface-seg button[data-v="any"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
    subs = page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
    check("aceito terra: a mais rápida (com terra) fica primeiro", bool(subs) and "de terra" in subs[0], subs)
    page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    page.evaluate("window.__spoken = []")
    drive(page, Path(2000, 0).straight(3000))
    spoken = page.evaluate("window.__spoken")
    check("avisa por voz antes da terra", any("de terra durante" in s for s in spoken), spoken)
    page.screenshot(path=os.path.join(OUT, "terra.png"))
    page.click("#wx-chip"); page.wait_for_timeout(400)
    check("painel do tempo abre ao tocar no ícone", visible_open(page, "#weather-sheet") and page.locator(".wx-row").count() >= 2)
    # chuva à frente: o último ponto do caminho tem chuva (15 em 15 min) → aviso em km ao chegar perto
    n2 = len(page.evaluate("window.__spoken"))
    page.evaluate("""(c) => { const cum = RC.cumDist(c), keep = RC.nav.progress; window.__keepProg = keep;
      RC.nav.progress = () => ({ along: 0, total: cum[cum.length - 1], cum: cum, coords: c, info: { duration: 900 }, target: { label: 'x' } });
      RC.weather.rainBegin(false); RC.weather._rainCheck(); }""", [ll(0, y) for y in range(0, 12001, 100)])
    page.wait_for_timeout(800)
    page.evaluate("RC.weather.onPosition(); RC.weather.onPosition(); RC.nav.progress = window.__keepProg")
    zr = page.evaluate("RC.weather._zones()")
    sr = [x for x in page.evaluate("window.__spoken")[n2:] if "Chuva" in x]
    check("chuva à frente: encontra a zona e diz a distância em km (uma vez)", bool(zr) and len(sr) == 1, (zr, sr))
    page.screenshot(path=os.path.join(OUT, "tempo.png"))
    page.go_back(); page.wait_for_timeout(300)
    page.evaluate("RC.nav.clear()")
    open_settings(page); page.wait_for_timeout(200)
    page.evaluate("window.__spoken = []"); page.click("#btn-voice-test")
    check("botão de ouvir exemplo da voz", any("Direita 4" in s for s in page.evaluate("window.__spoken")))
    check("distâncias ditas como uma pessoa", page.evaluate("[RC.sayDist(1500), RC.sayDist(320), RC.sayDur(4500)]") == ["um quilómetro e meio", "300 metros", "uma hora e 15 minutos"],
          page.evaluate("[RC.sayDist(1500), RC.sayDist(320), RC.sayDur(4500)]"))
    page.go_back(); page.wait_for_timeout(300)

    # ---------- percurso circular: 3 direções ----------
    state["mode"] = "loop"
    open_menu(page); page.wait_for_timeout(150); page.click("#btn-open-loop"); page.wait_for_timeout(200)
    page.click("#btn-confirm-loop"); page.wait_for_timeout(2500)
    opts = page.locator("#route-choices-list .sheet-opt b").all_inner_texts()
    check("percurso circular oferece direções", len(opts) >= 1 and all(o.startswith("Para ") for o in opts), opts)
    page.go_back(); page.wait_for_timeout(300)

    # ---------- inclinómetro com giroscópio simulado ----------
    open_settings(page); page.click('#lean-seg button[data-v="on"]'); page.go_back(); page.wait_for_timeout(200)
    page.evaluate("RC.state.lastSpeedKmh = 72")
    page.evaluate("""() => new Promise(res => { let i = 0; const t = setInterval(() => {
        RC.state.lastSpeedKmh = 72; const e = new Event('devicemotion');
        e.accelerationIncludingGravity = {x: 0, y: 6.94, z: 6.94};   // telemóvel inclinado no suporte (45°)
        e.rotationRate = {alpha: 14.14, beta: 0, gamma: 14.14};       // 20°/s à volta do eixo "para cima"
        window.dispatchEvent(e); if (++i > 120) { clearInterval(t); res(); } }, 16); })""")
    deg = int(page.locator("#lean-deg").inner_text().rstrip("°"))
    check("inclinómetro: telemóvel em qualquer posição, 72 km/h a 20°/s ≈ 35°", 31 <= deg <= 38, deg)
    page.screenshot(path=os.path.join(OUT, "inclinacao.png"))

    # ---------- percurso circular de terra ----------
    page.evaluate("RC.nav.clear()")
    state["mode"] = "loopdirt"; state["osrm"] = []
    open_menu(page); page.wait_for_timeout(150); page.click("#btn-open-loop"); page.wait_for_timeout(200)
    page.click('#loop-style-seg button[data-v="dirt"]')
    page.click("#btn-confirm-loop"); page.wait_for_timeout(3500)
    subs = page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
    check("volta de terra: a com mais terra primeiro", bool(subs) and "de terra" in subs[0], subs)
    check("volta de terra: pede ao Valhalla de mota a preferir terra (a OSRM de carro não anda em caminhos)",
          any(q.get("costing") == "motorcycle" and q["costing_options"]["motorcycle"].get("use_trails") == 1 for q in state.get("valhalla", [])))
    page.go_back(); page.wait_for_timeout(300)
    state["osrm"] = []
    open_menu(page); page.wait_for_timeout(150); page.click("#btn-open-loop"); page.wait_for_timeout(200)
    page.click('#loop-style-seg button[data-v="fast"]')
    page.click("#btn-confirm-loop"); page.wait_for_timeout(3500)
    subs = page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
    check("volta rápida: sem terra nas primeiras", bool(subs) and "terra" not in subs[0], subs)
    page.go_back(); page.wait_for_timeout(300)

    # ---------- noite: lua em vez de sol; ecrã para luvas ----------
    state["mode"] = "single"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Destino com um nome bastante comprido para testar')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    pins = " ".join(page.locator(".wx-pin").all_inner_texts())
    check("de noite mostra a lua, não o sol", "🌙" in pins and "☀" not in pins, pins)
    check("resumo diz o tempo à chegada", any("Quando chegares" in t for t in page.evaluate("window.__spoken")), page.evaluate("window.__spoken"))
    box = lambda sel: page.locator(sel).bounding_box()
    page.evaluate("RC.recenter()"); page.wait_for_timeout(300)
    check("a seguir a mota, o botão de centrar não aparece (mais mapa)", page.evaluate("getComputedStyle(document.getElementById('btn-recenter')).pointerEvents") == "none")
    page.evaluate("RC.follow.on = false"); page.wait_for_timeout(300)
    check("ao deixar de seguir, aparece o botão de centrar", page.evaluate("+getComputedStyle(document.getElementById('btn-recenter')).opacity") == 1)
    check("botão de centrar grande (≥ 70 px)", box("#btn-recenter")["width"] >= 70, box("#btn-recenter"))
    page.click("#btn-recenter"); page.wait_for_timeout(200)
    check("centrar volta a seguir", page.evaluate("RC.follow.on") is True)
    # arrastar a meio de um movimento da app (o GPS mexe no mapa a cada segundo): fica onde o puseste
    vs = page.viewport_size; cx, cy = vs["width"] / 2, vs["height"] / 2
    fix = "([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 15, heading: 0}})"
    page.evaluate(fix, ll(0, 20))
    page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx - 60, cy - 50, steps=2); page.mouse.up(); page.wait_for_timeout(200)
    check("arrastar durante o zoom da app não abre o destino", page.evaluate("[RC.follow.on, document.querySelectorAll('.sheet.open').length]") == [False, 0])
    page.evaluate("RC.recenter()"); page.wait_for_timeout(350); page.evaluate(fix, ll(0, 30))
    page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx - 60, cy - 50, steps=4); page.mouse.up(); page.wait_for_timeout(500)
    off = page.evaluate("RC.follow.on"); c0 = page.evaluate("[RC.map.getCenter().lat, RC.map.getCenter().lng]")
    page.evaluate(fix, ll(0, 60)); page.wait_for_timeout(500)
    c1 = page.evaluate("[RC.map.getCenter().lat, RC.map.getCenter().lng]")
    check("mexeste no mapa: o GPS não o puxa de volta", off is False and max(abs(c0[0] - c1[0]), abs(c0[1] - c1[1])) < 1e-6, [off, c0, c1])
    page.evaluate("RC.recenter()"); page.evaluate(fix, ll(0, 80)); page.mouse.wheel(0, 200); page.wait_for_timeout(500)
    check("zoom com a roda a meio de um movimento da app também deixa de seguir", page.evaluate("RC.follow.on") is False)
    r = page.evaluate("""() => { RC.follow.on = false; RC.map.setView([38.9, -9.0], 12, { animate: false }); const h = RC.holdView();
      RC.fitTemporarily(L.latLngBounds([[39.5, -8], [39.6, -8.1]])); RC.backToView(h); const c = RC.map.getCenter();
      const ok = Math.abs(c.lat - 38.9) < 0.001 && RC.map.getZoom() === 12 && !RC.follow.on; RC.recenter(); return ok && RC.follow.on; }""")
    check("ver uma volta e voltar: o mapa fica no sítio que estavas a ver", r)
    page.evaluate(fix, ll(0, 0)); page.wait_for_timeout(300)
    check("botão de cancelar grande (≥ 58 px)", box("#chip-x")["width"] >= 58, box("#chip-x"))
    fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('.route-metric .n')).fontSize)")
    check("km e tempo restantes em letra grande", fs >= 34, fs)
    check("sem barra de fundo nos números", page.evaluate("getComputedStyle(document.getElementById('status-pod')).backgroundColor") in ("rgba(0, 0, 0, 0)", "transparent"))
    top_bottom = box(".topbar")["y"] + box(".topbar")["height"]
    check("inclinómetro não tapa o destino", box("#lean-gauge")["y"] >= top_bottom - 1, (box("#lean-gauge"), top_bottom))
    check("tempo não tapa o destino", box("#wx-chip")["y"] >= top_bottom - 1)
    check("nome do destino visível com rota", box("#search-label")["width"] > 100, box("#search-label"))
    tbx, cx, lbx = box("#turn-box"), box("#chip-x"), box("#search-label")
    inside = lambda a, b: a["x"] >= b["x"] and a["y"] >= b["y"] and a["x"] + a["width"] <= b["x"] + b["width"] and a["y"] + a["height"] <= b["y"] + b["height"]
    check("ao alto: ✕ e destino dentro do bloco lilás, sem faixa por baixo", inside(cx, tbx) and inside(lbx, tbx) and top_bottom <= tbx["y"] + tbx["height"] + 1, (tbx, cx, lbx, top_bottom))
    nm = box("#turn-name") or box("#turn-dist")
    check("ao alto: a rua da viragem, o destino e o ✕ não se tapam", nm["y"] + nm["height"] <= lbx["y"] + 1 and nm["x"] + nm["width"] <= cx["x"], (nm, lbx, cx))
    check("ao alto: números e inclinação maiores", fs >= 42 and page.evaluate("parseFloat(getComputedStyle(document.getElementById('lean-deg')).fontSize)") >= 40, fs)
    page.screenshot(path=os.path.join(OUT, "luvas.png"))
    check("em viagem o mapa fica virado para a frente", page.evaluate("RC.headingUp()") is True)
    page.click("#btn-compass"); page.wait_for_timeout(200)
    check("em viagem, a bússola põe o norte para cima", page.evaluate("RC.headingUp()") is False)
    page.click("#btn-compass"); page.wait_for_timeout(200)
    check("e volta a sempre à frente", page.evaluate("RC.headingUp()") is True)
    check("rodar com dois dedos ativo", page.evaluate("RC.map.options.touchRotate === true"))
    page.evaluate("RC.nav.clear()"); page.wait_for_timeout(200)
    check("sem viagem o mapa fica a norte", page.evaluate("RC.headingUp()") is False and abs(page.evaluate("RC.map.getBearing ? RC.map.getBearing() : 0")) < 1)

    # ---------- sem portagens num servidor que não sabe excluí-las ----------
    state["mode"] = "tollx"; state["osrm"] = []
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(-3000, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste portagem')" % json.dumps(ll(-3000, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click('#toll-seg button[data-v="without"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
    subs = page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
    active = page.evaluate("RC.nav.active()")
    chip = page.locator("#search-sub").inner_text()
    ok = (subs and "portagem" not in subs[0]) or (active and "portagem" not in chip)
    check("sem portagens funciona mesmo quando o servidor recusa a exclusão", bool(ok), (subs, active, chip))
    check("depois de recusada, não volta a pedir exclusão", sum("exclude=toll" in u for u in state["osrm"]) <= 1, sum("exclude=toll" in u for u in state["osrm"]))
    if not active: page.go_back(); page.wait_for_timeout(300)
    page.evaluate("RC.nav.clear()")
    state["mode"] = "single"

    # ---------- favoritos: mudar o nome; mapa só com um mundo ----------
    page.evaluate("RC.favorites.add('Sitio X', %s)" % json.dumps(ll(100, 100)))
    open_menu(page); page.wait_for_timeout(300)
    check("menu Viagem tem a pasta Favoritos (com quantos são)", "1 sítio" in page.inner_text("#btn-favs") or "sítios" in page.inner_text("#btn-favs"), page.inner_text("#btn-favs"))
    page.screenshot(path=os.path.join(OUT, "menu_viagem.png"))
    page.click("#btn-favs"); page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(OUT, "favoritos.png"))
    check("Favoritos abrem numa lista própria", visible_open(page, "#fav-sheet") and page.locator("#fav-sheet .fav-list-item").count() >= 1)
    page.locator(".fav-list-item .fav-edit").last.click(); answer(page, "Casa da Mãe")
    check("mudar o nome de um favorito", "Casa da Mãe" in (page.evaluate("localStorage.getItem('motonav_favorites_v1')") or ""))
    page.go_back(); page.wait_for_timeout(300)
    check("não deixa afastar até ao mundo inteiro", page.evaluate("RC.map.getMinZoom()") >= 5)

    # ---------- Google Maps ----------
    P = lambda t: page.evaluate("(t) => RC.gmaps.parse(t)", t)
    r = P("https://www.google.com/maps/dir/Lisboa/Sintra/@38.7,-9.2,11z")
    check("link de direções → rota", r and r["kind"] == "route" and r["to"] == "Sintra", r)
    r = P("https://www.google.com/maps/place/Caf%C3%A9+Central/@38.70,-9.10,17z/data=!3m1!4b1!4m6!3m5!8m2!3d38.7123!4d-9.1456")
    check("link de sítio → nome e coordenadas exatas", r and r["name"] == "Café Central" and r["latlng"] == [38.7123, -9.1456], r)
    r = P("Café Teste\nRua X 10, Oeiras\nhttps://maps.app.goo.gl/abc123")
    check("texto de partilha → nome e morada", r and r["name"] == "Café Teste" and "Rua X" in r["address"], r)
    check("só link curto → explica o que fazer", P("https://maps.app.goo.gl/abc123")["kind"] == "short")
    check("partilha de rota (Itinerário partilhado + link curto) não é um sítio", P("Itinerário partilhado\nhttps://maps.app.goo.gl/abc123")["kind"] == "short")
    GDIR = "https://www.google.com/maps/dir/A+sua+localiza%C3%A7%C3%A3o/Pastelaria+X,+Sintra/Pra%C3%A7a+da+Paz/@38.7,-9.2,12z/data=!4m14!4m13!1m0!1m5!1m1!1s0x1:0x2!2m2!1d" + str(ll(1000, 1000)[1]) + "!2d" + str(ll(1000, 1000)[0]) + "!1m5!1m1!1s0x3:0x4!2m2!1d" + str(ll(0, 3000)[1]) + "!2d" + str(ll(0, 3000)[0])
    # rota arrastada no Google Maps: as passagens ("!3m4!1m2!1d…!2d…") ficam no troço certo e não baralham as paragens
    GDRAG = GDIR.replace("!1m5!1m1!1s0x3:0x4", "!3m4!1m2!1d" + str(ll(500, 2000)[1]) + "!2d" + str(ll(500, 2000)[0]) + "!3s0x5:0x6!1m5!1m1!1s0x3:0x4")
    GDRAG = GDRAG.replace("!1m0!1m5", "!1m0!3m4!1m2!1d" + str(ll(300, 300)[1]) + "!2d" + str(ll(300, 300)[0]) + "!3s0x7:0x8!1m5", 1)
    r = P(GDRAG)
    check("rota arrastada no Google: passagens no troço certo e paragens com as coordenadas certas",
          r and len(r["points"]) == 3 and r["points"][0].get("vias") == [ll(300, 300)] and r["points"][1].get("vias") == [ll(500, 2000)]
          and r["points"][1]["latlng"] == ll(1000, 1000) and r["points"][2]["latlng"] == ll(0, 3000), r)
    r = P(GDIR)
    check("rota do Google com paragem: os 3 pontos, coordenadas exatas e 'onde estás'", r and len(r["points"]) == 3 and r["points"][0].get("here") and r["points"][1]["latlng"] == [ll(1000, 1000)[0], ll(1000, 1000)[1]] and r["to"] == "Praça da Paz", r)
    page.evaluate("window.__spoken = window.__spoken || []; RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    n0 = len(page.evaluate("window.__spoken"))
    page.evaluate("(t) => RC.gmaps.importText(t, false)", GDIR); page.wait_for_timeout(2500)
    sp = page.evaluate("window.__spoken")[n0:]
    gm = page.evaluate("""(() => { const sh = document.getElementById('route-choices-sheet'); return { open: sh.classList.contains('open'), mini: sh.classList.contains('mini'),
      nav: RC.nav.active(), t: RC.lastChoices && RC.lastChoices[0].title, fixed: RC.lastChoices && (RC.lastChoices[0].fixed || []).length }; })()""")
    check("rota partilhada do Google Maps abre minimizada, pronta a acertar, com a paragem", gm["open"] and gm["mini"] and not gm["nav"] and "1 paragem" in (gm["t"] or "") and gm["fixed"] == 1, gm)
    page.evaluate("RC.routeVia(%s)" % json.dumps(ll(-300, 2000))); page.wait_for_timeout(300)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'Passar por aqui').click()"); page.wait_for_timeout(1800)
    gv = page.evaluate("RC.lastChoices && [RC.lastChoices[0].title, (RC.lastChoices[0].fixed || []).length, (RC.lastChoices[0].userVias || []).length]")
    check("'Passar por aqui' na rota do Google mantém a paragem do Google", gv and gv[0].startswith("Por onde escolheste") and gv[1] == 1 and gv[2] == 1, gv)
    page.evaluate("document.querySelector('#route-choices-list .sheet-opt').click()"); page.wait_for_timeout(800)
    sp = page.evaluate("window.__spoken")[n0:]
    check("tocar na rota do Google arranca, a dizer as paragens", page.evaluate("RC.nav.active()") and any("1 paragem" in x for x in sp), sp)
    page.evaluate("RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(300)
    # ---------- rotas sem rede (app Android: BRouter no telemóvel) ----------
    geo = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"track-length": "3000", "total-time": "240", "voicehints": [[20, 5, 0, 500, 90], [40, 13, 2, 300, 0]]},
           "geometry": {"type": "LineString", "coordinates": [[ll(0, y)[1], ll(0, y)[0], 10] for y in range(0, 3001, 50)]}}]}
    page.evaluate("""(g) => { window.__offReq = []; window.RCAndroid = { offStatus: () => JSON.stringify({ready: true, date: '2026-12-16', mb: 118}),
      offRoute: (req, id) => { window.__offReq.push(JSON.parse(req)); setTimeout(() => RC.offRoute._result(id, JSON.stringify({ok: true, geo: g})), 30); } }; }""", json.dumps(geo))
    page.context.set_offline(True)
    nq0 = len(state.get("osrm_q", []))
    tp0 = page.evaluate("RC.settings.tollPref")
    page.evaluate("RC.settings.tollPref = 'without'; RC.requestRoute(%s, %s, 'Sem rede', 'fast')" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 3000))))
    page.wait_for_timeout(2500)
    oq = page.evaluate("window.__offReq")
    tn = page.evaluate("RC.nav.active() ? RC.nav.progress().c.turns.map(t => t.icon) : null")
    check("sem rede: a rota é calculada no telemóvel, sem portagens, com as viragens e a rotunda", page.evaluate("RC.nav.active()") and oq and oq[0]["free"] is True and tn and tn[0] == "↱" and tn[1].startswith("⟳2"), (oq, tn))
    page.evaluate("RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(200)
    qc = page.evaluate("RC.quickRoute([%s, %s]).then(c => c && c.raw && c.raw.engine)" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 3000))))
    check("sem rede: recálculos e desvios também", qc == "brouter", qc)
    page.context.set_offline(False)
    page.evaluate("(t) => { delete window.RCAndroid; RC.settings.tollPref = t; }", tp0)
    r = P("38°42'36.4\"N 9°08'11.8\"W")
    check("coordenadas em graus e minutos", r and abs(r["latlng"][0] - 38.7101) < 0.001 and abs(r["latlng"][1] + 9.1366) < 0.001, r)
    g = page.evaluate("RC.geocodeSmart('R. Augusta 100, 1100-053 Lisboa, Portugal')")
    check("morada copiada do Google (R., código postal) é encontrada", g is not None and abs(g["latlng"][0] - ll(500, 500)[0]) < 1e-4, (g, state.get("addr_q")))
    g = page.evaluate("RC.geocodeSmart('PV8P+9J Lisboa')")
    check("Plus Code do Google", g is not None and abs(g["latlng"][0] - 38.716) < 0.01 and abs(g["latlng"][1] + 9.113) < 0.01, g)
    page.evaluate("localStorage.removeItem('motonav_favorites_v1')")
    page.evaluate("RC.gmaps.importText('R. Augusta 100, 1100-053 Lisboa', false)"); page.wait_for_timeout(1500)
    favs = page.evaluate("localStorage.getItem('motonav_favorites_v1')") or ""
    check("morada colada vai para os favoritos com o nome da rua", '"Rua Augusta 100"' in favs, favs)
    page.goto("https://app.test/index.html?title=Caf%C3%A9+Teste&text=Caf%C3%A9+Teste%0ARua+X+10%2C+Oeiras%0Ahttps%3A%2F%2Fmaps.app.goo.gl%2Fabc")
    page.wait_for_timeout(2500)
    favs = page.evaluate("localStorage.getItem('motonav_favorites_v1')") or ""
    check("partilha do Google Maps guarda nos favoritos", "Café Teste" in favs, favs)
    check("e abre o painel para ir lá", visible_open(page, "#route-sheet"))
    check("endereço limpo depois da partilha", "?" not in page.url, page.url)

    # ---------- funções novas ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("window.__spoken = []")

    # indicações de direção
    tl = page.evaluate("(c) => RC.turns.build(%s, c, [])" % json.dumps(R_TURNS), [[p[1], p[0]] for p in R1["geometry"]["coordinates"]])
    check("indicações: viragem e rotunda", len(tl) == 2 and tl[0]["say"] == "Vira à direita para a Rua Nova" and tl[1]["say"].startswith("Na rotunda, sai na segunda saída"), tl)
    check("rotunda: sabe para onde é a saída (aqui em frente) e desenha-a", tl[1].get("ang") is not None and abs(tl[1]["ang"]) < 25 and "<text" in page.evaluate("RC.nav.turnSvg('⟳2', 0)"), tl[1])
    tl2 = page.evaluate("(c) => RC.turns.build(%s, c, [{from: 500, to: 700}])" % json.dumps(R_TURNS), [[p[1], p[0]] for p in R1["geometry"]["coordinates"]])
    check("indicação dentro de troço cortado é ignorada", len(tl2) == 1, tl2)
    state["mode"] = "turns"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste viragens')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if visible_open(page, "#route-choices-sheet"): page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(300)
    page.evaluate("window.__spoken = []")
    drive(page, BASE, every=2)
    sp = page.evaluate("window.__spoken")
    check("diz 'daqui a … vira à direita' e depois 'Vira à direita'", any(t.startswith("Daqui a") and "vira à direita" in t for t in sp) and any(t.startswith("Vira à direita") for t in sp), sp)
    check("diz a saída da rotunda", any("segunda saída" in t for t in sp), sp)
    page.evaluate("RC.nav.clear()"); state["mode"] = "single"

    # menu Viagem
    open_menu(page); page.wait_for_timeout(300)
    check("menu Viagem abre com as opções", visible_open(page, "#trip-sheet") and page.locator(".menu-tile:visible").count() >= 4)
    check("sem rota, não mostra 'Rota em GPX'", not page.locator("#btn-gpx-export").is_visible())
    page.screenshot(path=os.path.join(OUT, "menu.png"))

    # camadas → estradas com curvas
    page.click("#btn-layers"); page.wait_for_timeout(300)
    page.click("#btn-curvy"); page.wait_for_timeout(800)
    # sem viagem o mapa está a norte (antes estava rodado e via-se mais área): afasta um pouco se a estrada ficou fora
    if not page.evaluate("Object.values(RC.map._layers).some(l => l.options && l.options.color === '#DC2626')"):
        page.evaluate("RC.map.setZoom(Math.max(9, RC.map.getZoom() - 2))"); page.wait_for_timeout(1500)
    check("camada de estradas com curvas desenha as estradas", page.evaluate("Object.values(RC.map._layers).filter(l => l.options && l.options.color === '#DC2626').length") >= 1,
          page.evaluate("[RC.map.getZoom(), RC.map.getCenter(), RC.map.getBearing ? RC.map.getBearing() : 0]"))
    page.click("#btn-curvy"); page.wait_for_timeout(200)
    page.go_back(); page.wait_for_timeout(300)

    # autonomia
    open_settings(page); page.wait_for_timeout(200)
    page.fill("#fuel-avg", "4"); page.dispatch_event("#fuel-avg", "change")
    page.fill("#tank-l", "17,5"); page.dispatch_event("#tank-l", "change")
    check("autonomia = litros ÷ consumo médio (17,5 L a 4 L/100 km = 437 km)", page.evaluate("Math.round(RC.fuel.capKm())") == 438, page.evaluate("RC.fuel.capKm()"))
    page.fill("#fuel-avg", "5"); page.dispatch_event("#fuel-avg", "change")
    page.fill("#tank-l", "10"); page.dispatch_event("#tank-l", "change")
    page.go_back(); page.wait_for_timeout(200)
    page.evaluate("window.__spoken = []; RC.fuel.setUsed(145)")
    page.evaluate("RC.state.lastGoodHeading = 45; RC.fuel.onPosition(%s, 50, 5); RC.fuel.onPosition(%s, 50, 5)" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 100))))
    page.wait_for_timeout(800)
    sp = page.evaluate("window.__spoken")
    check("autonomia: avisa aos 60 km e diz a bomba mais próxima", any("autonomia" in t and "Galp Perto" in t for t in sp), sp)
    page.evaluate("RC.fuel.refuel()")
    check("atestar repõe a autonomia", page.evaluate("Math.round(RC.fuel.left())") == 200)

    # gravar voltas + GPX (começa limpo: fecha a volta que vinha dos testes anteriores e apaga a lista)
    page.evaluate("RC.trips._finish()"); page.wait_for_timeout(300)
    page.evaluate("RC.db.keys('trips').then(ks => Promise.all(ks.map(k => RC.db.del('trips', k))))"); page.wait_for_timeout(300)
    page.evaluate("RC.settings.recordTrips = true")
    for i in range(40):
        pnt = ll(0, i * 60)
        page.evaluate("([la, lo]) => RC.trips.onPosition([la, lo], 45, 5)", pnt)
    check("grava a volta (indicador REC)", page.locator("#rec-dot").is_visible())
    page.evaluate("(() => { const t = RC.trips.current(); t.pts.forEach((p, i) => p[2] -= 400 - i * 10); })()")
    page.evaluate("RC.trips.onPosition(%s, 0, 5)" % json.dumps(ll(0, 2400)))
    page.evaluate("RC.trips._finish()"); page.wait_for_timeout(500)
    open_menu(page); page.wait_for_timeout(200); page.click("#btn-trips"); page.wait_for_timeout(600)
    rows = page.locator(".trip-row").all_inner_texts()
    check("volta aparece na lista com km", len(rows) == 1 and "2,4 km" in rows[0], rows)
    page.screenshot(path=os.path.join(OUT, "voltas.png"))
    page.go_back(); page.wait_for_timeout(300)
    gpx = page.evaluate("RC.trips.toGPX('x', [[38.7, -9.1, 1700000000], [38.71, -9.11, 1700000060]])")
    g = page.evaluate("(t) => RC.trips.parseGPX(t)", gpx)
    check("GPX: exporta e volta a ler", len(g["track"]) == 2 and g["name"] == "x", g)

    # LOCK Down: só manda com a opção ligada, só viagens depois de ligar, minutos em andamento sem paragens longas
    page.evaluate("""() => { window.__ld = []; window.RCAndroid = { lockdown: (j) => __ld.push(JSON.parse(j)), lockdownState: () => 'pendente' };
      RC.settings.lockdownOn = false; delete RC.settings.lockdownSince; }""")
    trip = "(o) => RC.trips.toLockDown(Object.assign({ id: 't' + o.s, start: o.s, end: o.s + 3600e3, km: 40.123, moving: 3600 }, o))"
    page.evaluate(trip, {"s": 1})
    check("LOCK Down: desligado não manda nada", page.evaluate("__ld.length") == 0)
    open_settings(page); page.wait_for_timeout(200)
    check("LOCK Down: linha nas Definições com o estado e o botão de ler o QR (mesmo com o LOCK Down neste telemóvel)", page.locator("#lockdown-group").is_visible() and page.inner_text("#lockdown-state") == "Aceita no LOCK Down" and page.locator("#btn-ld-qr").is_visible())
    page.click("#lockdown-seg button[data-v=on]")
    now = page.evaluate("Date.now()")
    page.evaluate(trip, {"s": now - 86400e3})
    check("LOCK Down: viagens de antes de ligar não contam", page.evaluate("__ld.length") == 0)
    page.evaluate(trip, {"s": now + 1000, "stopped": 600e3})
    page.evaluate(trip, {"s": now + 2000, "km": 0, "moving": 359})
    page.evaluate(trip, {"s": now + 3000, "moving": 30})
    ld = page.evaluate("__ld")
    check("LOCK Down: manda id, início, fim, minutos (sem paragens) e km", len(ld) == 2 and ld[0]["minutos"] == 50 and ld[0]["km"] == 40.12 and ld[0]["fim"] - ld[0]["inicio"] == 3600e3, ld)
    check("LOCK Down: viagem sem km (6 min) vai sem km", ld[1:] and ld[1]["minutos"] == 5 and "km" not in ld[1], ld)
    dk = page.evaluate("""() => { const p = [38.75, -9.2], d = RC.sun.times(p, Date.now()).dusk, M = 60000;
      return [RC.plancheck._duskSay(p, d - 30 * M, d - 90 * M, d + 40 * M), RC.plancheck._duskSay(p, d - 40 * M, d - 90 * M, d + 40 * M),
              RC.plancheck._duskSay(p, d - 30 * M, d - 35 * M, d + 40 * M), RC.plancheck._duskSay(p, d - 30 * M, d - 90 * M, d - 20 * M)]; }""")
    check("pôr do sol: aviso por voz meia hora antes de escurecer, com a hora de chegada", dk[0] and dk[0].startswith("Daqui a 30 minutos é de noite, às ") and "Chegas às" in dk[0], dk)
    check("pôr do sol: não avisa antes da meia hora, ao sair já em cima da hora nem se chegas antes", dk[1:] == [None, None, None], dk)
    check("LOCK Down: pontos da viagem para o resumo no fim (300 por hora)", page.evaluate("RC.trips.ldPoints({ start: %d, end: %d, moving: 3600, stopped: 600e3 })" % (now + 1000, now + 3601000)) == 250)
    page.click("#lockdown-seg button[data-v=off]")
    check("LOCK Down: desligar apaga o início", page.evaluate("RC.settings.lockdownOn === false && RC.settings.lockdownSince === undefined"))
    page.evaluate("() => { window.RCAndroid = { lockdownState: () => 'sem' }; }")
    page.click("#btn-close-drawer"); page.wait_for_timeout(200); open_settings(page); page.wait_for_timeout(200)
    check("LOCK Down: sem o LOCK Down neste telemóvel mostra 'Não ligado' e o botão para ligar a outro",
          page.inner_text("#lockdown-state") == "Não ligado" and page.locator("#lockdown-dev").is_visible() and page.locator("#btn-ld-qr").is_visible() and not page.locator("#lockdown-seg").is_visible())
    page.click("#btn-close-drawer"); page.wait_for_timeout(200)
    page.evaluate("delete window.RCAndroid")

    # LOCK Down noutro telemóvel: código ld1, viagens cifradas pelo relé (ntfy), resposta tira da fila
    k1 = "ld1:abcdefghijklmnopqrstuvwxyz:" + "A" * 42 + "Q"
    k2 = "ld1:abcdefghijklmnopqrstuvwxyz:" + "B" * 42 + "Q"
    r = page.evaluate("""async ([k1, k2]) => { const a = RC.ldlink.parse('veja ' + k1), b = RC.ldlink.parse(k2);
      const t = await RC.ldlink.seal(a, { v: 1, x: 'olá' });
      return { ok: (await RC.ldlink.open(a, t)).x, outra: await RC.ldlink.open(b, t), lixo: await RC.ldlink.open(a, 'xyz'), mau: RC.ldlink.parse('ld1:abc') }; }""", [k1, k2])
    check("LOCK Down relé: cifra e decifra com a chave; outra chave ou lixo não abre", r["ok"] == "olá" and r["outra"] is None and r["lixo"] is None and r["mau"] is None, r)
    page.evaluate("""() => { window.__posts = []; window.__replies = ''; window.__fetch0 = window.fetch;
      window.fetch = (u, o) => { u = String(u); if (u.indexOf('https://ntfy.sh/') !== 0) return __fetch0(u, o);
        if (o && o.method === 'POST') { __posts.push({ u: u, b: o.body }); return Promise.resolve(new Response('{}')); }
        return Promise.resolve(new Response(__replies)); };
      RC.settings.lockdownOn = false; delete RC.settings.lockdownSince; }""")
    page.evaluate("(k) => { history.replaceState(history.state, '', '#ld=' + encodeURIComponent(k)); window.dispatchEvent(new HashChangeEvent('hashchange')); }", k1); page.wait_for_timeout(400)
    st = page.evaluate("({ code: RC.settings.ldCode, on: RC.settings.lockdownOn, hash: location.hash, posts: __posts.length })")
    check("LOCK Down relé: abrir o link #ld= guarda o código, liga os pontos e manda um ping", st["code"] == k1 and st["on"] is True and st["hash"] == "" and st["posts"] == 1, st)
    now = page.evaluate("Date.now()")
    page.evaluate(trip, {"s": now - 86400e3})
    page.evaluate(trip, {"s": now + 1000})
    page.wait_for_timeout(300)
    p = page.evaluate("""async (k) => { const c = RC.ldlink.parse(k), last = __posts[__posts.length - 1];
      return { n: __posts.length, u: last.u, o: await RC.ldlink.open(c, last.b), fila: RC.ldlink.queue().length }; }""", k1)
    check("LOCK Down relé: a viagem vai cifrada para o canal e fica na fila (as de antes de ligar não)", p["n"] == 2 and p["u"].startswith("https://ntfy.sh/abcdefghijklmnopqrstuvwxyz?") and p["o"]["minutos"] == 60 and p["o"]["tipo"] == "mota" and p["fila"] == 1, p)
    page.evaluate("""async ([k, id]) => { const c = RC.ldlink.parse(k);
      __replies = JSON.stringify({ id: 'm1', event: 'message', message: await RC.ldlink.seal(c, { v: 1, id: id, estado: 'aceite', pontos: 300 }) }) + '\\n';
      await RC.ldlink.replies(); }""", [k1, "t%d" % (now + 1000)])
    r = page.evaluate("({ fila: RC.ldlink.queue().length, st: RC.settings.ldState, last: RC.settings.ldLast })")
    check("LOCK Down relé: resposta do LOCK Down tira da fila e fica 'ligada'", r == {"fila": 0, "st": "ligada", "last": "m1"}, r)
    open_settings(page); page.wait_for_timeout(200)
    page.evaluate("document.getElementById('lockdown-group').open = true; document.getElementById('lockdown-group').scrollIntoView()"); page.wait_for_timeout(200)
    page.screenshot(path=os.path.join(OUT, "ligacoes.png"))
    check("LOCK Down relé: Definições mostram 'Ligado ✓' e o botão para desligar", page.inner_text("#lockdown-state") == "Ligado ✓" and page.locator("#btn-ld-unpair").is_visible() and page.locator("#btn-ld-test").is_visible())
    check("LOCK Down relé: Este aparelho mostra o início do código para comparar com o LOCK Down", "código abcd…" in page.inner_text("#lockdown-dev"), page.inner_text("#lockdown-dev"))
    # Testar: confirma no próprio canal que o ping ficou no relé (o canal devolve o que foi publicado)
    page.evaluate("""() => { window.__fetch1 = window.fetch; window.fetch = (u, o) => { u = String(u);
      if (u.indexOf('https://ntfy.sh/abcdefghijklmnopqrstuvwxyz/json') === 0) return Promise.resolve(new Response(__posts.map((p, i) => JSON.stringify({ id: 'x' + i, event: 'message', message: p.b })).join('\\n')));
      return __fetch1(u, o); }; }""")
    page.click("#btn-ld-test"); page.wait_for_timeout(5000)
    check("LOCK Down relé: Testar confirma que o teste chegou ao relé", "chegou ao relé" in page.inner_text("#toast"), page.inner_text("#toast"))
    page.evaluate("window.fetch = __fetch1")
    page.click("#btn-close-drawer"); page.wait_for_timeout(200)
    # na app Android quem publica é a app (o ntfy.sh recusa publicações com Origin, isto é, vindas da página)
    r = page.evaluate("""async () => { const sent = []; window.RCAndroid = { post: (u, b, id) => { sent.push([u, b]); setTimeout(() => RC._posted(id, u.indexOf('mau') > 0 ? 403 : 200), 10); } };
      const ok = await RC.ntfyPost('https://ntfy.sh/abc?cache=yes', 'xyz'), mau = await RC.ntfyPost('https://ntfy.sh/mau', 'x').then(() => 'ok', e => e.message);
      delete window.RCAndroid; return { ok: ok, mau: mau, sent: sent }; }""")
    check("ntfy na app Android: publica pela app (sem Origin) e um 403 dá erro", r["ok"] == 200 and r["mau"] == "HTTP 403" and r["sent"][0] == ["https://ntfy.sh/abc?cache=yes", "xyz"], r)
    page.evaluate("() => { RC.ldlink.unpair(); window.fetch = __fetch0; RC.settings.lockdownOn = false; delete RC.settings.lockdownSince; RC.saveSettings(); }")

    # conta Rota Curva: mesmos dados em vários aparelhos (Gist secreto, cifrado)
    m = page.evaluate("""() => { const f = (id, n) => ({ id: id, name: n });
      const base = { keys: { favs: ['a', 'b', 'c'] }, settings: { theme: 'dark', x: 1 } };
      const mine = { settings: { theme: 'light', x: 1, ldState: 'meu' }, favs: [f('a', 'A2'), f('b', 'B'), f('d', 'D')], trips: [] };
      const theirs = { settings: { theme: 'dark', x: 2, ldState: 'outro', ldCode: 'ld1:conta' }, fuel: { L0: 7, km: 3 }, favs: [f('a', 'A'), f('c', 'C'), f('e', 'E')], trips: [] };
      const r = RC.conta.merge(base, mine, theirs);
      return { favs: r.favs.map(x => x.id + x.name).sort(), s: r.settings, fuel: r.fuel }; }""")
    check("conta: juntar a três (novo dos dois lados fica, apagado num lado sai, mudado aqui ganha, definições deste aparelho não vão; depósito e código do LOCK Down vão)",
          m["favs"] == ["aA2", "dD", "eE"] and m["s"] == {"theme": "light", "x": 2, "ldCode": "ld1:conta"} and m["fuel"] == {"L0": 7, "km": 3}, m)
    page.evaluate("""() => { window.__gist = null; window.__ghAuth = []; window.__fetch1 = window.fetch; window.__reloads = 0;
      RC.conta._reload = () => { __reloads++; }; RC.conta._wait = 30; RC.state.lastArrival = 0; window.__stale = null;
      window.fetch = (u, o) => { u = String(u); if (u.indexOf('https://api.github.com/gists') !== 0) return __fetch1(u, o);
        o = o || {}; __ghAuth.push(o.headers && o.headers.Authorization);
        const files = () => ({ 'rota-curva.txt': { content: __gist, truncated: false } });
        if (o.method === 'POST') { __gist = JSON.parse(o.body).files['rota-curva.txt'].content; return Promise.resolve(new Response(JSON.stringify({ id: 'abcdef0123456789abcdef', files: files() }))); }
        if (o.method === 'PATCH') { __gist = JSON.parse(o.body).files['rota-curva.txt'].content; return Promise.resolve(new Response(JSON.stringify({ updated_at: new Date().toISOString() }))); }
        if (__stale) return Promise.resolve(new Response(JSON.stringify({ id: 'abcdef0123456789abcdef', updated_at: '2020-01-01T00:00:00Z', files: { 'rota-curva.txt': { content: __stale, truncated: false } } })));
        return Promise.resolve(new Response(JSON.stringify({ id: 'abcdef0123456789abcdef', updated_at: new Date().toISOString(), files: files() }))); }; }""")
    page.evaluate("RC.favorites.add('Casa do teste', [38.7, -9.1])")
    ok = page.evaluate("RC.conta.create('ghp_' + 'x'.repeat(36))")
    st = page.evaluate("""async () => { const c = RC.conta.parse(localStorage.getItem('motonav_conta').replace(/"/g, ''));
      const doc = await RC.conta.open(c, __gist);
      return { code: !!c, plain: __gist.indexOf('Casa') >= 0, favs: doc.favs.map(f => f.name), ld: 'ldState' in doc.settings, auth: __ghAuth[0], fuel: !!doc.fuel }; }""")
    check("conta: criar guarda os dados cifrados no Gist (o GitHub não lê nada)", ok and st["code"] and not st["plain"] and "Casa do teste" in st["favs"] and not st["ld"] and st["auth"] == "Bearer ghp_" + "x" * 36 and st["fuel"], st)
    open_settings(page); page.wait_for_timeout(200)
    check("conta: Definições mostram 'Sincronizado' e os botões da conta", "Sincronizado" in page.inner_text("#conta-state") and page.locator("#btn-conta-show").is_visible() and not page.locator("#btn-conta-new").is_visible())
    page.click("#btn-close-drawer"); page.wait_for_timeout(200)
    # outro aparelho juntou uma viagem e um favorito: este vai buscá-los e recarrega
    page.evaluate("""async () => { const c = RC.conta.parse(RC.load('motonav_conta', ''));
      const doc = await RC.conta.open(c, __gist);
      doc.trips.push({ id: 'tOutro', start: 1, end: 2, km: 5, moving: 600, pts: [] });
      doc.favs.push({ id: 'fOutro', name: 'Do tablet', lat: 39, lon: -8 });
      __gist = await RC.conta.seal(c, doc); }""")
    r = page.evaluate("""async () => { await RC.conta.sync(); await new Promise(r => setTimeout(r, 200)); const t = await RC.db.get('trips', 'tOutro');
      return { trip: !!t, fav: RC.load('motonav_favorites_v1', []).some(f => f.name === 'Do tablet'), reloads: __reloads }; }""")
    check("conta: dados de outro aparelho chegam (viagem e favorito) e a app recarrega para os mostrar", r == {"trip": True, "fav": True, "reloads": 1}, r)
    r = page.evaluate("""async () => { await RC.db.del('trips', 'tOutro'); await RC.conta.sync(); const c = RC.conta.parse(RC.load('motonav_conta', ''));
      const doc = await RC.conta.open(c, __gist); return { gone: !doc.trips.some(t => t.id === 'tOutro'), reloads: __reloads }; }""")
    check("conta: apagar aqui apaga na conta (e não recarrega sem precisar)", r == {"gone": True, "reloads": 1}, r)
    # chegada com o LOCK Down por cima: a app sai e volta logo; o GitHub (ou o navegador) dá a cópia de há 1 min
    r = page.evaluate("""async () => { const old = __gist; await RC.db.set('trips', 'nChegada', { id: 'nChegada', kind: 'nav', start: Date.now() - 3600e3, end: Date.now(), km: 30, moving: 3000, pts: [] });
      await RC.conta.sync(); __stale = old; const v = await RC.conta.sync(); __stale = null;
      const c = RC.conta.parse(RC.load('motonav_conta', '')); const doc = await RC.conta.open(c, __gist);
      return { here: !!(await RC.db.get('trips', 'nChegada')), there: doc.trips.some(t => t.id === 'nChegada'), v: v }; }""")
    check("conta: cópia velha do Gist (cache do GitHub) não apaga a viagem acabada de gravar", r == {"here": True, "there": True, "v": False}, r)
    r = page.evaluate("""async () => { const c = RC.conta.parse(RC.load('motonav_conta', '')); const doc = await RC.conta.open(c, __gist);
      doc.favs.push({ id: 'fOutro2', name: 'Do PC', lat: 39.5, lon: -8 }); __gist = await RC.conta.seal(c, doc);
      const n0 = __reloads; document.getElementById('arrival-sheet').classList.add('open');
      await RC.conta.sync(); await new Promise(r => setTimeout(r, 300)); const during = __reloads - n0;
      document.getElementById('arrival-sheet').classList.remove('open'); RC.state.lastArrival = 0;
      await new Promise(r => setTimeout(r, 300)); return { during: during, after: __reloads - n0 }; }""")
    check("conta: com o resumo da chegada aberto não recarrega (só depois de o fechares)", r == {"during": 0, "after": 1}, r)
    m = page.evaluate("""() => { const base = { keys: { favs: ['a', 'b', 'c', 'd'] } };
      const f = (id, n, lat) => ({ id: id, name: n, lat: lat, lon: -9 });
      const mine = { settings: {}, trips: [], favs: [f('x1', 'Casa', 38.70001), f('x2', 'Casa', 38.70002)] };
      const theirs = { settings: {}, trips: [], favs: [f('y1', 'Casa', 38.70003), f('y2', 'Praia', 38.8)] };
      const r1 = RC.conta.merge(base, mine, theirs);
      const r2 = RC.conta.merge({ keys: { favs: ['38.7000,-9.0000', '38.8000,-9.0000', '38.9000,-9.0000'] } }, { settings: {}, trips: [], favs: [] }, { favs: theirs.favs.concat([f('y3', 'Rio', 38.9)]) });
      return { dedup: r1.favs.map(x => x.id), safe: r2.favs.length }; }""")
    check("conta: o mesmo favorito no mesmo sítio não fica repetido; apagar muitos de uma vez não apaga", m == {"dedup": ["x1", "y2"], "safe": 3}, m)
    page.evaluate("() => { RC.conta.leave(); window.fetch = __fetch1; }")

    # cópia de segurança por link
    page.evaluate("localStorage.removeItem('motonav_favorites_v1')")
    code = page.evaluate("RC.backup.encode(JSON.stringify([['Casa da Avó', 3870000, -914000]]))")
    page.goto("https://app.test/index.html#fav=" + code); page.wait_for_timeout(2000); answer(page)
    check("link de favoritos junta os favoritos no outro telemóvel", "Casa da Avó" in (page.evaluate("localStorage.getItem('motonav_favorites_v1')") or ""))

    # partilhar posição ao vivo
    page.evaluate("RC.state.lastLatLng = %s; RC.state.lastSpeedKmh = 60" % json.dumps(ll(0, 0)))
    page.evaluate("navigator.share = undefined")
    open_menu(page); page.wait_for_timeout(200); page.click("#btn-live"); page.wait_for_timeout(800)
    posts = state.get("ntfy", [])
    lb = [b for u, b in posts if "priority=min" in u]
    dec = page.evaluate("(b) => RC.box.open(RC.settings.liveKey, b)", lb[-1] if lb else "")
    check("partilha ao vivo publica a posição, cifrada (o ntfy.sh não a lê)", lb and '"v"' not in lb[-1] and dec and dec.get("v") == 60, [lb[-1:], dec])
    check("link da partilha ao vivo leva a chave depois do #", page.evaluate("RC.live.link()").endswith("." + page.evaluate("RC.settings.liveKey")) and "#ver=" in page.evaluate("RC.live.link()"))
    check("indicador de partilha visível", page.locator("#live-dot").is_visible())
    page.evaluate("RC.dialog.close()")  # sem área de transferência no teste: a app mostra o link para copiar
    page.click("#btn-live"); page.go_back(); page.wait_for_timeout(200)
    page.goto("https://app.test/index.html#ver=rc-abcdefgh12345678"); page.wait_for_timeout(2500)
    check("quem tem o link vê a mota no mapa", page.locator(".live-pin").count() == 1 and "87 km/h" in page.locator("#viewer-bar").inner_text(), page.locator("#viewer-bar").inner_text())
    # link novo, com chave: só mostra o que vem cifrado com ela (uma mensagem em texto simples é ignorada)
    kk = page.evaluate("RC.box.key()")
    state["sse_plain_too"] = True
    state["sse_msg"] = page.evaluate("(k) => RC.box.seal(k, { lat: %f, lon: %f, v: 73, t: Math.round(Date.now() / 1000) - 5 })" % (LAT0 + 0.01, LON0 + 0.01), kk)
    page.goto("https://app.test/index.html#ver=rc-abcdefgh12345678." + kk); page.wait_for_timeout(2500)
    vb = page.locator("#viewer-bar").inner_text()
    check("link com chave: vê a mota cifrada e ignora texto simples", "73 km/h" in vb and "87 km/h" not in vb, vb)
    state.pop("sse_msg", None); state.pop("sse_plain_too", None)

    # deteção de queda
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    open_settings(page); page.click('#crash-seg button[data-v="on"]'); page.go_back(); page.wait_for_timeout(200)
    shake = "(g) => { const e = new Event('devicemotion'); e.accelerationIncludingGravity = {x: 0, y: 0, z: g * 9.81}; window.dispatchEvent(e); }"
    page.evaluate("RC.crash.onSpeed(70)")
    page.evaluate(shake, 1.3)  # travagem forte: não conta
    page.evaluate("RC.state.lastSpeedKmh = 0")
    page.wait_for_timeout(500)
    check("travagem forte não é queda", not page.locator("#ask-bar").is_visible())
    page.evaluate("RC.crash.onSpeed(70)")
    page.evaluate(shake, 6)
    page.evaluate("RC.state.lastSpeedKmh = 0")
    page.wait_for_timeout(15800)
    check("impacto + parado 15 s → pergunta se estás bem", page.locator("#ask-bar").is_visible() and "queda" in page.locator("#ask-bar").inner_text())
    page.locator("#ask-bar button").first.click()
    check("'Estou bem' cancela o alerta", not page.locator("#ask-bar").is_visible())

    # mapa offline: lista de quadrados da rota
    n = page.evaluate("(c) => RC.offline.routeTiles(c, 16).length", [[p[1], p[0]] for p in R1["geometry"]["coordinates"]])
    check("guardar mapa da rota: número razoável de quadrados", 30 < n < 600, n)
    check("endereço de quadrado bem formado", page.evaluate("RC.tileUrl(15, 15500, 12400)").count("/15/") == 1)

    # ---------- limite de velocidade e controlo de velocidade média ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("window.__spoken = []")
    drive(page, Path(5000, 300).straight(600, step=20), every=1, speed=120 / 3.6)
    page.wait_for_timeout(400)
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: %f, heading: 0}})" % (ll(5000, 910)[0], ll(5000, 910)[1], 120 / 3.6))
    page.wait_for_timeout(300)
    check("mostra o limite da estrada (90)", page.locator("#limit-sign").inner_text() == "90", page.locator("#limit-sign").inner_text())
    check("acima do limite: km/h a vermelho", "over" in (page.get_attribute("#speed-val", "class") or ""))
    page.screenshot(path=os.path.join(OUT, "limite.png"))
    drive(page, Path(5000, 900).straight(2300, step=20), every=1, speed=120 / 3.6)
    sp = page.evaluate("window.__spoken")
    check("avisa o controlo de velocidade média antes", any(t.startswith("Controlo de velocidade média a") for t in sp), sp)
    check("diz o início e a média final", any(t.startswith("Início do controlo") for t in sp) and any("A tua média foi de" in t for t in sp), sp)
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: %f, heading: 180}})" % (ll(5000, 2500)[0], ll(5000, 2500)[1], 40 / 3.6))
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: %f, heading: 180}})" % (ll(5000, 2480)[0], ll(5000, 2480)[1], 40 / 3.6))
    page.wait_for_timeout(300)
    check("no sentido contrário usa o outro limite (50) e não fica vermelho a 40", page.locator("#limit-sign").inner_text() == "50" and "over" not in (page.get_attribute("#speed-val", "class") or ""))
    open_settings(page); page.click('#limit-seg button[data-v="off"]'); page.go_back(); page.wait_for_timeout(200)
    check("esconder o limite nas Definições", not page.locator("#limit-sign").is_visible())

    # ---------- mapa de Portugal sem rede (descarrega sozinho ao abrir) ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(6500)
    check("descarrega o mapa sem rede sozinho, aos bocados", page.evaluate("RC.offmap.ready()") and state.get("mapchunks", 0) >= MAP_JSON["chunks"], state.get("mapchunks"))
    got = page.evaluate("RC.offmap.source.getBytes(50, 200).then(r => Array.from(new Uint8Array(r.data)))")
    check("lê o mapa guardado entre bocados sem erros", bytes(got) == MAP_BYTES[50:250])
    open_settings(page); page.wait_for_timeout(200)
    page.click('#mapstyle-seg button[data-v="pt"]'); page.wait_for_timeout(1500)
    check("estilo 'Sem rede' desenha o mapa guardado", page.evaluate("Object.values(RC.map._layers).some(l => l.constructor && l.renderTile)") or page.locator(".leaflet-tile-pane canvas").count() > 0,
          page.locator(".leaflet-tile-pane canvas").count())
    page.click('#mapstyle-seg button[data-v="osmfr"]'); page.go_back(); page.wait_for_timeout(300)
    open_settings(page); page.wait_for_timeout(200)
    check("Definições mostram o mapa sem rede pronto", "pronto" in page.locator("#drawer #btn-offline").inner_text().lower(), page.locator("#btn-offline").inner_text())
    check("Definições sem as descrições compridas", page.locator("#drawer .note").count() <= 1, page.locator("#drawer .note").count())
    page.go_back(); page.wait_for_timeout(300)
    # ---------- Definições por secções, fechadas, com (?) ----------
    open_settings(page, expand=False); page.wait_for_timeout(300)
    secs = page.evaluate("[...document.querySelectorAll('#drawer details')].filter(d => d.style.display !== 'none').map(d => [d.querySelector('summary').textContent.trim(), d.open])")
    check("Definições: secções de cima para baixo, todas fechadas ao abrir", len(secs) >= 8 and not any(o for _, o in secs) and [n for n, _ in secs][:4] == ["Mapa", "Curvas", "Na viagem", "Assistente de voz"], secs)
    check("Definições: secção fechada esconde as opções", not page.locator("#curvenotes-seg").is_visible())
    page.click("#drawer details:has(#curvenotes-seg) > summary"); page.wait_for_timeout(200)
    check("Definições: tocar no título abre a secção", page.locator("#curvenotes-seg").is_visible())
    qa = page.locator("#drawer details:has(#curvenotes-seg) .qa")
    check("Definições: a explicação está escondida", not qa.is_visible())
    page.click("#drawer details:has(#curvenotes-seg) .q"); page.wait_for_timeout(150)
    check("Definições: o (?) mostra a explicação curta", qa.is_visible() and "6 a mais fechada" in qa.inner_text(), qa.inner_text())
    page.click('#curvenotes-seg button[data-v="simple"]'); page.wait_for_timeout(100)
    check("Definições: modo simples das curvas (legenda simples)", page.evaluate("RC.settings.curveNotes") == "simple" and page.locator("#legend-simple").is_visible() and not page.locator("#legend-num").is_visible())
    page.click('#curvenotes-seg button[data-v="num"]'); page.wait_for_timeout(100)
    check("Definições: números de 1 a 6 (legenda com os números)", page.evaluate("RC.settings.curveNotes") == "num" and page.locator("#legend-num").is_visible())
    h = page.evaluate("Math.round(document.querySelector('#curvenotes-seg button').getBoundingClientRect().height)")
    check("Definições: opções de um toque finas", 30 <= h <= 44, h)
    page.screenshot(path=os.path.join(OUT, "definicoes.png"))
    page.go_back(); page.wait_for_timeout(300)
    open_settings(page, expand=False); page.wait_for_timeout(200)
    check("Definições: ao voltar a abrir, tudo fechado outra vez", page.evaluate("document.querySelectorAll('#drawer details[open]').length") == 0 and not qa.is_visible())
    page.go_back()

    # ---------- escolha de rotas minimizável ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    state["mode"] = "base"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    page.click("#btn-choices-min"); page.wait_for_timeout(400)
    check("escolha de rotas minimiza (▾)", "mini" in page.get_attribute("#route-choices-sheet", "class") and visible_open(page, "#route-choices-sheet"))
    page.screenshot(path=os.path.join(OUT, "escolha_mini.png"))
    page.mouse.click(206, 300); page.wait_for_timeout(400)
    ab = page.inner_text("#ask-bar") if page.is_visible("#ask-bar") else ""
    check("com as opções minimizadas, tocar numa estrada pergunta 'Passar por aqui?'", "Passar por aqui" in ab, ab)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'Passar por aqui').click()"); page.wait_for_timeout(1800)
    t0 = page.evaluate("RC.lastChoices[0] && [RC.lastChoices[0].title, (RC.lastChoices[0].userVias || []).length]")
    check("'Passar por aqui' refaz a rota por esse ponto e põe-na em 1.º", t0 and t0[0].startswith("Por onde escolheste") and t0[1] == 1, t0)
    page.click("#choices-title"); page.wait_for_timeout(300)
    page.mouse.click(206, 300); page.wait_for_timeout(400)
    check("com as opções abertas, tocar no mapa minimiza (para veres o mapa)", "mini" in page.get_attribute("#route-choices-sheet", "class") and page.evaluate("RC.previewCount()") > 0)
    page.click("#btn-choices-cancel"); page.wait_for_timeout(300)
    check("✕ cancela a escolha", not visible_open(page, "#route-choices-sheet") and page.evaluate("RC.previewCount()") == 0)

    # ---------- botão ☰ não tapa os km com rota ----------
    state["mode"] = "single"
    page.evaluate("RC.ui.chooseDest(%s, 'Teste')" % json.dumps(ll(0, 3000)))
    page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 10, heading: 0}})" % tuple(ll(0, 20)))
    check("a andar não há ☰, tema nem definições no ecrã", not any(page.is_visible(x) for x in ("#btn-plan-trip", "#btn-theme", "#btn-settings")))
    page.click("#status-pod"); page.wait_for_timeout(300)
    check("tocar nos números abre o menu", page.evaluate("document.getElementById('trip-sheet').classList.contains('open')"))
    page.evaluate("RC.ui.closeAll()"); page.wait_for_timeout(200)
    page.evaluate("RC.state.haltSince = Date.now() - 6000; RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 0, heading: 0}})" % tuple(ll(0, 20)))
    page.wait_for_timeout(100)
    check("parado com rota voltam o ☰ e as definições", page.is_visible("#btn-plan-trip") and page.is_visible("#btn-settings"))
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 10, heading: 0}})" % tuple(ll(0, 25)))
    check("ao arrancar desaparecem", not page.is_visible("#btn-settings"))

    # ---------- chegada estacionando um pouco antes do fim ----------
    page.evaluate("window.__spoken = []")
    short = type("P", (object,), {"pts": BASE.pts[:-12]})()
    drive(page, short, every=3)
    last = ll(*BASE.pts[-12])
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 0, heading: 90}})" % tuple(last))
    page.wait_for_timeout(8500)
    page.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 0, heading: 90}})" % tuple(last))
    page.wait_for_timeout(300)
    check("parado perto do fim conta como chegada", any(t.startswith("Chegaste ao destino") for t in page.evaluate("window.__spoken")), page.evaluate("window.__spoken")[-3:])
    page.evaluate("RC.ui.close('arrival-sheet'); RC.nav.clear()")

    # ---------- mais curta (Valhalla) ----------
    state["mode"] = "shortest"; state["valhalla"] = []
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(8000, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste curta')" % json.dumps(ll(8000, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="shortest"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
    subs = page.locator("#route-choices-list .sheet-opt").all_inner_texts()
    check("mais curta: primeira é a de menos km (do Valhalla)", bool(subs) and subs[0].startswith("Mais curta") and "3,0 km" in subs[0], subs)
    check("pede ao Valhalla o caminho mais curto de mota", any(q.get("costing") == "motorcycle" and q["costing_options"]["motorcycle"].get("shortest") for q in state["valhalla"]), state["valhalla"][:1])
    page.go_back(); page.wait_for_timeout(300)

    # ---------- portagens pelos dados da app + regra "com portagens" ----------
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(7000, 0)))
    for mode, expect_free in (("tollrule", True), ("tollrule2", False)):
        state["mode"] = mode
        page.evaluate("RC.ui.chooseDest(%s, 'Teste portagem')" % json.dumps(ll(7000, 3000)))
        page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click('#toll-seg button[data-v="with"]')
        page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
        subs = page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
        ok = len(subs) == 2 and (("€" not in subs[0]) == expect_free) and any("€" in x for x in subs)
        check("com portagens: " + ("grátis primeiro se a portagem poupa pouco" if expect_free else "portagem primeiro se poupa muito tempo"), ok, subs)
        if expect_free:
            titles = page.locator("#route-choices-list .sheet-opt b").all_inner_texts()
            check("diz que a alternativa é mais rápida (não '+1 min')", len(titles) == 2 and "mais rápida" in titles[1] and "com portagem" in titles[1], titles)
        page.go_back(); page.wait_for_timeout(300)
    page.evaluate("RC.settings.tollPref = 'without'")

    # ---------- portagem só conta se passar numa praça ou pórtico (A9/A16 entre dois nós não se paga) ----------
    INDEX["tollpts"] = 1
    for pts, expect in (([[round(ll(-5000, -5000)[0] * 1e5), round(ll(-5000, -5000)[1] * 1e5)]], False),
                        ([[round(ll(7000, 1500)[0] * 1e5), round(ll(7000, 1500)[1] * 1e5)]], True)):
        state["tollpts"] = pts
        page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
        page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(7000, 0)))
        state["mode"] = "tollrule2"
        page.evaluate("RC.ui.chooseDest(%s, 'Teste portagem')" % json.dumps(ll(7000, 3000)))
        page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click('#toll-seg button[data-v="with"]')
        page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
        subs = page.locator("#route-choices-list .sheet-opt span").all_inner_texts()
        chip = page.inner_text("#search-sub") if page.evaluate("RC.nav.active()") else ""
        txt = " ".join(subs) + " " + chip
        check("portagem " + ("com praça no caminho: mostra o valor em €" if expect else "sem praça nem pórtico no caminho: não conta"),
              ("€ de portagem" in txt) == expect, txt)
        page.evaluate("RC.nav.clear()"); page.goto("https://app.test/index.html"); page.wait_for_timeout(800)
    del INDEX["tollpts"]; state["tollpts"] = []
    page.evaluate("RC.settings.tollPref = 'without'; RC.saveSettings()")

    # ---------- off-road ----------
    state["mode"] = "offroad"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(2400, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste terra')" % json.dumps(ll(2400, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="offroad"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(3000)
    opts = page.locator("#route-choices-list .sheet-opt b").all_inner_texts()
    ob = Path(0, 0).straight(1500, step=20); ob.h = 180; ob.straight(1500, step=20)
    check("deteta idas e voltas (vai e volta pelo mesmo caminho)", page.evaluate("(c) => RC.revisit(c)", [ll(x, y) for x, y in ob.pts]) > 0.4)
    check("caminho normal não é ida e volta", page.evaluate("(c) => RC.revisit(c)", [ll(x, y) for x, y in Path(0, 0).straight(3000, step=20).pts]) < 0.02)
    # estrada de terra AO LADO da rota (a 7 m, paralela): não é a rota a ir por terra
    side = page.evaluate("(c) => RC.surface.analyse(c).then(r => r.length)", [ll(2007, y) for y in range(900, 1900, 20)])
    on = page.evaluate("(c) => RC.surface.analyse(c).then(r => r.length)", [ll(2001, y) for y in range(900, 1900, 20)])
    check("terra: uma estrada de terra paralela a 7 m não conta; por cima dela conta", side == 0 and on == 1, (side, on))
    check("off-road: primeira opção é a que passa pela terra", bool(opts) and opts[0].startswith("Terra"), opts)
    page.go_back(); page.wait_for_timeout(300)

    # ---------- radares aos pares (um em cada sentido) ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("window.__spoken = []")
    drive(page, Path(9000, 0).straight(3000, step=20), every=1)
    rs = [t for t in page.evaluate("window.__spoken") if t.startswith("Radar a")]
    check("radares aos pares: só avisa o do teu sentido; ignora o que só controla o outro sentido", len(rs) == 2 and "limite 70" in rs[0], rs)

    # ---------- autonomia guardada entre viagens ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.settings.fuelAvg = 5; RC.settings.tankL = 10; RC.saveSettings(); RC.fuel.refuel()")
    page.evaluate("""() => { for (let i = 0; i <= 120; i++) RC.fuel.onPosition([%f - (120 - i) * 0.0045, %f], 60, 5); }""" % (LAT0, LON0))
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    left = page.evaluate("Math.round(RC.fuel.left())")
    check("autonomia guarda os km feitos (200 - 60 = 140) mesmo depois de fechar a app", 136 <= left <= 142, left)
    # andou ~10 km com a app fechada: conta sozinho (sem perguntar) e deixa anular
    page.goto("https://app.test/sem-app.html")  # fora da app (mesma origem), para mexer no que ficou guardado
    page.evaluate("localStorage.setItem('motonav_fuel_v1', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('motonav_fuel_v1')), {lastPos: [%f, %f]})))" % (LAT0 - 0.075, LON0))
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    left2 = page.evaluate("Math.round(RC.fuel.left())")
    check("autonomia: km andados com a app fechada contam sozinhos (~10 km)", 126 <= left2 <= 132, left2)
    check("autonomia: e dá para anular (Não contar)", page.locator("text=Não contar").count() >= 1)
    page.locator("text=Não contar").first.click(); page.wait_for_timeout(200)
    check("autonomia: Não contar tira os km outra vez", page.evaluate("Math.round(RC.fuel.left())") == left)
    open_settings(page); page.wait_for_timeout(200)
    lit = page.input_value("#tank-now")
    check("Definições mostram os litros que ainda tens", abs(float(lit.replace(",", ".")) - left * 5 / 100) <= 0.1, lit)
    page.fill("#tank-now", "2,5"); page.dispatch_event("#tank-now", "change")
    check("acertar à mão os litros (2,5 L a 5 L/100 km = 50 km)", page.evaluate("Math.round(RC.fuel.left())") == 50)
    page.go_back(); page.wait_for_timeout(200)
    open_menu(page); page.wait_for_timeout(200); page.click("#btn-refuel"); page.go_back(); page.wait_for_timeout(200)
    check("só volta a encher com 'Atestei'", page.evaluate("Math.round(RC.fuel.left())") == 200)

    # ---------- rota "pintada" no mapa ----------
    state["mode"] = "single"
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste')" % json.dumps(ll(0, 3000)))
    page.click("#btn-confirm-route"); page.wait_for_timeout(1500)
    info = page.evaluate("""() => { const p = document.querySelector('.route-pane'); return p ? [p.querySelectorAll('path').length, getComputedStyle(p).mixBlendMode] : null; }""")
    check("rota desenhada numa camada misturada com o mapa", info and info[0] > 0 and info[1] in ("screen", "multiply"), info)
    w1 = page.evaluate("Math.max(...[...document.querySelectorAll('.route-pane path')].map(p => parseFloat(p.getAttribute('stroke-width'))))")
    page.evaluate("RC.map.setZoom(RC.map.getZoom() - 3)"); page.wait_for_timeout(600)
    w2 = page.evaluate("Math.max(...[...document.querySelectorAll('.route-pane path')].map(p => parseFloat(p.getAttribute('stroke-width'))))")
    check("a largura da rota acompanha o zoom (como uma estrada)", w2 < w1, (w1, w2))
    page.screenshot(path=os.path.join(OUT, "rota_pintada.png"))
    # a rota tem de acompanhar o mapa quando roda e se desloca (antes ficava parada e "desaparecia")
    page.evaluate("RC.map.setZoom(16, {animate: false}); RC.map.setBearing(70); RC.map.panBy([180, -120], {animate: false})"); page.wait_for_timeout(500)
    seen = page.evaluate("""() => {
      const pane = document.querySelector('.route-pane');
      const inRot = !!pane && !!pane.closest('.leaflet-rotate-pane');
      const box = [...pane.querySelectorAll('path')].map(p => p.getBoundingClientRect());
      const c = RC.nav.coords(), m = document.getElementById('map').getBoundingClientRect();
      const hits = [0.2, 0.5, 0.8].map(f => { const q = c[Math.floor(c.length * f)];
        const pt = RC.map.latLngToContainerPoint(q); const x = pt.x + m.left, y = pt.y + m.top;
        return x < 0 || y < 0 || x > innerWidth || y > innerHeight ? null : box.some(b => x > b.left - 12 && x < b.right + 12 && y > b.top - 12 && y < b.bottom + 12); });
      return [inRot, hits];
    }""")
    check("rota acompanha o mapa ao rodar e mover (fica em cima da estrada)", seen[0] and any(h is True for h in seen[1]) and not any(h is False for h in seen[1]), seen)
    page.screenshot(path=os.path.join(OUT, "rota_rodada.png"))
    page.evaluate("RC.map.setBearing(0)")
    # sair da app a meio da viagem: continua a falar
    page.evaluate("window.__cancels = 0; window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange'))")
    check("sair da app a meio da viagem não cala a voz", page.evaluate("window.__cancels") == 0)
    page.evaluate("window.__spoken = []; const r = Date.now; Date.now = () => r() + 20000; window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); Date.now = r")
    check("ao voltar à app diz por onde vais", any(t.startswith("Continuamos") for t in page.evaluate("window.__spoken")), page.evaluate("window.__spoken"))
    page.evaluate("RC.nav.clear()")
    page.evaluate("window.__cancels = 0; window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); window.__vis = 'visible'")
    check("sair da app sem viagem cala a voz", page.evaluate("window.__cancels") > 0)

    # ---------- sem alternativas sem sentido; calar ao cancelar ----------
    state["mode"] = "silly"
    page.evaluate("RC.state.lastLatLng = %s; window.__cancels = 0" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Teste')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click('#toll-seg button[data-v="with"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    check("alternativa mais lenta, mais longa e mais cara não aparece (vai logo pela mais rápida)", page.evaluate("RC.nav.active()") and not visible_open(page, "#route-choices-sheet"))
    page.click("#chip-x"); page.wait_for_timeout(200)
    check("cancelar a rota cala a voz", page.evaluate("window.__cancels") > 0)
    page.evaluate("window.__cancels = 0; document.dispatchEvent(new Event('visibilitychange'))")
    page.evaluate("RC.settings.tollPref = 'without'")

    # ---------- caminho grátis a sério: evita a praça onde a outra paga ----------
    INDEX["tollpts"] = 1
    state["tollpts"] = [[round(ll(7000, 1500)[0] * 1e5), round(ll(7000, 1500)[1] * 1e5), 0, -1]]
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.settings.tollPref = 'without'; RC.saveSettings(); RC.state.lastLatLng = %s" % json.dumps(ll(7000, 0)))
    state["mode"] = "freesearch"; state["valhalla"] = []
    page.evaluate("RC.requestRoute(%s, %s, 'Teste', 'fast')" % (json.dumps(ll(7000, 0)), json.dumps(ll(7000, 3000))))
    page.wait_for_timeout(3000)
    def shown_opts():
        """opções à vista (ou a rota que arrancou sozinha): [(título, descrição)]"""
        if page.evaluate("RC.nav.active()"):
            return [("ativa", page.inner_text("#search-sub"))]
        return list(zip(page.locator("#route-choices-list .sheet-opt b").all_inner_texts(), page.locator("#route-choices-list .sheet-opt span").all_inner_texts()))
    def back_out():
        if page.evaluate("RC.nav.active()"): page.evaluate("RC.nav.clear()")
        else: page.go_back()
        page.wait_for_timeout(300)
    opts = shown_opts()
    check("sem portagens: encontra o caminho grátis evitando a praça (pede ao Valhalla para não passar lá)",
          bool(any(q.get("exclude_polygons") for q in state["valhalla"]) and opts), (opts, len(state["valhalla"])))
    check("sem portagens é mesmo sem portagens: nenhuma opção com portagem", bool(opts) and not any("portagem" in d for _, d in opts), opts)
    back_out()
    # com "Com portagens": aparecem as duas (com e sem), com o preço
    page.evaluate("RC.settings.tollPref = 'with'; RC.saveSettings()")
    page.evaluate("RC.requestRoute(%s, %s, 'Teste', 'fast')" % (json.dumps(ll(7000, 0)), json.dumps(ll(7000, 3000))))
    page.wait_for_timeout(3000)
    opts = shown_opts()
    check("com portagens: mostra a opção com portagem (preço da A1 por km)", any("0,30 € de portagem" in d for _, d in opts), opts)
    back_out()

    # ---------- ferry conta como pago ----------
    state["mode"] = "ferry"; state["tollpts"] = []
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.settings.tollPref = 'without'; RC.state.lastLatLng = %s" % json.dumps(ll(7000, 0)))
    page.evaluate("RC.requestRoute(%s, %s, 'Teste', 'fast')" % (json.dumps(ll(7000, 0)), json.dumps(ll(7000, 3000))))
    page.wait_for_timeout(2500)
    opts = shown_opts()
    check("ferry: com 'sem portagens' não aparece a opção de ferry", bool(opts) and not any("ferry" in d for _, d in opts), opts)
    back_out()
    page.evaluate("RC.settings.tollPref = 'with'; RC.saveSettings()")
    page.evaluate("RC.requestRoute(%s, %s, 'Teste', 'fast')" % (json.dumps(ll(7000, 0)), json.dumps(ll(7000, 3000))))
    page.wait_for_timeout(2500)
    opts = shown_opts()
    check("ferry: com 'com portagens' aparece a de ferry com o preço", any("⛴ ferry ~13,00 €" in d for _, d in opts), opts)
    back_out()
    page.evaluate("RC.settings.tollPref = 'without'; RC.saveSettings()")
    del INDEX["tollpts"]; state["tollpts"] = []

    # ---------- placa com a estrada em que vais ----------
    state["mode"] = "roadref"
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.requestRoute(%s, %s, 'Teste', 'fast')" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 3000))))
    page.wait_for_timeout(2000)
    drive(page, Path(0, 0).straight(200, step=20), every=1)
    rs = page.evaluate("[document.getElementById('road-sign').className, document.getElementById('road-sign').innerText]")
    page.screenshot(path=os.path.join(OUT, "placa_estrada.png"))
    check("mostra a estrada em que vais, curto: só A1 (sem o nome por extenso)", "show" in rs[0] and rs[1].strip() == "A1", rs)
    sr = page.evaluate("['Estrada Nacional 247, Sintra', 'Avenida da República', 'Caminho Municipal 1287', 'Rua Professor Doutor Fernando Fonseca - Lisboa'].map(RC.shortRoad)")
    check("nomes de estradas em curto (N247, Av. República, CM1287; sem concelho; ≤ 16 letras)", sr[0] == "N247" and sr[1] == "Av. República" and sr[2] == "CM1287" and len(sr[3]) <= 16 and "Lisboa" not in sr[3], sr)
    check("a placa da estrada fica em cima do mapa", page.evaluate("document.getElementById('road-sign').getBoundingClientRect().top") < 200)
    check("nome da estrada (A1) escrito por cima da linha da rota", page.evaluate("[...document.querySelectorAll('.road-label')].some(e => e.textContent === 'A1')"))
    page.evaluate("RC.nav.clear()")
    check("a placa desaparece ao terminar a rota", "show" not in page.evaluate("document.getElementById('road-sign').className"))

    # ---------- arrastar painéis ----------
    open_menu(page); page.wait_for_timeout(400)
    hb = page.locator("#trip-sheet .sheet-handle").bounding_box()
    page.mouse.move(hb["x"] + hb["width"] / 2, hb["y"] + hb["height"] / 2); page.mouse.down()
    for k in range(1, 9): page.mouse.move(hb["x"] + hb["width"] / 2, hb["y"] + hb["height"] / 2 + k * 30); page.wait_for_timeout(16)
    page.mouse.up(); page.wait_for_timeout(500)
    check("arrastar o menu Viagem para baixo fecha-o", not visible_open(page, "#trip-sheet"))
    open_menu(page); page.wait_for_timeout(400)
    page.mouse.move(hb["x"] + hb["width"] / 2, hb["y"] + hb["height"] / 2); page.mouse.down()
    page.mouse.move(hb["x"] + hb["width"] / 2, hb["y"] + hb["height"] / 2 + 20); page.mouse.up(); page.wait_for_timeout(400)
    check("arrastar só um bocadinho não fecha (volta ao sítio)", visible_open(page, "#trip-sheet") and page.evaluate("getComputedStyle(document.getElementById('trip-sheet')).transform") in ("none", "matrix(1, 0, 0, 1, 0, 0)"))
    page.go_back(); page.wait_for_timeout(300)
    open_settings(page); page.wait_for_timeout(400)
    db = page.locator("#drawer h2").bounding_box()
    page.mouse.move(db["x"] + 20, db["y"] + 10); page.mouse.down()
    for k in range(1, 9): page.mouse.move(db["x"] + 20 + k * 30, db["y"] + 12); page.wait_for_timeout(16)
    page.mouse.up(); page.wait_for_timeout(500)
    check("arrastar as Definições para a direita fecha-as", not visible_open(page, "#drawer"))

    # ---------- sempre que há outro caminho que não paga mais, mostra-o (não escolhe sozinha) ----------
    state["mode"] = "relaxed"
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.requestRoute(%s, %s, 'Teste', 'fast')" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 3000))))
    page.wait_for_timeout(2000)
    titles = page.locator("#route-choices-list .sheet-opt b").all_inner_texts()
    check("mostra a alternativa mais lenta (mesmo preço) em vez de escolher sozinha", len(titles) == 2 and titles[1].startswith("+"), (titles, page.evaluate("RC.nav.active()")))
    page.go_back(); page.wait_for_timeout(300)

    # ---------- categorias da pesquisa numa só linha ----------
    page.click("#search-chip"); page.wait_for_timeout(300)
    h = page.evaluate("document.getElementById('poi-chips').getBoundingClientRect().height")
    check("categorias numa só linha (deslizam para o lado)", h < 60, h)
    page.screenshot(path=os.path.join(OUT, "pesquisa.png"))
    page.go_back(); page.wait_for_timeout(300)

    # ---------- GPS que se recompõe: sem posições, a app volta a pedir a localização ----------
    w0 = page.evaluate("window.__watches")
    page.evaluate("RC.state.lastFixAt = Date.now() - 60000")
    page.wait_for_timeout(6000)
    check("sem posição do GPS, a app volta a pedir a localização sozinha", page.evaluate("window.__watches") > w0, (w0, page.evaluate("window.__watches")))

    # ---------- telemóvel deitado (no guiador): o mapa tem de ocupar quase todo o ecrã ----------
    state["mode"] = "single"
    page.set_viewport_size({"width": 892, "height": 412}); page.wait_for_timeout(400)
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Viseu')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if not page.evaluate("RC.nav.active()"):
        page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    drive(page, Path(0, 0).straight(200, step=20), every=1, speed=20)
    page.evaluate("document.getElementById('lean-gauge').classList.add('show'); document.getElementById('wx-chip').classList.add('show'); document.getElementById('wx-chip').innerHTML = '☀️<b>18°</b>'")
    page.evaluate("RC.recenter()"); page.wait_for_timeout(800)
    cover = page.evaluate("""() => {
      const sel = ['#search-chip', '#btn-theme', '#btn-settings', '#lean-gauge', '#wx-chip', '#road-sign', '#status-pod', '.speed-pod', '#btn-recenter', '#btn-plan-trip', '#btn-compass'];
      // só conta o que fica POR CIMA do mapa (a coluna de instrumentos à esquerda não tapa nada: o mapa começa a seguir a ela)
      const M = document.getElementById('map').getBoundingClientRect();
      const W = innerWidth, H = innerHeight, g = new Uint8Array(W * H / 16); let n = 0;
      for (const s of sel) { const e = document.querySelector(s); if (!e) continue; const cs = getComputedStyle(e);
        if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) continue;
        const r = e.getBoundingClientRect();
        for (let y = Math.max(0, r.top | 0); y < Math.min(H, r.bottom); y += 4) for (let x = Math.max(M.left | 0, r.left | 0); x < Math.min(W, r.right); x += 4) { const k = (y >> 2) * (W >> 2) + (x >> 2); if (!g[k]) { g[k] = 1; n++; } } }
      return n / (M.width * M.height / 16); }""")
    page.screenshot(path=os.path.join(OUT, "paisagem.png"))
    if not QUIET: print("paisagem: comandos ocupam %.1f%% do ecrã" % (cover * 100))
    check("deitado: os comandos tapam pouco mapa (< 12%)", cover < 0.12, round(cover * 100, 1))
    mb = page.locator("#map").bounding_box()
    check("deitado: o mapa fica com a maior parte do ecrã (≥ 70%)", mb["width"] >= 0.70 * 892, mb)
    bx = lambda sel: page.locator(sel).bounding_box()
    check("deitado: próxima indicação e números legíveis de longe", page.evaluate("parseFloat(getComputedStyle(document.querySelector('.route-metric .n')).fontSize)") >= 28 and page.evaluate("parseFloat(getComputedStyle(document.getElementById('speed-val')).fontSize)") >= 26)
    big = page.evaluate("[parseFloat(getComputedStyle(document.querySelector('.route-metric .n')).fontSize), parseFloat(getComputedStyle(document.getElementById('lean-deg')).fontSize)]")
    check("deitado: km, tempo, chegada (≥ 36 px) e inclinação (≥ 34 px) maiores", big[0] >= 36 and big[1] >= 34, big)
    check("deitado: comandos com tamanho para luvas (≥ 44 px)", all(bx(s)["width"] >= 44 for s in ("#chip-x", "#btn-compass")), [bx(s)["width"] for s in ("#chip-x", "#btn-compass")])
    check("deitado: o destino não ocupa a largura toda", bx("#search-chip")["width"] <= 0.5 * 892, bx("#search-chip"))
    lb, wb = bx("#lean-gauge"), bx("#wx-chip")
    tb = bx(".topbar")
    apart = lambda a, b: a["x"] >= b["x"] + b["width"] - 1 or b["x"] >= a["x"] + a["width"] - 1 or a["y"] >= b["y"] + b["height"] - 1 or b["y"] >= a["y"] + a["height"] - 1
    check("deitado: inclinómetro e tempo não tapam a barra do destino", apart(lb, tb) and apart(wb, tb), (lb, wb, tb))
    page.evaluate("RC.nav.clear()")
    # escolha de rotas deitado: painel à esquerda, linhas à direita dele
    state["mode"] = "base"; state["osrm"] = []
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Viseu')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]')
    page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    sb = page.locator("#route-choices-sheet").bounding_box()
    page.screenshot(path=os.path.join(OUT, "paisagem_opcoes.png"))
    check("deitado: as opções ficam num painel à esquerda (o mapa vê-se à direita)", sb and sb["width"] <= 0.5 * 892 + 1 and sb["x"] < 5, sb)
    page.go_back(); page.wait_for_timeout(300)
    page.set_viewport_size({"width": 412, "height": 860}); page.wait_for_timeout(300)

    # ---------- inclinação da estrada, zoom pela velocidade, guardar a rota sozinho ----------
    state["mode"] = "base"; state["osrm"] = []; state["elev"] = 0
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Norte')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if not page.evaluate("RC.nav.active()"):
        page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    page.wait_for_timeout(1500)
    check("inclinação: rota com rampas suaves (6%) usa o relevo grátis e não gasta créditos do Stadia", not state.get("stadia_elev") and page.evaluate("RC.grade.profile() && RC.grade.profile().src") == "open-meteo", [state.get("stadia_elev"), state.get("elev")])
    state["elev_slope"] = 0.12
    page.evaluate("RC.grade.setRoute(RC.nav.progress().coords)"); page.wait_for_timeout(1500)
    check("inclinação: com rampas fortes (12%) pede o relevo fino ao Stadia (um pedido)", state.get("stadia_elev") == 1 and page.evaluate("RC.grade.profile().src") == "stadia", [state.get("stadia_elev")])
    state["elev_slope"] = 0.06
    drive(page, Path(0, 0).straight(300, step=20), every=1, speed=12)
    gb = page.evaluate("[document.getElementById('grade-badge').className, document.getElementById('grade-badge').textContent]")
    check("inclinação da estrada ao lado da velocidade (sobe 6%)", "show" in gb[0] and gb[1] == "↗ 6%", gb)
    z_fast = [page.evaluate("RC.speedZoom(130)") for _ in range(15)][-1]
    z_slow = [page.evaluate("RC.speedZoom(20)") for _ in range(15)][-1]
    z_43 = [page.evaluate("RC.speedZoom(43)") for _ in range(15)][-1]
    z_mid = [page.evaluate("RC.speedZoom(60)") for _ in range(15)][-1]
    check("zoom pela velocidade: devagar perto, depressa longe", z_slow == 17 and z_mid == 16 and z_fast == 14, (z_slow, z_mid, z_fast))
    check("zoom pela velocidade: com folga (a 43 km/h não salta para longe)", z_43 == 17, z_43)
    ze = page.evaluate("""() => { const f = RC.nav.nextTurnInfo, out = [];
      for (let i = 0; i < 15; i++) RC.speedZoom(135);
      RC.nav.nextTurnInfo = () => ({ d: 1500, exit: true }); out.push(RC.speedZoom(135));
      RC.nav.nextTurnInfo = () => ({ d: 700, exit: true }); out.push(RC.speedZoom(135));
      RC.nav.nextTurnInfo = () => ({ d: 200, exit: true }); out.push(RC.speedZoom(135));
      RC.nav.nextTurnInfo = () => ({ d: 200, exit: false }); out.push(RC.speedZoom(135));
      RC.nav.nextTurnInfo = f; return out; }""")
    check("zoom: a 135 km/h aproxima antes de uma saída de autoestrada (longe 14, ~25 s antes 16, últimos 300 m 17)", ze == [14, 16, 17, 14], ze)
    page.evaluate("RC.settings.autoSave = 'always'")
    page.evaluate("RC.offline.auto()"); page.wait_for_timeout(2500)
    check("guardar automático: guarda o mapa da rota sozinho", page.evaluate("RC.offline.lastCount") > 20, page.evaluate("RC.offline.lastCount"))
    page.evaluate("RC.settings.autoSave = 'off'")
    check("guardar automático: desligado não guarda", page.evaluate("RC.offline.auto()") is False)
    page.evaluate("RC.settings.autoSave = 'wifi'; RC.nav.clear()")
    check("sem rota a inclinação some", page.evaluate("!RC.grade.profile()"))

    # ---------- favoritos com símbolos diferentes ----------
    page.evaluate("RC.favorites.add('Casa', %s); RC.favorites.add('ESSL', %s); RC.favorites.add('Miradouro da Peninha', %s); RC.favorites.add('Sítio X', %s)" % (json.dumps(ll(100, 100)), json.dumps(ll(300, 100)), json.dumps(ll(500, 100)), json.dumps(ll(700, 100))))
    pins = page.evaluate("[...document.querySelectorAll('.fav-pin')].map(e => e.textContent)")
    check("favoritos: símbolos diferentes no mapa (casa, escola, monte, estrela)", all(x in pins for x in ["🏠", "🎓", "⛰️", "★"]), pins)
    page.evaluate("RC.ui.open('fav-sheet')"); page.wait_for_timeout(300)
    page.locator("#fav-list .fav-list-item", has_text="Sítio X").locator(".fav-sym").click(); page.wait_for_timeout(200)
    page.locator("#fav-list .fav-sym-pick button", has_text="⛽").click(); page.wait_for_timeout(200)
    check("favoritos: escolher outro símbolo (toque no símbolo)", "⛽" in page.evaluate("[...document.querySelectorAll('.fav-pin')].map(e => e.textContent)") and "⛽ Sítio X" in page.evaluate("document.getElementById('fav-chips').innerText"))
    page.evaluate("RC.ui.closeAll()")

    # ---------- ver no mapa e voltar ao menu ----------
    page.evaluate("RC.db.set('trips', 'tz', {id: 'tz', start: Date.now() - 3600e3, end: Date.now(), pts: %s, km: 1, moving: 60, vmax: 50, leanL: 0, leanR: 0})" % json.dumps([ll(0, y) + [0] for y in range(0, 1000, 50)]))
    page.evaluate("RC.ui.open('trips-sheet'); RC.trips.renderList && RC.trips.renderList()"); page.wait_for_timeout(600)
    page.locator("#trips-list button[aria-label='Ver no mapa']").first.click(); page.wait_for_timeout(500)
    lbl = page.evaluate("document.getElementById('search-label').textContent")
    check("ver uma volta no mapa: lá em cima diz ‹ Voltar", lbl.startswith("‹ Voltar"), lbl)
    page.go_back(); page.wait_for_timeout(400)
    check("voltar do Android depois de ver no mapa: volta à lista das voltas", page.evaluate("document.getElementById('trips-sheet').classList.contains('open')"))
    page.locator("#trips-list button[aria-label='Ver no mapa']").first.click(); page.wait_for_timeout(400)
    page.click("#search-chip"); page.wait_for_timeout(400)
    check("tocar em ‹ Voltar: volta à lista e o nome volta ao normal", page.evaluate("document.getElementById('trips-sheet').classList.contains('open')") and page.evaluate("document.getElementById('search-label').textContent") == "Para onde vamos?")
    page.evaluate("RC.ui.closeAll()")

    # ---------- curvas: separar curvas seguidas, apanhar as longas ----------
    def ev(path):
        return page.evaluate("(c) => RC.analyseCurves(c).events.map(e => [Math.round(e.angle), e.sign])", [ll(x, y) for x, y in path.pts])
    two = ev(Path().straight(200).arc(60, 40).straight(60).arc(60, 40).straight(200))
    longc = ev(Path().straight(200).arc(90, 200, step=15).straight(200))
    close = ev(Path().straight(200).arc(70, 30).straight(25).arc(70, 30).straight(200))
    ess = ev(Path().straight(200).arc(60, 40).straight(20).arc(-60, 40).straight(200))
    if not QUIET: print("duas", two, "longa", longc, "coladas", close, "S", ess)
    check("curvas: duas curvas para o mesmo lado com reta de 60 m são duas", len(two) == 2 and all(50 <= a <= 70 for a, _ in two), two)
    check("curvas: uma curva longa e aberta fica uma só", len(longc) == 1, longc)
    check("curvas: duas curvas fortes com 25 m de reta entre elas são duas", len(close) == 2, close)
    check("curvas: em S são duas (uma para cada lado)", len(ess) == 2 and ess[0][1] != ess[1][1], ess)
    poly = Path().straight(200)
    for _ in range(4):
        poly.h += 22.5; poly.straight(25, step=25)
    poly.straight(200)
    pc = ev(poly)
    if not QUIET: print("poligonal", pc)
    check("curvas: uma curva de 90° desenhada com poucos pontos (25 em 25 m) fica uma só", len(pc) == 1 and pc[0][0] >= 80, pc)

    # ---------- curvas: números de 1 a 6, gancho, esquadria, aperta/abre e ligações ----------
    def evx(path):
        return page.evaluate("(c) => RC.analyseCurves(c).events.map(e => ({a: Math.round(e.angle), g: RC.curveGrade(e.angle), k: e.kind || '', m: e.mod || '', call: RC.curveCall(e)}))", [ll(x, y) for x, y in path.pts])
    check("curvas: números de 1 (aberta) a 6 (fechada), com a mesma cor das bandas",
          page.evaluate("[10, 25, 40, 60, 80, 120, 170].map(RC.curveGrade)") == [0, 1, 2, 3, 4, 5, 6] and
          page.evaluate("[25, 40, 60, 80, 120, 170].every((a, i, l) => i === 0 || RC.curveGrade(a) > RC.curveGrade(l[i - 1]))"))
    hp = evx(Path().straight(200).arc(175, 12).straight(200))
    sq = evx(Path().straight(200).arc(90, 8).straight(200))
    wd = evx(Path().straight(200).arc(-60, 60).straight(200))
    tg = evx(Path().straight(200).arc(30, 80).arc(60, 22).straight(200))
    op = evx(Path().straight(200).arc(60, 22).arc(30, 80).straight(200))
    if not QUIET: print("gancho", hp, "esquadria", sq, "larga", wd, "aperta", tg, "abre", op)
    check("curvas: gancho tem nome próprio", len(hp) == 1 and hp[0]["k"] == "hairpin" and hp[0]["call"] == "gancho à direita", hp)
    check("curvas: esquadria (esquina a 90°) tem nome próprio", len(sq) == 1 and sq[0]["k"] == "square" and sq[0]["call"] == "esquadria à direita", sq)
    check("curvas: curva larga de 60° à esquerda é um 3, sem nome", len(wd) == 1 and wd[0]["call"] == "esquerda 3", wd)
    check("curvas: a que fecha no fim diz 'aperta'", len(tg) == 1 and tg[0]["m"] == "tight" and tg[0]["call"].endswith(" aperta"), tg)
    check("curvas: a que abre no fim diz 'abre'", len(op) == 1 and op[0]["m"] == "open" and op[0]["call"].endswith(" abre"), op)
    say = page.evaluate("""() => { const S = RC.settings, was = S.curveNotes; S.curveNotes = 'num';
      const a = { angle: 80, sign: 1, distAlong: 0, endAlong: 40, mod: 'tight' }, nx = (d) => ({ angle: 60, sign: -1, distAlong: 40 + d });
      const out = [RC.curveSay(a, nx(8)), RC.curveSay(a, nx(30)), RC.curveSay(a, nx(84)), RC.curveSay(a, nx(300)), RC.curveSay(a, { angle: 10, sign: 1, distAlong: 45 })];
      S.curveNotes = 'simple'; out.push(RC.curveSay(a, nx(30)));
      S.curveNotes = was; return out; }""")
    check("voz das curvas: 'para' quando a seguinte começa logo", say[0] == {"text": "Direita 4 aperta, para esquerda 3", "both": True}, say[0])
    check("voz das curvas: 'e' com reta curta", say[1]["text"] == "Direita 4 aperta e esquerda 3", say[1])
    check("voz das curvas: metros de reta até à seguinte", say[2]["text"] == "Direita 4 aperta, 80 metros, esquerda 3", say[2])
    check("voz das curvas: a seguinte longe ou leve não se junta", say[3] == {"text": "Direita 4 aperta", "both": False} and not say[4]["both"], (say[3], say[4]))
    check("voz das curvas: modo simples com palavras (como o Roads)", say[5]["text"] == "Direita média aperta e esquerda média", say[5])
    lg = evx(Path().straight(200).arc(-100, 90, step=6).straight(200))
    if not QUIET: print("longa", lg)
    check("curvas: a curva comprida e por igual diz 'longa'", len(lg) == 1 and lg[0]["m"] == "long" and lg[0]["call"].endswith(" longa"), lg)

    # ---------- pesquisa: localidade de cada resultado e ver no mapa ----------
    page.goto("https://app.test/index.html"); page.wait_for_timeout(1500)
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.click("#search-chip"); page.fill("#search-input", "bombas"); page.wait_for_timeout(1200)
    subs = page.locator("#search-results .result-sub:not(.result-dist)").all_inner_texts()
    check("pesquisa: cada resultado diz de onde é (Galp · Mem Martins)", any("Mem Martins" in x for x in subs) and any("Mercês" in x for x in subs), subs)
    check("pesquisa: botão para ver os resultados no mapa", page.locator("#btn-results-map").count() == 1)
    page.click("#btn-results-map"); page.wait_for_timeout(600)
    pins = page.evaluate("[...document.querySelectorAll('.res-pin')].map(e => e.innerText.replace(/\\n/g, ' '))")
    check("pesquisa no mapa: um ponto por resultado, com nome e localidade", len(pins) >= 3 and any("Mem Martins" in x for x in pins), pins)
    check("pesquisa no mapa: lá em cima diz ‹ Voltar", page.evaluate("document.getElementById('search-label').textContent").startswith("‹ Voltar"))
    page.click("#search-chip"); page.wait_for_timeout(400)
    check("pesquisa no mapa: ‹ Voltar volta à lista e tira os pontos", visible_open(page, "#search-overlay") and page.evaluate("document.querySelectorAll('.res-pin').length") == 0)
    page.click("#btn-results-map"); page.wait_for_timeout(500)
    page.locator(".res-pin").first.click(); page.wait_for_timeout(500)
    check("pesquisa no mapa: tocar num ponto escolhe-o como destino", visible_open(page, "#route-sheet"))
    page.evaluate("RC.ui.closeAll()")

    # ---------- tempos: corrigidos pelo tipo de estrada e aprendidos ----------
    f0 = page.evaluate("RC.eta.reset(); RC.eta.factors()")
    check("tempos: cidade mais lenta e nacionais mais rápidas do que o servidor diz", f0["osrm"]["U"] > 1.1 and f0["osrm"]["R"] < 1 and f0["valhalla"]["R"] < f0["osrm"]["R"], f0)
    learned = page.evaluate("""() => {
      const c = { raw: { engine: 'valhalla', distance: 3000, duration: 300, legs: [{ steps: [ { distance: 1000, duration: 100 }, { distance: 1000, duration: 100 }, { distance: 1000, duration: 100 } ] }] },
                  coords: [], meta: { total: 3000 }, distance: 3000, duration: 300 };
      RC.eta.adjust(c);
      const before = c.duration;
      RC.eta.begin(c); let t = 1e6;
      for (let a = 0; a <= 3000; a += 100) { RC.eta.tick(a, 24, t); t += 15000; }  // 100 m em 15 s: 24 km/h, mais devagar que o previsto
      RC.eta.end();
      const c2 = { raw: c.raw, coords: [], meta: { total: 3000 }, distance: 3000, duration: 300 };
      RC.eta.adjust(c2);
      return [before, c2.duration, RC.eta.factors().valhalla.R];
    }""")
    check("tempos: aprende com a viagem (demoraste mais do que o previsto → a próxima previsão sobe)", learned[1] > learned[0] * 1.03, learned)
    page.evaluate("RC.eta.reset()")

    # ---------- chegada: hora no ecrã, ✕ perto do destino = chegaste ----------
    state["mode"] = "base"; state["osrm"] = []
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Casa')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if not page.evaluate("RC.nav.active()"):
        page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    drive(page, Path(0, 0).straight(300, step=20), every=1)
    pod = page.evaluate("document.getElementById('status-pod').innerText")
    import re as _re
    eta_fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('.route-metric.eta .n')).fontSize)")
    dist_fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('.route-metric .n')).fontSize)")
    check("hora de chegada em número grande (como os km e o tempo)", bool(_re.search(r"\d\d:\d\d\s*CHEGADA", pod)) and eta_fs == dist_fs and eta_fs >= 27, (pod, eta_fs))
    pod_box = page.locator("#status-pod").bounding_box(); sp_box = page.locator(".speed-pod").bounding_box()
    check("os três números cabem ao lado da velocidade (telemóvel em pé)", pod_box["x"] + pod_box["width"] <= sp_box["x"] + 2 or pod_box["x"] >= sp_box["x"] + sp_box["width"] - 2, (pod_box, sp_box))
    page.screenshot(path=os.path.join(OUT, "tres_numeros.png"))
    fit = page.evaluate("""() => { const p = document.getElementById('status-pod'); p.querySelectorAll('.n')[0].innerHTML = '286<small>km</small>';
      p.querySelectorAll('.n')[1].innerHTML = '5<small>h</small>35'; RC.nav.fitPod(p); return [p.scrollWidth, p.clientWidth, RC.nav.shortDur(5 * 3600 + 35 * 60)]; }""")
    check("viagem longa (286 km, 5h35): os três números cabem sem tapar a velocidade", fit[0] <= fit[1] + 1 and fit[2] == "5h35", fit)
    page.click("#chip-x"); page.wait_for_timeout(300)
    check("✕ longe do destino: cancela (sem resumo de chegada)", not page.evaluate("RC.nav.active()") and not visible_open(page, "#arrival-sheet"))
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Casa')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if not page.evaluate("RC.nav.active()"):
        page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    page.evaluate("RC.state.lastLatLng = %s; RC.state.lastSpeedKmh = 20" % json.dumps(ll(0, 2750)))
    page.click("#chip-x"); page.wait_for_timeout(400)
    check("✕ a 250 m do destino: conta como chegada (resumo)", visible_open(page, "#arrival-sheet") and not page.evaluate("RC.nav.active()"))
    page.evaluate("RC.ui.closeAll()")

    # avenida para norte; aos 500 m vira, dá a volta (300 x 400) e volta à avenida 400 m atrás, seguindo outra vez para norte
    pk = Path(0, 0).straight(500, step=10); pk.h = 90; pk.straight(300, step=10); pk.h = 180; pk.straight(400, step=10); pk.h = 270; pk.straight(300, step=10); pk.h = 0; pk.straight(5000, step=20)
    r = page.evaluate("(c) => { const t = RC.trimSpikes(c, c); return [t.fixed, Math.round(t.removedM), t.remaining.length]; }", [ll(x, y) for x, y in pk.pts])
    if not QUIET: print("laço", r)
    check("laço por um ponto de passagem nosso (volta a um quarteirão e volta ao mesmo sítio) é cortado", r[0] == 1 and 1300 <= r[1] <= 1500, r)
    e8 = Path(0, 0).straight(500, step=10).arc(270, 150).straight(800, step=10)
    r8 = page.evaluate("(c) => RC.trimSpikes(c, c).fixed", [ll(x, y) for x, y in e8.pts])
    check("laço: um cruzamento (o caminho passa por cima de si mesmo noutro sentido) não é cortado", r8 == 0, r8)
    big = Path(0, 0).straight(500, step=10); big.h = 90; big.straight(1500, step=20); big.h = 180; big.straight(900, step=20); big.h = 270; big.straight(1500, step=20); big.h = 0; big.straight(1000, step=20)
    rb = page.evaluate("(c) => RC.trimSpikes(c, c).fixed", [ll(x, y) for x, y in big.pts])
    check("laço: uma volta grande que passa duas vezes no mesmo sítio (mais de 25% da rota) não é cortada", rb == 0, rb)

    # ---------- ✕ longe mas depois de andar ≥ 1 km: conta como viagem (pasta Viagens) ----------
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.ui.chooseDest(%s, 'Ginásio')" % json.dumps(ll(0, 3000)))
    page.click('#route-sheet .sheet-opt[data-mode="fast"]'); page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if not page.evaluate("RC.nav.active()"):
        page.locator("#route-choices-list .sheet-opt").first.click(); page.wait_for_timeout(500)
    drive(page, Path(0, 0).straight(1300, step=20), every=1)
    page.click("#chip-x"); page.wait_for_timeout(500)
    at = page.evaluate("document.getElementById('arrival-title').textContent")
    check("✕ longe do destino depois de 1,3 km: conta como viagem (resumo, terminada antes)", visible_open(page, "#arrival-sheet") and "terminada antes" in at, at)
    page.evaluate("RC.ui.closeAll()"); page.wait_for_timeout(300)
    open_menu(page); page.wait_for_timeout(300); page.click("#btn-navs"); page.wait_for_timeout(600)
    rows = page.locator("#navs-list .trip-main").all_inner_texts()
    check("pasta Viagens no menu: tem a viagem (com o destino)", any("Ginásio" in r for r in rows), rows)
    check("Viagens divididas por dias (título Hoje com os km do dia)", page.locator("#navs-list .day-head").first.inner_text().startswith("Hoje"))
    page.locator("#navs-list .trip-main").first.click(); page.wait_for_timeout(400)
    check("Viagens: tocar mostra os dados da viagem", visible_open(page, "#tripd-sheet") and "TERMINADA ANTES" in page.evaluate("document.getElementById('tripd-body').innerText").upper())
    page.click("#btn-tripd-del"); answer(page, wait=600)
    check("Viagens: apagar na app", visible_open(page, "#navs-sheet") and page.locator("#navs-list .trip-main").count() == len(rows) - 1)
    page.evaluate("RC.ui.closeAll()"); page.wait_for_timeout(400)
    ic = page.evaluate("['Ginásio', 'Escola Básica', 'Estética', 'Casa da Aldeia'].map(n => RC.favIcon({ name: n }))")
    check("favoritos: mais símbolos (luva para o ginásio, livro para a escola básica, estética, casa secundária)", ic == ["🥊", "📚", "💅", "🏡"], ic)

    # ---------- notificação para voltar: também sem rota, a andar ----------
    page.evaluate("""() => { window.__notes = []; Object.defineProperty(Notification, 'permission', { get: () => 'granted', configurable: true });
      navigator.serviceWorker.getRegistration = () => Promise.resolve({ showNotification: (t, o) => { window.__notes.push([t, o]); return Promise.resolve(); }, getNotifications: () => Promise.resolve([]) }); }""")
    page.evaluate("RC.state.lastSpeedKmh = 40; RC.navBackground.showNotif()"); page.wait_for_timeout(200)
    notes = page.evaluate("window.__notes.map(n => [n[0], n[1].requireInteraction, n[1].data.keep])")
    check("notificação para voltar à app também a andar sem rota (fica até tocares)", len(notes) == 1 and notes[0][1] is True and notes[0][2] is True, notes)
    page.evaluate("RC.state.lastSpeedKmh = 0")

    # ---------- dados de uma volta gravada ----------
    page.evaluate("RC.db.set('trips', 'td', {id: 'td', start: Date.now() - 60e3, end: Date.now(), pts: %s, km: 12.3, moving: 1500, vmax: 97, leanL: 30, leanR: 25})" % json.dumps([ll(0, y) + [1700000000 + y // 10, 40 + (y // 100) % 30, 0] for y in range(0, 2000, 50)]))
    page.evaluate("RC.ui.open('trips-sheet'); RC.trips.renderList()"); page.wait_for_timeout(600)
    page.locator("#trips-list .trip-main").first.click(); page.wait_for_timeout(400)
    body = page.evaluate("document.getElementById('tripd-body').innerText")
    check("voltas: tocar numa volta mostra os dados todos (distância, média, máxima, paragens)", visible_open(page, "#tripd-sheet") and "12,3 km" in body and "97 km/h" in body and "PARAGENS" in body.upper(), body)
    check("voltas: gráfico da velocidade", page.evaluate("!!document.querySelector('#tripd-chart svg path')"))
    page.click("#btn-tripd-map"); page.wait_for_timeout(400)
    page.click("#search-chip"); page.wait_for_timeout(400)
    check("voltas: ver no mapa e ‹ Voltar volta aos dados da volta", visible_open(page, "#tripd-sheet"))
    page.evaluate("RC.ui.closeAll()"); page.wait_for_timeout(500)

    # ---------- voltas: setas de sentido ----------
    arrows = page.evaluate("(c) => RC.directionArrows(c, '#fff', 8).length", [ll(x, y) for x, y in Path(0, 0).straight(3000, step=50).arc(180, 300).straight(3000, step=50).pts])
    check("voltas: setas pequenas a mostrar o sentido", arrows >= 3, arrows)

    # ---------- zoom e rotação com dois dedos (telemóvel) ----------
    cdp = ctx.new_cdp_session(page)
    cdp.send("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 5})
    page.evaluate("window.__ze = 0; RC.map.on('zoomend', () => window.__ze++); window.__z0 = RC.map.getZoom(); window.__b0 = RC.map.getBearing()")
    def touch(kind, pts):
        cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(pts)]})
    touch("touchStart", [(156, 430), (256, 430)])
    for k in range(1, 21):
        touch("touchMove", [(156 - 4 * k, 430 + 0.4 * k), (256 + 4 * k, 430 - 0.4 * k)]); page.wait_for_timeout(16)
    ze_mid = page.evaluate("window.__ze")
    touch("touchEnd", [])
    page.wait_for_timeout(800)
    r = page.evaluate("[window.__ze, RC.map.getZoom() - window.__z0, RC.map.getBearing() - window.__b0]")
    if not QUIET: print("zoomend durante o gesto:", ze_mid, "fim:", r)
    check("zoom com dois dedos: não redesenha tudo a meio do gesto", ze_mid == 0, ze_mid)
    check("zoom com dois dedos: aproxima e termina uma vez", r[1] > 0.5 and r[0] >= 1, r)
    check("zoom com dois dedos ligeiramente torto não roda o mapa", abs(r[2]) < 0.01, r)
    import math as _m
    page.evaluate("window.__b0 = RC.map.getBearing()")
    cx, cy, R0 = 206, 430, 60
    pts = lambda a: [(cx - R0 * _m.cos(a), cy - R0 * _m.sin(a)), (cx + R0 * _m.cos(a), cy + R0 * _m.sin(a))]
    touch("touchStart", pts(_m.radians(30)))
    for k in range(1, 21):
        touch("touchMove", pts(_m.radians(30 + 2 * k))); page.wait_for_timeout(16)
    touch("touchEnd", []); page.wait_for_timeout(500)
    db = page.evaluate("((RC.map.getBearing() - window.__b0) % 360 + 540) % 360 - 180")
    if not QUIET: print("rodou", db)
    check("rodar com dois dedos continua a funcionar (depois de 15° de torção)", 15 < abs(db) < 35, db)
    check("só a mota desliza: os outros marcadores não têm atraso", page.evaluate("getComputedStyle(document.querySelector('.leaflet-marker-icon:not(.bike-marker)') || document.body).transitionDuration") in ("0s", "") )

    # ---------- antes de arrancar: pôr do sol, bomba, chuva, lama, locais; pausas; camadas; resumo ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.stop()"); page.wait_for_timeout(300)
    r = page.evaluate("""() => { const d = new Date(); d.setHours(15, 30, 0, 0);
      const c = { coords: [[38.72, -9.14]], duration: 3 * 3600, distance: 100000, meta: { total: 100000 }, unpaved: [{ from: 80000, to: 90000 }] };
      return { line: RC.plancheck._sunLine(c, d.getTime()), none: RC.plancheck._sunLine(Object.assign({}, c, { duration: 600 }), d.getTime()),
               dec: RC.sun.hhmm(RC.sun.times([38.72, -9.14], new Date(2026, 11, 10, 9)).set), jun: RC.sun.hhmm(RC.sun.times([38.72, -9.14], new Date(2026, 5, 21, 9)).set),
               hoje: RC.sun.hhmm(RC.sun.times([38.72, -9.14], d).set) }; }""")
    check("pôr do sol em Lisboa certo no inverno e no verão (17:16 e 21:05)", r["dec"] == "17:16" and r["jun"] == "21:05", r)
    check("opção que chega de noite avisa (e diz quanta terra fica sem luz)", r["line"] and r["hoje"] in r["line"] and "sem luz" in r["line"] and r["none"] is None, r)
    r = page.evaluate("""() => { const now = 1e9, h = { time: [], precipitation: [] };
      for (let i = 0; i < 80; i++) { h.time.push(now - i * 3600); h.precipitation.push(i < 10 ? 0.5 : i > 50 ? 0.3 : 0); }
      return [RC.plancheck._mudLevel(h, now, false).level, RC.plancheck._mudLevel(h, now, true).level,
              RC.plancheck._mudLevel({ time: h.time, precipitation: h.time.map(() => 0) }, now, false).level]; }""")
    check("lama: chuva recente pesa mais; terra má fica com lama mais depressa; sem chuva não há aviso", r == [1, 2, 0], r)
    page.evaluate("RC.settings.fuelAvg = 5; RC.settings.tankL = 10; RC.fuel.setUsed(190)")
    page.evaluate("RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    state["mode"] = "base"
    page.evaluate("RC.ui.chooseDest(%s, 'Destino')" % json.dumps(ll(0, 3000))); page.wait_for_timeout(300)
    page.click("#btn-confirm-route"); page.wait_for_timeout(2500)
    xs = page.evaluate("[...document.querySelectorAll('#route-choices-list .opt-x')].map(e => e.innerText)")
    check("depósito curto: a opção diz em que bomba da rota abastecer", any("Abastecer: Galp" in x for x in xs), xs)
    check("chuva no caminho aparece na opção", any("de chuva" in x for x in xs), xs)
    page.evaluate("document.querySelector('#route-choices-list .sheet-opt').click()"); page.wait_for_timeout(800)
    check("a bomba escolhida fica marcada no mapa", page.evaluate("Object.values(RC.map._layers).some(l => l.options && l.options.icon && /⛽/.test(l.options.icon.options.html || ''))"))
    page.evaluate("RC.settings.tankL = 0; RC.saveSettings()")
    page.evaluate("RC.sights._reset(); RC.sights.onPosition(%s, 40, 0)" % json.dumps(ll(0, 1200))); page.wait_for_timeout(500)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("a andar: aviso pequeno do castelo à frente, com a distância", "Castelo da Serra" in t and "300 m" in t, t)
    sp = page.evaluate("window.__spoken || []")
    check("o ponto bonito também se diz por voz (para responder com sim/não)", any("Castelo da Serra" in x and "Queres ir" in x for x in sp), sp[-3:])
    page.evaluate("RC.sights.onPosition(%s, 40, 0)" % json.dumps(ll(0, 1250))); page.wait_for_timeout(300)
    page.evaluate("RC.nav.stop()"); page.wait_for_timeout(300); page.evaluate("RC.ui.closeAll()")
    page.evaluate("RC.sights.openNearby(%s)" % json.dumps(ll(0, 0))); page.wait_for_timeout(600)
    t = page.evaluate("document.getElementById('near-body').innerText")
    check("perto de ti: um sítio para comer e um para ver", "Tasca do Zé" in t and "Castelo da Serra" in t, t)
    page.evaluate("RC.ui.closeAll()")
    page.evaluate("""() => { const now = Date.now(), pts = []; for (let i = 0; i < 100; i++) pts.push([%f + i * 0.0003, %f, Math.round(now / 1000) + i * 5, 40, 20]);
      return Promise.all([RC.db.set('trips', 'tz1', { id: 'tz1', start: now - 3600e3, end: now - 3000e3, km: 3.3, moving: 600, vmax: 88, leanL: 31, leanR: 25, pts: pts }),
        RC.db.set('trips', 'nz1', { id: 'nz1', kind: 'nav', start: now - 3500e3, end: now - 3100e3, km: 3, moving: 500, vmax: 80, pts: [] })]); }""" % (LAT0, LON0))
    open_menu(page); page.wait_for_timeout(300)
    page.click("#btn-layers"); page.wait_for_timeout(300)
    page.click("#btn-layer-ridden"); page.wait_for_timeout(800)
    check("camada 'Por onde já passei' desenha as voltas gravadas", page.evaluate("Object.values(RC.map._layers).filter(l => l.options && l.options.color === '#A78BFA').length") >= 1)
    page.evaluate("RC.map.setZoom(13)"); page.wait_for_timeout(300)
    page.click("#btn-layer-dirt"); page.wait_for_timeout(1200)
    painted = "[...document.querySelectorAll('canvas.leaflet-tile')].some(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; })"
    check("camada 'Estradas de terra' desenha a terra da zona", page.evaluate(painted))
    page.evaluate("RC.map.setZoom(10)"); page.wait_for_timeout(1500)
    check("terra vê-se sem aproximar muito (zoom 10, ~60 km de largura)", page.evaluate(painted))
    page.click("#btn-layer-ridden"); page.click("#btn-layer-dirt"); page.wait_for_timeout(200)
    check("camadas desligam-se", page.evaluate("Object.values(RC.map._layers).filter(l => l.options && ['#A78BFA'].includes(l.options.color)).length") == 0 and not page.evaluate(painted))
    # "As minhas curvas": a mesma curva em duas voltas junta-se (fica a melhor, 2 passagens); a mais inclinada primeiro
    A, B, C = ll(0, 100), ll(0, 110), ll(5000, 5000)
    tr = [{"pts": [[A[0], A[1], 1, 50, 5], [A[0], A[1], 2, 50, 25], [B[0], B[1], 3, 52, 38], [B[0], B[1], 4, 50, 30], [B[0], B[1], 5, 50, 4]]},
          {"pts": [[B[0], B[1], 9, 48, 33], [B[0], B[1], 10, 48, 2], [C[0], C[1], 11, 60, -42], [C[0], C[1], 12, 60, -10]]}]
    bc = page.evaluate("(t) => RC.layers._best(t).map(c => [c.lean, c.dir, c.n])", tr)
    check("as minhas curvas: a mais inclinada primeiro e passagens pela mesma curva juntas", bc == [[42, -1, 1], [38, 1, 2]], bc)
    page.click("#btn-layer-lean"); page.wait_for_timeout(600)
    nl = page.evaluate("document.querySelectorAll('.lean-pin').length")
    page.click("#btn-layer-lean"); page.wait_for_timeout(200)
    check("camada 'As minhas curvas' liga e desliga", page.evaluate("document.querySelectorAll('.lean-pin').length") == 0, nl)
    page.evaluate("RC.settings.leanFrom = 6")
    bc2 = page.evaluate("(t) => RC.layers._best(t).map(c => [c.lean, c.n])", tr)
    page.evaluate("RC.settings.leanFrom = 0")
    check("recomeçar as minhas curvas: o que veio antes não conta", bc2 == [[42, 1], [33, 1]], bc2)
    # "andaste sem a app?" (app Android: reconhecimento de atividade): pergunta ao abrir e guarda no diário
    page.evaluate("""() => { const s = Date.now() - 30 * 3600e3; window.__ridesDone = 0;
      window.RCAndroid = { rides: () => JSON.stringify([{s: s, e: s + 52 * 60e3}, {s: s + 80 * 60e3, e: s + 110 * 60e3}]), ridesDone: () => { window.__ridesDone++; } };
      window.__askP = RC.trips.askRides(); }""")
    page.wait_for_timeout(500)
    qtxt = page.inner_text(".dlg.open") if page.is_visible(".dlg.open") else ""
    answer(page, "37.5"); page.wait_for_timeout(500)
    saved = page.evaluate("RC.db.all('trips').then(l => l.filter(t => t.kind === 'auto').map(t => [Math.round(t.moving / 60), t.km, t.n]))")
    check("andaste sem a app: junta as viagens numa só pergunta e guarda os km de todas", "2 viagens" in qtxt and "1 h 22 min" in qtxt and saved == [[82, 37.5, 2]] and page.evaluate("window.__ridesDone") == 1, (qtxt, saved))
    # app fechada: o Android gravou o GPS; ao abrir guarda a volta e cronometra o percurso com as horas da gravação
    page.evaluate("""([a, b]) => { RC.save('motonav_segments_v1', RC.load('motonav_segments_v1', []).concat([{ id: 'casa', kind: 'pins', name: 'Curvas de casa', pts: [a, b], len: 2000, best: null, last: null, n: 0 }])); RC.segments.reload();
      const line = (t0) => { let s = ''; for (let i = 0; i <= 150; i++) s += (t0 + i * 1000) + ',' + (a[0] + (b[0] - a[0]) * (i - 10) / 100) + ',' + a[1] + ',72.0,5\\n'; return s; };
      const t0 = Date.now() - 20 * 864e5; window.__t0 = t0; window.__done = []; window.__trk = [{ id: t0 + '_c', moto: false, pts: line(t0) }, { id: (t0 + 36e5) + '_m', moto: true, pts: line(t0 + 36e5) }, { id: (t0 + 72e5) + '_c', moto: false, pts: '' }];
      window.RCAndroid = { tracks: () => JSON.stringify(window.__trk), trackDone: (id) => { window.__done.push(id); } };
      RC.state.lastSpeedKmh = 0; RC.trips.askClosed(); }""", [ll(9000, 0), ll(9000, 2000)])
    page.wait_for_timeout(500)
    qtxt = page.inner_text(".dlg.open") if page.is_visible(".dlg.open") else ""
    page.click(".dlg.open .dlg-ok"); page.wait_for_timeout(600)
    got = page.evaluate("RC.segments.results(0).filter(r => r.id === 'casa').map(r => [r.secs, r.avg, r.at < window.__t0 + 864e5])")
    nt = page.evaluate("RC.db.all('trips').then(l => l.filter(t => t.closed).map(t => +t.km.toFixed(1)))")
    check("app fechada: uma pergunta, guarda as voltas e cronometra o percurso", "1 volta" in qtxt and "Foi de mota?" in qtxt and len(got) == 2 and all(95 <= g[0] <= 104 and 68 <= g[1] <= 76 and g[2] for g in got) and nt == [3.0, 3.0] and page.evaluate("window.__done.length") == 3, (qtxt, got, nt))
    page.evaluate("""() => { window.__done = []; RC.trips.askClosed(); }""")
    page.wait_for_timeout(500)
    check("app fechada: a mesma gravação não conta duas vezes", not page.is_visible(".dlg.open") and page.evaluate("RC.segments.results(0).filter(r => r.id === 'casa').length") == 2)
    page.evaluate("""() => { const d = JSON.parse(JSON.stringify(window.__trk.slice(0, 1))), t = Date.now() - 15 * 864e5; d[0].pts = d[0].pts.split('\\n').map(l => l && (+l.split(',')[0] - window.__t0 + t) + l.slice(l.indexOf(','))).join('\\n');
      window.__done = []; window.__trk = d; RC.trips.askClosed(); }""")
    page.wait_for_timeout(500); page.click(".dlg.open .dlg-cancel"); page.wait_for_timeout(400)
    check("app fechada: 'Não' deita fora a gravação", page.evaluate("[window.__done.length, RC.segments.results(0).filter(r => r.id === 'casa').length]") == [1, 2])
    page.evaluate("RC.db.all('trips').then(l => Promise.all(l.filter(t => t.closed).map(t => RC.db.del('trips', t.id))))")
    page.evaluate("RC.save('motonav_segments_v1', RC.load('motonav_segments_v1', []).filter(s => s.id !== 'casa')); RC.save('motonav_segments_res', RC.load('motonav_segments_res', []).filter(s => s.id !== 'casa')); RC.segments.reload()")
    page.evaluate("delete window.RCAndroid")
    page.evaluate("RC.ui.closeAll()")
    open_menu(page); page.wait_for_timeout(300)
    page.click("#btn-stats"); page.wait_for_timeout(800)
    t = page.evaluate("document.getElementById('stats-body').innerText")
    ids = page.evaluate("RC.stats._rides().then(l => l.map(t => t.id))")
    check("resumo do mês: a viagem que coincide com uma volta gravada não conta duas vezes", "tz1" in ids and "nz1" not in ids and "31°" in t and "km" in t, [ids, t])
    page.evaluate("RC.ui.closeAll()")

    # ---------- desvio sem perder a rota, repetir, vento, volta por tempo, diário, fotos, grupo ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.clear()"); page.wait_for_timeout(200)
    def gps(x, y, h=0, s=10):
        p = ll(x, y); page.evaluate("([lat, lon, h, s]) => RC.onPosition({coords: {latitude: lat, longitude: lon, accuracy: 5, speed: s, heading: h}})", [p[0], p[1], h, s])
    gps(0, 0, 0, 0)
    page.evaluate("RC.sights._reset(); RC.sights.onPosition(%s, 40, 0)" % json.dumps(ll(0, 400))); page.wait_for_timeout(400)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("local bonito avisado a ~1 km, com 'Ir'", "Castelo da Serra" in t and "1,1 km" in t and "Ir" in t, t)
    state["mode"] = "base"
    page.evaluate("RC.ui.chooseDest(%s, 'Destino')" % json.dumps(ll(0, 3000))); page.wait_for_timeout(300)
    page.click("#btn-confirm-route"); page.wait_for_timeout(2000)
    if visible_open(page, "#route-choices-sheet"):
        page.evaluate("document.querySelector('#route-choices-list .sheet-opt').click()"); page.wait_for_timeout(500)
    gps(0, 300, 0, 10)
    page.evaluate("RC.nav.detour(%s, 'Castelo da Serra')" % json.dumps(ll(40, 1500))); page.wait_for_timeout(1500)
    r = page.evaluate("(p => p && [p.target.label, !!p.target.resume])(RC.nav.progress())")
    check("desvio: vai ao castelo e guarda a rota original", r == ["Castelo da Serra", True], r)
    gps(40, 1500, 0, 0); page.wait_for_timeout(300)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("desvio: ao chegar pergunta se continua a rota", "Continuar a rota" in t, t)
    gps(0, 1800, 0, 20); page.wait_for_timeout(1500)
    r = page.evaluate("(p => p && [p.target.label, !!p.target.resume])(RC.nav.progress())")
    check("desvio: ao sair dali volta sozinho à rota para o destino", r == ["Destino", False], r)
    page.evaluate("RC.nav.clear()")
    page.evaluate("""([la, lo]) => { const now = Date.now(), pts = []; for (let i = 0; i <= 150; i++) pts.push([la + i * 20 / 111320, lo, Math.round(now / 1000) - 4000 + i * 3, 30]);
      return RC.db.set('trips', 'rp1', { id: 'rp1', start: now - 4000e3, end: now - 3500e3, km: 3, moving: 450, vmax: 50, pts: pts }); }""", [LAT0, LON0])
    page.evaluate("RC.db.get('trips', 'rp1').then(t => RC.trips.detail(t))"); page.wait_for_timeout(500)
    page.click("#btn-tripd-again"); page.wait_for_timeout(2500)
    r = page.evaluate("(p => p && [p.target.label, p.target.mode])(RC.nav.progress())")
    check("Repetir uma volta gravada: navega pelo mesmo trajeto (trace_route do Valhalla)", r and r[0].startswith("Repetir") and state.get("trace", 0) >= 1, [r, state.get("trace")])
    page.evaluate("RC.nav.clear()")
    r = page.evaluate("[RC.plancheck._crossGust({time:[100], wind_gusts_10m:[60], wind_direction_10m:[90]}, 100, 0).lat, RC.plancheck._crossGust({time:[100], wind_gusts_10m:[60], wind_direction_10m:[90]}, 100, 90).lat]")
    check("vento: rajada de lado conta inteira, de frente não conta", abs(r[0] - 60) < 0.01 and abs(r[1]) < 0.01, r)
    page.evaluate("RC.ui.closeAll()"); open_menu(page); page.wait_for_timeout(200); page.click("#btn-open-loop"); page.wait_for_timeout(300)
    page.click("#loop-time-row button[data-min='60']"); page.click("#btn-confirm-loop"); page.wait_for_timeout(5000)
    xs = page.evaluate("[...document.querySelectorAll('#route-choices-list .sheet-opt')].map(b => b.innerText)")
    check("volta pelo tempo: cada opção diz a que horas estás de volta", xs and all("De volta às" in x for x in xs), xs)
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.clear(); RC.clearPreview()")
    page.evaluate("RC.settings.bike = { odo: 10000, odoAt: RC.settings.appKm || 0, items: {}, press: { road: '2,25 / 2,5', dirt: '1,8 / 2,0' } }")
    open_menu(page); page.wait_for_timeout(200); page.click("#btn-bike"); page.wait_for_timeout(400)
    page.evaluate("document.querySelector('.bike-done[data-id=oil]').click()")
    page.evaluate("RC.settings.bike.odo = 14950; RC.manut.open()"); page.wait_for_timeout(300)
    t = page.evaluate("document.getElementById('bike-body').innerText.replace(/[\\u00a0\\u202f]/g, ' ')")
    check("diário da mota: óleo feito aos 10 000 km → aos 14 950 faltam 50 km", "14 950 km" in t and "faltam 50 km" in t, t[:200])
    page.evaluate("RC.ui.closeAll()")
    r = page.evaluate("""(b) => fetch('data:image/jpeg;base64,' + b).then(r => r.blob()).then(bl => RC.photos.add(new File([bl], 'a.jpg', {type: 'image/jpeg'})))
      .then(rec => rec && [rec.lat.toFixed(3), rec.lon.toFixed(3), rec.how, new Date(rec.t).getHours()])""", "/9j/4AAQSkZJRgABAQAAAQABAAD/4QCoRXhpZgAATU0AKgAAAAgAAgEyAAIAAAAUAAAAJoglAAQAAAABAAAAOgAAAAAyMDI2OjEyOjA5IDE0OjMwOjAwAAAEAAEAAgAAAAJOAAAAAAIABQAAAAMAAABwAAMAAgAAAAJXAAAAAAQABQAAAAMAAACIAAAAAAAAACYAAAABAAAAMAAAAAEAAAAAAAAAAQAAAAkAAAABAAAAEgAAAAEAAAAAAAAAAf/bAEMACAYGBwYFCAcHBwkJCAoMFA0MCwsMGRITDxQdGh8eHRocHCAkLicgIiwjHBwoNyksMDE0NDQfJzk9ODI8LjM0Mv/bAEMBCQkJDAsMGA0NGDIhHCEyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMv/AABEIADAAQAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/AI6KKK+aPsAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKAP/Z")
    page.wait_for_timeout(400)
    check("foto: sítio e hora lidos da própria foto (EXIF) e pin no mapa", r == ["38.800", "-9.300", "gps", 14] and page.evaluate("document.querySelectorAll('.photo-pin').length") >= 1, r)
    page.evaluate("document.querySelector('.photo-pin').dispatchEvent(new MouseEvent('click', {bubbles: true}))"); page.wait_for_timeout(400)
    check("foto: tocar no pin abre a foto", visible_open(page, "#photo-sheet"))
    page.evaluate("RC.ui.closeAll(); RC.photos.set(false)")
    page.evaluate("RC.settings.riderName = 'David'; RC.settings.groupTopic = 'rc-g-teste123'")
    open_menu(page); page.wait_for_timeout(200); page.click("#btn-group"); page.wait_for_timeout(300)
    page.evaluate("([la, lo]) => RC.group._onMessage({k:'p', id:'x1', n:'João', lat: la, lon: lo, v: 50, t: Date.now()/1000})", ll(300, 300))
    t = page.evaluate("document.getElementById('group-body').innerText")
    check("grupo: os outros aparecem na lista e no mapa", "João" in t and page.evaluate("document.querySelectorAll('.group-pin').length") == 1, t)
    page.evaluate("RC.ui.closeAll()")
    page.evaluate("(w) => RC.group._onMessage({k:'r', id:'x1', n:'João', label:'Sintra', w: w, t: Date.now()/1000})", [ll(0, 0), ll(0, 1500), ll(0, 3000)])
    page.wait_for_timeout(300)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("grupo: rota recebida só muda se tocares em Seguir", "João enviou a rota para Sintra" in t and "Seguir" in t and not page.evaluate("RC.nav.active()"), t)
    page.evaluate("RC.settings.groupTopic = null; RC.saveSettings()")
    # grupo novo: link com chave e mensagens cifradas (o ntfy.sh não lê posições nem rotas)
    r = page.evaluate("""async () => {
      const posts = []; const f0 = RC.ntfyPost; RC.ntfyPost = (u, b) => { posts.push([u, b]); return Promise.resolve(200); };
      RC.settings.groupTopic = 'rc-g-cifrado'; RC.settings.groupKey = RC.box.key(); RC.state.lastLatLng = [38.8, -9.3];
      RC.group.send({ k: 'a', w: 'pol', lat: 38.8, lon: -9.3, t: 1 });
      await new Promise(r => setTimeout(r, 300)); RC.ntfyPost = f0;
      const dec = await RC.box.open(RC.settings.groupKey, posts[0][1]), other = await RC.box.open(RC.box.key(), posts[0][1]);
      RC.settings.groupTopic = null; delete RC.settings.groupKey; RC.saveSettings();
      return { plain: posts[0][1].indexOf('pol') >= 0, w: dec && dec.w, other };
    }""")
    check("grupo: mensagens cifradas com a chave do link (outra chave não lê)", not r["plain"] and r["w"] == "pol" and r["other"] is None, r)

    # ---------- mapa de fundo, modo noite pelo sol, lista antes de sair, diário editável ----------
    tl = state.get("tiles", [])
    check("mapa de origem: Esri (o mais rápido sem chave), nunca o CARTO (pede chave)", tl and any("World_Street_Map" in u for u in tl) and not any("cartocdn" in u for u in tl), tl[:2])
    r = page.evaluate("""() => { const d = new Date(); RC.settings.theme = 'auto'; RC.applyTheme();
      const t = RC.sun.times(RC.state.lastLatLng || RC.refPoint(), Date.now()), day = Date.now() >= t.rise && Date.now() < t.set;
      return [document.documentElement.getAttribute('data-theme'), day ? 'light' : 'dark']; }""")
    check("tema Auto: claro de dia, escuro depois do pôr do sol", r[0] == r[1], r)
    page.evaluate("RC.settings.checklist = true; RC.manut.begin({ distance: 120000, unpavedM: 3000 }, { dirtWanted: false })"); page.wait_for_timeout(400)
    t = page.evaluate("document.getElementById('check-body').innerText")
    check("lista antes de sair (ligada nas Definições): volta longa com terra inclui o kit de furos", visible_open(page, "#check-sheet") and "Kit de furos" in t, t)
    page.click("#btn-check-ok"); page.wait_for_timeout(200)
    page.evaluate("RC.settings.checklist = false; RC.manut.begin({ distance: 120000, unpavedM: 3000 }, {})"); page.wait_for_timeout(300)
    check("lista antes de sair desligada: não aparece", not visible_open(page, "#check-sheet"))
    page.evaluate("RC.ui.closeAll(); RC.manut.open()"); page.wait_for_timeout(300)
    page.evaluate("document.querySelector('[data-edit=oil]').click()"); page.wait_for_timeout(200)
    page.fill("#bf-last", "12000"); page.fill("#bf-every", "6000")
    page.evaluate("document.querySelector('[data-save=oil]').click()"); page.wait_for_timeout(200)
    t = page.evaluate("document.getElementById('bike-body').innerText.replace(/[\\u00a0\\u202f]/g, ' ')")
    check("diário: corrigir os km do último óleo e o intervalo (12 000 + 6 000 → faltam 3050 km aos 14 950)", "faltam 3050 km" in t, t[:300])
    page.evaluate("RC.ui.closeAll()")

    # ---------- volta: não salta para o fim ao arrancar; desvio cancelável; locais perguntados no início ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.clear()"); page.wait_for_timeout(200)
    check("painéis fechados ficam escondidos e sem sombra (não escurecem o fundo do mapa)",
          page.evaluate("(e => getComputedStyle(e).visibility === 'hidden' && getComputedStyle(e).boxShadow === 'none')(document.getElementById('trip-sheet'))"))
    sq = [ll(0, 0), ll(0, 500), ll(500, 500), ll(500, 0), ll(0, 0)]
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: null, label: 'Volta teste', mode: 'loop' }))", sq); page.wait_for_timeout(800)
    gps(3, 2, 0, 5); page.wait_for_timeout(200)
    r = page.evaluate("(p => [Math.round(p.along), Math.round(p.total)])(RC.nav.progress())")
    check("volta: ao arrancar em casa fica no início (não salta para o fim: faltam 0 m)", r[0] < 100 and r[1] > 1900, r)
    for yy in range(20, 501, 20): gps(3, yy, 0, 13)
    for xx in range(20, 251, 20): gps(xx, 503, 90, 13)
    page.wait_for_timeout(200)
    r = page.evaluate("Math.round(RC.nav.progress().along)")
    check("volta: a seguir a rota avança normalmente", 600 < r < 900, r)
    page.evaluate("RC.nav.detour(%s, 'Castelo da Serra')" % json.dumps(ll(40, 1500))); page.wait_for_timeout(1500)
    page.evaluate("RC.nav.stop()"); page.wait_for_timeout(1500)
    r = page.evaluate("(p => p && [p.target.label, !!p.target.resume])(RC.nav.progress())")
    check("desvio: ✕ cancela só o desvio e volta à volta", r == ["Volta teste", False], r)
    page.evaluate("([la, lo, a0, a1]) => { RC.sights._reset(); RC.sights.begin({ sights: [{ named: true, score: 5, off: 150, detour: 400, anchor: [a0, a1], lat: la, lon: lo, name: 'Castelo da Serra', type: 'historic=castle', along: 300 }] }); }", ll(40, 1500) + ll(0, 1500))
    page.wait_for_timeout(8500)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("no início pergunta se queres passar pelos locais perto da rota (com o desvio)", "Castelo da Serra (+400 m) fica perto" in t, t)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'Sim').click()")
    page.evaluate("RC.sights.onPosition(%s, 30, 0)" % json.dumps(ll(0, 900))); page.wait_for_timeout(1500)
    r = page.evaluate("(p => p && [p.target.label, !!p.target.resume])(RC.nav.progress())")
    check("disseste que sim: perto do local faz o desvio sozinho", r == ["Castelo da Serra", True], r)
    page.evaluate("RC.nav.stop(true)"); page.wait_for_timeout(500)
    check("desvio: 'Terminar' acaba a viagem (não volta à rota)", not page.evaluate("RC.nav.active()"))
    page.evaluate("RC.nav.active() && RC.nav.clear()")
    page.evaluate("RC.ui.closeAll(); RC.requestLoop(RC.state.lastLatLng, 10, 'fast', 60)"); page.wait_for_timeout(6000)
    xs = page.evaluate("[...document.querySelectorAll('#route-choices-list .sheet-opt')].map(b => b.innerText)")
    check("volta por tempo: se nenhuma cabe no tempo, fica a mais curta e avisa", len(xs) == 1 and "Não deu para caber no tempo" in xs[0], xs)
    page.evaluate("RC.ui.closeAll(); RC.clearPreview()")

    # ---------- GPS imperfeito numa volta, caixa negra, Stadia com reserva, inclinómetro pela app ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.clear()"); page.wait_for_timeout(200)
    check("rotas: usa primeiro o Stadia Maps", state.get("stadia_calls", 0) > 0, state.get("stadia_calls"))
    random.seed(3)
    sq = [ll(0, 0), ll(0, 1500), ll(1500, 1500), ll(1500, 0), ll(0, 0)]
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: null, label: 'Volta GPS', mode: 'loop' }))", sq); page.wait_for_timeout(800)
    pts = []
    for (ax, ay), (bx, by) in [((0, 0), (0, 1500)), ((0, 1500), (1500, 1500)), ((1500, 1500), (1500, 0)), ((1500, 0), (0, 0))]:
        for k in range(0, 60):
            t = k / 60
            pts.append((ax + (bx - ax) * t, ay + (by - ay) * t))
    pts.append((0, 0))
    backs, last = 0, None
    for n, (x, y) in enumerate(pts):
        if n % 37 == 5: continue          # buraco de sinal
        nx, ny = x + random.gauss(0, 6), y + random.gauss(0, 6)
        if n == 90: nx, ny = x + 250, y - 200   # um ponto disparatado
        p = ll(nx, ny)
        page.evaluate("([la, lo, a]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: a, speed: 13, heading: null}, timestamp: Date.now()})", [p[0], p[1], random.choice([5, 9, 15, 25])])
        a = page.evaluate("(p => p ? p.along : null)(RC.nav.progress())")
        if a is None: break
        if last is not None and a < last - 120: backs += 1
        last = a
    for _ in range(4):
        p = ll(0, 0); page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 0, heading: null}, timestamp: Date.now()})", [p[0], p[1]])
    page.wait_for_timeout(500)
    ev = page.evaluate("RC.diag._trips().slice(-1)[0].ev.map(e => e[1])")
    check("GPS imperfeito numa volta de 6 km: não anda para trás, não recalcula à toa e dá chegada", backs == 0 and "recalculo" not in ev and ("chegada" in ev or "terminada" in ev), [backs, ev])
    tr = page.evaluate("(t => [t.label, t.route.length > 10, t.fixes.length > 100])(RC.diag._trips().slice(-1)[0])")
    check("caixa negra: guarda a rota e as posições da viagem", tr[0] == "Volta GPS" and tr[1] and tr[2], tr)
    page.evaluate("RC.nav.active() && RC.nav.clear()")
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: c[1], label: 'Reta', mode: 'gpx' }))", [ll(0, 0), ll(0, 3000)]); page.wait_for_timeout(600)
    for yy in list(range(0, 801, 20)) + list(range(780, 400, -20)):
        p = ll(2, yy); page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 9, heading: null}, timestamp: Date.now()})", [p[0], p[1]])
    check("a andar no sentido contrário da rota: avisa", "contrario" in page.evaluate("RC.diag._trips().slice(-1)[0].ev.map(e => e[1])"))
    page.evaluate("RC.nav.active() && RC.nav.clear()")
    state["stadia_off"] = True
    page.evaluate("RC.ui.chooseDest(%s, 'Destino')" % json.dumps(ll(0, 3000))); page.wait_for_timeout(300)
    n0 = len(state.get("valhalla", []))
    page.click("#btn-confirm-route"); page.wait_for_timeout(3000)
    check("Stadia em baixo ou por registar: as rotas vêm do servidor gratuito", len(state.get("valhalla", [])) > n0 and page.evaluate("RC.routingServer()") == "fossgis", page.evaluate("RC.routingServer()"))
    state["stadia_off"] = False
    page.evaluate("RC.ui.closeAll(); RC.clearPreview(); RC.nav.active() && RC.nav.clear()")
    # plano grátis: um 403 das isócronas não pode mandar as rotas para o servidor de reserva
    state["stadia_free"] = True
    page.evaluate("RC._stadiaReset()")
    page.evaluate("RC.valhallaCall('isochrone', {locations: [{lat: %f, lon: %f}], costing: 'motorcycle', contours: [{time: 30}], polygons: true}).catch(() => 0)" % tuple(ll(0, 0))); page.wait_for_timeout(1500)
    s0 = state.get("stadia_calls", 0)
    page.evaluate("RC.ui.chooseDest(%s, 'Destino')" % json.dumps(ll(0, 3000))); page.wait_for_timeout(300)
    page.click("#btn-confirm-route"); page.wait_for_timeout(3000)
    check("Stadia no plano grátis (isócronas recusadas): as rotas continuam a vir do Stadia", state.get("stadia_calls", 0) > s0 and page.evaluate("RC.routingServer()").startswith("stadia"), [page.evaluate("RC.routingServer()"), state.get("stadia_calls", 0) - s0])
    state["stadia_free"] = False
    page.evaluate("RC.ui.closeAll(); RC.clearPreview(); RC.nav.active() && RC.nav.clear()")

    # disseste que não: ao passar perto pergunta outra vez, com "Ir"
    page.evaluate("RC.nav.active() && RC.nav.clear()")
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: c[1], label: 'Reta2', mode: 'gpx' }))", [ll(0, 0), ll(0, 3000)]); page.wait_for_timeout(600)
    page.evaluate("([la, lo, a0, a1]) => { RC.sights._reset(); RC.sights.begin({ sights: [{ named: true, score: 4, off: 900, detour: 2300, anchor: [a0, a1], lat: la, lon: lo, name: 'Miradouro Alto', type: 'tourism=viewpoint', along: 2000 }] }); }", ll(900, 2000) + ll(0, 2000))
    page.wait_for_timeout(8500)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'Não').click()")
    page.evaluate("RC.sights.onPosition(%s, 40, 0)" % json.dumps(ll(0, 1100))); page.wait_for_timeout(300)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("disseste que não: ao passar perto NÃO pergunta outra vez (cada local só uma vez)", "Miradouro Alto" not in t, t)
    # nem na viagem seguinte
    page.evaluate("RC.nav.active() && RC.nav.clear()")
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: c[1], label: 'Reta2b', mode: 'gpx' }))", [ll(0, 0), ll(0, 3000)]); page.wait_for_timeout(600)
    page.evaluate("([la, lo, a0, a1]) => { RC.sights.begin({ sights: [{ named: true, score: 4, off: 900, detour: 2300, anchor: [a0, a1], lat: la, lon: lo, name: 'Miradouro Alto', type: 'tourism=viewpoint', along: 2000 }] }); }", ll(900, 2000) + ll(0, 2000))
    page.wait_for_timeout(8500)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("local já perguntado: na viagem seguinte também não pergunta", "Miradouro Alto" not in t, t)

    # lembrete de pausa: 1 h a andar não pergunta; 2 h a andar sugere a bomba que fica à frente (não a que fica para o lado)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].forEach(b => /Não/.test(b.textContent) && b.click())")
    page.evaluate("RC.nav.active() && RC.nav.clear(); RC.sights._reset(); RC.sights._ride(3600e3)")
    page.evaluate("RC.sights.onPosition(%s, 60, 0)" % json.dumps(ll(1900, -1000))); page.wait_for_timeout(800)
    t1 = page.evaluate("document.getElementById('ask-bar').innerText")
    page.evaluate("RC.sights._reset(); RC.sights._ride(7300e3)")
    page.evaluate("RC.sights.onPosition(%s, 60, 0)" % json.dumps(ll(1900, -1000))); page.wait_for_timeout(800)
    t2 = page.evaluate("document.getElementById('ask-bar').innerText")
    check("pausa: ao fim de 2 h a andar sugere a bomba à frente (com 1 h não)", "Pausa" not in t1 and "Pausa" in t2 and "Repsol Longe" in t2 and "Ir" in t2, [t1, t2])
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].forEach(b => /Não/.test(b.textContent) && b.click()); RC.sights._reset()")

    # cansaço: o LOCK Down deste telemóvel diz que dormiste 4,5 h → numa volta longa a pausa vem ao fim de 1 h 30
    page.evaluate("window.__A = window.RCAndroid; window.RCAndroid = { lockdownSleep: () => JSON.stringify({ horas: 4.5, acordou: Date.now() - 3 * 3600e3 }) }; RC.sights.begin({ duration: 7200, sights: [] }); RC.sights._reset(); RC.sights._ride(5500e3)")
    page.evaluate("RC.sights.onPosition(%s, 60, 0)" % json.dumps(ll(1900, -1000))); page.wait_for_timeout(800)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].forEach(b => /Não/.test(b.textContent) && b.click()); window.RCAndroid = window.__A; if (!window.RCAndroid) delete window.RCAndroid; RC.sights.begin({ duration: 60, sights: [] }); RC.sights._reset()")
    check("cansaço: dormiste pouco (LOCK Down) → lembra a pausa ao fim de 1 h 30", "Pausa" in t and "Repsol Longe" in t, t)

    # ▶ Rever: a volta desenha-se num canvas com os números; Fechar tira tudo
    r = page.evaluate("""async (pts) => {
      const t = { start: Date.now() - 3600e3, pts: pts.map((p, i) => [p[0], p[1], Math.round(Date.now() / 1000) - 3600 + i * 10, 30 + i, i % 2 ? 12 : -8]) };
      const box = RC.replay.open(t); await new Promise(r => setTimeout(r, 1500));
      const cv = box.querySelector('canvas'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let colored = 0; for (let i = 0; i < d.length; i += 4 * 97) if (d[i + 1] > 120 && d[i] < 200 && d[i + 2] < 140) colored++;
      const btn = !!document.getElementById('btn-tripd-play');
      box.querySelector('[data-a=close]').click();
      return { colored, btn, gone: !document.querySelector('.replay'), noPts: !RC.replay.open({ start: 0, pts: [] }) };
    }""", [ll(0, y) for y in range(0, 3001, 100)] + [ll(x, 3000) for x in range(100, 2001, 100)])
    check("rever a volta: desenha o trajeto com a cor da velocidade, botão no detalhe, Fechar tira", r["colored"] > 5 and r["btn"] and r["gone"] and r["noPts"], r)

    # parque de motas: a ~1,5 km do destino mostra o que fica a menos de 400 m dele
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: c[1], label: 'Reta3', mode: 'gpx' }))", [ll(0, 0), ll(0, 3000)]); page.wait_for_timeout(600)
    for yy in range(0, 1801, 30):
        p = ll(0, yy); page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 12, heading: 0}, timestamp: Date.now()})", [p[0], p[1]])
    page.wait_for_timeout(800)
    t = page.evaluate("document.getElementById('ask-bar').innerText")
    check("parque de motas: perto do destino mostra o mais perto, com 'Ir lá'", "Parque de motas" in t and "Ir lá" in t, t)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].forEach(b => /Não/.test(b.textContent) && b.click()); RC.nav.active() && RC.nav.clear(); RC.sights._reset()")
    page.evaluate("RC.nav.active() && RC.nav.clear()")

    # ---------- bomba que falta no OpenStreetMap ----------
    page.evaluate("RC.ui.closeAll()")
    p = ll(700, 700)
    page.evaluate("([la, lo]) => RC.map.fire('contextmenu', { latlng: L.latLng(la, lo) })", p); page.wait_for_timeout(200)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent.includes('Bomba')).click()"); answer(page, "Intermarché")
    r = page.evaluate("([la, lo]) => RC.poi.rowsNear([la, lo], 0).then(rs => rs.filter(x => x.type === 'amenity=fuel' && x.name === 'Intermarché').length)", p)
    check("toque longo no mapa → ⛽ Bomba: fica nas bombas da app (autonomia e pesquisas)", r == 1, r)

    # ---------- nevoeiro e gelo ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.stop && RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(200)
    page.evaluate("RC.state.lastLatLng = %s; RC.requestRoute(%s, %s, 'Nevoeiro', 'fast')" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 0)), json.dumps(ll(3000, 3000))))
    page.wait_for_timeout(3500)
    txt = page.evaluate("document.body.innerText")
    check("opções de rota: 🌫️ nevoeiro no caminho (visibilidade < 1 km à hora em que passas)", "🌫️ Nevoeiro" in txt, txt[-600:])
    page.evaluate("RC.ui.closeAll()")
    n0 = len(page.evaluate("window.__spoken"))
    page.evaluate("""([a, b]) => { const act = RC.nav.active; RC.nav.active = () => true;
      RC.plancheck.begin({ hazards: [{ lat: a[0], lon: a[1], kind: 'fog' }, { lat: b[0], lon: b[1], kind: 'fog' }] });
      RC.plancheck.onPosition([a[0] - 0.01, a[1]]); RC.plancheck.onPosition([a[0] - 0.01, a[1]]); RC.nav.active = act; }""", [ll(0, 9000), ll(0, 9500)])
    sp = page.evaluate("window.__spoken")[n0:]
    check("voz: 'Zona de nevoeiro à frente' uma só vez (zonas seguidas não repetem)", sp.count("Zona de nevoeiro à frente.") == 1, sp)

    # ---------- ⭐ troços ----------
    track = [ll(20000, y) for y in range(0, 2001, 20)]
    page.evaluate("(pts) => RC.segments.pick(pts)", track); page.wait_for_timeout(500)
    for y in (200, 1500):
        page.evaluate("([la, lo]) => RC.map.fire('click', { latlng: L.latLng(la, lo) })", ll(20005, y)); page.wait_for_timeout(200)
    answer(page, "Serra")
    segs = page.evaluate("RC.segments.list()")
    check("⭐ marcar troço: toca no início e no fim da volta no mapa", len(segs) == 1 and segs[0]["name"] == "Serra" and 1200 < segs[0]["len"] < 1400, segs and [segs[0]["name"], segs[0]["len"]])
    n0 = len(page.evaluate("window.__spoken"))
    page.evaluate("(pts) => pts.forEach(p => RC.segments.onPosition(p, 50, 0))", [ll(20000, y) for y in range(150, 1601, 15)])
    sp = page.evaluate("window.__spoken")[n0:]
    s1 = page.evaluate("RC.segments.list()[0]")
    check("⭐ troço cronometrado ao passar e dito por voz", s1["n"] == 1 and s1["best"] is not None and any(t.startswith("Troço Serra") for t in sp), [s1["n"], sp])
    page.evaluate("(pts) => pts.forEach(p => RC.segments.onPosition(p, 50, 180))", [ll(20000, y) for y in range(1600, 149, -15)])
    s1 = page.evaluate("RC.segments.list()[0]")
    check("⭐ troço no sentido contrário conta à parte, como volta", s1["n"] == 1 and s1["rev"]["n"] == 1 and s1["rev"]["best"] is not None, s1)
    # ⏱ rota pré-definida (a volta toda): do início ao fim, guarda tempo, média e máxima para o fim da viagem
    t0 = page.evaluate("Date.now()")
    page.evaluate("(pts) => RC.segments.addCourse(pts, 'Volta da Serra')", [ll(21000, y) for y in range(0, 2001, 20)])
    page.evaluate("(pts) => pts.forEach((p, i) => RC.segments.onPosition(p, i < 60 ? 50 : 83, 0))", [ll(21000, y) for y in range(0, 2001, 15)])
    rr = page.evaluate("(t0) => RC.segments.results(t0)", t0)
    check("⏱ rota pré-definida: conta do início ao fim com média e máxima", len(rr) == 1 and rr[0]["name"] == "Volta da Serra" and rr[0]["max"] == 83 and rr[0]["avg"] > 0, rr)
    # ⏱ cronómetro entre 2 alfinetes (sem rota): começa ao passar no 🟢, acaba no 🏁, por qualquer caminho
    # tocar num sítio → painel do destino → "Começar percurso"; outro → "Continuar"; outro → "Acabar"
    page.evaluate("RC.nav.active() && RC.nav.clear(); RC.ui.closeAll()")
    for p, c in ((ll(22000, 0), "start"), (ll(22000, 1000), "more"), (ll(22300, 2000), "end")):
        page.evaluate("(p) => RC.ui.chooseDest(p, 'Ponto')", p); page.wait_for_timeout(300)
        page.click("#course-btns [data-c=%s]" % c); page.wait_for_timeout(300)
    answer(page, "Subida da Serra")
    hidden = page.evaluate("RC.segments.building()") is False
    t0 = page.evaluate("Date.now()")
    path = [ll(22000, y) for y in range(-300, 1001, 15)] + [ll(22000 + (y - 1000) * 0.3, y) for y in range(1015, 2001, 15)] + [ll(22300, 2050)]
    page.evaluate("(pts) => pts.forEach((p, i) => RC.segments.onPosition(p, i < 40 ? 60 : 91, null))", path)
    rr = page.evaluate("(t0) => RC.segments.results(t0).filter(r => r.name === 'Subida da Serra')", t0)
    cs = page.evaluate("RC.segments.list().filter(s => s.kind === 'pins').map(s => s.name)")
    check("⏱ 2 alfinetes: conta do 🟢 ao 🏁 por qualquer caminho (sem rota), com média, máxima e km", cs == ["Subida da Serra"] and len(rr) == 1 and rr[0]["max"] == 91 and 1.9 < rr[0]["km"] < 2.3 and not page.evaluate("RC.nav.active()") and hidden, [cs, rr, hidden])
    # o caminho de volta: tempo próprio, a começar no 🏁 e a acabar no 🟢; parado no início o relógio não anda
    v = page.evaluate("""async (pts) => { const N = Date.now; let t = N(), on = pts.length - 1; Date.now = () => t; const L0 = RC.lean.value; RC.lean.value = () => -31;
      for (let i = 0; i < 5; i++) { RC.segments.onPosition(pts[on - 2], 0, null); t += 60000; }
      for (let k = on - 2; k >= 0; k--) { RC.segments.onPosition(pts[k], 54, null); t += 1000; }
      Date.now = N; RC.lean.value = L0;
      const s = RC.segments.list().find(s => s.kind === 'pins'), r = RC.segments.results(0).filter(r => r.id === s.id); return { n: s.n, rev: s.rev, last: r[r.length - 1], len: r.length, path: s.path.length }; }""", path)
    check("⏱ caminho de volta: tempo à parte, sem contar o tempo parado no início, com ângulo", v["n"] == 1 and v["rev"]["n"] == 1 and v["len"] == 2 and v["last"]["dir"] == "r" and v["last"]["leanL"] == 31 and 120 < v["last"]["secs"] < 160 and v["last"]["name"] == "Subida da Serra · volta" and v["path"] > 20, v)
    # histórico: tocar no percurso na lista
    page.evaluate("""() => { const s = RC.segments.list().find(s => s.kind === 'pins'), R = RC.load('motonav_segments_res', []), t = Date.now();
      [181, 172, 176, 160].forEach((x, i) => R.push({ id: s.id, name: s.name, at: t - (9 - i) * 864e5, t0: t - (9 - i) * 864e5 - x * 1000, secs: x, avg: 50 + i * 3, max: 80 + i * 4, leanL: 28 + i, leanR: 30 + i * 2, km: 2.1 }));
      RC.save('motonav_segments_res', R); RC.segments.reload(); }""")
    page.evaluate("RC.ui.open('trips-sheet'); RC.trips.renderList()"); page.wait_for_timeout(300)
    page.locator(".seg-open", has_text="Subida da Serra").click(); page.wait_for_timeout(400)
    h = page.evaluate("[document.getElementById('seg-sheet').classList.contains('open'), document.getElementById('seg-dir').innerText, document.querySelectorAll('.seg-pass').length, document.querySelectorAll('#seg-chart circle').length]")
    check("⏱ tocar no percurso abre o histórico com a evolução", h[0] and "Ida · 5×" in h[1] and "Volta · 1×" in h[1] and h[2] == 5 and h[3] == 5, h)
    page.click("#seg-metric [data-m=lean]")
    rd1 = page.inner_text("#seg-chart .seg-read b"); page.click("#seg-dir [data-r='1']"); vt = page.inner_text("#seg-list")
    check("⏱ histórico: ângulo e caminho de volta à parte", rd1 == "36°" and "31° esq" in vt and page.locator(".seg-pass").count() == 1, (rd1, vt))
    page.screenshot(path=os.path.join(OUT, "percurso_hist.png"))
    page.click("#btn-seg-map"); page.wait_for_timeout(700)
    mv = page.evaluate("[document.getElementById('seg-sheet').classList.contains('open'), document.querySelectorAll('.course-tip').length, document.getElementById('search-label').textContent]")
    page.screenshot(path=os.path.join(OUT, "percurso_mapa.png"))
    page.click("#search-chip"); page.wait_for_timeout(300)
    check("⏱ Ver no mapa mostra só esse percurso e ‹ Voltar volta ao histórico", mv[0] is False and mv[1] == 1 and "Subida" in mv[2] and visible_open(page, "#seg-sheet") and page.locator(".course-tip").count() == 0, mv)
    page.evaluate("RC.ui.closeAll()")
    page.evaluate("RC.settings.layerCourses = false")
    nl = page.evaluate("document.getElementById('btn-layer-courses').click(), document.querySelectorAll('.course-tip').length")
    check("⏱ camada mostra os alfinetes com o nome", nl >= 1, nl)
    page.evaluate("document.getElementById('btn-layer-courses').click()")
    page.evaluate("RC.trips.renderList()"); page.wait_for_timeout(300)
    check("⭐ lista de troços em Voltas gravadas", "Serra" in page.evaluate("document.querySelector('#trips-sheet #segs-box').textContent"))

    # ---------- ⭐ o teu caminho ----------
    mine = [ll(0, 0)] + [ll(x, 1500) for x in range(0, 3001, 100)] + [ll(3000, 3000)]
    page.evaluate("(pts) => RC.myRoutes.save('Nevoeiro', pts[pts.length - 1], pts)", mine)
    check("⭐ o teu caminho: guardado para o mesmo destino e partida", page.evaluate("(a) => !!RC.myRoutes.match(a[0], a[1])", [ll(200, 0), ll(3100, 3000)]) and
          not page.evaluate("(a) => !!RC.myRoutes.match(a[0], a[1])", [ll(5000, 0), ll(3000, 3000)]))
    page.evaluate("RC.requestRoute(%s, %s, 'Nevoeiro', 'fast')" % (json.dumps(ll(0, 0)), json.dumps(ll(3000, 3000)))); page.wait_for_timeout(3500)
    titles = page.evaluate("(RC.lastChoices || []).map(c => c.title)")
    check("⭐ o teu caminho aparece como opção extra para esse destino", "⭐ O teu caminho" in titles, titles)
    page.evaluate("RC.ui.closeAll()")

    # ---------- 🏍️ onde está a mota / 🏠 casa ----------
    page.evaluate("RC.myRoutes.park(%s); RC.state.lastLatLng = %s; RC.myRoutes.showBike()" % (json.dumps(ll(50, 50)), json.dumps(ll(0, 0)))); page.wait_for_timeout(300)
    ab = page.inner_text("#ask-bar")
    check("🏍️ onde está a mota: mostra a distância e 'Ir a pé'", "A mota está a" in ab and "Ir a pé" in ab, ab)
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'OK').click()")
    page.evaluate("RC.settings.homeFavId = (RC.favorites.list().find(f => f.name === 'Casa') || {}).id; document.getElementById('btn-home').click()"); page.wait_for_timeout(3000)
    check("🏠 Casa (menu): rota para o favorito 🏠 arranca sozinha", page.evaluate("RC.nav.active()"), page.evaluate("document.getElementById('search-label').textContent"))
    page.evaluate("RC.nav.stop(true)"); page.wait_for_timeout(300)

    # ---------- TomTom: acidentes e estradas cortadas ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(300)
    def feat(cat, pts, fid, frm=""):
        g = {"type": "Point", "coordinates": [pts[0][1], pts[0][0]]} if len(pts) == 1 else {"type": "LineString", "coordinates": [[p[1], p[0]] for p in pts]}
        return {"type": "Feature", "geometry": g, "properties": {"id": fid, "iconCategory": cat, "from": frm, "roadNumbers": []}}
    route = [ll(30000, y) for y in range(0, 3001, 50)]
    incs = [feat(8, [ll(30000, y) for y in (1500, 1530, 1560)], "a", "Rua da Serra"), feat(8, [ll(30000 + x, 1000) for x in (-60, 0, 60)], "b"),
            feat(8, [ll(30000, y) for y in (2200, 2170, 2140)], "c"), feat(1, [ll(30003, 800)], "d")]
    r = page.evaluate("([c, l]) => RC.incidents.onRoute(c, l).map(x => x.id)", [route, incs])
    check("incidentes: só os que estão em cima da rota e no teu sentido (rua que cruza ou sentido contrário não contam)", r == ["d", "a"], r)
    roads = [{"along": 0, "ref": "IC19", "name": ""}]
    side = feat(8, [ll(30012, y) for y in (1500, 1540, 1580, 1620)], "s", "Rua ao lado")
    onic = feat(8, [ll(30000, y) for y in (1500, 1540, 1580, 1620)], "i", "IC19"); onic["properties"]["roadNumbers"] = ["IC 19"]
    r2 = page.evaluate("([c, l, rd]) => RC.incidents.onRoute(c, l, rd).map(x => x.id)", [route, [side, onic], roads])
    check("incidentes: rua ao lado do IC19 não conta; no próprio IC19 conta", r2 == ["i"], r2)
    incs[0]["properties"]["events"] = [{"description": "Estrada fechada devido a acidente"}]
    nm = page.evaluate("([c, l]) => RC.incidents.onRoute(c, l).find(x => x.id === 'a').name", [route, incs])
    check("estrada cortada por causa de um acidente: a app diz porquê", nm == "Estrada cortada por acidente", nm)
    del incs[0]["properties"]["events"]
    state["tt_inc"] = incs
    t = page.evaluate("(c) => RC.incidents.line({coords: c})", route)
    check("opções de rota: ⛔ estrada cortada e 💥 acidente no caminho", t and "⛔" in t and "Serra" in t and "💥" in t, t)
    # na navegação: voz ~2 km antes e pergunta se quer outro caminho
    page.evaluate("RC.state.lastLatLng = %s; RC.requestRoute(%s, %s, 'Teste', 'fast', {auto: true})" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 0)), json.dumps(ll(3000, 3000))))
    page.wait_for_timeout(3000)
    co = page.evaluate("RC.nav.active() ? RC.nav.progress().coords : null")
    check("rota de teste arrancou", bool(co))
    if co:
        cum = page.evaluate("RC.nav.progress().cum")
        k = next(i for i, c in enumerate(cum) if c >= 900)
        state["tt_inc"] = [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[p[1], p[0]] for p in co[k:k + 4]]},
                            "properties": {"id": "z", "iconCategory": 8, "from": "Rua do Teste", "roadNumbers": []}}]
        n0 = len(page.evaluate("window.__spoken"))
        page.evaluate("RC.incidents.begin(false)"); page.wait_for_timeout(4800)
        page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 10, heading: null}})", co[1]); page.wait_for_timeout(300)
        sp = page.evaluate("window.__spoken")[n0:]
        ab = page.inner_text("#ask-bar")
        check("navegação: 'Estrada cortada à frente' por voz e pergunta 'Outro caminho'", any("Estrada cortada à frente" in x for x in sp) and "Outro caminho" in ab, [sp, ab])
        nv = len(state.get("valhalla", []))
        page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'Outro caminho').click()"); page.wait_for_timeout(1500)
        vq = state.get("valhalla", [])[nv:]
        check("outro caminho: pede uma rota que foge à estrada cortada", any(q.get("exclude_polygons") for q in vq), len(vq))
        # limites de velocidade da TomTom ao longo da rota
        check("limites da TomTom pedidos ao começar a rota", page.evaluate("RC.speedLimit._tt()") > 0 and any("snapToRoads" in u for u in state.get("tt", [])), page.evaluate("RC.speedLimit._tt()"))
        co = page.evaluate("RC.nav.progress().coords")
        page.evaluate("([a, b]) => RC.speedLimit.onPosition(a, 30, RC.bearingOf(a, b))", [co[5], co[6]])
        check("limite da TomTom onde o OpenStreetMap não tem (70)", page.evaluate("RC.state.limit") == 70, page.evaluate("RC.state.limit"))

        # ---------- caminho mais rápido com trânsito ----------
        state["tt_jam"] = 2400; state["tt_fast"] = 300  # 40 min de carro → de mota conta ~40%
        n0 = len(page.evaluate("window.__spoken"))
        page.evaluate("RC.traffic.begin(false)"); page.wait_for_timeout(4500)
        jm = page.evaluate("RC.traffic._jams()")
        if jm:
            n1 = len(page.evaluate("window.__spoken"))
            page.evaluate("(f) => { const keep = RC.nav.progress; RC.nav.progress = () => Object.assign(keep(), {along: f - 1000}); RC.traffic.onPosition(); RC.traffic.onPosition(); RC.nav.progress = keep; }", jm[0]["from"])
            sj = [x for x in page.evaluate("window.__spoken")[n1:] if "Trânsito daqui" in x]
            check("trânsito: ao chegar perto da fila avisa (uma vez) com a distância e o tamanho", len(sj) == 1 and "fila" in sj[0], sj)
        ab = page.inner_text("#ask-bar")
        check("trânsito: fila grande → pergunta 'Caminho X min mais rápido'", "mais rápido" in ab and "Ir" in ab, ab)
        if "Ir" in ab:
            page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'Ir').click()"); page.wait_for_timeout(2500)
            sp = page.evaluate("window.__spoken")[n0:]
            check("'Ir' → muda para o caminho mais rápido sem parar a viagem", page.evaluate("RC.nav.active()") and any("caminho mais rápido" in x for x in sp), sp)
        state["tt_jam"] = None
        page.evaluate("RC.nav.stop(true)"); page.wait_for_timeout(300)

    # orçamento diário: nunca passa do limite e pára quando a TomTom diz que chega
    nt = len(state.get("tt", []))
    page.evaluate("localStorage.setItem('motonav_tomtom_v1', JSON.stringify({day: (d => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate())(new Date()), n: 1000}))")
    r1 = page.evaluate("RC.tomtom.get('https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=0,0,1,1')")
    check("TomTom: com 1000 pedidos hoje neste telemóvel, não pede mais (e nada falha)", r1 is None and len(state.get("tt", [])) == nt)
    page.evaluate("localStorage.removeItem('motonav_tomtom_v1')"); state["tt_limit"] = True
    page.evaluate("RC.tomtom.get('https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=0,0,1,1')"); nt = len(state.get("tt", []))
    page.evaluate("RC.tomtom.get('https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=0,0,1,1')")
    check("TomTom: 'chega por hoje' (403) → pára de pedir durante 2 h", len(state.get("tt", [])) == nt)
    state["tt_limit"] = False; page.evaluate("localStorage.removeItem('motonav_tomtom_v1')")

    # ---------- Stadia: até onde chego, mapa Terra, relevo de reserva ----------
    page.evaluate("RC.state.lastLatLng = %s; RC.reach.show(30)" % json.dumps(ll(0, 0))); page.wait_for_timeout(1200)
    ab = page.inner_text("#ask-bar")
    check("🧭 até onde chego em 30 min: zona no mapa", "30 min" in ab and state.get("iso") == [{"time": 30}], [ab, state.get("iso")])
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'OK').click()")
    page.evaluate("RC.settings.fuelAvg = 4; RC.settings.tankL = 13; RC.fuel.refuel(); RC.reach.show('fuel')"); page.wait_for_timeout(1200)
    check("🧭 até onde chego com o depósito (autonomia − 10%)", state.get("iso") == [{"distance": 200}], state.get("iso"))
    page.evaluate("[...document.querySelectorAll('#ask-bar button')].find(b => b.textContent === 'OK')?.click()")
    nt = len([u for u in state.get("tiles", []) if "stadiamaps" in u])
    page.evaluate("RC.setMapStyle('outdoors')"); page.wait_for_timeout(1500)
    check("mapa 'Terra' (Stadia Outdoors) carrega e os mapas guardados continuam a ser os do Esri",
          len([u for u in state.get("tiles", []) if "stadiamaps" in u]) > nt and "arcgis" in page.evaluate("RC.tileUrl(10, 1, 1)"))
    page.evaluate("RC.setMapStyle('esri')")
    state["stadia_off"] = True
    page.evaluate("(c) => RC.grade.setRoute(c)", route); page.wait_for_timeout(1500)
    check("relevo: se o Stadia falhar, vem do Open-Meteo", page.evaluate("RC.grade.profile() && RC.grade.profile().src") == "open-meteo")
    state["stadia_off"] = False

    # ---------- pesquisa TomTom, polícia, saídas, mapa Terra, locais bonitos ----------
    r = page.evaluate("RC.poi.searchText('Intermarché Terrugem').then(l => l.map(x => x.name))")
    check("pesquisa: a TomTom encontra lojas que o OpenStreetMap não tem", r and r[0] == "Intermarché Terrugem", r)
    page.evaluate("localStorage.setItem('motonav_tomtom_v1', JSON.stringify({day: 'x', n: 0, off: {search: Date.now() + 3600e3}}))")
    nt = len(state.get("tt", []))
    page.evaluate("RC.tomtom.get('https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=0,0,1,1')")
    check("TomTom: um serviço parado (pesquisa) não pára os outros (trânsito)", len(state.get("tt", [])) == nt + 1)
    page.evaluate("localStorage.removeItem('motonav_tomtom_v1')")
    # polícia
    page.evaluate("RC.state.lastLatLng = %s; RC.state.lastSpeedKmh = 40; RC.state.lastGoodHeading = 0; document.getElementById('btn-police').click()" % json.dumps(ll(0, 0)))
    check("👮 Polícia aqui (menu): marcada", len(page.evaluate("RC.police.list()")) == 1)
    page.evaluate("RC.group._onMessage({k: 'a', w: 'pol', id: 'amigo', n: 'Rui', lat: %f, lon: %f, hd: 0, t: Math.round(Date.now() / 1000)})" % tuple(ll(0, 2000)))
    check("👮 aviso do grupo aparece no mapa", len(page.evaluate("RC.police.list()")) == 2)
    n0 = len(page.evaluate("window.__spoken"))
    page.evaluate("RC.police.onPosition(%s, 50, 0)" % json.dumps(ll(0, 1300)))
    sp = page.evaluate("window.__spoken")[n0:]
    check("👮 voz 'Polícia reportada à frente' quando está à frente e no teu sentido", any("Polícia reportada à frente" in x for x in sp), sp)
    page.evaluate("RC.police.onPosition(%s, 50, 180)" % json.dumps(ll(0, 2600)))
    check("👮 não repete o mesmo aviso", sum("Polícia" in x for x in page.evaluate("window.__spoken")[n0:]) == 1)
    page.evaluate("localStorage.removeItem('motonav_police_v1')")
    # ---------- comandos de voz ----------
    km = page.evaluate("[['Leva-me à gasolina'], ['quanto falta'], ['Casa'], ['vou tomar um café'], ['Polícia'], ['cancelar a viagem'], ['olá']].map(l => RC.voiceCmd._match(l))")
    check("comandos de voz: reconhece as palavras", km == ["fuel", "left", "home", "cafe", "police", "cancel", None], km)
    km = page.evaluate("[['atestei'], ['já abasteci'], ['leva-me ao supermercado'], ['como está o trânsito'], ['quanto tempo de trânsito falta'], ['vamos atestar']].map(l => RC.voiceCmd._match(l))")
    check("comandos de voz: atestei, supermercado e trânsito", km == ["refuel", "refuel", "market", "traffic", "traffic", "fuel"], km)
    rq = page.evaluate("""[
      'quero a rota mais rápida sem portagens para o Forum Sintra', 'encontra-me uma rota circular de off-road', 'leva-me a Sintra pelas curvas',
      'faz-me uma volta com curvas de uma hora e meia', 'Leva-me à gasolina', 'leva-me para casa', 'quero voltar para casa'].map(t => RC.voiceCmd._route(t))""")
    check("voz: pedido de rota com estilo, portagens e destino", rq[0] == {"loop": False, "mode": "fast", "toll": "without", "dest": "Forum Sintra"} and rq[2]["mode"] == "curvy" and rq[2]["dest"] == "Sintra", rq[:3])
    check("voz: volta circular de terra / com curvas por tempo", rq[1]["loop"] and rq[1]["style"] == "dirt" and rq[3]["style"] == "curvy" and rq[3]["min"] == 90, rq[1:4])
    rq2 = page.evaluate("['como chego ao Cabo da Roca', 'vamos ao Forum Sintra', 'destino Ericeira sem portagens'].map(t => RC.voiceCmd._route(t))")
    check("voz: outras formas de pedir a rota", [x and x["dest"] for x in rq2] == ["Cabo da Roca", "Forum Sintra", "Ericeira"] and rq2[2]["toll"] == "without", rq2)
    rq3 = page.evaluate("['rota mais rápido para Sintra', 'leva-me o mais depressa possível à Ericeira'].map(t => RC.voiceCmd._route(t))")
    check("voz: 'mais rápido' / 'mais depressa' → a mais rápida", [x and (x["mode"], x["dest"], x["toll"]) for x in rq3] == [("fast", "Sintra", None), ("fast", "Ericeira", None)], rq3)
    page.evaluate("RC.settings.tollPref = 'with'; RC.state.lastLatLng = RC.state.lastLatLng || %s; RC.favorites.add('Ponto Voz', %s); RC.voiceCmd.run(['rota para Ponto Voz'])" % (json.dumps(ll(0, 0)), json.dumps(ll(0, 3000))))
    page.wait_for_timeout(300)
    check("voz: sem falar de portagens é sem portagens (só nesta viagem)", page.evaluate("RC.settings.tollPref") == "without" and page.evaluate("RC.tollAfterTrip") == "with")
    page.wait_for_timeout(2500); page.evaluate("RC.nav.active() && RC.nav.stop(true); RC.ui.closeAll()"); page.wait_for_timeout(300)
    check("voz: no fim da viagem volta o que está nas Definições", page.evaluate("RC.settings.tollPref") == "with" and not page.evaluate("RC.tollAfterTrip"), page.evaluate("[RC.settings.tollPref, RC.tollAfterTrip]"))
    page.evaluate("RC.settings.tollPref = 'without'; RC.tollAfterTrip = null")
    page.evaluate("RC.diag.voz('pedido do Cardo'); RC.diag.voz('ouvi: [\\'gasolina\\']')")
    check("voz: os passos ficam no registo do relatório", len(page.evaluate("RC.diag._voz()")) >= 2 and "pedido do Cardo" in page.evaluate("RC.diag._voz()")[-2], page.evaluate("RC.diag._voz()"))
    check("voz: 'abrir mapa' é da Rota Curva (não vai para a Google)", page.evaluate("['abrir mapa', 'abre a app'].map(t => RC.voiceCmd._match([t]))") == ["map", "map"])
    check("voz: 'leva-me à gasolina' e 'para casa' continuam a ser os comandos curtos", rq[4] is None and rq[5] is None and rq[6] is None, rq[4:])
    n0 = len(page.evaluate("window.__spoken"))
    page.evaluate("RC.voiceCmd.run(['atestei']); RC.voiceCmd.run(['trânsito'])")
    sp = page.evaluate("window.__spoken")[n0:]
    check("'atestei' zera o tanque e 'trânsito' responde por voz", any("Depósito cheio" in x for x in sp) and any("Não há nenhuma rota" in x for x in sp), sp)
    n0 = len(page.evaluate("window.__spoken"))
    page.evaluate("RC.voiceCmd.run(['quanto falta']); RC.voiceCmd.run(['banana'])")
    sp = page.evaluate("window.__spoken")[n0:]
    check("comandos de voz: responde sempre por voz (sem rota / não percebi)", any("Não há nenhuma rota" in x for x in sp) and any("Não percebi" in x for x in sp), sp)
    page.evaluate("window.__asst = 0; window.RCAndroid = { assistant: () => window.__asst++ }; RC.voiceCmd.run(['liga à minha mãe']); RC.voiceCmd.run(['Ok Google'])")
    page.wait_for_timeout(1900)
    sp = page.evaluate("window.__spoken")[n0:]
    check("comandos de voz: o que não é para a Rota Curva (ou 'Google') passa ao assistente da Google", page.evaluate("window.__asst") == 2 and any("Passo ao Google" in x for x in sp), (page.evaluate("window.__asst"), sp))
    page.evaluate("delete window.RCAndroid")
    np0 = len(page.evaluate("RC.police.list()"))
    page.evaluate("RC.state.lastLatLng = %s; RC.voiceCmd.run(['polícia aqui'])" % json.dumps(ll(6000, 6000)))
    check("comando de voz 'polícia' marca polícia", len(page.evaluate("RC.police.list()")) == np0 + 1)
    page.evaluate("localStorage.removeItem('motonav_police_v1')")
    page.evaluate("window.__heard = 0; window.__keepListen = RC.voiceCmd.listen; RC.voiceCmd.listen = () => { window.__heard++; }; 0")
    bb = page.locator(".hud-bottom").bounding_box()
    page.mouse.move(bb["x"] + bb["width"] / 2, bb["y"] + bb["height"] / 2); page.mouse.down(); page.wait_for_timeout(800); page.mouse.up(); page.wait_for_timeout(200)
    menu_open = page.evaluate("document.getElementById('trip-sheet').classList.contains('open')")
    check("manter o dedo no painel dos números → ouve (e não abre o menu)", page.evaluate("window.__heard") == 1 and not menu_open, [page.evaluate("window.__heard"), menu_open])
    page.evaluate("RC.voiceCmd.listen = window.__keepListen; RC.ui.closeAll()")
    page.evaluate("window.__yes = 0; window.__no = 0; RC.ask('Castelo · +2 km', [['Ir', () => window.__yes++], ['Não', () => window.__no++]], 20000); RC.voiceCmd.run(['sim'])")
    page.evaluate("RC.ask('Castelo · +2 km', [['Ir', () => window.__yes++], ['Não', () => window.__no++]], 20000); RC.voiceCmd.run(['não obrigado'])")
    page.evaluate("RC.ask('Castelo · +2 km', [['Ir', () => window.__yes++], ['Não', () => window.__no++]], 20000); RC.voiceCmd.run(['sim eu acho que talvez amanhã'])")
    yn = page.evaluate("[window.__yes, window.__no]")
    check("comando de voz: 'sim' aceita e 'não' recusa o ponto bonito (e uma frase comprida não conta)", yn == [1, 1], yn)
    page.evaluate("document.getElementById('ask-bar').classList.remove('show'); RC.nav.active() && RC.nav.stop(true)")
    # saída com número e destino (Valhalla e OSRM)
    ph = page.evaluate("RC.turns.phrase({maneuver: {type: 'off ramp', modifier: 'slight right'}, exits: '7', destinations: 'Sintra'})")
    check("saída: 'Apanha a saída 7 à direita, em direção a Sintra'", ph and ph["say"] == "Apanha a saída 7 à direita, em direção a Sintra", ph)
    # viagem de terra: mapa Terra sozinho, e volta ao normal no fim
    page.evaluate("RC.settings.mapStyle = 'esri'; RC.setMapStyle('esri')")
    page.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: c[1], label: 'Terra', mode: 'offroad', dirtWanted: true }))", [ll(0, 0), ll(0, 3000)])
    page.wait_for_timeout(1500)
    st1 = page.evaluate("document.querySelector('.leaflet-tile-pane img') ? [...document.querySelectorAll('.leaflet-tile-pane img')].some(i => i.src.includes('stadiamaps')) : null")
    page.evaluate("RC.nav.stop(true)"); page.wait_for_timeout(800)
    st2 = page.evaluate("[...document.querySelectorAll('.leaflet-tile-pane img')].some(i => i.src.includes('arcgis'))")
    check("viagem de terra: mapa 'Terra' sozinho e volta ao teu mapa no fim", st1 and st2, [st1, st2])

    # ---------- bateria ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(300)
    page.evaluate("""() => { const c = []; for (let i = 0; i <= 900; i++) c.push([%f + i * 20 / 111320, %f]);
      return RC.candidateFromCoords(c).then(cand => RC.nav.start(cand, { dest: c[c.length - 1], label: 'Bateria', mode: 'gpx' })); }""" % (LAT0, LON0 + 0.3))
    page.wait_for_timeout(800)
    r = page.evaluate("""() => { const c = RC.nav.progress().coords; let n = 0; const f = RC.followLatLng; RC.followLatLng = function () { n++; return f.apply(this, arguments); };
      RC.follow.on = true;
      for (let i = 0; i < 400; i += 2) RC.onPosition({ coords: { latitude: c[i][0], longitude: c[i][1], accuracy: 5, speed: 16, heading: 0 }, timestamp: Date.now() });
      const moving = n; n = 0;
      for (let i = 0; i < 30; i++) RC.onPosition({ coords: { latitude: c[400][0] + (i % 2) * 0.000005, longitude: c[400][1], accuracy: 5, speed: 0, heading: null }, timestamp: Date.now() });
      const still = n; n = 0; RC.appHidden = true;
      for (let i = 402; i < 600; i += 2) RC.onPosition({ coords: { latitude: c[i][0], longitude: c[i][1], accuracy: 5, speed: 16, heading: 0 }, timestamp: Date.now() });
      const hid = n; RC.appHidden = false; RC.onPosition({ coords: { latitude: c[602][0], longitude: c[602][1], accuracy: 5, speed: 16, heading: 0 }, timestamp: Date.now() });
      RC.followLatLng = f;
      let pts = 0, lines = 0; RC.map.eachLayer(l => { if (l.options && l.options.color === '#6B7378' && l.getLatLngs) { lines++; pts += l.getLatLngs().length; } });
      return { moving, still, hid, lines, pts, idx: RC.nav.progress().along }; }""")
    check("bateria: o mapa segue a andar, não se redesenha parado (GPS a tremer) nem sem ecrã", r["moving"] >= 150 and r["still"] <= 2 and r["hid"] == 0, r)
    check("bateria: a parte feita da rota é desenhada aos pedaços e apanha o que se andou sem ecrã", r["lines"] >= 4 and r["pts"] >= 600, r)
    page.evaluate("RC.nav.stop(true)"); page.wait_for_timeout(300)
    page.evaluate("RC.power._set(Date.now() - 6 * 60000)")
    check("bateria (navegador): parado há 6 min sem rota, o ecrã pode apagar-se", page.evaluate("RC.power.wanted()") is False)
    page.evaluate("RC.power._set(Date.now())")

    # ---------- favoritos: Casa à escolha e ordem ----------
    page.evaluate("RC.ui.closeAll(); RC.settings.homeFavId = null; RC.favorites.add('Casa de Barcarena', %s); RC.favorites.add('Casa dos pais', %s)" % (json.dumps(ll(500, 500)), json.dumps(ll(900, 900))))
    page.evaluate("RC.favorites.list().forEach(f => { if (/Casa/.test(f.name)) f.icon = '🏠'; })")
    check("Casa: com duas casas nos favoritos, não adivinha", page.evaluate("RC.favorites.home()") is None)
    page.evaluate("document.getElementById('btn-home').click()"); page.wait_for_timeout(400)
    check("Casa: sem casa escolhida, abre os favoritos para escolher", page.evaluate("document.getElementById('fav-sheet').classList.contains('open')"))
    page.evaluate("[...document.querySelectorAll('#fav-list .nm')].find(e => e.textContent.includes('Barcarena')).click()"); page.wait_for_timeout(2500)
    check("Casa: tocar num favorito escolhe-o como Casa e vai para lá", page.evaluate("RC.favorites.home() && RC.favorites.home().name") == "Casa de Barcarena" and page.evaluate("RC.nav.active() || document.getElementById('route-choices-sheet') !== null"))
    page.evaluate("RC.nav.active() && RC.nav.stop(true); RC.ui.closeAll(); RC.ui.open('fav-sheet')"); page.wait_for_timeout(300)
    names0 = page.evaluate("RC.favorites.list().map(f => f.name)")
    page.evaluate("[...document.querySelectorAll('#fav-list .fav-list-item')].find(r => r.textContent.includes('pais')).querySelector('.fav-sym').click()"); page.wait_for_timeout(200)
    page.evaluate("[...document.querySelectorAll('.fav-more button')].find(b => b.textContent.includes('Subir')).click()"); page.wait_for_timeout(200)
    names1 = page.evaluate("RC.favorites.list().map(f => f.name)")
    i0, i1 = names0.index("Casa dos pais"), names1.index("Casa dos pais")
    check("favoritos: ↑ Subir muda a ordem e o painel fica aberto", i1 == i0 - 1 and page.evaluate("document.querySelectorAll('.fav-more').length") == 1, [names0, names1])
    page.evaluate("[...document.querySelectorAll('.fav-more button')].find(b => b.textContent.includes('Subir')).click()"); page.wait_for_timeout(200)
    check("favoritos: subir duas vezes seguidas", page.evaluate("RC.favorites.list().map(f => f.name)").index("Casa dos pais") == max(0, i0 - 2))
    page.evaluate("[...document.querySelectorAll('.fav-more button')].find(b => b.textContent === '🏠 Casa').click()"); page.wait_for_timeout(200)
    check("favoritos: '🏠 Casa' muda a Casa", page.evaluate("RC.favorites.home().name") == "Casa dos pais")
    page.evaluate("RC.favorites.list().forEach(f => { if (['💼', '🎓', '🏫', '🏢'].includes(RC.favIcon(f))) f.icon = '★'; })")
    page.evaluate("RC.ui.closeAll(); RC.settings.workFavId = null; document.getElementById('btn-work').click()"); page.wait_for_timeout(400)
    page.evaluate("[...document.querySelectorAll('#fav-list .nm')].find(e => e.textContent.includes('Barcarena')).click()"); page.wait_for_timeout(2500)
    check("💼 Trabalho/Escola: escolhes nos favoritos e vai para lá", page.evaluate("RC.favorites.slot('work') && RC.favorites.slot('work').name") == "Casa de Barcarena")
    page.evaluate("RC.nav.active() && RC.nav.stop(true)")
    # tempo pelo teu costume num percurso que repetes
    f1 = page.evaluate("RC.eta.routeFactor(%s, %s)" % (json.dumps(ll(0, 0)), json.dumps(ll(3000, 3000))))
    page.evaluate("RC.eta.recordRoute(%s, %s, 1200, 1500); RC.eta.recordRoute(%s, %s, 1200, 1500)" % (json.dumps(ll(0, 0)), json.dumps(ll(3000, 3000)), json.dumps(ll(100, 0)), json.dumps(ll(3000, 3050))))
    f2 = page.evaluate("RC.eta.routeFactor(%s, %s)" % (json.dumps(ll(50, 0)), json.dumps(ll(3000, 3000))))
    check("tempo da rota: aprende quanto costumas demorar nesse percurso (2 viagens 25% mais lentas → +15%)", f1 == 1 and abs(f2 - 1.15) < 0.01, [f1, f2])
    page.evaluate("RC.ui.closeAll()")

    # ---------- recálculo que não insiste; grupo "Ir"; o teu caminho a meio ----------
    page.evaluate("RC.ui.closeAll(); RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(300)
    page.evaluate("(c) => RC.candidateFromCoords(c).then(cand => RC.nav.start(cand, { dest: c[c.length - 1], label: 'Recalc', mode: 'fast' }))", [ll(40000, y) for y in range(0, 4001, 50)])
    page.wait_for_timeout(800)
    for y in range(0, 801, 40):
        page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 12, heading: 0}, timestamp: Date.now()})", ll(40000, y))
    nv = len(state.get("valhalla", []))
    for x in range(20, 401, 30):
        page.evaluate("([la, lo]) => RC.onPosition({coords: {latitude: la, longitude: lo, accuracy: 5, speed: 12, heading: 90}, timestamp: Date.now()})", ll(40000 + x, 800))
        page.wait_for_timeout(60)
    page.wait_for_timeout(1500)
    vq = state.get("valhalla", [])[nv:]
    q = vq[0] if vq else {}
    hd = (q.get("locations") or [{}])[0].get("heading")
    check("recálculo: sai no sentido em que vais e não volta à estrada que recusaste", hd is not None and abs(hd - 90) <= 5 and bool(q.get("exclude_polygons")), [hd, bool(q.get("exclude_polygons")), len(vq)])
    page.evaluate("RC.nav.active() && RC.nav.stop(true)"); page.wait_for_timeout(300)
    # grupo: Ir ter com alguém
    page.evaluate("RC.settings.groupTopic = RC.settings.groupTopic || 'rc-teste'; RC.state.lastLatLng = %s" % json.dumps(ll(0, 0)))
    page.evaluate("RC.group._onMessage({k: 'p', id: 'rui', n: 'Rui', lat: %f, lon: %f, v: 0, t: Math.round(Date.now() / 1000)})" % tuple(ll(2000, 2500)))
    page.evaluate("RC.ui.closeAll(); document.getElementById('btn-group').click()"); page.wait_for_timeout(400)
    has = page.evaluate("!!document.querySelector('.group-go[data-id=\"rui\"]')")
    if has:
        page.evaluate("document.querySelector('.group-go[data-id=\"rui\"]').click()"); page.wait_for_timeout(3000)
    gi = page.evaluate("[RC.nav.active(), RC.nav.active() && RC.nav.progress().target.follow, document.getElementById('search-label').textContent, !!(RC.lastChoices && RC.lastChoices.length)]")
    check("grupo: '🧭 Ir' faz a rota até essa pessoa", has and gi[1] == "rui", gi)
    page.evaluate("RC.nav.active() && RC.nav.stop(true); RC.ui.closeAll()"); page.wait_for_timeout(300)
    # o teu caminho: partindo de um ponto por onde ele passa
    m = page.evaluate("(a) => { const r = RC.myRoutes.match(a[0], a[1]); return r && [r.pts.length, r.pts[0]]; }", [ll(1500, 1510), ll(3000, 3000)])
    check("⭐ o teu caminho: também serve se partires de um ponto por onde ele passa", m and abs(m[1][0] - ll(1500, 1510)[0]) < 1e-6, m)

    # (contexto à parte)
    ctx2 = browser.new_context(viewport={"width": 412, "height": 860}, service_workers="block")
    ctx2.add_init_script(INIT.replace("%LAT0%", str(LAT0)).replace("%LON0%", str(LON0)))
    ctx2.add_init_script("""window.__calls = []; window.RCAndroid = { versionCode: () => 1, speak: (t, u, r) => __calls.push(['speak', t, u]), stopSpeech: () => __calls.push(['stop']),
      ride: (t, x) => __calls.push(['ride', t, x]), rideIcon: (p) => __calls.push(['icon', p]), rideStop: () => __calls.push(['rideStop']), share: (a, b, c) => __calls.push(['share', a, b, c]),
      openUrl: (u) => __calls.push(['open', u]), saveFile: (n, t, m) => { __calls.push(['save', n, m]); return true; },
      motion: (on) => __calls.push(['motion', on]), keepScreen: (on) => __calls.push(['screen', on]), versionName: () => '1.3', canOverlay: () => true, askOverlay: () => 0, overlayTest: () => 0 };
      navigator.geolocation.watchPosition = () => { window.__webgps = true; return 1; };""")
    ctx2.route("**/*", handle)
    p2 = ctx2.new_page(); errs2 = []
    p2.on("pageerror", lambda e: errs2.append(str(e)))
    p2.goto("https://app.test/index.html"); p2.wait_for_timeout(2500)
    # ---------- dentro da app Android (ponte RCAndroid simulada) ----------
    check("app Android: o GPS vem do Android (o do navegador não liga)", p2.evaluate("[RC.native, !!window.__webgps]") == [True, False])
    p2.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 12, heading: 0}})" % (LAT0, LON0))
    p2.evaluate("RC.speak('Olá', {urgent: true}); RC.download('a.gpx', '<gpx/>', 'application/gpx+xml'); navigator.share({title: 'T', text: 'x', url: 'https://u'})")
    p2.evaluate("RC.androidApp._tick()")
    p2.evaluate("RC.settings.leanOn = true; document.querySelector('#lean-seg [data-v=on]').click()"); p2.wait_for_timeout(200)
    p2.evaluate("RC.state.lastSpeedKmh = 54; new Promise(r => { let i = 0; const t = setInterval(() => { RC.lean.native(0, 0, 9.81, 30, 0, 0); if (++i > 40) { clearInterval(t); r(); } }, 50); })"); p2.wait_for_timeout(300)
    check("app Android: inclinómetro com os sensores da app (o WebView não dá o giroscópio)", p2.evaluate("Math.abs(RC.lean.value()) > 20") and ["motion", True] in p2.evaluate("__calls"), p2.evaluate("RC.lean.value()"))
    p2.evaluate("new Promise(r => { let i = 0; const t = setInterval(() => { RC.lean.native(0, 0, 9.81, 250, 0, 0); if (++i > 6) { clearInterval(t); r(); } }, 50); })")
    sp = p2.evaluate("[RC.lean.value(), RC.lean.now()]")
    check("inclinómetro: um pico de 0,3 s (vibração, guiador) não conta como ângulo máximo", abs(sp[0]) < 42 and abs(sp[1]) <= 51, sp)
    calls = p2.evaluate("__calls")
    kinds = [c[0] for c in calls]
    check("app Android: voz do Android, ficheiros em Transferências, partilha e notificação fixa ao andar",
          ["speak", "Olá", True] in calls and "save" in kinds and "share" in kinds and "ride" in kinds and not errs2, [calls, errs2])
    # ícone vivo da notificação: sem rota a velocidade, a navegar a seta da próxima viragem (PNG branco)
    ics = [c[1] for c in calls if c[0] == "icon"]
    check("notificação: ícone pequeno vivo (PNG) antes da notificação", ics and ics[0] and kinds.index("icon") < kinds.index("ride"), kinds)
    arr = p2.evaluate("""() => new Promise(r => RC.androidApp._icon({key: 't', svg: RC.nav.turnSvg('↱')}, (png) => {
      const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 96; const g = c.getContext('2d'); g.drawImage(im, 0, 0);
        const d = g.getImageData(0, 0, 96, 96).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 128) n++; r(n); }; im.src = 'data:image/png;base64,' + png; }))""")
    check("notificação: a seta da viragem fica desenhada no ícone", 300 < arr < 4000, arr)
    check("notificação: sem rota não há seta (fica a velocidade)", p2.evaluate("RC.nav.notifIcon() === null"))
    # bateria: ecrã ligado a andar; parado há 6 min (sem rota) deixa o telemóvel apagá-lo; ao andar volta
    p2.evaluate("RC.power._set(Date.now() - 6 * 60000)")
    p2.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 0, heading: null}})" % (LAT0, LON0))
    sc = [c[1] for c in p2.evaluate("__calls") if c[0] == "screen"]
    p2.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 12, heading: 0}})" % (LAT0 + 0.0003, LON0))
    sc2 = [c[1] for c in p2.evaluate("__calls") if c[0] == "screen"]
    check("bateria (app): ecrã ligado a andar, o telemóvel pode apagá-lo parado há muito tempo, e volta ao andar", sc and sc[-1] is False and sc2[-1] is True, sc2)
    ctx2.close()

    # ---------- app 3.0: notificação sempre lá, atalho por cima com seta/curva, viagem retomada ----------
    ctx3 = browser.new_context(viewport={"width": 412, "height": 860}, service_workers="block")
    ctx3.add_init_script(INIT.replace("%LAT0%", str(LAT0)).replace("%LON0%", str(LON0)))
    ctx3.add_init_script("""window.__info = []; window.__ready = 0; window.RCAndroid = { versionCode: () => 99, speak: () => 0, stopSpeech: () => 0,
      rideInfo: (j, a, c) => __info.push([JSON.parse(j), a.length, c.length]), ready: () => __ready++, ride: () => { throw new Error('ride antigo'); },
      rideStop: () => { throw new Error('rideStop antigo'); }, versionName: () => '3.0', canOverlay: () => true, askOverlay: () => 0, overlayTest: () => 0, keepScreen: () => 0 };""")
    ctx3.route("**/*", handle)
    p3 = ctx3.new_page(); errs3 = []
    p3.on("pageerror", lambda e: errs3.append(str(e)))
    p3.goto("https://app.test/index.html"); p3.wait_for_timeout(2500)
    check("app 3.0: a página avisa a app que abriu (para mandar logo a última posição)", p3.evaluate("__ready") >= 1)
    p3.evaluate("RC.androidApp._tick()")
    i0 = p3.evaluate("__info.length && __info[__info.length - 1][0]")
    check("app 3.0: notificação fixa mesmo parado e sem rota", i0 and i0["riding"] is False and i0["nav"] is False and i0["title"] == "Rota Curva", i0)
    rt3 = [ll(0, 0), ll(0, 1500), ll(1500, 1500)]
    p3.evaluate("(c) => RC.candidateFromCoords(RC.resample(c, 20)).then(cand => RC.nav.start(cand, { dest: c[c.length - 1], label: 'Teste', mode: 'fast' }))", rt3)
    p3.wait_for_timeout(1000)
    drive(p3, Path(0, 0).straight(200, step=20), every=1)
    p3.evaluate("RC.androidApp._tick()"); p3.wait_for_timeout(500)
    last = p3.evaluate("__info[__info.length - 1]")
    check("app 3.0: a navegar o atalho tem a seta (PNG), a distância, a chegada e o que falta",
          last[0]["nav"] and last[0]["riding"] and last[0]["dist"] and last[0]["eta"] and last[0]["left"] and any(x[1] > 100 for x in p3.evaluate("__info")), last)
    n0 = p3.evaluate("__info.length"); p3.evaluate("RC.androidApp._tick()")
    check("app 3.0: sem mudanças não manda tudo outra vez", p3.evaluate("__info.length") == n0)
    # curva no atalho: número 1–6 com a cor e o desenho (o mesmo do ecrã)
    cv = p3.evaluate("""() => { const b = document.getElementById('curve-box'), g = document.getElementById('curve-grade'), sv = document.getElementById('curve-svg');
      b._key = '5|12'; b.classList.add('show'); g.textContent = '4'; g.style.color = '#ff8800'; document.getElementById('curve-dist').innerHTML = '120<small>m</small>';
      sv.setAttribute('viewBox', '0 0 100 100'); sv.innerHTML = '<path class="cv-road" d="M50 100L50 50L90 20"/><path class="cv-curve" style="stroke:#ff8800" d="M50 60L50 50L70 35"/>';
      return RC.nav.overlayInfo().curve; }""")
    check("app 3.0: a próxima curva vai para o atalho (número, cor, distância)", cv and cv["grade"] == "4" and cv["dist"] == "120 m", cv)
    p3.evaluate("RC.androidApp._tick()"); p3.wait_for_timeout(500)
    last = p3.evaluate("__info[__info.length - 1]")
    check("app 3.0: o desenho da curva vai em PNG", last[0].get("curve") and last[0]["curve"]["grade"] == "4" and last[2] > 100, last)
    # a página foi fechada à força a meio: ao abrir outra vez continua a viagem
    saved = p3.evaluate("!!localStorage.getItem('motonav_viagem')")
    p3.goto("https://app.test/index.html"); p3.wait_for_timeout(2500)
    p3.evaluate("RC.onPosition({coords: {latitude: %f, longitude: %f, accuracy: 5, speed: 12, heading: 0}})" % tuple(ll(0, 220)))
    p3.wait_for_timeout(300)
    check("viagem guardada: a página fechada à força continua a viagem ao abrir", saved and p3.evaluate("RC.nav.active() && RC.nav.progress().target.label") == "Teste", saved)
    p3.evaluate("RC.nav.clear()")
    check("viagem guardada: terminar apaga-a (não volta sozinha)", not p3.evaluate("!!localStorage.getItem('motonav_viagem')"))
    check("app 3.0: sem erros", not errs3, errs3)
    ctx3.close()

    check("nenhum erro no fim", not errors, errors)
    browser.close()

print("\n%d/%d testes passaram" % (sum(results), len(results)))
sys.exit(0 if all(results) else 1)
