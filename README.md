# Portugal — Mapa de Civilização em Tempo Real

Mapa de Portugal em hexágonos de 2 km, ao estilo dos jogos de estratégia por turnos, construído com **dados reais**:
terreno, florestas, vinhas, montado, cidades, rios, autoestradas, barragens, parques eólicos e castelos vêm de dados
abertos, e as camadas ao vivo (tempo, nuvens e chuva, avisos, incêndios, sismos, qualidade do ar e aviões) atualizam-se
sozinhas. O ciclo dia/noite segue o sol real.

![Visão geral](docs/visao-geral.jpg)
![Porto e Gaia em detalhe](docs/zoom-porto.jpg)
![Serra da Estrela](docs/zoom-serra-da-estrela.jpg)
![O Porto à noite, com chuva](docs/noite-porto.jpg)

## Como abrir

**Recomendado — com o servidor local** (só precisa do Python 3, sem instalar nada):

```bash
python3 tools/servidor.py          # Windows: py tools\servidor.py, ou duplo clique em iniciar-mapa.bat
# abre sozinho http://localhost:8000
```

O servidor serve o mapa e faz por ti os pedidos às fontes que o navegador bloqueia quando é a página a pedi-los
(aviões do adsb.lol, airplanes.live e OpenSky: CORS, filtros de anúncios ou recusa de pedidos de navegador, como o
`HTTP 403` do airplanes.live). Só aceita ligações do próprio computador e só reencaminha para os serviços listados.
A barra inferior diz «via servidor local» quando está ativo. Deixa a janela do servidor aberta enquanto usas o mapa.

