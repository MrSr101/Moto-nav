# Regras pedidas pelo David (detalhe)

O resumo está no CLAUDE.md. Aqui fica o pormenor de cada regra, com os nomes das funções.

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
- SINAIS PRIMEIRO: nunca alterar a geometria que o servidor devolveu de forma que passe contra um sentido
  proibido ou uma viragem proibida. `trimSpikes` só corta idas e voltas que passam por um ponto de passagem
  posto pela app (vias das voltas/"pelos lados"/desvios) e com as pontas a ≤ 50 m; as do servidor ficam (são
  quase sempre por causa dos sinais). A voz não fala em idas e voltas corrigidas.
- Curvas: aviso por voz ~10 s antes (mín. 180 m); a menos de 20 m já não se diz. Avisos de estrada cortam o que
  estiver a ser dito. O desenho da curva mostra sempre a PRÓXIMA (a que já começou sai).
- Curvas por números (de origem, Definições › Curvas › Avisos "1 a 6"; "Simples" é a alternativa): 1 = a mais
  aberta, 6 = a mais fechada, com as MESMAS cores (1–2 verde, 3–4 amarelo, 5 laranja, 6 vermelho). Gancho e
  esquadria dizem-se pelo nome, "aperta"/"abre" quando o fim é bem mais fechado/aberto. Entre curvas: "para"
  (< 15 m de reta), "e" (< 50 m), "80 metros" (< 120 m). O número aparece no desenho da curva. Ideia do Roads
  (dez. 2026), escolhida pelo David. Frases como as do Roads (vídeo do David): lado + gravidade + "aperta"/"abre"/
  "longa" (≥ 110 m por igual). Simples: "Esquerda suave/média/forte/muito forte", com as mesmas ligações.
- Avisos da estrada (lombas, passagens de nível, túneis, pontes grandes, piso de paralelo e de grelha metálica, carris de elétrico só da primeira vez em cada viagem): SÓ com rota e SÓ ao chegar perto, nunca um
  resumo no início da viagem. Sem rota não há avisos de curvas nem de estrada ("seria muito lixo sonoro"). O resumo no fim mostra as curvas por número, a mais fechada e os pontos do LOCK Down.
- Pôr do sol: com rota, a voz avisa uma vez meia hora antes de ser noite (fim do crepúsculo) se ainda não chegaste
  ("Daqui a 30 minutos é de noite, às 17:47. Chegas às 18:30."), nunca se ao sair já faltavam menos de 40 min.
- Trânsito: cada fila (≥ 200 m) diz-se ao chegar perto (~1,5 min antes, mín. 1,5 km), mesmo que de mota se perca
  pouco ("fila parada de 800 metros"); as grandes e longe (≥ 2 min de mota) dizem-se logo.
- Chuva: de 10 em 10 min vê os próximos ~90 km de 3 em 3 km (precipitação de 15 em 15 min, Open-Meteo); diz
  "Chuva à frente, daqui a cerca de X quilómetros" e outra vez ~2 min antes (mín. 3 km).
- Rotunda no bloco da viragem: desenhada com a saída real (ângulo medido na rota, `turns.exitAngle`), n.º no meio.
- Google Maps: links curtos abertos pela app Android (`RCAndroid.expand`); rota partilhada = sai de onde estás,
  passa pelas paragens do link pela ordem (com as tuas regras de portagens/terra) e vai ao destino.
- SEM REDE (fundamental): a app Android calcula as rotas no telemóvel com o BRouter (`semrede/Rota.java`, perfil
  car-vario com avoid_toll/avoid_unpaved, dados .rd5 de Portugal em Releases → "rotas", workflow `rotas-offline.yml`
  que testa o motor com os dados reais antes de publicar). Descarrega sozinha no Wi-Fi (~120 MB). Sem rede ou com os
  servidores em baixo: `requestRoute`, `quickRoute` (recálculos, desvios, Casa) e `routeThrough` usam-no. Sentidos
  proibidos respeitados; viragens e rotundas sem nomes de ruas. Percursos circulares também (3 direções, uma rota
  de cada vez no telemóvel; terra com use_offroad).
