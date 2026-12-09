# Rota Curva — notas para trabalhar no código

App de navegação para mota (PWA), publicada no GitHub Pages: https://mrsr101.github.io/Moto-nav/
O dono (David) fala português de Portugal: textos da app, voz e comentários em pt-PT.

## Estrutura
Sem passo de compilação: ficheiros JS normais que se registam em `window.RC`. A ordem em `index.html` importa
(`core` primeiro, `main` por último). Bibliotecas por CDN: Leaflet 1.9.4 (cdnjs) e leaflet-rotate 0.6.2 (unpkg).

| Ficheiro | O que faz |
|---|---|
| `js/core.js` | definições (`RC.settings`, localStorage `motonav_settings_v1`), estado do GPS (`RC.state`), geometria (`haversine`, `fastDist`, `resample`, `SpatialGrid`, `overlap`), `toast`, `fetchJson` com tempo limite |
| `js/voice.js` | `RC.speak(texto, {urgent})`, escolha da voz mais natural (pt-PT primeiro), `sayDist`/`sayDur` para falar números; `RC.stopSpeech` ao cancelar; ao sair da app só se cala se NÃO houver viagem |
| `js/map.js` | mapa (rodar com dois dedos, bússola), estilos (`osmfr` por omissão; NUNCA usar tile.openstreetmap.org), seguir/rodar (bearing = 360 − rumo), marcador; correção do leaflet-rotate: durante o gesto de dois dedos NÃO dá o zoom por terminado a cada movimento (`_animateZoomNoDelay` parado enquanto há gesto: antes redesenhava tudo ~60×/s e no telemóvel as linhas e estrelas atrasavam-se) e só roda depois de 15° de torção; só a mota (`.bike-marker`) tem transição |
| `js/curves.js` | `analyseCurves` (curvas e gravidade; janelas de 15/45/100 m — a de 100 m apanha curvas longas; duas curvas para o mesmo lado separam-se numa reta ≥ 35 m (≥ 12° cada) ou ≥ 20 m (≥ 45° cada) e ≥ 2× o espaçamento dos pontos; gravidade limitada pelo raio: ≥ 150 m no máx. moderada, 80–150 m no máx. acentuada; as leves não se dizem nem se pintam), `findSpikes`/`trimSpikes` (troços "ida e volta" e "laços": a rota volta ao mesmo sítio no mesmo sentido depois de 200 m–4 km (≤ 60% da rota) — corta-se sempre; um cruzamento em 8 não conta), `curveSummary` |
| `js/surface.js` | terra (`data/unpaved/`, troços ≥ 50 m, inclui caminhos `track` com acesso; qualidade `q` 0 boa/1 normal/2 má → `c.dirtValue`; um troço só conta se a mediana da distância da rota à estrada de terra for ≤ 4 m (verificado: por cima 0,2–1,4 m, ao lado 6,4 m): estradas de terra AO LADO da rota não contam; `dirtSpot` = sítio com mais terra boa num raio) e portagens (`data/toll/`, ≥ 250 m, mesmo sentido; só contam se a rota passar numa praça/pórtico de `data/toll/points.json` ou tiver ≥ 15 km — sistema aberto; a Valhalla sem portagem manda) de cada rota; valor = km × preço da autoestrada (`rates`) + pontes do Tejo (valor fixo); `c.tollPoints` = praças por onde passa; `settings.surface` = "paved" evita terra; `nearestDirt` para off-road |
| `js/routing.js` | OSRM (fila de 2 pedidos; a pública NÃO exclui nem marca portagens) + Valhalla FOSSGIS de mota (1 pedido/s: `use_tolls`, `use_trails`, `shortest`, `exclude_unpaved`), convertido para o formato OSRM (`vToOsrm`); modos fast / shortest / curvy_tight / curvy / offroad / loop; "Com portagens" só paga se poupar > 5 min ou 10%; ferry (Setúbal–Tróia, ~13 €) conta como pago (`ferryOf`, `use_ferry`); caminho grátis a sério com `findFree` (só com "Sem"; Valhalla `exclude_polygons`: um retângulo por praça onde os outros pagam, máx. 20 e 10 km de perímetro no servidor público, até 3 voltas; `exclude_locations` não serve: só tira uma faixa); com "Sem" cada € pesa 15 min; `choose()` dá a recomendada + a mais rápida (se poupar ≥ 5 min, com o preço) + outra que faça sentido; se só sobrar uma, junta a melhor por outro caminho que não pague mais (até +15 min/+40%), para o David poder escolher; `window.__rcDebug` regista os candidatos; escolha de rotas minimizável |
| `js/nav.js` | rota ativa: desenho, projeção, avisos por voz, recálculo (fast/shortest → destino; outros → volta a juntar-se à rota); chegada (fim da rota, perto do destino, ou parado 8 s perto) → resumo (`arrival-sheet`) e a rota termina 5 s depois; sair da app a meio → notificação "toca para voltar" (o `sw.js` foca a app) e, ao voltar, segue-te e diz a próxima indicação |
| `js/radars.js` | radares de `data/radars.json` (lista oficial da ANSR + Câmara de Lisboa; reserva: Overpass); no mapa só os da rota, ou todos se `radarShow = "all"`; voz à distância `radarWarn` e a 100 m, só no teu sentido (`direction` do OSM ou, nos pares, o da direita); controlos de velocidade média (`s` no JSON) com média em tempo real |
| `js/speedlimit.js` | limite da estrada (`data/speed/`, sentido pelo rumo), sinal ao lado da velocidade e km/h a vermelho; SEM voz (o David não quer) |
| `js/poi.js` | pesquisa: base local `data/poi/` por zonas de 0,25°, categorias, sinónimos, Photon + Nominatim; Overpass só de reserva; localidade de cada resultado (`data/places/`, a mais perto até 4 km preferindo vilas/bairros) e "🗺️ Ver no mapa" (pontos numerados, tocar = destino, "‹ Voltar" = lista) |
| `js/favorites.js` | favoritos; cada um com símbolo (`f.icon`, escolhido tocando no símbolo da lista, ou adivinhado pelo nome: Casa 🏠, casa da aldeia 🏡, ginásio/boxe 🥊, escola básica 📚, ESSL 🎓, estética 💅, café ☕… ~40 símbolos) no mapa e nos botões |
| `js/lean.js` | inclinómetro: sen θ = v·ω/g (giroscópio projetado na gravidade aparente); reserva pelo rumo do GPS |
| `js/grade.js` | inclinação da estrada (%): relevo do Open-Meteo `/v1/elevation` (Copernicus 90 m); com rota, perfil pedido ao começar (40 em 40 m, ≤ 1500 pontos, 100 por pedido, janela de 200 m); sem rota, 100 m atrás/à frente de 15 em 15 s. Calibrado em Bombacias (23% medidos pelo David): 40 m/200 m dá 24,5% e 21,4%, 100 m dava 18%, janelas curtas exageram (`tools/verificar_relevo.py` + `relevo.yml`); `#grade-badge` ao lado da velocidade só a partir de 3% (laranja ≥ 8%); sem voz |
| `js/eta.js` | tempos de viagem: cada passo da rota (OSRM `duration`, Valhalla `time`) × fator do servidor e da velocidade prevista (pesos contínuos cidade ≤25 / nacional 60 / via rápida ≥100 km/h; partida: OSRM 1,35/0,92/0,95, Valhalla 1,25/0,8/0,95); aprende com as viagens do David (tempo real de cada passo navegado, sem paragens > 90 s; `motonav_eta_v1`, K = 600 s de peso da partida); `c.eta.segs` → `RC.eta.remaining` (também puxa para o ritmo do dia); aplicado em todos os candidatos (`candidate`), por isso as comparações entre opções ficam coerentes |
| `js/weather.js` | Open-Meteo ao longo da rota (hora prevista de passagem), ícones no mapa, painel e resumo falado com o dia no destino |
| `js/gmaps.js` | importar do Google Maps (links e "Partilhar → Rota Curva" via `share_target` no manifest): direções → rota, sítios → favoritos |
| `js/turns.js` | indicações de direção a partir dos passos da OSRM (viragens, rotundas, saídas); ignora as que caem em troços cortados; `roads()` = estrada de cada troço: placa `#road-sign` em cima ao centro (a navegar pelos passos da rota; sem rota pelo Nominatim reverse, de 10 em 10 s e 100 m) e etiquetas `RC.roadLabels` (A1, IC8…) por cima das linhas das opções e da rota ativa |
| `js/fuel.js` | autonomia do depósito (`settings.tankKm`): km feitos guardados até "Atestei" (também conta buracos de GPS; com a app fechada pergunta), acerto manual em Definições, avisa aos 60/30/15 km com a bomba mais próxima |
| `js/trips.js` | grava voltas sozinho (IndexedDB `RC.db`, ficam até as apagares), lista (tocar = `tripd-sheet` com os dados e gráfico da velocidade), GPX (exportar volta/rota, importar trilho/pontos) |
| `js/curvymap.js` | camada "Estradas com curvas" (`data/curvy/`), desligada por omissão, liga no menu Viagem |
| `js/offline.js` | "Guardar mapa" da rota/zona (máx. 3000 quadrados) + dados; o `sw.js` guarda tudo o que se vê; guardar automático (`RC.offline.auto`, 6 s depois de começar a rota, em silêncio): `settings.autoSave` "wifi" (omissão) / "always" / "off" |
| `js/offmap.js` | mapa vetorial de TODO Portugal sem rede: `data/map.json` aponta para o ramo `mapa` (bocados de 40 MB em raw.githubusercontent.com); descarrega sozinho ao abrir (Wi-Fi; nos dados pergunta), guarda em IndexedDB e desenha com protomaps-leaflet quando não há rede, os mapas falham ou o estilo é "pt" |
| `js/backup.js` | favoritos por link (`#fav=`), cópia de segurança em ficheiro |
| `js/live.js` | posição ao vivo via ntfy.sh (`#ver=<canal>` abre o modo de ver) |
| `js/crash.js` | deteção de queda: impacto > 4 g a > 25 km/h + parado 15 s → pergunta 60 s → alerta ntfy |
| `js/ui.js` | painéis (`RC.ui.open/close`), pesquisa, definições, botão voltar do Android (entrada extra no histórico); `enableDrag`: painéis de baixo arrastam-se pela pega/título (fecha; a escolha de rotas minimiza), Definições deslizam para a direita |
| `js/main.js` | arranque e GPS (`RC.onPosition`); zoom pela velocidade (`RC.speedZoom`, `settings.autoZoom`): a navegar 17/16/15/14 com limites 40/80/120 km/h (folga 6 km/h), sem rota um nível mais longe, +1 com viragem a < 250 m; saída de autoestrada/bifurcação (`exit` em `turns.js`): 16 a partir de ~25 s antes (≥ 500 m) e 17 nos últimos 300 m, a qualquer velocidade |
| `sw.js` | app: rede primeiro; `data/`: cache primeiro. Ao acrescentar um ficheiro JS, pô-lo na lista `SHELL` e subir a versão do cache |

