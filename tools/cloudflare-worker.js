// Proxy na nuvem para o mapa publicado no GitHub Pages (Cloudflare Worker, plano gratuito).
//
// Faz, a partir da Cloudflare, os pedidos que o navegador não consegue fazer diretamente
// (aviões: adsb.lol, airplanes.live, OpenSky; incêndios: fogos.pt com a tua chave).
// É o equivalente na nuvem de tools/servidor.py. Instruções passo a passo no README
// ("Publicar no GitHub Pages com aviões e incêndios").
//
// Configuração no painel da Cloudflare (Worker → Settings → Variables and Secrets):
//   FOGOS_TOKEN  (Secret)  a chave da API do fogos.pt. Nunca a ponhas no código nem no GitHub.
//   ORIGENS      (Text)    sites autorizados a usar este proxy, separados por vírgulas,
//                          p. ex. https://o-teu-utilizador.github.io  (vazio = qualquer site)
//   USER_AGENT   (Text)    opcional: o User-Agent que indicaste ao fogos.pt
//
// Teste depois de publicar:  https://<o-teu-worker>.workers.dev/ping

const PERMITIDOS = {
  "api.fogos.pt": 60,        // segundos de cache na Cloudflare
  "api.adsb.lol": 8,
  "api.airplanes.live": 8,
  "opensky-network.org": 60,
};

export default {
  async fetch(request, env, ctx) {
    const origem = request.headers.get("Origin") || "";
    // o navegador só envia «https://dominio» (sem caminho): aceita-se também a morada completa do site
    const soOrigem = (s) => { try { return new URL(s).origin; } catch (e) { return s; } };
    const lista = (env.ORIGENS || "").split(",").map((s) => soOrigem(s.trim())).filter(Boolean);
    const autorizada = !lista.length || !origem || lista.includes(origem);
    const cors = {
      "Access-Control-Allow-Origin": lista.length ? (autorizada && origem ? origem : lista[0]) : "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") return json({ erro: "só GET" }, 405);
    if (!autorizada) return json({ erro: "site não autorizado (ver ORIGENS)" }, 403);

    const url = new URL(request.url);
    if (url.pathname === "/ping") return json({ ok: true, hosts: Object.keys(PERMITIDOS), fogosToken: !!env.FOGOS_TOKEN });

    const alvo = url.searchParams.get("u") || "";
    let destino;
    try { destino = new URL(alvo); } catch (e) { return json({ erro: "falta ?u=<endereço>" }, 400); }
    if (destino.protocol !== "https:" || !(destino.hostname in PERMITIDOS)) return json({ erro: "anfitrião não permitido" }, 403);

    // cache partilhada: muitos visitantes ao mesmo tempo = um só pedido à fonte
    const ttl = PERMITIDOS[destino.hostname];
    const chave = new Request("https://cache.local/" + encodeURIComponent(destino.href));
    const cache = caches.default;
    const guardada = await cache.match(chave);
    if (guardada) return new Response(guardada.body, { status: guardada.status, headers: { ...cors, "Content-Type": guardada.headers.get("Content-Type") || "application/json", "X-Cache": "HIT" } });

    const cab = { "User-Agent": env.USER_AGENT || "mapa-portugal/1.0 (visualizador pessoal)", Accept: "application/json" };
    if (destino.hostname === "api.fogos.pt" && env.FOGOS_TOKEN) cab["FOGOS-PT-AUTH"] = env.FOGOS_TOKEN;
    let r;
    try {
      r = await fetch(destino.href, { headers: cab });
    } catch (e) {
      return json({ erro: `${destino.hostname}: ${e.message}` }, 502);
    }
    const corpo = await r.arrayBuffer();
    const tipo = r.headers.get("Content-Type") || "application/json";
    if (r.ok) {
      const paraCache = new Response(corpo.slice(0), { status: 200, headers: { "Content-Type": tipo, "Cache-Control": `max-age=${ttl}` } });
      ctx.waitUntil(cache.put(chave, paraCache));
    }
    return new Response(corpo, { status: r.status, headers: { ...cors, "Content-Type": tipo, "X-Cache": "MISS" } });
  },
};
