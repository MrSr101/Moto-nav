# Rota Curva — notas para trabalhar no código

App de navegação para mota (PWA) do David, em https://mrsr101.github.io/Moto-nav/ (GitHub Pages, ramo `main`).
Tudo em pt-PT: textos, voz e comentários. Sem compilação: ficheiros `js/*.js` que se registam em `window.RC`
(ordem em `index.html`: `core` primeiro, `main` por último). Leaflet 1.9.4 + leaflet-rotate 0.6.2 por CDN.

## Onde está o quê (ler só o que for preciso)
- `docs/MODULOS.md` — uma linha por ficheiro JS (o que faz, funções principais, números escolhidos).
- `docs/REGRAS.md` — o pormenor das regras abaixo, o ecrã e o aspeto.
- `docs/IDEIAS.md` — cofre de ideias em espera (discutir com o David antes de fazer).
- `docs/DADOS.md` — formato de `data/`, gerador (`tools/build_data.py`) e fontes oficiais (portagens, radares).
- Procurar código: `grep -n "function nome\|nome:" js/*.js`. Os ficheiros grandes são `routing.js` (planear rotas),
  `nav.js` (navegar), `ui.js` (painéis), `tests/test_app.py`.

## Regras do David (resumo; pormenor em docs/REGRAS.md)
- Ecrã limpo: nada de botões novos a flutuar no mapa (funções novas → menu ☰ Viagem ou Definições); Definições sem
  textos de explicação; nomes de estradas curtos (`RC.shortRoad`); o telemóvel vai no guiador, longe → números grandes.
- "Sem portagens" é SEMPRE sem portagens (todos os modos); "Só alcatrão" é SEMPRE sem terra; "Com portagens" mostra
  opções com e sem. Sempre que possível dar alternativas; uma opção com aviso nunca arranca sozinha.
- Sinais primeiro: nunca mandar contra um sentido proibido (não cortar idas e voltas do servidor).
- Off-road: terra boa, sem idas e voltas. Voltas: com setas de sentido, sem repetir estrada, de terra a sério.
- Radares só no teu sentido, a voz diz sempre o limite. Limite de velocidade SEM voz.
- A app nunca recarrega a meio de uma viagem. GPS recompõe-se sozinho.

## Antes de enviar
- `tools/check.sh` — lint + todos os testes, mostra SÓ as falhas e o total (~4 min). `RC_LIBS` aponta para as
  bibliotecas (leaflet.js, leaflet.css, leaflet-rotate.js); por omissão `tests/libs/`.
- Subir a versão do cache em `sw.js` (`motonav-shell-vNN`) quando mudam ficheiros da app; ficheiro JS novo → lista
  `SHELL` do `sw.js` e `<script>` no `index.html`.
- Publicar = commit em `main` (autor MrSr101). O David autorizou publicar e correr os workflows sem perguntar, desde
  que nada mexa no dispositivo dele.

## Servidores reais (o contentor não chega lá; correm no GitHub Actions)
- `verificar.yml` (rotas reais: `gh api repos/MrSr101/Moto-nav/actions/workflows/verificar.yml/dispatches -f ref=main`),
  `terra.yml` (terra confirmada pelo Valhalla), `relevo.yml` (inclinação), `diagnostico.yml` (OSRM/Valhalla),
  `dados.yml` (gera `data/`, corre quando o gerador muda), `servicos.yml` (TomTom e Stadia a partir do domínio do
  site), `estrada.yml` (simulador de viagens no site publicado; input `so` = parte do nome da rota). Ler o registo:
  `gh run view <id> --log`.
- Contas do David: Stadia Maps (rotas, altitude, isócronas, mapa Outdoors; autoriza pelo domínio mrsr101.github.io,
  sem chave; grátis 200 000 créditos/mês) e TomTom (chave "Rota Curva" em `js/keys.js`, só aceita o domínio;
  Routing, Traffic, Snap to Roads; grátis 2 500 pedidos/dia partilhados com o amigo → `RC.tomtom.get`, 1 000 por
  telemóvel). Sem créditos/pedidos, tudo continua a funcionar sem essas funções.