## Fontes oficiais (`tools/official.py`, usadas pelo gerador)
- Portagens: mapa "Portagens" da Infraestruturas de Portugal (ArcGIS `pttolls`, camadas 4 tradicional e 0 eletrónica)
  = onde se paga hoje. Os troços e praças do OSM só ficam se estiverem a < 120/150 m dessas linhas; a estrada (A1…)
  vem da linha oficial. Preço por km (`RATE`) tirado das tarifas classe 1 de 2024 do relatório do IMT (+5%).
- Radares: `radaresavista.pt/.../dataTest.json` (ANSR, SINCRO: coordenadas, estrada, sentido, VI/VM, limite).
  Instantâneos postos em cima da faixa do sentido; velocidade média = troço do OSM se coincidir, senão anda pela
  estrada os km oficiais. Ficam também os radares do OSM dentro de Lisboa (Câmara) e a Ponte Vasco da Gama.
- `.github/workflows/fontes.yml` guarda cópias no ramo `fontes` (os artefactos não chegam ao contentor).
- `.github/workflows/verificar.yml` + `tools/verificar_rotas.py`: abre a app no GitHub e pede rotas REAIS (Lisboa→Viseu,
  Esposende, Setúbal→Tróia, Guarda…) e escreve as opções no registo. Usar para confirmar mudanças de rotas.

