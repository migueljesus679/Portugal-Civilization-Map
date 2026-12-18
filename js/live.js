// Fontes de dados em tempo real (pedidos feitos pelo navegador). Cada fonte é independente.
import { PROXY_NUVEM } from "./config.js";

async function getJSON(url, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    let r;
    try {
      r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
    } catch (e) {
      // o navegador não diz se foi a rede ou CORS; o pedido nem chegou a ter resposta
      throw new Error(e.name === "AbortError" ? "tempo esgotado" : "sem resposta (rede ou bloqueio do navegador)");
    }
    if (!r.ok) {
      // a explicação da fonte (JSON ou texto/HTML), resumida
      let m = "";
      try {
        const txt = await r.text();
        try {
          const j = JSON.parse(txt);
          m = [j.erro, j.message, j.error, j.detail].find((v) => typeof v === "string") || "";
        } catch (e) { m = txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); }
      } catch (e) { /* sem corpo */ }
      if (m.length > 110) m = m.slice(0, 107) + "…";
      throw new Error("HTTP " + r.status + (m ? ` (${m})` : ""));
    }
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// Proxy para as fontes que o navegador bloqueia (CORS, filtros, recusa de pedidos de páginas web):
//  - local: tools/servidor.py, quando é ele a servir o mapa;
//  - na nuvem: um Cloudflare Worker (tools/cloudflare-worker.js), para o mapa no GitHub Pages.
let proxy = null, fogosToken = false, openskyAuth = false; // proxy = { base, kind: "local" | "nuvem" }
async function ping(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, { cache: "no-store", signal: ctl.signal });
    const j = r.ok ? await r.json() : null;
    return j?.ok === true ? j : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}
