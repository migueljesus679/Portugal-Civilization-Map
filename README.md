# Portugal — Mapa de Civilização em Tempo Real

Mapa de Portugal em hexágonos, ao estilo dos jogos de estratégia por turnos, construído com **dados reais**:
o terreno vem de dados de altitude e de ocupação do solo, e as camadas ao vivo (meteorologia, avisos, incêndios,
sismos e qualidade do ar) atualizam-se a cada 5 minutos.

![Visão geral](docs/visao-geral.jpg)
![Zoom na Serra da Estrela](docs/zoom-serra-da-estrela.jpg)

## Como abrir

É uma página estática; não precisa de servidor próprio, mas precisa de ser servida por HTTP (não abre com `file://`):

```bash
python3 -m http.server 8000
# abrir http://localhost:8000
```

- `?demo=1` — mostra o mapa com **dados fictícios** (útil sem internet ou para ver todas as camadas a funcionar).
- Rato: arrastar para mover, roda para zoom. Teclado: `+` / `-`, `0` para repor a vista, `Esc` fecha o painel.
- Clicar numa cidade (ou num hexágono) abre o painel do distrito.

### Publicar no GitHub Pages
Settings → Pages → *Deploy from a branch* → escolher o ramo e a pasta `/ (root)`.

## O que é real e de onde vem

| Camada | Fonte | Atualização |
|---|---|---|
| Distritos e regiões autónomas | [Natural Earth](https://www.naturalearthdata.com/) admin-1 (domínio público) | estático |
| Altitude (planície / colinas / montanha) | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (SRTM e outros) | estático |
| Floresta, cultivo, urbano, mato, zonas húmidas, água | [ESA WorldCover 2021](https://esa-worldcover.org/) 10 m (CC BY 4.0) | estático |
| População das cidades | Censos 2021 (INE), população do concelho | estático |
| Temperatura, tempo, vento, humidade | [Open-Meteo](https://open-meteo.com/) | ao vivo |
| Qualidade do ar (índice europeu, PM2.5…) | [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api) (CAMS) | ao vivo |
| Avisos meteorológicos | [IPMA](https://api.ipma.pt/) | ao vivo |
| Sismos (últimas 48 h) | IPMA (recurso: USGS) | ao vivo |
| Incêndios ativos | [fogos.pt](https://fogos.pt/) (dados ANEPC) | ao vivo |

Cada fonte ao vivo é independente: se uma falhar, as outras continuam e a barra inferior indica qual está indisponível.

> Nota: os pedidos às APIs são feitos diretamente pelo navegador. Se alguma fonte bloquear pedidos de outros sites
> (CORS), essa camada aparece como "indisponível". As do Open-Meteo permitem-no de certeza.

## Regenerar o terreno

O ficheiro `data/map.json` já está incluído. Para o gerar de novo (por exemplo, com hexágonos mais pequenos):

```bash
pip install numpy pillow shapely rasterio
python3 tools/build_data.py
```

O tamanho dos hexágonos e as regiões estão em `REGIONS`, no topo de `tools/build_data.py`.

## Estrutura

```
index.html            página
css/style.css         aspeto (barra de recursos, estandartes, painéis)
js/geo.js             grelha hexagonal e colocação das regiões (Açores e Madeira em caixas)
js/render.js          desenho do terreno, fronteiras, cidades, incêndios e sismos animados
js/live.js            fontes de dados ao vivo + modo demonstração
js/main.js            câmara, interação, painel de cidade, notícias
data/map.json         grelha gerada (terreno, altitude, distrito)
data/cities.json      capitais de distrito e das ilhas
tools/build_data.py   gerador da grelha
```