- "Andaste sem a app?": `Andou.java` (reconhecimento de atividade do Android, sem GPS) guarda início/fim dos troços
  de veículo ≥ 5 min; ao abrir, `RC.trips.askRides` pergunta por cada um e guarda no diário só o tempo.
- "Passar por aqui": nas opções de rota (painel minimizado), tocar numa estrada → `RC.routeVia` refaz a rota por
  esse ponto (e os anteriores, pela ordem da rota), com as regras de portagens/terra, e põe-na em 1.º.
- Pontos bonitos: também ditos por voz ("… Queres ir?") para responder com a roda do Cardo.
- Rotunda para trás: rotunda inteira e seta a descer pela linha de entrada.
- Comandos de voz: só a pedido (botão do assistente do intercomunicador ou manter o dedo no painel), nunca
  microfone sempre ligado; respostas curtas por voz. Com pergunta no ecrã, "sim"/"não" (frases curtas) respondem.
- Voz: nunca baixar nem cortar a música (o David não quer); só os avisos de estrada cortam outros avisos.
- Perguntas no ecrã (`RC.ask`): letra 19 px, botões ≥ 64 px a repartir a largura; "Não" em vez de "✕".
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
  horas compactas ("5h35"); a unidade vai na etiqueta ("RESTAM km") para o número ser maior (~50 px ao alto, ~40 px deitado); se não couberem ao lado da velocidade a letra encolhe (`fitPod`, nunca < 22 px).
- Listas de Viagens e Voltas divididas por dias ("Hoje", "Ontem", "Terça-feira, 8 de dezembro", com os km do dia).
- A app nunca recarrega a meio de uma viagem (versão nova espera pelo fim da rota). O `sw.js` abre a app com os
  ficheiros guardados da versão atual (rápido com rede fraca) e guarda a versão nova em fundo quando o sw.js muda.

## Ecrã
- Rotação do mapa: sem viagem, norte sempre para cima; em viagem, sempre virado para a frente (pedido do David). A bússola, em viagem, põe norte para cima até novo toque ou fim da viagem. Não há definição para isto.
O David não quer o ecrã cheio: funções novas vão para o menu ☰ Viagem (`trip-sheet`) ou para as Definições,
nunca botões novos a flutuar no mapa. Na lista de favoritos: tocar no nome = ir, ✎ = mudar o nome, símbolo = escolher outro.
"Ver no mapa" (voltas gravadas, percurso no resumo da chegada) usa `RC.ui.viewOnMap`: o destino lá em cima diz "‹ Voltar" e
tocar nele (ou no voltar do Android) volta ao painel. Nomes de estradas sempre curtos (`RC.shortRoad`: N247, Av. República,
sem concelho, ≤ 16 letras); a placa de cima com número da estrada mostra SÓ o número.
Os favoritos são uma "pasta" no menu Viagem (`fav-sheet`, como as voltas gravadas). "Mapa sem rede" e "Abrir GPX" estão nas Definições. Na pesquisa, favoritos e categorias são duas linhas que deslizam para o lado (os resultados cabem por cima do teclado). Nas Definições não há textos de explicação (ocupam espaço): quando é preciso, um (?) ao lado da opção mostra uma frase curta. As Definições são secções, pela ordem que o David pediu (Mapa, Curvas, Na viagem, Assistente de voz, Importar, Sem rede, Segurança, Depósito, App e cópias, Ligações), que começam todas fechadas; as opções de um toque ficam numa linha fina (nome à esquerda, botões à direita), porque não se mexe nelas com luvas.
O telemóvel vai no guiador de uma CFMoto 450MT (ao lado do painel, um pouco longe): o mapa ocupa quase tudo.
Aspeto "painel" (dez. 2026, `css/look.css`; o aspeto antigo está no ramo `aspeto-antigo`): barras fixas e opacas em vez
de cartões a flutuar. Em pé: barra de cima (pesquisa, ou com rota o bloco lilás da próxima viragem `#turn-box` com o destino
e o ✕ lá dentro, sem faixa por baixo) e painel em baixo (velocidade à esquerda, três números, ☰ à direita). Deitado (`orientation: landscape` e altura
≤ 560 px): coluna de instrumentos à esquerda (`--side`, 238 px (206 px em ecrãs com menos de 800 px) + recorte da câmara) com viragem, destino, desenho da próxima curva
(`#curve-box`: forma da estrada com a cor da gravidade, virada para onde vais), velocidade e números; o `#map` começa
a seguir a ela. Cancelar (✕) largo (108×56) e centrar grande (104×96) para as luvas. Sem botão de tema (está nas Definições). Definições: em pé redondo encostado à direita (bússola à esquerda dele), deitado ao lado do ☰.
Com rota, ☰ e Definições só aparecem parado há ≥ 5 s (`body.halted`, main.js); a andar, tocar no painel dos números
(ou no desenho da curva) abre o menu. Inclinómetro, tempo e placa da estrada por cima do mapa;
painéis como painel à esquerda. O botão de centrar só aparece quando deixas de seguir (`body.following`).
Se mexeste no mapa, ele fica onde o puseste até tocares em centrar: nem o GPS, nem fechar uma volta/percurso, nem acabar a rota o puxam de volta.
Testes "deitado": os comandos tapam < 12% do mapa e o mapa fica com ≥ 70% da largura.
Menu Viagem: grelha de 4 (ícone em cima, nome por baixo); Casa e Trabalho/Escola lado a lado.