**Incêndios (fogos.pt):** a API do fogos.pt passou a exigir uma chave pessoal em todos os pedidos (cabeçalho
`X-API-Key`), atribuída a pedido em [fogos.pt/api](https://fogos.pt/api) (ver também os
[termos](https://fogos.pt/api-termos), que pedem atribuição e proíbem uso comercial). Quando a tiveres:

1. cria o ficheiro `tools/fogos-token.txt` com a chave na primeira linha (o ficheiro está no `.gitignore`);
2. abre o mapa com o servidor local (ele junta a chave aos pedidos ao `api.fogos.pt` e a chave nunca chega à página).

No GitHub Pages a chave vai para o segredo `FOGOS_TOKEN` do Cloudflare Worker (ver acima).

Também podes passar a chave com `--fogos-token` ou pela variável `FOGOS_PT_TOKEN`, e um User-Agent próprio com
`--user-agent` se o fogos.pt o pedir.

Também funciona como página estática simples (sem o proxy, algumas fontes podem ficar indisponíveis):

```bash
python3 -m http.server 8000
# abrir http://localhost:8000
```

- `?demo=1` — **dados ao vivo fictícios** (útil sem internet ou para ver todas as camadas a funcionar).
- `?hora=22:00` — simula outra hora do dia (para ver a noite e as luzes das cidades).

### Publicar no GitHub Pages
Settings → Pages → *Deploy from a branch* → escolher o ramo e a pasta `/ (root)`.

O GitHub Pages só guarda ficheiros: não consegue fazer pedidos em nome da página. Meteorologia, avisos, sismos e
qualidade do ar funcionam diretamente, mas **aviões e incêndios precisam de um intermediário**. A solução gratuita é
um Cloudflare Worker (`tools/cloudflare-worker.js`), que faz o mesmo que o servidor local, mas na nuvem:

1. Cria uma conta gratuita em [dash.cloudflare.com](https://dash.cloudflare.com/sign-up).
2. **Compute → Workers & Pages → Create application → Start with Hello World!**, dá-lhe um nome
   (p. ex. `mapa-portugal`) e carrega em **Deploy**.
3. **Edit code**: apaga o código de exemplo, cola o conteúdo de `tools/cloudflare-worker.js` e carrega em **Deploy**.
4. No Worker, **Settings → Variables and Secrets → Add**:
   - `FOGOS_TOKEN`, tipo **Secret**, com a chave do fogos.pt (fica cifrada na Cloudflare; nunca a ponhas no GitHub);
   - `ORIGENS`, tipo **Text**, com o endereço do teu site, p. ex. `https://o-teu-utilizador.github.io`
     (só esse site pode usar o Worker; sem esta variável qualquer site pode usar o teu Worker, e a tua chave).
5. **Aviões:** as fontes comunitárias (adsb.lol, adsb.fi, airplanes.live) recusam pedidos vindos da Cloudflare
   (limite partilhado, proteção anti-robôs ou chave obrigatória). A que funciona é a **OpenSky**, com uma conta
   gratuita: em [opensky-network.org](https://opensky-network.org/) regista-te, vai a **Account → API client**, cria um
   cliente e junta ao Worker dois segredos, `OPENSKY_CLIENT_ID` e `OPENSKY_CLIENT_SECRET` (tipo **Secret**).
   Dá 4000 créditos por dia; o mapa gasta 1 por pedido e o Worker pede no máximo de 30 em 30 s, partilhado por todos
   os visitantes (até 2880 por dia). Cobre o continente; os Açores e a Madeira têm pouca cobertura na OpenSky.
6. Abre `https://<nome-do-worker>.<subdomínio>.workers.dev/ping` — deve mostrar `"ok":true`, `"fogosToken":true`
   e, com a OpenSky, `"openskyAuth":true`.
   Se mudares variáveis ou segredos depois de publicar, confirma em **Deployments** que a versão mais recente está
   ativa (senão: ⋯ → **Promote version**). `…/diagnostico` pergunta uma vez a cada fonte e mostra o que respondeu.
7. Põe esse endereço (sem `/ping`) em `PROXY_NUVEM`, no ficheiro `js/config.js`, e publica.
   Para experimentar antes, abre o mapa com `?proxy=https://<nome-do-worker>.<subdomínio>.workers.dev`.

A barra inferior passa a dizer «via proxy na nuvem». O plano gratuito da Cloudflare dá 100 000 pedidos por dia
(um separador aberto gasta cerca de 750 por hora, sobretudo com os aviões), e o Worker guarda as respostas alguns
segundos, para vários visitantes não multiplicarem os pedidos às fontes.

## O que se pode fazer

- **Explorar**: arrastar, roda do rato ou dois dedos para zoom (do país inteiro até cada hexágono), duplo clique para
  aproximar (Shift + duplo clique afasta), setas do teclado, `+` / `-`, `0` repõe a vista. O minimapa (canto inferior
  direito) também se pode arrastar. `F` ou o botão ⛶ põem em ecrã inteiro.
- **Distritos** (botão 🗺️ ou tecla `D`): o mapa voa até ao distrito, escurece o resto do país e mostra todos os seus
  concelhos. O painel do distrito tem população, área, tempo agora em todos os concelhos (mínima e máxima), previsão
  e qualidade do ar na capital, avisos, incêndios e sismos, a lista de concelhos (clicar visita cada um), serviços,
  território, recursos e rendimentos. `[` e `]` (ou PgUp / PgDn) passam ao distrito anterior / seguinte; `Esc` volta
  do concelho ao distrito e depois ao país.
- **Hexágonos**: passar o rato mostra o terreno, a altitude, o concelho, o tempo naquele sítio e os rendimentos
  (🌾 comida, ⚙️ produção, 💰 ouro, 🔬 ciência, 🎭 cultura), calculados a partir do que lá existe de facto.
- **Concelhos**: os 308 concelhos têm estandarte com população, tempo atual e avisos; com mais zoom aparecem as
  estatísticas (negócios, restauração, alojamento, ensino, saúde, património) e títulos como *Capital do Norte*,
  *Teto de Portugal* ou *Capital do vento*. Clicar abre o painel do concelho: população e posição no país, área,
  densidade, ponto mais alto, tempo agora e previsão para 4 dias, qualidade do ar, avisos, incêndios e sismos
  próximos, serviços, ocupação do território, recursos e monumentos.
- **Lentes** (teclas `1`–`7`): Terreno, Política (distritos), População (densidade), Relevo, Temperatura (ao vivo),
  Turismo (alojamentos por habitante) e Comércio (negócios por habitante).
- **Camadas**: estandartes, rios, ferrovia, autoestradas, grelha, recursos, nuvens e chuva, dia/noite, aviões,
  incêndios, sismos, avisos IPMA, fronteiras e névoa sobre Espanha — cada uma liga e desliga.
- **Aviões**: os voos sobre Portugal movem-se em tempo real; clicar num avião segue-o.
- **Pesquisa** (`/`): distritos, concelhos e monumentos Património Mundial, com voo até lá.
- **Notícias do Reino**: incêndios, avisos e sismos recentes; clicar leva ao local.

## O que é real e de onde vem

| Camada | Fonte | Atualização |
|---|---|---|
| Concelhos, distritos, sedes, população, rios, estradas, ferrovia, barragens, eólicas, solares, aeroportos, castelos, universidades, praias, vinhas, pomares, salinas, estufas, pedreiras, serviços | [Overture Maps](https://overturemaps.org/) (sobretudo OpenStreetMap, ODbL) | estático |
| Floresta, cultivo, pastagem, mato, urbano, zonas húmidas, água | [ESA WorldCover 2021](https://esa-worldcover.org/) 10 m (CC BY 4.0) | estático |
| Altitude (planície / colinas / montanha / neve) | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (SRTM e outros) | estático |
| Monumentos Património Mundial, minas e portos principais | lista curada em `tools/curated.json` | estático |
| Temperatura, tempo, nuvens, chuva, vento, previsão | [Open-Meteo](https://open-meteo.com/) (grelha de pontos, interpolada) | 15 min |
| Qualidade do ar (índice europeu, PM2.5…) | [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api) (CAMS) | 15 min |
| Avisos meteorológicos | [IPMA](https://api.ipma.pt/) | 5 min |
| Sismos (últimas 48 h) | IPMA (recurso: USGS) | 5 min |
| Incêndios ativos | [fogos.pt](https://fogos.pt/) (dados ANEPC; precisa de chave e de proxy: Worker ou servidor local) | 5 min |
| Aviões | [adsb.lol](https://adsb.lol/) (recursos: [adsb.fi](https://adsb.fi/), [airplanes.live](https://airplanes.live/), [OpenSky](https://opensky-network.org/)) | 15 s (OpenSky: 1 min) |
| Dia e noite | posição real do sol, calculada no navegador | contínuo |

Cada fonte ao vivo é independente: se uma falhar, as outras continuam e a barra inferior diz o que está indisponível
(passar o rato por cima mostra o motivo; também fica na consola do navegador, F12).
Sem o servidor local os pedidos são feitos diretamente pelo navegador; se alguma fonte bloquear pedidos de outros
sites (CORS), essa camada aparece como indisponível e a dica da barra inferior sugere usar `tools/servidor.py`.
No GitHub Pages, aviões e incêndios passam pelo Cloudflare Worker (ver «Publicar no GitHub Pages»).

## Desempenho

- O mapa é desenhado em blocos guardados em cache; um bloco novo é desenhado **aos bocados ao longo de vários
  quadros**, para o arrasto e o zoom nunca pararem (enquanto isso mostra-se a versão anterior ou a de menor detalhe).
- O detalhe de cada hexágono (árvores, casas, campos) vem de **sprites** pré-desenhados por tipo de terreno e zoom.
- Quando o ecrã está pronto, os blocos à volta são preparados em tempo livre.
- Nuvens e sombras são pintadas a meia resolução; a chuva consulta uma cache de tempo por quadrícula de 4 km.
- Os estandartes só tocam no DOM quando mudam; a dica do rato só é refeita ao mudar de hexágono.

## Regenerar os dados

Os ficheiros em `data/` já estão incluídos. Para os gerar de novo:

```bash
pip install pyarrow numpy pillow shapely rasterio pyproj
python3 tools/fetch_overture.py        # descarrega os extratos da Overture para .cache/ (~1 GB)
python3 tools/build_data.py            # gera data/map.json, data/concelhos.json, data/vectors.json
```

O tamanho dos hexágonos e as regiões estão em `REGIONS`, no topo de `tools/build_data.py`.
`PTMAP_REUSE=1` reaproveita a grelha já calculada quando só se mexe nos concelhos ou nos vetores.

## Estrutura

```
index.html              página
css/style.css           aspeto (barra de recursos, estandartes, painéis, lentes)
js/main.js              arranque, câmara, interação, atualizações ao vivo
js/geo.js               grelha hexagonal, regiões (Açores e Madeira em caixas), sol
js/art.js               arte procedimental dos hexágonos (árvores, casas, campos, vinhas, montanhas, cidades)
js/chunks.js            desenho em blocos com vários níveis de detalhe, fronteiras, rios e estradas
js/fx.js                animações: dia/noite, luzes, nuvens, chuva, neve, relâmpagos, incêndios, sismos, aviões
js/lenses.js            lentes (política, população, relevo, temperatura, turismo, comércio)
js/live.js              fontes ao vivo + modo demonstração (usa o proxy local quando existe)
tools/servidor.py       servidor local com proxy para incêndios e aviões (só biblioteca padrão)
tools/cloudflare-worker.js  o mesmo proxy na nuvem, para o mapa publicado no GitHub Pages
js/config.js            endereço do Worker (PROXY_NUVEM)
iniciar-mapa.bat        abre o servidor local no Windows com duplo clique
js/ui.js                estandartes, dicas, painel do concelho, minimapa, pesquisa
data/map.json           grelha (terreno, ocupação, altitude, concelho, recursos)
data/concelhos.json     308 concelhos: sede, população, área, estatísticas, títulos
data/vectors.json       rios, autoestradas e ferrovia
tools/fetch_overture.py descarrega os dados da Overture Maps
tools/build_data.py     gera os ficheiros de data/
tools/curated.json      monumentos, minas e portos
```
