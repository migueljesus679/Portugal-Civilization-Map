// "Lentes" ao estilo dos jogos de estratégia: recolorem o mapa segundo um indicador.
import { DISTRICT_COLORS } from "./art.js";

function ramp(stops, t) {
  t = Math.max(0, Math.min(1, t));
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, a] = stops[i - 1], [t1, b] = stops[i];
      const k = (t - t0) / (t1 - t0 || 1);
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
  }
  return stops[stops.length - 1][1];
}
const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

const VIRIDIS = [[0, [68, 1, 84]], [0.25, [59, 82, 139]], [0.5, [33, 145, 140]], [0.75, [94, 201, 98]], [1, [253, 231, 37]]];
const TEMP = [[0, [49, 54, 149]], [0.2, [69, 117, 180]], [0.35, [171, 217, 233]], [0.5, [255, 255, 191]], [0.65, [253, 174, 97]], [0.8, [244, 109, 67]], [1, [165, 0, 38]]];
const HYPSO = [[0, [86, 150, 82]], [0.15, [160, 190, 100]], [0.3, [222, 214, 140]], [0.5, [200, 160, 100]], [0.7, [160, 110, 80]], [0.85, [140, 130, 125]], [1, [250, 250, 250]]];
const MAGMA = [[0, [252, 253, 191]], [0.3, [254, 176, 120]], [0.55, [241, 96, 93]], [0.8, [140, 41, 129]], [1, [59, 15, 112]]];

const logT = (v, lo, hi) => (Math.log10(Math.max(lo, v)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo));

export const LENSES = [
  { id: "terrain", name: "Terreno", icon: "🗺️", color: null },
  {
    id: "political", name: "Política", icon: "🏛️",
    color: (c) => (c.territory ? DISTRICT_COLORS[c.district.iso] : null),
    legend: () => [["Cada cor é um distrito / região autónoma", "#c9a35a"]],
  },
  {
    id: "population", name: "População", icon: "👥",
    color: (c) => (c.territory && c.concelho ? css(ramp(MAGMA, logT(c.concelho.pop / Math.max(1, c.concelho.area), 5, 5000))) : null),
    legend: () => [5, 50, 500, 5000].map((v) => [`${v.toLocaleString("pt-PT")} hab/km²`, css(ramp(MAGMA, logT(v, 5, 5000)))]),
  },
  {
    id: "relief", name: "Relevo", icon: "⛰️",
    color: (c) => (!c.water ? css(ramp(HYPSO, c.h / 1800)) : null),
    legend: () => [0, 300, 700, 1200, 1800].map((v) => [`${v} m`, css(ramp(HYPSO, v / 1800))]),
  },
  {
    id: "climate", name: "Temperatura", icon: "🌡️", live: true,
    color: (c, S) => {
      if (c.water || !S.weather?.ready) return null;
      const w = S.weather.at(c.lon, c.lat, c.h);
      return w ? css(ramp(TEMP, (w.temp + 5) / 40)) : null;
    },
    legend: () => [-5, 5, 15, 25, 35].map((v) => [`${v} °C`, css(ramp(TEMP, (v + 5) / 40))]),
  },
  {
    id: "tourism", name: "Turismo", icon: "🏖️",
    color: (c) => {
      if (!c.territory || !c.concelho) return null;
      const s = c.concelho.s || {};
      return css(ramp(VIRIDIS, logT(((s.lodging || 0) * 1000) / Math.max(1, c.concelho.pop), 0.2, 30)));
    },
    legend: () => [0.2, 1, 5, 30].map((v) => [`${v} alojamentos / mil hab.`, css(ramp(VIRIDIS, logT(v, 0.2, 30)))]),
  },
  {
    id: "economy", name: "Comércio", icon: "💰",
    color: (c) => {
      if (!c.territory || !c.concelho) return null;
      const s = c.concelho.s || {};
      return css(ramp(VIRIDIS, logT(((s.biz || 0) * 1000) / Math.max(1, c.concelho.pop), 5, 120)));
    },
    legend: () => [5, 15, 40, 120].map((v) => [`${v} negócios / mil hab.`, css(ramp(VIRIDIS, logT(v, 5, 120)))]),
  },
];