- Terra: `.github/workflows/terra.yml` + `tools/verificar_terra.py` conferem cada troço que a app marca como terra em
  rotas reais com o Valhalla `trace_attributes` (piso de cada estrada) e as etiquetas do OSM (API). 1.ª verificação:
  28 de 35 confirmados; os 7 falsos eram todos o mesmo troço de terra paralelo a uma estrada (daí a regra dos 5 m).

## Dados de Portugal
Localidades em `data/places/<zona>.json`: `{"p": [[latE5, lonE5, nome, nível 0 cidade…5 sítio]]}`.
`tools/build_data.py` + `.github/workflows/dados.yml` geram `data/` a partir do OpenStreetMap (Geofabrik) no dia 1 de
cada mês, ou quando o gerador muda, ou à mão no separador Actions. Formato de cada zona:
`{"t": [tipos], "p": [[latE5, lonE5, índiceTipo, nome, marca?]]}`. Estradas de terra em `data/unpaved/<zona>.json`:
`{"w": [[lat0E5, lon0E5, dlat, dlon, ...]]}`. Estradas sinuosas em `data/curvy/<zona>.json`:
`{"r": [[nível, lat0E5, lon0E5, dlat, dlon, ...]]}` (método "curvature": peso pelo raio, janela de 2 km).
Limites em `data/speed/<zona>.json`: `{"w": [[limite_frente, limite_trás, lat0E5, lon0E5, dlat, dlon, ...]]}`.
Portagens em `data/toll/<zona>.json` (`{"w": [...], "r": [índice da estrada], "refs": ["A1", ...]}`) e praças/pórticos em
`data/toll/points.json` (`{"p": [[latE5, lonE5, estrada, ponte]], "refs", "rates": {"A1": €/km}, "rate", "bridges": [[nome, €]]}`). Radares: `{"r": [[latE5, lonE5, limite, tipo 0/1 média, sentido° ou -1]], "s": [[início lat, lon, fim lat, lon, limite]]}`. Não editar `data/` à mão.
Mapa sem rede: o mesmo workflow extrai Portugal do build diário do Protomaps (`go-pmtiles extract`, zoom ≤ 14,
`tools/pt_region.geojson`), divide-o e faz force-push para o ramo órfão `mapa` (o histórico não cresce).