export function cloudProxyUrl() {
  const q = new URLSearchParams(location.search).get("proxy");
  try {
    if (q === "0") localStorage.removeItem("ptmap.proxy");
    else if (q && /^https:\/\//.test(q)) localStorage.setItem("ptmap.proxy", q);
  } catch (e) { /* sem localStorage */ }
  let saved = null;
  try { saved = localStorage.getItem("ptmap.proxy"); } catch (e) { /* idem */ }
  return (saved || PROXY_NUVEM || "").replace(/\/+$/, "");
}
export async function detectProxy() {
  proxy = null; fogosToken = false;
  // o servidor local só existe em localhost (no GitHub Pages nem se pergunta)
  let j = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? await ping("proxy/ping") : null;
  if (j) proxy = { base: "proxy?u=", kind: "local" };
  else {
    const cloud = cloudProxyUrl();
    if (cloud && (j = await ping(cloud + "/ping"))) proxy = { base: cloud + "/?u=", kind: "nuvem" };
  }
  fogosToken = !!j?.fogosToken;
  openskyAuth = !!j?.openskyAuth; // o Worker tem conta OpenSky: passa a ser a fonte principal dos aviões
  return proxy;
}
export const hasProxy = () => !!proxy;
export const proxyKind = () => proxy?.kind || null;
const via = (url) => (proxy ? proxy.base + encodeURIComponent(url) : url);

export const WMO = {
  0: ["Céu limpo", "☀️"], 1: ["Pouco nublado", "🌤️"], 2: ["Parcialmente nublado", "⛅"], 3: ["Nublado", "☁️"],
  45: ["Nevoeiro", "🌫️"], 48: ["Nevoeiro com geada", "🌫️"],
  51: ["Chuvisco fraco", "🌦️"], 53: ["Chuvisco", "🌦️"], 55: ["Chuvisco forte", "🌧️"], 56: ["Chuvisco gelado", "🌧️"], 57: ["Chuvisco gelado", "🌧️"],
  61: ["Chuva fraca", "🌦️"], 63: ["Chuva", "🌧️"], 65: ["Chuva forte", "🌧️"], 66: ["Chuva gelada", "🌧️"], 67: ["Chuva gelada", "🌧️"],
  71: ["Neve fraca", "🌨️"], 73: ["Neve", "🌨️"], 75: ["Neve forte", "❄️"], 77: ["Grãos de neve", "🌨️"],
  80: ["Aguaceiros", "🌦️"], 81: ["Aguaceiros", "🌧️"], 82: ["Aguaceiros fortes", "⛈️"], 85: ["Aguaceiros de neve", "🌨️"], 86: ["Aguaceiros de neve", "❄️"],
  95: ["Trovoada", "⛈️"], 96: ["Trovoada com granizo", "⛈️"], 99: ["Trovoada com granizo", "⛈️"],
};
export const wmo = (code) => WMO[code] || ["—", "❔"];

export function aqiInfo(v) {
  if (v == null) return ["—", "#777"];
  if (v <= 20) return ["Boa", "#50f0e6"];
  if (v <= 40) return ["Razoável", "#50ccaa"];
  if (v <= 60) return ["Moderada", "#f0e641"];
  if (v <= 80) return ["Fraca", "#ff5050"];
  if (v <= 100) return ["Muito fraca", "#960032"];
  return ["Extremamente fraca", "#7d2181"];
}
export const LEVEL_PT = { yellow: "Amarelo", orange: "Laranja", red: "Vermelho" };
const LEVEL_RANK = { green: 0, yellow: 1, orange: 2, red: 3 };

// ------------------------------------------------------------------ grelha meteorológica (Open-Meteo)
export function weatherGridPoints() {
  const pts = [];
  for (let lat = 37.0; lat <= 42.01; lat += 0.5) for (let lon = -9.5; lon <= -6.49; lon += 0.5) pts.push([+lat.toFixed(2), +lon.toFixed(2)]);
  pts.push([32.75, -17.1], [32.7, -16.85], [33.07, -16.33]); // Madeira, Porto Santo
  pts.push([37.78, -25.5], [36.98, -25.1], [38.7, -27.2], [39.05, -28.0], [38.6, -28.1], [38.5, -28.6], [39.45, -31.15]); // Açores
  return pts;
}

const CUR = "temperature_2m,relative_humidity_2m,weather_code,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day";

export async function loadWeatherGrid() {
  const pts = weatherGridPoints();
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${pts.map((p) => p[0]).join(",")}&longitude=${pts.map((p) => p[1]).join(",")}&current=${CUR}&timezone=Europe%2FLisbon`;
  const data = await getJSON(url, 20000);
  const arr = Array.isArray(data) ? data : [data];
  return arr.map((d, i) => ({ lat: pts[i][0], lon: pts[i][1], elev: d.elevation ?? 0, cur: d.current }));
}

// Campo interpolado (IDW) com correção da temperatura pela altitude (-6,5 °C/km)
export class WeatherField {
  constructor(points) {
    this.points = points.filter((p) => p.cur);
    this.ready = this.points.length > 0;
    this.cache = new Map();
  }
  near(lon, lat) {
    const k = 0.5;
    const out = [];
    for (const p of this.points) {
      const dx = (p.lon - lon) * Math.cos((lat * Math.PI) / 180), dy = p.lat - lat;
      const d2 = dx * dx + dy * dy;
      if (d2 < 2.5) out.push([d2, p]);
    }
    if (!out.length) {
      let best = null;
      for (const p of this.points) {
        const d2 = (p.lon - lon) ** 2 + (p.lat - lat) ** 2;
        if (!best || d2 < best[0]) best = [d2, p];
      }
      if (best && best[0] < 4) out.push(best);
    }
    out.sort((a, b) => a[0] - b[0]);
    return out.slice(0, 4).map(([d2, p]) => [1 / (d2 + k * 0.001), p]);
  }
  // amostra rápida com cache por quadrícula de 0,05°
  sample(lon, lat) {
    const key = Math.round(lon * 20) * 10000 + Math.round(lat * 20);
    let v = this.cache.get(key);
    if (v !== undefined) return v;
    const nb = this.near(lon, lat);
    if (!nb.length) { this.cache.set(key, null); return null; }
    let ws = 0, cover = 0, precip = 0, u = 0, vv = 0, temp = 0, elev = 0, maxCode = 0;
    for (const [w, p] of nb) {
      const c = p.cur;
      ws += w;
      cover += w * (c.cloud_cover ?? 0);
      precip += w * (c.precipitation ?? 0);
      temp += w * c.temperature_2m;
      elev += w * p.elev;
      // vento: direção meteorológica (de onde sopra) -> deslocamento visual acelerado
      const a = ((c.wind_direction_10m ?? 0) * Math.PI) / 180, s = (c.wind_speed_10m ?? 0) * 0.075;
      u += w * -Math.sin(a) * s;
      vv += w * Math.cos(a) * s;
      maxCode = Math.max(maxCode, c.weather_code ?? 0);
    }
    const code = nb[0][1].cur.weather_code ?? 0;
    v = {
      cover: cover / ws, precip: precip / ws, u: u / ws, v: vv / ws, temp: temp / ws, elev: elev / ws, code,
      fog: code === 45 || code === 48, snow: (code >= 71 && code <= 77) || code === 85 || code === 86, storm: maxCode >= 95,
    };
    if (v.precip < 0.05 && ((code >= 51 && code <= 67) || (code >= 80 && code <= 82))) v.precip = 0.3;
    if (v.snow && v.precip < 0.05) v.precip = 0.3;
    this.cache.set(key, v);
    return v;
  }
  // tempo num ponto com altitude conhecida
  at(lon, lat, h) {
    const s = this.sample(lon, lat);
    if (!s) return null;
    const nb = this.near(lon, lat);
    const c = nb[0][1].cur;
    return {
      temp: s.temp + 0.0065 * (s.elev - (h ?? s.elev)), code: s.code, cover: s.cover, precip: s.precip,
      wind: c.wind_speed_10m, gust: c.wind_gusts_10m, dir: c.wind_direction_10m, hum: c.relative_humidity_2m, isDay: c.is_day,
    };
  }
}

export async function loadForecast(lat, lon) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset&timezone=Europe%2FLisbon&forecast_days=4`;
  return (await getJSON(url)).daily;
}

export async function loadAir(points) {
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${points.map((p) => p.lat).join(",")}&longitude=${points.map((p) => p.lon).join(",")}&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone&timezone=Europe%2FLisbon`;
  const data = await getJSON(url);
  return (Array.isArray(data) ? data : [data]).map((d) => d.current);
}

// ------------------------------------------------------------------ IPMA, fogos.pt
export async function loadWarnings() {
  const data = await getJSON("https://api.ipma.pt/open-data/forecast/warnings/warnings_www.json");
  const now = Date.now();
  return data
    .filter((w) => w.awarenessLevelID && w.awarenessLevelID !== "green")
    .map((w) => ({ area: w.idAreaAviso, type: w.awarenessTypeName, level: w.awarenessLevelID, start: Date.parse(w.startTime), end: Date.parse(w.endTime), text: w.text || "" }))
    .filter((w) => !(w.end < now));
}

const AREA_ISO = {
  AVR: "PT-01", BJA: "PT-02", BRG: "PT-03", BGC: "PT-04", CBO: "PT-05", CBR: "PT-06", EVR: "PT-07", FAR: "PT-08", GDA: "PT-09",
  LRA: "PT-10", LSB: "PT-11", PTG: "PT-12", PTO: "PT-13", STM: "PT-14", STB: "PT-15", VCT: "PT-16", VRL: "PT-17", VIS: "PT-18",
  AOC: "PT-20", ACE: "PT-20", AOR: "PT-20", MCN: "PT-30", MCS: "PT-30", MRM: "PT-30", MPS: "PT-30", MPS2: "PT-30",
};
export function warningsByIso(warnings) {
  const now = Date.now();
  const out = {};
  for (const w of warnings) {
    const iso = AREA_ISO[w.area];
    if (!iso) continue;
    const active = w.start <= now;
    const e = (out[iso] ||= { level: null, list: [] });
    e.list.push({ ...w, active });
    if (active && (!e.level || LEVEL_RANK[w.level] > LEVEL_RANK[e.level])) e.level = w.level;
  }
  return out;
}

export async function loadQuakes() {
  const since = Date.now() - 48 * 3.6e6;
  try {
    const parts = await Promise.all([7, 3].map((a) => getJSON(`https://api.ipma.pt/open-data/observation/seismic/${a}.json`)));
    const list = [], seen = new Set();
    for (const p of parts) for (const q of p.data || []) {
      const id = q.time + q.lat + q.lon;
      if (seen.has(id)) continue;
      seen.add(id);
      // o IPMA usa -99 quando a magnitude ainda não foi calculada
      const time = Date.parse(q.time), mag = parseFloat(q.magnitud);
      if (!(time >= since) || !isFinite(mag) || mag < -5) continue;
      list.push({ time, mag, lat: +q.lat, lon: +q.lon, depth: +q.depth, place: q.obsRegion || q.local || "", sensed: q.sensed });
    }
    return { list, src: "IPMA" };
  } catch (e) {
    const d = await getJSON("https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minlatitude=30&maxlatitude=44&minlongitude=-33&maxlongitude=-5&minmagnitude=1&starttime=" + new Date(since).toISOString());
    return {
      src: "USGS",
      list: d.features.filter((f) => f.properties.mag != null && f.properties.mag > -5).map((f) => ({ time: f.properties.time, mag: f.properties.mag, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], depth: f.geometry.coordinates[2], place: f.properties.place })),
    };
  }
}

