# Rota Curva — notas para trabalhar no código

App de navegação para mota (PWA), publicada no GitHub Pages: https://mrsr101.github.io/Moto-nav/
O dono (David) fala português de Portugal: textos da app, voz e comentários em pt-PT.

## Estrutura
Sem passo de compilação: ficheiros JS normais que se registam em `window.RC`. A ordem em `index.html` importa
(`core` primeiro, `main` por último). Bibliotecas por CDN: Leaflet 1.9.4 (cdnjs) e leaflet-rotate 0.6.2 (unpkg).

| Ficheiro | O que faz |
|---|---|
| `js/core.js` | definições (`RC.settings`, localStorage `motonav_settings_v1`), estado do GPS (`RC.state`), geometria (`haversine`, `fastDist`, `resample`, `SpatialGrid`, `overlap`), `toast`, `fetchJson` com tempo limite |
| `js/voice.js` | `RC.speak` e escolha de voz pt |
| `js/map.js` | mapa, estilos (`osmfr` por omissão; NUNCA usar tile.openstreetmap.org), seguir/rodar (bearing = 360 − rumo), marcador |
| `js/curves.js` | `analyseCurves` (curvas e gravidade), `findSpikes`/`trimSpikes` (troços "ida e volta"), `curveSummary` |
| `js/routing.js` | OSRM (fila de 2 pedidos), portagens (classe `toll`), modos fast / curvy_tight / curvy / loop, folha de escolha de rotas |
| `js/nav.js` | rota ativa: desenho, projeção, avisos por voz, recálculo (fast → destino; outros → volta a juntar-se à rota) |
| `js/radars.js` | radares de `data/radars.json` (reserva: Overpass); no mapa só os da rota, ou todos se `radarShow = "all"` |
| `js/poi.js` | pesquisa: base local `data/poi/` por zonas de 0,25°, categorias, sinónimos, Photon + Nominatim; Overpass só de reserva |
| `js/favorites.js` | favoritos |
| `js/lean.js` | inclinómetro: sen θ = v·ω/g (giroscópio projetado na gravidade aparente); reserva pelo rumo do GPS |
| `js/ui.js` | painéis (`RC.ui.open/close`), pesquisa, definições, botão voltar do Android (entrada extra no histórico) |
| `js/main.js` | arranque e GPS (`RC.onPosition`) |
| `sw.js` | app: rede primeiro; `data/`: cache primeiro. Ao acrescentar um ficheiro JS, pô-lo na lista `SHELL` e subir a versão do cache |

## Dados de Portugal
`tools/build_data.py` + `.github/workflows/dados.yml` geram `data/` a partir do OpenStreetMap (Geofabrik) no dia 1 de
cada mês, ou quando o gerador muda, ou à mão no separador Actions. Formato de cada zona:
`{"t": [tipos], "p": [[latE5, lonE5, índiceTipo, nome, marca?]]}`. Não editar `data/` à mão.

## Testes
`python tests/test_app.py` (Playwright, tudo simulado, sem internet). Precisa das bibliotecas em `tests/libs/`
(leaflet.js, leaflet.css, leaflet-rotate.js) ou em `$RC_LIBS`. Correr antes de cada envio.

## Publicar
Commit em `main` → GitHub Pages publica sozinho (1–2 min). O utilizador quer que se publique só quando ele pede.