## Desempenho e aspeto
Linhas do mapa em SVG com `padding: 0.6` (não usar `preferCanvas`: as camadas atrasavam-se ao mover/zoom).
A rota ativa vai no pane `routePane` (z 350, entre o mapa e os marcadores), criado DENTRO do `rotatePane` do
leaflet-rotate (fora dele a linha não acompanha o mapa e desaparece), com `mix-blend-mode` (screen no escuro,
multiply no claro) e largura que acompanha o zoom: o David quer que pareça parte do mapa e não uma linha por cima.

## Regras pedidas pelo David
- "Sem portagens" é SEMPRE sem portagens, em todos os modos (rápida, curta, curvas, off-road, voltas): nenhuma opção
  com portagem nem ferry (`strictFree`: filtra; se nenhuma for grátis procura com `findFree`; se não houver mesmo,
  fica só a que paga menos com o título "Não há caminho sem portagens"). "Com portagens": tenta sem, mas mostra
  sempre opções com e sem portagens.
- Radares: a voz diz sempre o limite ("Radar a 120 metros, limite 50"); velocidade média desenhada como troço contínuo
  (faixa laranja às riscas do início ao fim: na rota recorta a rota, com "Todos" pede o caminho à OSRM).
- GPS: sem posição há > 10 s a app refaz o `watchPosition` (de 5 em 5 s), ao voltar à app e quando a permissão muda
  (abrir com a localização desligada e ligá-la depois tem de funcionar sem reabrir a app).
- Radares: na rota só os do teu sentido (fora os com `dir` oposto e os da faixa do outro lado, > 12 m à esquerda).
- Linhas das opções finas (2,5–3,5 px com contorno leve) para se verem os nomes das estradas; toque numa linha larga invisível.
- Off-road A→B: terra boa que faça sentido, NUNCA idas e voltas (`RC.revisit` < 4%; um ida-e-volta já cortado por `trimSpikes` não conta), no máx.
  1,6× o tempo da mais rápida + 10 min; ordem = terra boa por minuto a mais (1 km = 4 min); se só houver uma com terra
  junta a normal sem terra. Volta de terra: Valhalla de mota `use_trails: 1` pelos `dirtSpot` (a OSRM de carro não anda
  em caminhos), só voltas com terra a sério (≥ 10% e ≥ 500 m); se não houver, "Pouca terra por aqui".
- "Só alcatrão" é SEMPRE sem terra, seja qual for o desvio (`onlyPaved`); se todas tiverem (destino em terra),
  ficam as com menos e o título diz "Não há caminho só de alcatrão". Opções: com poucas, pede caminhos pelos lados
  também ao Valhalla (`sideOptions`: sem portagens/terra) na rápida, na mais curta e nas curvas. Uma opção só vai
  logo sem perguntar se não tiver aviso (`noFree`, `noPaved`, `littleDirt`): com aviso, mostra-a para o David ver.
