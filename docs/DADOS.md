# Dados e fontes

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
