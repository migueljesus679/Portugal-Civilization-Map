// Fontes de dados em tempo real. Todos os pedidos são feitos pelo navegador.
// Cada fonte é independente: se uma falhar (rede, CORS), as outras continuam.

const URLS = {
  weather: (lats, lons) =>
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,precipitation&timezone=Europe%2FLisbon`,
  air: (lats, lons) =>
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}` +
    `&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone&timezone=Europe%2FLisbon`,
  warnings: "https://api.ipma.pt/open-data/forecast/warnings/warnings_www.json",
  quakesIPMA: (area) => `https://api.ipma.pt/open-data/observation/seismic/${area}.json`,
  quakesUSGS:
    "https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minlatitude=30&maxlatitude=44&minlongitude=-33&maxlongitude=-5&minmagnitude=1",
  fires: "https://api.fogos.pt/v2/incidents/active?all=1",
};

async function getJSON(url, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

export const WMO = {
  0: ["Céu limpo", "☀️"], 1: ["Pouco nublado", "🌤️"], 2: ["Parcialmente nublado", "⛅"], 3: ["Nublado", "☁️"],
  45: ["Nevoeiro", "🌫️"], 48: ["Nevoeiro com geada", "🌫️"],
  51: ["Chuvisco fraco", "🌦️"], 53: ["Chuvisco", "🌦️"], 55: ["Chuvisco forte", "🌧️"], 56: ["Chuvisco gelado", "🌧️"], 57: ["Chuvisco gelado", "🌧️"],
  61: ["Chuva fraca", "🌦️"], 63: ["Chuva", "🌧️"], 65: ["Chuva forte", "🌧️"], 66: ["Chuva gelada", "🌧️"], 67: ["Chuva gelada", "🌧️"],
  71: ["Neve fraca", "🌨️"], 73: ["Neve", "🌨️"], 75: ["Neve forte", "❄️"], 77: ["Grãos de neve", "🌨️"],
  80: ["Aguaceiros", "🌦️"], 81: ["Aguaceiros", "🌧️"], 82: ["Aguaceiros fortes", "⛈️"], 85: ["Aguaceiros de neve", "🌨️"], 86: ["Aguaceiros de neve", "❄️"],
  95: ["Trovoada", "⛈️"], 96: ["Trovoada com granizo", "⛈️"], 99: ["Trovoada com granizo", "⛈️"],
};

export function aqiInfo(v) {
  if (v == null) return ["—", "#777"];
  if (v <= 20) return ["Boa", "#50f0e6"];
  if (v <= 40) return ["Razoável", "#50ccaa"];
  if (v <= 60) return ["Moderada", "#f0e641"];
  if (v <= 80) return ["Fraca", "#ff5050"];
  if (v <= 100) return ["Muito fraca", "#960032"];
  return ["Extremamente fraca", "#7d2181"];
}

const LEVEL_RANK = { green: 0, yellow: 1, orange: 2, red: 3 };
export const LEVEL_PT = { yellow: "Amarelo", orange: "Laranja", red: "Vermelho" };

export async function loadWeather(cities) {
  const lats = cities.map((c) => c.lat).join(","), lons = cities.map((c) => c.lon).join(",");
  const data = await getJSON(URLS.weather(lats, lons));
  const arr = Array.isArray(data) ? data : [data];
  return arr.map((d) => d.current);
}

export async function loadAir(cities) {
  const lats = cities.map((c) => c.lat).join(","), lons = cities.map((c) => c.lon).join(",");
  const data = await getJSON(URLS.air(lats, lons));
  const arr = Array.isArray(data) ? data : [data];
  return arr.map((d) => d.current);
}

// Avisos IPMA: lista de {area, type, level, start, end, text}
export async function loadWarnings() {
  const data = await getJSON(URLS.warnings);
  const now = Date.now();
  return data
    .filter((w) => w.awarenessLevelID && w.awarenessLevelID !== "green")
    .map((w) => ({
      area: w.idAreaAviso,
      type: w.awarenessTypeName,
      level: w.awarenessLevelID,
      start: Date.parse(w.startTime),
      end: Date.parse(w.endTime),
      text: w.text || "",
    }))
    .filter((w) => !(w.end < now));
}

export function warningsByIso(warnings, cities) {
  // mapear códigos de área IPMA -> distrito ISO através da lista de cidades
  const areaToIso = {};
  for (const c of cities) for (const a of c.warn) areaToIso[a] = c.iso;
  // Açores (grupo ocidental não tem cidade na lista)
  areaToIso.AOC = "PT-20";
  const now = Date.now();
  const out = {};
  for (const w of warnings) {
    const iso = areaToIso[w.area];
    if (!iso) continue;
    const active = w.start <= now;
    const e = (out[iso] ||= { level: null, list: [] });
    e.list.push({ ...w, active });
    if (active && (!e.level || LEVEL_RANK[w.level] > LEVEL_RANK[e.level])) e.level = w.level;
  }
  return out;
}

// Sismos: IPMA (continente+Madeira = 7, Açores = 3) com recurso ao USGS.
export async function loadQuakes() {
  const since = Date.now() - 48 * 3.6e6;
  try {
    const parts = await Promise.all([7, 3].map((a) => getJSON(URLS.quakesIPMA(a))));
    const list = [];
    for (const p of parts) {
      for (const q of p.data || []) {
        const time = Date.parse(q.time);
        const mag = parseFloat(q.magnitud);
        if (!(time >= since) || !isFinite(mag)) continue;
        list.push({ time, mag, lat: +q.lat, lon: +q.lon, depth: +q.depth, place: q.obsRegion || q.local || "", sensed: q.sensed, src: "IPMA" });
      }
    }
    return { list, src: "IPMA" };
  } catch (e) {
    const d = await getJSON(URLS.quakesUSGS + "&starttime=" + new Date(since).toISOString());
    return {
      src: "USGS",
      list: d.features.map((f) => ({
        time: f.properties.time, mag: f.properties.mag, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
        depth: f.geometry.coordinates[2], place: f.properties.place, src: "USGS",
      })),
    };
  }
}

// Incêndios e ocorrências ativas (fogos.pt, dados ANEPC)
export async function loadFires() {
  const d = await getJSON(URLS.fires);
  const list = (d.data || d || []).map((i) => ({
    id: i.id,
    lat: +i.lat, lon: +i.lng,
    district: i.district, concelho: i.concelho, freguesia: i.freguesia, localidade: i.localidade || i.detailLocation,
    nature: i.natureza || "", status: i.status || "",
    man: +i.man || 0, terrain: +i.terrain || 0, aerial: +i.aerial || 0,
    important: !!i.important, start: i.dateTime ? i.dateTime.sec * 1000 : Date.parse(i.date || "") || null,
  }));
  // o fogos.pt lista incêndios (rurais, agrícolas, urbanos…); manter só os que têm coordenadas
  return list.filter((f) => isFinite(f.lat) && isFinite(f.lon) && f.lat !== 0);
}

// ------------------------------------------------------------------ modo demonstração
// Ativado com ?demo=1. Dados sintéticos, claramente assinalados no ecrã.
export function demoData(cities) {
  const rnd = mulberry(42);
  const weather = cities.map((c) => ({
    temperature_2m: Math.round((8 + rnd() * 10 - (c.lat - 37) * 0.8) * 10) / 10,
    relative_humidity_2m: Math.round(55 + rnd() * 40),
    weather_code: [0, 1, 2, 3, 61, 80, 45][Math.floor(rnd() * 7)],
    wind_speed_10m: Math.round(rnd() * 35),
    wind_direction_10m: Math.round(rnd() * 360),
    precipitation: 0,
  }));
  const air = cities.map(() => ({ european_aqi: Math.round(10 + rnd() * 55), pm2_5: Math.round(rnd() * 20), pm10: Math.round(rnd() * 30), nitrogen_dioxide: Math.round(rnd() * 40), ozone: Math.round(40 + rnd() * 50) }));
  const now = Date.now();
  const warnings = [
    { area: "VCT", type: "Precipitação", level: "yellow", start: now - 3.6e6, end: now + 6 * 3.6e6, text: "Períodos de chuva por vezes forte." },
    { area: "BRG", type: "Agitação Marítima", level: "orange", start: now - 3.6e6, end: now + 12 * 3.6e6, text: "Ondas de noroeste com 5 a 6 metros." },
    { area: "GDA", type: "Neve", level: "yellow", start: now - 3.6e6, end: now + 9 * 3.6e6, text: "Queda de neve acima de 1200 metros." },
    { area: "AOR", type: "Vento", level: "red", start: now - 3.6e6, end: now + 5 * 3.6e6, text: "Vento forte com rajadas até 120 km/h." },
  ];
  const quakes = [
    { time: now - 2 * 3.6e6, mag: 3.1, lat: 37.2, lon: -9.9, depth: 14, place: "SW Sagres" },
    { time: now - 20 * 3.6e6, mag: 2.2, lat: 38.7, lon: -28.1, depth: 8, place: "Pico (Açores)" },
    { time: now - 30 * 3.6e6, mag: 1.6, lat: 39.4, lon: -8.6, depth: 11, place: "Santarém" },
  ];
  const fires = [
    { id: "d1", lat: 40.9, lon: -8.2, concelho: "Oliveira de Azeméis", district: "Aveiro", nature: "Incêndio em Mato", status: "Em Curso", man: 64, terrain: 18, aerial: 2 },
    { id: "d2", lat: 39.75, lon: -7.9, concelho: "Oleiros", district: "Castelo Branco", nature: "Incêndio em Povoamento Florestal", status: "Em Curso", man: 120, terrain: 34, aerial: 4, important: true },
    { id: "d3", lat: 37.3, lon: -8.5, concelho: "Monchique", district: "Faro", nature: "Incêndio Agrícola", status: "Em Resolução", man: 22, terrain: 6, aerial: 0 },
  ];
  return { weather, air, warnings, quakes: { list: quakes, src: "demo" }, fires };
}

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