- "Só alcatrão": havendo caminho sem terra, as opções com terra nem aparecem (A→B e voltas Rápida/Curvas; as voltas
  com terra pedem a mesma volta ao Valhalla com `exclude_unpaved`). O recálculo a meio respeita "sem portagens" e
  "só alcatrão" (`RC.quickRoute(points, {free, paved})`).
- ✕ a menos de 400 m do destino (ou do fim) conta como chegada; mais longe, se já andou ≥ 1 km, conta como viagem
  "terminada antes" (resumo). Todas vão para a pasta "Viagens" do menu Viagem (`navs-sheet`, registos `kind: "nav"` no
  mesmo IndexedDB das voltas), onde se veem os dados e se apagam (✕ na lista ou 🗑 nos dados; também nas voltas).
- Notificação "toca para voltar" sempre que estás a andar (a navegar, a gravar volta ou > 8 km/h), fica até tocares
  e o `sw.js` volta a pô-la se a afastares com a app em segundo plano.
- Autonomia: km andados com a app fechada contam sozinhos, com "Não contar" para anular.
- Voltas: setas pequenas de sentido (`RC.directionArrows`) e sem repetir estrada (`revisit` × distância < 300 m, fora os 150 m à porta; senão as que repetem menos; com < 2 voltas pede mais direções).
- No ecrã a navegar: três números grandes RESTAM · FALTAM · CHEGADA (hora, em cor de destaque), unidades pequenas,
  horas compactas ("5h35"); se não couberem ao lado da velocidade a letra encolhe (`fitPod`, nunca < 22 px).
- Listas de Viagens e Voltas divididas por dias ("Hoje", "Ontem", "Terça-feira, 8 de dezembro", com os km do dia).
- A app nunca recarrega a meio de uma viagem (versão nova espera pelo fim da rota) e o `sw.js` pede sempre a versão
  nova ao servidor (`cache: "no-cache"`).

## Ecrã
O David não quer o ecrã cheio: funções novas vão para o menu ☰ Viagem (`trip-sheet`) ou para as Definições,
nunca botões novos a flutuar no mapa. Na lista de favoritos: tocar no nome = ir, ✎ = mudar o nome, símbolo = escolher outro.
"Ver no mapa" (voltas gravadas, percurso no resumo da chegada) usa `RC.ui.viewOnMap`: o destino lá em cima diz "‹ Voltar" e
tocar nele (ou no voltar do Android) volta ao painel. Nomes de estradas sempre curtos (`RC.shortRoad`: N247, Av. República,
sem concelho, ≤ 16 letras); a placa de cima com número da estrada mostra SÓ o número.
Os favoritos são uma "pasta" no menu Viagem (`fav-sheet`, como as voltas gravadas). "Mapa sem rede" e "Abrir GPX" estão nas Definições. Na pesquisa, favoritos e categorias são duas linhas que deslizam para o lado (os resultados cabem por cima do teclado). Nas Definições não há textos de explicação (ocupam espaço).
O telemóvel vai no guiador de uma CFMoto 450MT (ao lado do painel, um pouco longe): o mapa ocupa quase tudo. Deitado
(`orientation: landscape` e altura ≤ 560 px): destino estreito à esquerda com a próxima indicação a cheio, inclinómetro e
tempo pequenos, números em baixo à esquerda, comandos numa coluna à direita, painéis de baixo como painel à esquerda (as
linhas das opções enquadram-se à direita dele). O botão de centrar só aparece quando deixas de seguir (`body.following`).
Teste "deitado": os comandos têm de ocupar < 20% do ecrã.

## Verificar os servidores reais
O contentor do Claude não chega à OSRM/Valhalla. `.github/workflows/diagnostico.yml` consulta-os no GitHub
(corre ao alterar o próprio ficheiro ou à mão) e mostra no registo como respondem.

## Testes
`python tests/test_app.py` (Playwright, tudo simulado, sem internet). Precisa das bibliotecas em `tests/libs/`
(leaflet.js, leaflet.css, leaflet-rotate.js) ou em `$RC_LIBS`. Correr antes de cada envio.

## Publicar
Commit em `main` → GitHub Pages publica sozinho (1–2 min). O David autorizou publicar e correr os workflows
sem perguntar, desde que nada mexa no dispositivo dele. Correr os testes antes.
