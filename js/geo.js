// Geometria da grelha hexagonal (pointy-top, offset "odd-r") e colocação das regiões no mundo.
export const SQ3 = Math.sqrt(3);

// Onde cada região fica no "mundo" (unidades = km do continente). Ilhas em caixas no oceano.
export const PLACEMENT = {
  continente: { ox: 0, oy: 0, s: 1 },
  acores: { ox: -520, oy: 30, s: 0.8, frame: "Açores" },
  madeira: { ox: -290, oy: 390, s: 1.6, frame: "Madeira" },
};

export const TERRAIN = ["ocean", "coast", "lake", "flat", "hills", "mountain"];
export const FEATURE = ["", "forest", "shrub", "grass", "crop", "urban", "bare", "wetland", "snow"];

export const TERRAIN_PT = { ocean: "Oceano", coast: "Costa", lake: "Lago / albufeira", flat: "Planície", hills: "Colinas", mountain: "Montanha" };
export const FEATURE_PT = { forest: "Floresta", shrub: "Mato", grass: "Pastagem / montado", crop: "Cultivo", urban: "Zona urbana", bare: "Rocha / solo nu", wetland: "Zona húmida", snow: "Neve" };

// direções: E, SE, SW, W, NW, NE  -> arestas entre vértices (k, k+1)
const DIRS_ODD = [[1, 0], [1, 1], [0, 1], [-1, 0], [0, -1], [1, -1]];
const DIRS_EVEN = [[1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]];
export function neighbor(c, r, i) {
  const d = (r & 1 ? DIRS_ODD : DIRS_EVEN)[i];
  return [c + d[0], r + d[1]];
}

// vértice k (0..5) de um hexágono pointy-top, eixo y para baixo
export const VX = [], VY = [];
for (let k = 0; k < 6; k++) {
  const a = (Math.PI / 180) * (60 * k - 30);
  VX.push(Math.cos(a));
  VY.push(Math.sin(a));
}

export class Region {
  constructor(raw, districts) {
    Object.assign(this, raw);
    this.place = PLACEMENT[raw.id];
    this.cellMap = new Map();
    this.list = raw.cells.map(([c, r, t, f, h, d, foreign]) => {
      const cell = {
        c, r, terrain: TERRAIN[t], feature: FEATURE[f], h, d, foreign: !!foreign, region: this,
        district: d >= 0 ? districts[d] : null,
      };
      const [x, y] = this.centerKm(c, r);
      cell.wx = this.place.ox + x * this.place.s;
      cell.wy = this.place.oy + y * this.place.s;
      cell.seed = hash(c * 7919 + r * 104729 + raw.id.length * 31);
      this.cellMap.set(c * 4096 + r, cell);
      return cell;
    });
    this.wR = this.R * this.place.s; // raio em unidades do mundo
    // limites no mundo
    const W = SQ3 * this.R * (this.cols + 0.5), H = 1.5 * this.R * this.rows;
    this.bounds = { x0: this.place.ox, y0: this.place.oy, x1: this.place.ox + W * this.place.s, y1: this.place.oy + H * this.place.s };
  }
  get(c, r) { return this.cellMap.get(c * 4096 + r); }
  centerKm(c, r) { return [SQ3 * this.R * (c + 0.5 * (r & 1)), 1.5 * this.R * r]; }
  lonLatToWorld(lon, lat) {
    const x = (lon - this.lon0) * this.kx, y = (this.lat0 - lat) * this.ky;
    return [this.place.ox + x * this.place.s, this.place.oy + y * this.place.s];
  }
  containsLonLat(lon, lat) {
    const x = (lon - this.lon0) * this.kx, y = (this.lat0 - lat) * this.ky;
    return x >= -this.R && y >= -this.R && x <= SQ3 * this.R * (this.cols + 1) && y <= 1.5 * this.R * (this.rows + 1);
  }
  worldToCell(wx, wy) {
    const x = (wx - this.place.ox) / this.place.s, y = (wy - this.place.oy) / this.place.s;
    const q = ((SQ3 / 3) * x - y / 3) / this.R;
    const rr = ((2 / 3) * y) / this.R;
    // arredondamento cúbico
    let cx = q, cz = rr, cy = -cx - cz;
    let rx = Math.round(cx), ry = Math.round(cy), rz = Math.round(cz);
    const dx = Math.abs(rx - cx), dy = Math.abs(ry - cy), dz = Math.abs(rz - cz);
    if (dx > dy && dx > dz) rx = -ry - rz; else if (dy > dz) ry = -rx - rz; else rz = -rx - ry;
    const row = rz, col = rx + (row - (row & 1)) / 2;
    return this.get(col, row);
  }
}

export function hash(n) {
  n = (n ^ 61) ^ (n >>> 16);
  n = n + (n << 3);
  n = n ^ (n >>> 4);
  n = Math.imul(n, 0x27d4eb2d);
  n = n ^ (n >>> 15);
  return (n >>> 0) / 4294967296;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toR = Math.PI / 180, dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