export async function loadFires() {
  // só incêndios (sem "all=1", que traz todas as ocorrências da proteção civil e pode demorar demasiado)
  // A API do fogos.pt passou a exigir uma chave pessoal (cabeçalho X-API-Key). A chave fica no servidor
  // local (tools/fogos-token.txt) e nunca na página; sem ela, explica-se o que falta.
  let d;
  try {
    try { d = await getJSON(via("https://api.fogos.pt/v2/incidents/active"), 25000); }
    catch (e) { d = await getJSON(via("https://api.fogos.pt/new/fires"), 25000); }
  } catch (e) {
    const onde = proxy?.kind === "nuvem" ? "no segredo FOGOS_TOKEN do Cloudflare Worker" : "em tools/fogos-token.txt";
    const hint = !proxy
      ? "o fogos.pt exige uma chave de acesso, usada através do proxy (Cloudflare Worker no GitHub Pages, ou servidor local): ver README"
      : !fogosToken
        ? `falta a chave do fogos.pt ${onde}`
        : `a chave ${onde} foi recusada ou o fogos.pt está em baixo`;
    throw new Error(`${e.message} — ${hint}`);
  }
  return (Array.isArray(d) ? d : d.data || [])
    .map((i) => ({
      id: String(i.id), lat: +i.lat, lon: +i.lng, district: i.district, concelho: i.concelho, freguesia: i.freguesia,
      nature: i.natureza || "", status: i.status || "", man: +i.man || 0, terrain: +i.terrain || 0, aerial: +i.aerial || 0, important: !!i.important,
    }))
    .filter((f) => isFinite(f.lat) && isFinite(f.lon) && f.lat !== 0);
}

