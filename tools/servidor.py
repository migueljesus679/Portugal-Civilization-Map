#!/usr/bin/env python3
"""Servidor local do mapa, com um pequeno proxy para as fontes que o navegador bloqueia.

Alguns serviços (fogos.pt, adsb.lol, airplanes.live, OpenSky) não respondem a pedidos feitos
diretamente por uma página web (CORS, filtros de anúncios ou recusa de pedidos de navegador).
Este servidor serve o mapa e faz esses pedidos por ti, a partir do teu computador.

Uso:
    python3 tools/servidor.py            (Windows: py tools\\servidor.py)
    python3 tools/servidor.py --porta 8080 --sem-abrir

Incêndios: a API do fogos.pt passou a exigir uma chave pessoal (cabeçalho FOGOS-PT-AUTH), pedida em
https://fogos.pt/api. Quando a tiveres, guarda-a na primeira linha de tools/fogos-token.txt (este ficheiro
não vai para o git) ou passa-a com --fogos-token / variável FOGOS_PT_TOKEN. Fica só neste computador:
nunca é enviada para a página nem para outro serviço além do api.fogos.pt.
Se o fogos.pt te pedir um User-Agent específico, usa --user-agent "...".

Depois abre http://localhost:8000/ (abre sozinho por omissão).
Só usa a biblioteca padrão do Python 3.8+ e só aceita ligações deste computador.
"""
import argparse
import json
import os
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# só estes anfitriões podem ser pedidos através do proxy (não é um proxy aberto)
PERMITIDOS = {
    "api.fogos.pt",
    "api.adsb.lol",
    "opendata.adsb.fi",
    "api.airplanes.live",
    "opensky-network.org",
}
CACHE_S = 8          # respostas repetidas dentro deste intervalo vêm da memória
TEMPO_LIMITE = 25    # segundos
CABECALHOS = {
    "User-Agent": "mapa-portugal-local/1.0 (visualizador pessoal)",
    "Accept": "application/json",
}
FICHEIRO_TOKEN = os.path.join(RAIZ, "tools", "fogos-token.txt")
FOGOS_TOKEN = ""  # definido em main()


def ler_token(arg):
    if arg:
        return arg.strip()
    if os.environ.get("FOGOS_PT_TOKEN"):
        return os.environ["FOGOS_PT_TOKEN"].strip()
    try:
        with open(FICHEIRO_TOKEN, encoding="utf-8") as f:
            linha = f.readline().strip()
            return "" if linha.startswith("#") else linha
    except OSError:
        return ""

_cache = {}
_trinco = threading.Lock()
_ssl = ssl.create_default_context()


def buscar(url):
    agora = time.time()
    with _trinco:
        hit = _cache.get(url)
        if hit and agora - hit[0] < CACHE_S:
            return hit[1], hit[2], hit[3]
    cab = dict(CABECALHOS)
    if FOGOS_TOKEN and urllib.parse.urlsplit(url).hostname == "api.fogos.pt":
        cab["FOGOS-PT-AUTH"] = FOGOS_TOKEN  # só para o fogos.pt (a documentação já usou os dois nomes)
        cab["X-API-Key"] = FOGOS_TOKEN
    pedido = urllib.request.Request(url, headers=cab)
    try:
        with urllib.request.urlopen(pedido, timeout=TEMPO_LIMITE, context=_ssl) as r:
            corpo, estado, tipo = r.read(), r.status, r.headers.get("Content-Type", "application/json")
    except urllib.error.HTTPError as e:
        corpo, estado, tipo = e.read() or b"", e.code, e.headers.get("Content-Type", "text/plain")
    if estado == 200:
        with _trinco:
            _cache[url] = (agora, estado, tipo, corpo)
            if len(_cache) > 200:
                for k in sorted(_cache, key=lambda k: _cache[k][0])[:100]:
                    del _cache[k]
    return estado, tipo, corpo


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=RAIZ, **kw)

    def end_headers(self):
        # o mapa muda com frequência durante o desenvolvimento: não guardar em cache
        if not self.path.startswith("/data/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def responder(self, estado, tipo, corpo):
        self.send_response(estado)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(corpo)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(corpo)

    def erro_json(self, estado, msg):
        self.responder(estado, "application/json; charset=utf-8", json.dumps({"erro": msg}, ensure_ascii=False).encode())

    def do_GET(self):
        partes = urllib.parse.urlsplit(self.path)
        if partes.path == "/proxy/ping":
            info = {"ok": True, "hosts": sorted(PERMITIDOS), "fogosToken": bool(FOGOS_TOKEN)}
            return self.responder(200, "application/json", json.dumps(info).encode())
        if partes.path == "/proxy":
            url = urllib.parse.parse_qs(partes.query).get("u", [""])[0]
            alvo = urllib.parse.urlsplit(url)
            if alvo.scheme != "https" or alvo.hostname not in PERMITIDOS:
                return self.erro_json(403, "anfitrião não permitido")
            try:
                estado, tipo, corpo = buscar(url)
            except Exception as e:  # rede, DNS, tempo esgotado
                return self.erro_json(502, f"{alvo.hostname}: {getattr(e, 'reason', e)}")
            return self.responder(estado, tipo, corpo)
        return super().do_GET()

    def log_message(self, fmt, *args):
        # só regista os pedidos ao proxy que falharam (o resto é ruído)
        if "/proxy" in self.path and len(args) > 1 and str(args[1])[:1] not in ("2", "3"):
            sys.stderr.write("[proxy] %s %s\n" % (args[1], urllib.parse.unquote(self.path)[:160]))


def main():
    ap = argparse.ArgumentParser(description="Servidor local do mapa de Portugal (com proxy para incêndios e aviões).")
    ap.add_argument("--porta", type=int, default=8000)
    ap.add_argument("--sem-abrir", action="store_true", help="não abrir o navegador")
    ap.add_argument("--fogos-token", default="", help="chave da API do fogos.pt (em alternativa a tools/fogos-token.txt)")
    ap.add_argument("--user-agent", default="", help="User-Agent a usar nos pedidos (o fogos.pt pede um identificável)")
    a = ap.parse_args()
    global FOGOS_TOKEN
    FOGOS_TOKEN = ler_token(a.fogos_token)
    if a.user_agent:
        CABECALHOS["User-Agent"] = a.user_agent
    srv = ThreadingHTTPServer(("127.0.0.1", a.porta), Handler)
    url = f"http://localhost:{a.porta}/"
    print(f"Mapa em {url}  (Ctrl+C para parar)")
    print("Proxy ativo para:", ", ".join(sorted(PERMITIDOS)))
    if FOGOS_TOKEN:
        print("fogos.pt: a usar a chave de acesso configurada.")
    else:
        print("fogos.pt: sem chave de acesso. A API exige agora uma (pede-a em https://fogos.pt/api e guarda-a")
        print("          em tools/fogos-token.txt). Sem ela os incêndios ficam indisponíveis; o resto funciona.")
    if not a.sem_abrir:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nA parar.")


if __name__ == "__main__":
    main()
