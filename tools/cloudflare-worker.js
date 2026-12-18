// Proxy na nuvem para o mapa publicado no GitHub Pages (Cloudflare Worker, plano gratuito).
//
// Faz, a partir da Cloudflare, os pedidos que o navegador não consegue fazer diretamente
// (aviões: OpenSky com a tua conta, e adsb.lol, adsb.fi, airplanes.live quando aceitam;
// incêndios: fogos.pt com a tua chave).
// É o equivalente na nuvem de tools/servidor.py. Instruções passo a passo no README
// ("Publicar no GitHub Pages").
//
// Configuração no painel da Cloudflare (Worker → Settings → Variables and Secrets):
//   FOGOS_TOKEN  (Secret)  a chave da API do fogos.pt. Nunca a ponhas no código nem no GitHub.
//   ORIGENS      (Text)    sites autorizados a usar este proxy, separados por vírgulas,
//                          p. ex. https://o-teu-utilizador.github.io  (vazio = qualquer site)
//   USER_AGENT   (Text)    opcional: o User-Agent que indicaste ao fogos.pt
//   OPENSKY_CLIENT_ID      (Secret)  opcional, mas é o que traz os aviões: cliente de API da tua conta
//   OPENSKY_CLIENT_SECRET  (Secret)  gratuita na OpenSky (opensky-network.org → Account → API client)
//
// Testes depois de publicar:
//   https://<o-teu-worker>.workers.dev/ping         o Worker está no ar? vê a chave?
//   https://<o-teu-worker>.workers.dev/diagnostico  pergunta uma vez a cada fonte e mostra o que respondeu

const PERMITIDOS = {
  "api.fogos.pt": 60,        // segundos de cache na Cloudflare
  "api.adsb.lol": 8,
  "opendata.adsb.fi": 8,
  "api.airplanes.live": 8,
  "opensky-network.org": 30, // com conta: 1 crédito por pedido (área < 25 graus²), 4000 créditos/dia
};

// OpenSky: OAuth2 «client credentials»; o token dura 30 min e fica só na memória do Worker
let osToken = null;
const temOpenSky = (env) => !!(env.OPENSKY_CLIENT_ID && env.OPENSKY_CLIENT_SECRET);
async function tokenOpenSky(env) {
  if (!temOpenSky(env)) return null;
  if (osToken && Date.now() < osToken.exp) return osToken.token;
  const r = await fetch("https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: env.OPENSKY_CLIENT_ID, client_secret: env.OPENSKY_CLIENT_SECRET }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`OpenSky recusou a autenticação (HTTP ${r.status}): confirma OPENSKY_CLIENT_ID e OPENSKY_CLIENT_SECRET`);
  const j = await r.json();
  osToken = { token: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 1800) - 120) * 1000 };
  return osToken.token;
}

async function cabecalhos(host, env) {
  const cab = { "User-Agent": env.USER_AGENT || "mapa-portugal/1.0 (visualizador pessoal)", Accept: "application/json" };
  // o fogos.pt só aceita a chave em X-API-Key (e recusa o pedido se vier noutro cabeçalho)
  if (host === "api.fogos.pt" && env.FOGOS_TOKEN) cab[env.FOGOS_HEADER || "X-API-Key"] = env.FOGOS_TOKEN;
  if (host === "opensky-network.org") {
    const t = await tokenOpenSky(env);
    if (t) cab.Authorization = "Bearer " + t;
  }
  return cab;
}

const VERSAO = 3;
const TESTES = [
  ["fogos.pt", "https://api.fogos.pt/v2/incidents/active"],
  ["adsb.lol", "https://api.adsb.lol/v2/lat/39.6/lon/-8/dist/250"],
  ["adsb.fi", "https://opendata.adsb.fi/api/v2/lat/39.6/lon/-8/dist/250"],
  ["airplanes.live", "https://api.airplanes.live/v2/point/39.6/-8/250"],
  ["OpenSky", "https://opensky-network.org/api/states/all?lamin=36.9&lomin=-10&lamax=42.2&lomax=-5.6"],
];

async function diagnostico(env) {
  const res = await Promise.all(TESTES.map(async ([fonte, u]) => {
    const t0 = Date.now();
    try {
      const r = await fetch(u, { headers: await cabecalhos(new URL(u).hostname, env), signal: AbortSignal.timeout(20000) });
      const txt = await r.text();
      const o = { fonte, estado: r.status, ms: Date.now() - t0 };
      for (const h of ["retry-after", "cf-mitigated", "server", "content-type"]) if (r.headers.get(h)) o[h] = r.headers.get(h);
      if (r.ok) {
        try {
          const j = JSON.parse(txt);
          const n = (j.ac || j.aircraft || j.states || j.data || (Array.isArray(j) ? j : null) || []).length;
          o.resumo = `${n} registos`;
        } catch (e) { o.resumo = "resposta não é JSON"; }
      } else o.corpo = txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
      return o;
    } catch (e) {
      return { fonte, erro: e.name === "TimeoutError" ? "sem resposta em 20 s" : e.message, ms: Date.now() - t0 };
    }
  }));
  return { versao: VERSAO, fogosToken: !!env.FOGOS_TOKEN, openskyConta: temOpenSky(env), userAgent: (await cabecalhos("", env))["User-Agent"], fontes: res };
}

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
      "Access-Control-Expose-Headers": "Retry-After, X-Cache",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj, null, 2), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") return json({ erro: "só GET" }, 405);
    if (!autorizada) return json({ erro: "site não autorizado (ver ORIGENS)" }, 403);

    const url = new URL(request.url);
    if (url.pathname === "/ping") return json({ ok: true, versao: VERSAO, hosts: Object.keys(PERMITIDOS), fogosToken: !!env.FOGOS_TOKEN, openskyAuth: temOpenSky(env) });
    if (url.pathname === "/diagnostico") return json(await diagnostico(env));

    const alvo = url.searchParams.get("u") || "";
    let destino;
    try { destino = new URL(alvo); } catch (e) { return json({ erro: "falta ?u=<endereço>" }, 400); }
    if (destino.protocol !== "https:" || !(destino.hostname in PERMITIDOS)) return json({ erro: "anfitrião não permitido" }, 403);

    // cache partilhada: muitos visitantes ao mesmo tempo = um só pedido à fonte
    const ttl = PERMITIDOS[destino.hostname];
    const chave = new Request("https://cache.local/" + encodeURIComponent(destino.href));
    const cache = caches.default;
    const guardada = await cache.match(chave);
    if (guardada) return new Response(guardada.body, { status: 200, headers: { ...cors, "Content-Type": guardada.headers.get("Content-Type") || "application/json", "X-Cache": "HIT" } });

    let r;
    try {
      r = await fetch(destino.href, { headers: await cabecalhos(destino.hostname, env) });
    } catch (e) {
      return json({ erro: `${destino.hostname}: ${e.message}` }, 502);
    }
    const corpo = await r.arrayBuffer();
    const tipo = r.headers.get("Content-Type") || "application/json";
    const retry = r.headers.get("Retry-After");
    // as recusas não se guardam: é o mapa que põe a fonte em pausa (e lê o Retry-After)
    if (r.ok) {
      ctx.waitUntil(cache.put(chave, new Response(corpo.slice(0), { status: 200, headers: { "Content-Type": tipo, "Cache-Control": `max-age=${ttl}` } })));
    }
    const h = { ...cors, "Content-Type": tipo, "X-Cache": "MISS" };
    if (retry) h["Retry-After"] = retry;
    return new Response(corpo, { status: r.status, headers: h });
  },
};