// ------------------------------------------------------------------ aviões (ADS-B, fontes comunitárias abertas)
const PLANE_AREAS = [[39.6, -8.0, 250], [32.75, -16.9, 90], [38.4, -27.8, 200]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Várias áreas por fonte: o continente é obrigatório; se uma ilha falhar, segue-se sem ela.
async function areasParallel(areas, mk, ms) {
  const res = await Promise.allSettled(areas.map((a) => getJSON(via(mk(...a)), ms)));
  if (res[0].status === "rejected") throw res[0].reason;
  return res.filter((r) => r.status === "fulfilled").map((r) => r.value);
}
async function areasSequential(areas, mk, ms) { // fontes com limite de 1 pedido por segundo
  const out = [];
  for (let i = 0; i < areas.length; i++) {
    try { out.push(await getJSON(via(mk(...areas[i])), ms)); } catch (e) { if (i === 0) throw e; }
    if (i < areas.length - 1) await sleep(1100);
  }
  return out;
}
// Fontes comunitárias, por ordem de preferência; usa-se a primeira que responder. adsb.fi e airplanes.live aceitam
// 1 pedido por segundo; a OpenSky tem quota diária, por isso só é usada em último recurso e no máximo uma vez por
// minuto (os aviões continuam a mover-se por estimativa entre atualizações).
const PLANE_SOURCES = [
  { name: "adsb.lol", get: (areas) => areasParallel(areas, (la, lo, nm) => `https://api.adsb.lol/v2/lat/${la}/lon/${lo}/dist/${nm}`, 12000) },
  { name: "adsb.fi", get: (areas) => areasSequential(areas, (la, lo, nm) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${nm}`, 12000) },
  { name: "airplanes.live", get: (areas) => areasSequential(areas, (la, lo, nm) => `https://api.airplanes.live/v2/point/${la}/${lo}/${nm}`, 12000) },
  // área < 25 graus² = 1 crédito por pedido (continente; a OpenSky cobre mal o mar à volta das ilhas)
  { name: "OpenSky", minGap: 60e3, get: async () => [openskyToAc(await getJSON(via("https://opensky-network.org/api/states/all?lamin=36.9&lomin=-10&lamax=42.2&lomax=-5.6"), 30000))] },
];
// com conta OpenSky no Worker, ela vem primeiro (as outras recusam pedidos vindos da Cloudflare)
const sourceOrder = () => (openskyAuth ? [...PLANE_SOURCES].sort((a, b) => (b.name === "OpenSky") - (a.name === "OpenSky")) : PLANE_SOURCES);
// Uma fonte que recusa (excesso de pedidos, acesso negado) fica em pausa durante algum tempo,
// para não se insistir a cada 15 s e passar logo às outras.
const planeCool = new Map(); // nome -> { until, msg }
function coolFor(msg) {
  const st = +(/HTTP (\d+)/.exec(msg)?.[1] || 0);
  return st === 429 ? 90e3 : st === 401 || st === 403 ? 10 * 60e3 : st >= 500 ? 60e3 : msg.includes("tempo esgotado") ? 60e3 : 0;
}
function openskyToAc(d) {
  // [icao24, callsign, país, t_pos, t_last, lon, lat, alt_baro(m), no_solo, vel(m/s), rumo, v_vert(m/s), …, alt_geo, squawk]
  return { ac: (d.states || []).map((s) => ({
    hex: s[0], flight: s[1], lon: s[5], lat: s[6], alt_baro: s[8] ? "ground" : s[7] != null ? s[7] / 0.3048 : null, alt_geom: s[13] != null ? s[13] / 0.3048 : null,
    gs: s[9] != null ? s[9] * 1.94384 : 0, track: s[10] ?? 0, baro_rate: s[11] != null ? (s[11] / 0.3048) * 60 : 0, squawk: s[14], seen_pos: d.time && s[3] ? d.time - s[3] : 0,
  })) };
}
let planeSource = null, planeCache = null; // planeSource: nome da última fonte que respondeu
export async function loadPlanes() {
  const errs = [];
  const order = sourceOrder();
  const first = Math.max(0, order.findIndex((x) => x.name === planeSource));
  for (let k = 0; k < order.length; k++) {
    const S = order[(first + k) % order.length];
    const gap = S.name === "OpenSky" && openskyAuth ? 30e3 : S.minGap;
    if (gap && planeCache?.src === S.name && Date.now() - planeCache.t < gap) return planeCache.out;
    const cool = planeCool.get(S.name);
    if (cool && Date.now() < cool.until) { errs.push(`${S.name}: ${cool.msg} (em pausa)`); continue; }
    try {
      const res = await S.get(PLANE_AREAS);
      planeSource = S.name;
      const seen = new Map();
      for (const r of res) for (const a of r.ac || r.aircraft || []) {
        if (a.lat == null || a.lon == null) continue;
        seen.set(a.hex, {
          hex: a.hex, flight: (a.flight || "").trim(), reg: a.r, type: a.t, lat: a.lat, lon: a.lon,
          alt: a.alt_baro === "ground" ? 0 : a.alt_baro != null ? a.alt_baro * 0.3048 : a.alt_geom != null ? a.alt_geom * 0.3048 : null,
          gs: a.gs ?? 0, track: a.track ?? a.true_heading ?? 0, vr: a.baro_rate != null ? a.baro_rate * 0.3048 : 0, squawk: a.squawk,
          seenPos: a.seen_pos ?? 0,
        });
      }
      const out = { list: [...seen.values()], src: S.name };
      planeCache = { src: S.name, t: Date.now(), out };
      return out;
    } catch (e) {
      errs.push(`${S.name}: ${e.message}`);
      const ms = coolFor(e.message);
      if (ms) planeCool.set(S.name, { until: Date.now() + ms, msg: e.message });
    }
  }
  throw new Error(errs.join("; "));
}

// ------------------------------------------------------------------ modo demonstração (?demo=1)
export function demoData() {
  const now = Date.now();
  const pts = weatherGridPoints();
  let a = 7;
  const rnd = () => ((a = (a * 16807) % 2147483647) / 2147483647);
  const grid = pts.map(([lat, lon]) => {
    const north = lat > 40.5, rainy = north && lon < -7.6;
    return {
      lat, lon, elev: 200,
      cur: {
        temperature_2m: Math.round((15 - (lat - 37) * 1.2 + rnd() * 3) * 10) / 10, relative_humidity_2m: 60 + Math.round(rnd() * 30),
        weather_code: rainy ? (rnd() < 0.3 ? 95 : 63) : north ? 3 : lat < 38 ? 0 : 2, cloud_cover: rainy ? 95 : north ? 75 : lat < 38 ? 5 : 35,
        precipitation: rainy ? 1.5 : 0, wind_speed_10m: 15 + rnd() * 20, wind_direction_10m: 290, wind_gusts_10m: 40, is_day: 1,
      },
    };
  });
  const warnings = [
    { area: "VCT", type: "Precipitação", level: "orange", start: now - 3.6e6, end: now + 6 * 3.6e6, text: "Chuva por vezes forte." },
    { area: "BRG", type: "Trovoada", level: "yellow", start: now - 3.6e6, end: now + 12 * 3.6e6, text: "Trovoada acompanhada de aguaceiros fortes." },
    { area: "GDA", type: "Neve", level: "yellow", start: now - 3.6e6, end: now + 9 * 3.6e6, text: "Queda de neve acima de 1200 m." },
    { area: "AOR", type: "Vento", level: "red", start: now - 3.6e6, end: now + 5 * 3.6e6, text: "Rajadas até 120 km/h." },
  ];
  const quakes = [
    { time: now - 2 * 3.6e6, mag: 3.1, lat: 37.2, lon: -9.9, depth: 14, place: "SW Sagres" },
    { time: now - 20 * 3.6e6, mag: 2.2, lat: 38.7, lon: -28.1, depth: 8, place: "Pico (Açores)" },
  ];
  const fires = [
    { id: "d1", lat: 40.9, lon: -8.2, concelho: "Oliveira de Azeméis", district: "Aveiro", nature: "Incêndio em Mato", status: "Em Curso", man: 64, terrain: 18, aerial: 2 },
    { id: "d2", lat: 39.75, lon: -7.9, concelho: "Oleiros", district: "Castelo Branco", nature: "Incêndio em Povoamento Florestal", status: "Em Curso", man: 120, terrain: 34, aerial: 4, important: true },
    { id: "d3", lat: 37.3, lon: -8.5, concelho: "Monchique", district: "Faro", nature: "Incêndio Agrícola", status: "Em Resolução", man: 22, terrain: 6, aerial: 0 },
  ];
  const airports = [[38.774, -9.134], [41.248, -8.681], [37.017, -7.966], [32.697, -16.778], [37.741, -25.698]];
  const planes = [];
  for (let i = 0; i < 28; i++) {
    const [la, lo] = airports[i % airports.length];
    const track = rnd() * 360, d = 20 + rnd() * 220;
    const lat = la + (Math.cos((track * Math.PI) / 180) * d) / 111, lon = lo + (Math.sin((track * Math.PI) / 180) * d) / 85;
    planes.push({ hex: "demo" + i, flight: ["TAP", "RYR", "EZY", "SAT", "IBE", "VLG"][i % 6] + (100 + i * 37), type: ["A320", "B738", "A321", "A20N", "E195"][i % 5], reg: "CS-T" + String.fromCharCode(65 + (i % 26)) + "X", lat, lon, alt: 1500 + rnd() * 10000, gs: 250 + rnd() * 220, track, vr: i % 4 === 0 ? 400 : 0 });
  }
  const air = (n) => Array.from({ length: n }, () => ({ european_aqi: Math.round(10 + rnd() * 50), pm2_5: Math.round(rnd() * 20), pm10: Math.round(rnd() * 30), nitrogen_dioxide: Math.round(rnd() * 40), ozone: Math.round(40 + rnd() * 50) }));
  return { grid, warnings, quakes: { list: quakes, src: "demo" }, fires, planes: { list: planes, src: "demo" }, air };
}
