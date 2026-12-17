"""Verifica a ligação ao LOCK Down pelo relé (ld1, ntfy.sh) com o SITE PUBLICADO e o servidor real.

Faz de LOCK Down com um código de teste novo (canal e chave aleatórios, que nunca chegam ao LOCK Down do David,
por isso não dá pontos a ninguém): abre o site com o link #ld=…, lê o ping cifrado no ntfy.sh, responde "ligada",
manda uma viagem de teste pela app, responde "aceite" e confirma que a app a tira da fila.
A cifra deste lado é a mesma do Relay.kt do LOCK Down (AES-256-GCM, nonce de 12 bytes, sem AAD).
Uso: python tools/ligacao_ld.py   (precisa de playwright e cryptography)"""
import base64, json, os, secrets, sys, time, urllib.error, urllib.request
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from playwright.sync_api import sync_playwright

SITE = os.environ.get("RC_SITE", "https://mrsr101.github.io/Moto-nav/")
NTFY = "https://ntfy.sh/"
b64 = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
unb64 = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

canal = "".join(secrets.choice("abcdefghijklmnopqrstuvwxyz234567") for _ in range(26))
chave = os.urandom(32)
code = "ld1:%s:%s" % (canal, b64(chave))
falhas = []


def check(nome, ok, extra=""):
    print(("OK   " if ok else "FAIL ") + nome + ("" if ok else "  " + str(extra)))
    if not ok: falhas.append(nome)


def seal(obj):
    n = os.urandom(12)
    return b64(n + AESGCM(chave).encrypt(n, json.dumps(obj).encode(), None))


def lidas(ch, espera=40):
    """Mensagens decifradas do canal (espera até haver alguma)."""
    fim = time.time() + espera
    while time.time() < fim:
        with urllib.request.urlopen(NTFY + ch + "/json?poll=1&since=all", timeout=20) as r:
            out, txt = [], r.read().decode()
            print("  canal %s: %d linhas" % ("-r" if ch.endswith("-r") else "", len(txt.splitlines())))
            for l in txt.splitlines():
                m = json.loads(l)
                if m.get("event") != "message": continue
                d = unb64(m["message"].strip())
                try: out.append(json.loads(AESGCM(chave).decrypt(d[:12], d[12:], None)))
                except Exception as e: out.append({"erro": repr(e)})
            if out: return out
        time.sleep(3)
    return []


def responder(obj):
    req = urllib.request.Request(NTFY + canal + "-r", data=seal(obj).encode(), method="POST")
    with urllib.request.urlopen(req, timeout=20) as r: return r.status


with sync_playwright() as pw:
    br = pw.chromium.launch()
    page = br.new_page()
    erros = []
    page.on("pageerror", lambda e: erros.append(str(e)))
    page.on("console", lambda m: m.text.startswith("[ntfy]") and print("  " + m.text.replace(canal, "<canal>")))
    # cada pedido da app ao ntfy.sh e o que o servidor respondeu
    page.add_init_script("""(() => { const f0 = window.fetch; window.fetch = function (u, o) { const s = String(u), m = (o && o.method) || 'GET';
      const p = f0.apply(this, arguments); if (s.indexOf('ntfy.sh') < 0) return p;
      p.then(r => r.clone().text().then(t => console.log('[ntfy] ' + m + ' ' + s + ' -> ' + r.status + ' ' + t.slice(0, 160))), e => console.log('[ntfy] ' + m + ' ' + s + ' -> erro ' + e));
      return p; }; })()""")
    # faz de app Android: as publicações vão pela "app" (aqui o Python, sem Origin, como o MainActivity.post)
    def app_post(u, b):
        if not u.startswith(NTFY): return 0
        try:
            with urllib.request.urlopen(urllib.request.Request(u, data=b.encode(), method="POST"), timeout=20) as r: return r.status
        except urllib.error.HTTPError as e: return e.code
        except Exception: return 0
    page.expose_function("__appPost", app_post)
    t0 = time.time()
    page.goto(SITE)
    page.wait_for_function("!!(window.RC && RC.ldlink && RC.ntfyPost)", timeout=30000)
    # à 1.ª visita o service worker instala-se e a página recarrega sozinha: esperar por isso antes de começar
    page.evaluate("navigator.serviceWorker.ready.then(() => 1)"); page.wait_for_timeout(8000)
    page.reload(); page.wait_for_function("!!(window.RC && RC.ldlink && RC.ntfyPost)", timeout=30000); page.wait_for_timeout(2000)
    print("site aberto em %.1f s" % (time.time() - t0))
    nav = page.evaluate("RC.ntfyPost('https://ntfy.sh/' + %s + 'x', 'teste').then(() => 'ok', e => String(e && e.message))" % json.dumps(canal))
    print("  publicar direto do navegador:", nav, "(o ntfy.sh recusa publicações com Origin)")
    page.evaluate("window.RCAndroid = { post: (u, b, id) => window.__appPost(u, b).then(st => RC._posted(id, st)) }")
    page.evaluate("(c) => RC.ldlink.pair(c)", code)
    check("o código ligou a app", page.evaluate("RC.settings.ldCode") == code)

    m = lidas(canal)
    ping = [x for x in m if x.get("tipo") == "ping"]
    check("o ping chegou cifrado ao ntfy.sh e decifra com a cifra do LOCK Down", len(ping) == 1 and ping[0].get("v") == 1 and ping[0].get("disp", "").startswith("Rota Curva"), m)

    check("resposta 'ligada' publicada", responder({"v": 1, "tipo": "estado", "estado": "ligada"}) == 200)
    time.sleep(2)
    page.evaluate("RC.ldlink.replies()")
    page.wait_for_timeout(1500)
    check("a app leu a resposta e mostra Ligado", page.evaluate("RC.settings.ldState") == "ligada", page.evaluate("RC.settings.ldState"))

    agora = int(time.time() * 1000)
    vid = "teste%d" % agora
    page.evaluate("([id, t]) => RC.ldlink.send({ id: id, inicio: t + 1000, fim: t + 3601000, minutos: 60, km: 50 })", [vid, agora])
    page.wait_for_timeout(3000)
    m = lidas(canal)
    v = [x for x in m if x.get("id") == vid]
    check("a viagem chegou ao canal com tipo mota e os minutos", len(v) == 1 and v[0].get("tipo") == "mota" and v[0].get("minutos") == 60, m)
    check("a viagem está na fila até haver resposta", page.evaluate("RC.ldlink.queue().length") == 1)

    responder({"v": 1, "id": vid, "estado": "aceite", "pontos": 300})
    time.sleep(2)
    page.evaluate("RC.ldlink.replies()")
    page.wait_for_timeout(1500)
    check("resposta 'aceite' tirou a viagem da fila", page.evaluate("RC.ldlink.queue().length") == 0, page.evaluate("RC.ldlink.queue()"))
    check("sem erros na página", not erros, erros)
    page.evaluate("RC.ldlink.unpair()")
    br.close()

print("%d falhas" % len(falhas))
sys.exit(1 if falhas else 0)
