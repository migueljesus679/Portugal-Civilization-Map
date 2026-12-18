// Grelha hexagonal (pointy-top, offset "odd-r"), colocação das regiões no mundo e utilidades geográficas.
export const SQ3 = Math.sqrt(3);

// Unidades do mundo = km do continente. Açores e Madeira ficam em caixas no oceano.
export const PLACEMENT = {
  continente: { ox: 0, oy: 0, s: 1 },
  acores: { ox: -540, oy: 20, s: 0.8, frame: "Açores" },
  madeira: { ox: -300, oy: 395, s: 1.6, frame: "Madeira" },
};

export const TERRAIN_PT = { ocean: "Oceano", coast: "Águas costeiras", lake: "Água interior", flat: "Planície", hills: "Colinas", mountain: "Montanha" };
export const FEATURE_PT = {
  forest: "Floresta", shrub: "Mato", grass: "Pastagem", crop: "Cultivo", urban: "Zona urbana", bare: "Rocha",
  wetland: "Zona húmida", snow: "Neve", vineyard: "Vinha", orchard: "Pomar / olival", salt: "Salinas",
  greenhouse: "Estufas", quarry: "Pedreira", montado: "Montado",
};
export const RESOURCE_PT = {
  wonder: "Património Mundial", airport: "Aeroporto", port: "Porto marítimo", dam: "Barragem", mine: "Mina / pedreira",
  castle: "Castelo / fortaleza", wind: "Parque eólico", solar: "Central solar", university: "Ensino superior",
};

// direções: E, SE, SW, W, NW, NE  -> aresta entre vértices (i, i+1)
const DIRS_ODD = [[1, 0], [1, 1], [0, 1], [-1, 0], [0, -1], [1, -1]];
const DIRS_EVEN = [[1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]];
export function neighbor(c, r, i) {
  const d = (r & 1 ? DIRS_ODD : DIRS_EVEN)[i];
  return [c + d[0], r + d[1]];
}
export const VX = [], VY = [];
for (let k = 0; k < 6; k++) {
  const a = (Math.PI / 180) * (60 * k - 30);
  VX.push(Math.cos(a));
  VY.push(Math.sin(a));
}