## Desempenho e aspeto
Linhas do mapa em SVG com `padding: 0.6` (não usar `preferCanvas`: as camadas atrasavam-se ao mover/zoom).
A rota ativa vai no pane `routePane` (z 350, entre o mapa e os marcadores), criado DENTRO do `rotatePane` do
leaflet-rotate (fora dele a linha não acompanha o mapa e desaparece), com `mix-blend-mode` (screen no escuro,
multiply no claro) e largura que acompanha o zoom: o David quer que pareça parte do mapa e não uma linha por cima.

## Parecer uma app (dez. 2026)
- Nunca `window.prompt/confirm/alert`: usar `RC.prompt / RC.confirm / RC.showText` (dialog.js).
- Ícone: estrada em curva com seta, grafite sobre lilás (Android com ícone adaptável).
  A mota no mapa é lilás por omissão.
- Cores: grafite (`--dash` nas barras) e lilás (`--accent`, nunca usado no mapa: as curvas são verde/amarelo/laranja/
  vermelho e a rota é escura); texto em cima do lilás = `--on-accent`. Letra: Barlow e Barlow Condensed (números).
- Ícones do menu: símbolos SVG de linha no início do `index.html` (`#i-…`, traço 1,9, pontas redondas), num quadrado
  arredondado. Emojis só no mapa (locais, bombas, polícia…) e nas mensagens.
- Etiquetas em letra normal (nada de MAIÚSCULAS pequenas). Toque: o botão encolhe (`scale(.96)`) e, na app
  Android, vibra de leve (`RC.haptic`). Barras do telemóvel com a cor do tema (`RCAndroid.bars`).

## LOCK Down (dez. 2026)
- Cada viagem guardada no diário (volta gravada, viagem com rota, "andaste sem a app?" confirmado) vai para o LOCK
  Down do mesmo telemóvel, que dá 300 pontos por hora em andamento (proporcional, 6 min = 30). Os pontos e as
  repetidas são decididos lá. Nada vai pela internet, nunca para o telemóvel de outra pessoa.
- Definições › Ligações: "Dar pontos" vem desligado, porque o Android não distingue a mota do carro. Só contam as
  viagens que começam depois de ligar (sem horas antigas). A linha só aparece com o LOCK Down instalado.
- Viagens com rota mandam os minutos sem as paragens longas (> 3 min).