export function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Region {
  constructor(raw, legend, districts, concelhos) {
    const { cells: K } = raw;
    Object.assign(this, { id: raw.id, name: raw.name, R: raw.R, cols: raw.cols, rows: raw.rows, lon0: raw.lon0, lat0: raw.lat0, kx: raw.kx, ky: raw.ky });
    this.place = PLACEMENT[raw.id];
    this.wR = this.R * this.place.s;
    this.index = new Int32Array(this.cols * this.rows).fill(-1);
    const n = K.c.length;
    this.list = new Array(n);
    for (let i = 0; i < n; i++) {
      const c = K.c[i], r = K.r[i];
      const [x, y] = this.centerKm(c, r);
      const cell = {
        i, c, r, region: this,
        terrain: legend.terrain[K.t[i]], feature: legend.feature[K.f[i]], h: K.h[i],
        district: K.d[i] >= 0 ? districts[K.d[i]] : null, concelho: K.m[i] >= 0 ? concelhos[K.m[i]] : null,
        urban: K.u[i], trees: K.w[i], foreign: !!K.x[i], resource: legend.resource[K.res[i]] || "", resCount: K.rn[i], beach: !!K.b[i],
        wx: this.place.ox + x * this.place.s, wy: this.place.oy + y * this.place.s,
        lon: this.lon0 + x / this.kx, lat: this.lat0 - y / this.ky,
        seed: (Math.imul(c + 1, 73856093) ^ Math.imul(r + 1, 19349663) ^ (raw.id.length * 83492791)) >>> 0,
      };
      cell.water = cell.terrain === "ocean" || cell.terrain === "coast" || cell.terrain === "lake";
      cell.territory = !cell.water && !cell.foreign && !!cell.district;
      this.list[i] = cell;
      this.index[r * this.cols + c] = i;
    }
    // máscara de arestas costeiras (terra junto a água salgada) e vizinhos
    for (const cell of this.list) {
      let coast = 0;
      for (let k = 0; k < 6; k++) {
        const [nc, nr] = neighbor(cell.c, cell.r, k);
        const nb = this.get(nc, nr);
        if (!cell.water && (!nb || nb.terrain === "ocean" || nb.terrain === "coast")) coast |= 1 << k;
      }
      cell.coastMask = coast;
    }
    const W = SQ3 * this.R * (this.cols + 0.5), H = 1.5 * this.R * (this.rows + 0.5);
    this.bounds = { x0: this.place.ox - this.wR, y0: this.place.oy - this.wR, x1: this.place.ox + W * this.place.s, y1: this.place.oy + H * this.place.s };
  }
  get(c, r) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return null;
    const i = this.index[r * this.cols + c];
    return i >= 0 ? this.list[i] : null;
  }
  centerKm(c, r) { return [SQ3 * this.R * (c + 0.5 * (r & 1)), 1.5 * this.R * r]; }
  lonLatToWorld(lon, lat) {
    const x = (lon - this.lon0) * this.kx, y = (this.lat0 - lat) * this.ky;
    return [this.place.ox + x * this.place.s, this.place.oy + y * this.place.s];
  }
  worldToLonLat(wx, wy) {
    const x = (wx - this.place.ox) / this.place.s, y = (wy - this.place.oy) / this.place.s;
    return [this.lon0 + x / this.kx, this.lat0 - y / this.ky];
  }
  containsLonLat(lon, lat) {
    const x = (lon - this.lon0) * this.kx, y = (this.lat0 - lat) * this.ky;
    return x >= -this.R && y >= -this.R && x <= SQ3 * this.R * (this.cols + 1) && y <= 1.5 * this.R * (this.rows + 1);
  }
  containsWorld(wx, wy) {
    const b = this.bounds;
    return wx >= b.x0 && wx <= b.x1 && wy >= b.y0 && wy <= b.y1;
  }
  worldToCell(wx, wy) {
    const x = (wx - this.place.ox) / this.place.s, y = (wy - this.place.oy) / this.place.s;
    const q = ((SQ3 / 3) * x - y / 3) / this.R, rr = ((2 / 3) * y) / this.R;
    let cx = q, cz = rr, cy = -cx - cz;
    let rx = Math.round(cx), ry = Math.round(cy), rz = Math.round(cz);
    const dx = Math.abs(rx - cx), dy = Math.abs(ry - cy), dz = Math.abs(rz - cz);
    if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry;
    const row = rz, col = rx + (row - (row & 1)) / 2;
    return this.get(col, row);
  }
  // células cujo centro cai num retângulo do mundo (com margem de 1 hexágono)
  cellsInRect(x0, y0, x1, y1) {
    const s = this.place.s, R = this.R;
    const kx0 = (x0 - this.place.ox) / s, kx1 = (x1 - this.place.ox) / s;
    const ky0 = (y0 - this.place.oy) / s, ky1 = (y1 - this.place.oy) / s;
    const r0 = Math.max(0, Math.floor(ky0 / (1.5 * R)) - 1), r1 = Math.min(this.rows - 1, Math.ceil(ky1 / (1.5 * R)) + 1);
    const c0 = Math.max(0, Math.floor(kx0 / (SQ3 * R)) - 1), c1 = Math.min(this.cols - 1, Math.ceil(kx1 / (SQ3 * R)) + 1);
    const out = [];
    for (let r = r0; r <= r1; r++) {
      const base = r * this.cols;
      for (let c = c0; c <= c1; c++) {
        const i = this.index[base + c];
        if (i >= 0) out.push(this.list[i]);
      }
    }
    return out;
  }
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toR = Math.PI / 180, dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

// Altura do sol (graus) — fórmula simplificada (NOAA), suficiente para dia/noite.
export function sunAltitude(date, lat, lon) {
  const rad = Math.PI / 180;
  const d = date.getTime() / 86400000 - 10957.5; // dias desde J2000
  const g = (357.529 + 0.98560028 * d) * rad;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const RA = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const lst = (gmst * 15 + lon) * rad;
  const H = lst - RA;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(H)) / rad;
}

// Nascer/pôr do sol aproximados (procura por minutos)
export function sunTimes(date, lat, lon) {
  const day = new Date(date); day.setHours(0, 0, 0, 0);
  let rise = null, set = null, prev = sunAltitude(day, lat, lon);
  for (let m = 5; m <= 1440; m += 5) {
    const t = new Date(day.getTime() + m * 60000), a = sunAltitude(t, lat, lon);
    if (prev < -0.83 && a >= -0.83) rise = t;
    if (prev >= -0.83 && a < -0.83) set = t;
    prev = a;
  }
  return { rise, set };
}
