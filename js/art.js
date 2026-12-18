// Arte procedimental dos hexágonos: cores, relevo, árvores, casas, campos, ícones de recursos.
// Tudo é desenhado em píxeis do bloco (chunk), com aleatoriedade determinística por célula.
import { VX, VY, mulberry } from "./geo.js";

export const PAL = {
  ocean: [22, 70, 112], coast: [44, 128, 166], lake: [52, 140, 186],
  grass: [133, 178, 82], crop: [214, 196, 104], forest: [76, 132, 58], shrub: [148, 156, 86],
  urban: [178, 172, 160], bare: [176, 164, 140], wetland: [104, 158, 134], snow: [236, 240, 244],
  vineyard: [150, 150, 84], orchard: [140, 170, 86], salt: [214, 222, 226], greenhouse: [196, 204, 196],
  quarry: [170, 160, 148], montado: [196, 182, 104],
};

export const DISTRICT_COLORS = {
  "PT-01": "#2f8fbf", "PT-02": "#d4a017", "PT-03": "#8e44ad", "PT-04": "#2e7d32",
  "PT-05": "#c0392b", "PT-06": "#e67e22", "PT-07": "#16a085", "PT-08": "#e84393",
  "PT-09": "#5d6d7e", "PT-10": "#27ae60", "PT-11": "#f1c40f", "PT-12": "#a0522d",
  "PT-13": "#3949ab", "PT-14": "#d35400", "PT-15": "#00a8a8", "PT-16": "#6c5ce7",
  "PT-17": "#b33771", "PT-18": "#7f8c3a", "PT-20": "#1abc9c", "PT-30": "#ff7f50",
};

const RESOURCE_STYLE = {
  wonder: { ring: "#f2c94c", icon: "🏛️", big: true },
  airport: { ring: "#9ad0ff", icon: "✈️" },
  port: { ring: "#5bc0eb", icon: "⚓" },
  dam: { ring: "#4aa3df", icon: "💧" },
  mine: { ring: "#b08d57", icon: "⛏️" },
  castle: { ring: "#c9a35a", icon: "🏰" },
  wind: { ring: "#e6f2f7", icon: null },
  solar: { ring: "#ffd54f", icon: "☀️" },
  university: { ring: "#b39ddb", icon: "🎓" },
};

export const rgb = (c, k = 1, a = 1) => `rgba(${Math.max(0, Math.min(255, c[0] * k)) | 0},${Math.max(0, Math.min(255, c[1] * k)) | 0},${Math.max(0, Math.min(255, c[2] * k)) | 0},${a})`;
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export function baseColor(cell) {
  if (cell.water) {
    const b = PAL[cell.terrain];
    return mix(b, [255, 255, 255], ((cell.seed % 97) / 97) * 0.04);
  }
  let b = PAL[cell.feature] || PAL.grass;
  // gradiente climático: norte verde, sul dourado
  const dry = Math.max(0, Math.min(1, (40.6 - cell.lat) / 3.6));
  if (cell.feature === "grass" || cell.feature === "shrub") b = mix(b, [196, 186, 108], dry * 0.55);
  if (cell.feature === "forest") b = mix(b, [110, 130, 62], dry * 0.35);
  if (cell.terrain === "mountain") b = mix(b, [142, 132, 117], 0.42);
  if (cell.terrain === "hills") b = mix(b, [0, 0, 0], 0.06);
  const k = 0.95 + ((cell.seed % 1013) / 1013) * 0.1;
  return [b[0] * k, b[1] * k, b[2] * k];
}

export function hexPath(ctx, x, y, R) {
  ctx.moveTo(x + VX[0] * R, y + VY[0] * R);
  for (let k = 1; k < 6; k++) ctx.lineTo(x + VX[k] * R, y + VY[k] * R);
  ctx.closePath();
}

// ------------------------------------------------------------------ preenchimento + bisel
export function paintBase(ctx, cell, x, y, R, color) {
  ctx.beginPath();
  hexPath(ctx, x, y, R * 1.015);
  ctx.fillStyle = rgb(color);
  ctx.fill();
}

export function paintBevel(ctx, x, y, R, water) {
  // luz de noroeste: arestas de cima mais claras, de baixo mais escuras
  const w = Math.max(1, R * 0.07);
  ctx.lineWidth = w;
  const r = R - w * 0.6;
  ctx.beginPath();
  ctx.moveTo(x + VX[3] * r, y + VY[3] * r);
  ctx.lineTo(x + VX[4] * r, y + VY[4] * r);
  ctx.lineTo(x + VX[5] * r, y + VY[5] * r);
  ctx.lineTo(x + VX[0] * r, y + VY[0] * r);
  ctx.strokeStyle = water ? "rgba(255,255,255,0.06)" : "rgba(255,255,240,0.16)";
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + VX[0] * r, y + VY[0] * r);
  ctx.lineTo(x + VX[1] * r, y + VY[1] * r);
  ctx.lineTo(x + VX[2] * r, y + VY[2] * r);
  ctx.lineTo(x + VX[3] * r, y + VY[3] * r);
  ctx.strokeStyle = water ? "rgba(0,0,0,0.10)" : "rgba(30,20,0,0.20)";
  ctx.stroke();
}

// faixa de areia nas arestas viradas para o mar
export function paintBeach(ctx, cell, x, y, R) {
  if (!cell.coastMask) return;
  ctx.fillStyle = cell.beach ? "#ecdca9" : "rgba(220,206,160,0.55)";
  const t = cell.beach ? 0.22 : 0.1;
  for (let k = 0; k < 6; k++) {
    if (!(cell.coastMask & (1 << k))) continue;
    const a = k, b = (k + 1) % 6;
    ctx.beginPath();
    ctx.moveTo(x + VX[a] * R, y + VY[a] * R);
    ctx.lineTo(x + VX[b] * R, y + VY[b] * R);
    ctx.lineTo(x + VX[b] * R * (1 - t), y + VY[b] * R * (1 - t));
    ctx.lineTo(x + VX[a] * R * (1 - t), y + VY[a] * R * (1 - t));
    ctx.closePath();
    ctx.fill();
  }
}

// ------------------------------------------------------------------ elementos
function tree(ctx, x, y, s, kind, shade) {
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.beginPath(); ctx.ellipse(x + s * 0.12, y + s * 0.42, s * 0.34, s * 0.12, 0, 0, 7); ctx.fill();
  if (kind === 0) { // folhosa / sobreiro
    ctx.fillStyle = "#5a3d22";
    ctx.fillRect(x - s * 0.05, y + s * 0.05, s * 0.1, s * 0.35);
    ctx.fillStyle = shade[0];
    ctx.beginPath(); ctx.arc(x, y - s * 0.08, s * 0.32, 0, 7); ctx.fill();
    ctx.fillStyle = shade[1];
    ctx.beginPath(); ctx.arc(x - s * 0.1, y - s * 0.16, s * 0.17, 0, 7); ctx.fill();
  } else if (kind === 1) { // pinheiro
    ctx.fillStyle = "#4a3320";
    ctx.fillRect(x - s * 0.04, y + s * 0.15, s * 0.08, s * 0.25);
    ctx.fillStyle = shade[2];
    ctx.beginPath(); ctx.moveTo(x, y - s * 0.55); ctx.lineTo(x + s * 0.28, y + s * 0.2); ctx.lineTo(x - s * 0.28, y + s * 0.2); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.beginPath(); ctx.moveTo(x, y - s * 0.55); ctx.lineTo(x - s * 0.28, y + s * 0.2); ctx.lineTo(x - s * 0.05, y + s * 0.2); ctx.closePath(); ctx.fill();
  } else { // eucalipto (alto e estreito)
    ctx.fillStyle = "#7a6a52";
    ctx.fillRect(x - s * 0.03, y - s * 0.1, s * 0.06, s * 0.5);
    ctx.fillStyle = shade[3];
    ctx.beginPath(); ctx.ellipse(x, y - s * 0.22, s * 0.16, s * 0.34, 0, 0, 7); ctx.fill();
  }
}

function oak(ctx, x, y, s) { // sobreiro/azinheira do montado: copa larga e baixa
  ctx.fillStyle = "rgba(0,0,0,0.2)";
  ctx.beginPath(); ctx.ellipse(x + s * 0.15, y + s * 0.3, s * 0.45, s * 0.14, 0, 0, 7); ctx.fill();
  ctx.fillStyle = "#4e3420";
  ctx.fillRect(x - s * 0.05, y, s * 0.1, s * 0.3);
  ctx.fillStyle = "#4f7234";
  ctx.beginPath(); ctx.ellipse(x, y - s * 0.05, s * 0.45, s * 0.25, 0, 0, 7); ctx.fill();
  ctx.fillStyle = "rgba(190,220,120,0.25)";
  ctx.beginPath(); ctx.ellipse(x - s * 0.12, y - s * 0.13, s * 0.22, s * 0.1, 0, 0, 7); ctx.fill();
}

function house(ctx, x, y, w, h, roof) {
  ctx.fillStyle = "rgba(0,0,0,0.22)";
  ctx.fillRect(x + w * 0.2, y + h * 0.2, w, h);
  ctx.fillStyle = "#f2ede2";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = roof;
  ctx.beginPath(); ctx.moveTo(x - w * 0.1, y); ctx.lineTo(x + w * 0.5, y - h * 0.55); ctx.lineTo(x + w * 1.1, y); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "rgba(60,40,30,0.5)";
  ctx.fillRect(x + w * 0.38, y + h * 0.45, w * 0.24, h * 0.55);
}

function block(ctx, x, y, w, h) {
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(x + w * 0.25, y + h * 0.1, w, h);
  ctx.fillStyle = "#c9ccd0";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "#e9ebee";
  ctx.fillRect(x, y, w * 0.45, h);
  ctx.fillStyle = "rgba(70,90,120,0.55)";
  for (let yy = y + h * 0.12; yy < y + h * 0.9; yy += h * 0.18) ctx.fillRect(x + w * 0.15, yy, w * 0.7, h * 0.06);
}

function peak(ctx, x, y, h, snow) {
  const w = h * 0.8;
  ctx.beginPath(); ctx.moveTo(x - w, y); ctx.lineTo(x, y - h); ctx.lineTo(x + w, y); ctx.closePath();
  ctx.fillStyle = "#958774"; ctx.fill();
  ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x + w, y); ctx.lineTo(x + w * 0.1, y); ctx.lineTo(x + w * 0.2, y - h * 0.45); ctx.closePath();
  ctx.fillStyle = "#62584b"; ctx.fill();
  if (snow) {
    ctx.beginPath();
    ctx.moveTo(x - w * 0.34, y - h * 0.58); ctx.lineTo(x, y - h); ctx.lineTo(x + w * 0.34, y - h * 0.58);
    ctx.lineTo(x + w * 0.12, y - h * 0.66); ctx.lineTo(x - w * 0.06, y - h * 0.52); ctx.closePath();
    ctx.fillStyle = "#f6f8fa"; ctx.fill();
  }
  ctx.strokeStyle = "rgba(40,30,20,0.55)";
  ctx.lineWidth = Math.max(0.8, h * 0.05);
  ctx.beginPath(); ctx.moveTo(x - w, y); ctx.lineTo(x, y - h); ctx.lineTo(x + w, y); ctx.stroke();
}

function mound(ctx, x, y, s) {
  const g = ctx.createLinearGradient(x - s, y - s * 0.6, x + s * 0.6, y);
  g.addColorStop(0, "rgba(255,250,220,0.32)");
  g.addColorStop(1, "rgba(60,45,20,0.32)");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(x, y, s, s * 0.52, 0, Math.PI, 0); ctx.closePath(); ctx.fill();
}

function windTurbine(ctx, x, y, s, rot) {
  ctx.strokeStyle = "#f4f7f9";
  ctx.lineWidth = Math.max(1, s * 0.1);
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + s * 0.95); ctx.stroke();
  ctx.lineWidth = Math.max(1, s * 0.12);
  for (let k = 0; k < 3; k++) {
    const a = rot + (k * 2 * Math.PI) / 3;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * s * 0.6, y + Math.sin(a) * s * 0.6); ctx.stroke();
  }
  ctx.fillStyle = "#cfd8dc";
  ctx.beginPath(); ctx.arc(x, y, s * 0.09, 0, 7); ctx.fill();
}

// Mosaico de parcelas (campos, pastagens) recortado ao hexágono. cols: cores opacas ou translúcidas.
function patchwork(ctx, rnd, x, y, R, cols, tier, furrows) {
  ctx.save();
  ctx.beginPath(); hexPath(ctx, x, y, R * 0.92); ctx.clip();
  ctx.translate(x, y); ctx.rotate(rnd() * Math.PI);
  const gap = Math.max(0.5, R * 0.03);
  const minW = tier === 2 ? 0.26 : 0.42;
  for (let xx = -R * 1.15; xx < R * 1.15;) {
    const w = R * (minW + rnd() * minW);
    for (let yy = -R * 1.15; yy < R * 1.15;) {
      const h = R * (minW * 1.1 + rnd() * minW * 1.4);
      ctx.fillStyle = cols[(rnd() * cols.length) | 0];
      ctx.fillRect(xx + gap, yy + gap, w - 2 * gap, h - 2 * gap);
      if (furrows && tier === 2 && rnd() < 0.55) {
        ctx.strokeStyle = "rgba(90,70,30,0.22)";
        ctx.lineWidth = Math.max(0.5, R * 0.018);
        ctx.beginPath();
        const vert = rnd() < 0.5;
        for (let k = 0.2; k < 1; k += 0.2) {
          if (vert) { ctx.moveTo(xx + w * k, yy + gap); ctx.lineTo(xx + w * k, yy + h - gap); }
          else { ctx.moveTo(xx + gap, yy + h * k); ctx.lineTo(xx + w - gap, yy + h * k); }
        }
        ctx.stroke();
      }
      yy += h;
    }
    xx += w;
  }
  ctx.restore();
}

function bush(ctx, x, y, s, c1, c2) {
  ctx.fillStyle = "rgba(0,0,0,0.16)";
  ctx.beginPath(); ctx.ellipse(x + s * 0.1, y + s * 0.18, s * 0.42, s * 0.14, 0, 0, 7); ctx.fill();
  ctx.fillStyle = c1;
  ctx.beginPath(); ctx.arc(x - s * 0.16, y, s * 0.24, 0, 7); ctx.arc(x + s * 0.14, y - s * 0.02, s * 0.27, 0, 7); ctx.fill();
  ctx.fillStyle = c2;
  ctx.beginPath(); ctx.arc(x + s * 0.06, y - s * 0.12, s * 0.13, 0, 7); ctx.fill();
}

const PASTURE = ["rgba(255,255,210,0.16)", "rgba(20,50,10,0.12)", "rgba(230,210,110,0.20)", "rgba(255,255,255,0.06)", "rgba(40,80,20,0.18)"];
const CROPS = ["#d9c46b", "#cdb75c", "#a9b85f", "#e3cf80", "#b9a24f", "#93ad5a", "#c7a866", "#8f9f4f"];
const CROPS_N = ["#9fbf5f", "#b7c96a", "#d3c66e", "#86ad52", "#c2b35e", "#a6b85a"];

// ------------------------------------------------------------------ sprites de detalhe
// A arte de uma célula depende só do seu tipo (ocupação, relevo, zona climática, densidade) e de uma variante
// aleatória. Desenha-se cada combinação uma vez por tamanho de hexágono e depois copia-se (drawImage),
// o que é muito mais rápido do que redesenhar centenas de árvores e casas por bloco.
const NV = 6; // variantes por tipo
const ZONE_LAT = [41, 41, 40.35, 39.5, 38];
function zoneOf(c) {
  if (c.region.id !== "continente") return 0;
  return c.lat > 40.5 ? 1 : c.lat > 40.2 ? 2 : c.lat > 38.8 ? 3 : 4;
}
const usesTrees = { forest: 1, grass: 1, shrub: 1 };
export function detailKey(c, tier) {
  if (c.water) return `${tier}w${c.terrain}${c.coastMask ? 1 : 0}${c.seed % NV}`;
  const f = c.feature;
  const big = f === "urban" && c.concelho && c.concelho.pop > 120000 && c.urban >= 6 ? 1 : 0;
  return `${tier}${f}|${c.terrain}|${zoneOf(c)}|${usesTrees[f] ? c.trees >> 1 : 0}|${f === "urban" ? c.urban * 2 + big : 0}|${c.terrain === "mountain" && c.h > 1350 ? 1 : 0}|${c.seed % NV}`;
}
export function protoCell(c) {
  const z = zoneOf(c);
  const big = c.feature === "urban" && c.concelho && c.concelho.pop > 120000 && c.urban >= 6;
  return {
    seed: 1 + (c.seed % NV) * 7919 + (c.water ? 0 : c.feature.length * 104729), feature: c.feature, terrain: c.terrain, water: c.water,
    coastMask: c.coastMask ? 1 : 0, lat: ZONE_LAT[z], region: { id: z === 0 ? "ilhas" : "continente" },
    trees: (c.trees >> 1) * 2, urban: c.urban, concelho: { pop: big ? 200000 : 0 }, h: c.h > 1350 ? 1400 : 0,
  };
}

// Desenha os elementos de uma célula. tier: 1 = simples, 2 = detalhado
export function paintDetail(ctx, cell, x, y, R, tier) {
  const rnd = mulberry(cell.seed);
  const f = cell.feature;
  if (cell.water) {
    if (R > 10) {
      const n = cell.terrain === "ocean" ? (rnd() > 0.45 ? 1 : 0) : 2;
      ctx.strokeStyle = cell.terrain === "ocean" ? "rgba(255,255,255,0.10)" : "rgba(255,255,255,0.18)";
      ctx.lineWidth = Math.max(1, R * 0.045);
      for (let i = 0; i < n; i++) {
        const ox = (rnd() - 0.5) * R * 0.8, oy = (rnd() - 0.5) * R * 0.8;
        ctx.beginPath();
        ctx.moveTo(x + ox - R * 0.3, y + oy);
        ctx.quadraticCurveTo(x + ox - R * 0.15, y + oy - R * 0.12, x + ox, y + oy);
        ctx.quadraticCurveTo(x + ox + R * 0.15, y + oy + R * 0.12, x + ox + R * 0.3, y + oy);
        ctx.stroke();
      }
      if (cell.coastMask && tier === 2 && rnd() < 0.5) { // espuma junto à costa
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(x + (rnd() - 0.5) * R, y + (rnd() - 0.5) * R, R * 0.03, 0, 7); ctx.fill(); }
      }
    }
    return;
  }
  const north = cell.lat > 40.2 || cell.region.id !== "continente";
  const south = cell.lat < 38.8 && cell.region.id === "continente";
  const shade = south ? ["#57793a", "#6d8f45", "#3d5f2e", "#7d9a5a"] : ["#3f7a34", "#58964a", "#2f5f2c", "#6e9d55"];
  const pts = (n, spread = 0.66) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * R * spread;
      out.push([x + Math.cos(a) * d, y + Math.sin(a) * d * 0.85]);
    }
    return out.sort((p, q) => p[1] - q[1]);
  };
  const treeKind = () => (north && rnd() < 0.55 ? 1 : rnd() < (cell.lat < 40.5 && cell.lat > 38.8 ? 0.45 : 0.15) ? 2 : 0);

  // relevo primeiro (por baixo)
  if (cell.terrain === "hills") {
    const n = tier === 2 ? 4 : 2;
    for (let i = 0; i < n; i++) mound(ctx, x + (rnd() - 0.5) * R * 0.9, y + (rnd() - 0.2) * R * 0.6, R * (0.3 + rnd() * 0.16));
  }

  if (f === "forest" && cell.terrain !== "mountain") {
    // floresta densa: muitas árvores pequenas, mais nas células com mais coberto
    const n = tier === 2 ? 11 + Math.round(cell.trees * 0.9) : 5 + (cell.trees >> 2);
    for (const [px, py] of pts(n, 0.72)) tree(ctx, px, py, R * (tier === 2 ? 0.27 : 0.38) * (0.8 + rnd() * 0.35), treeKind(), shade);
  } else if (f === "montado") {
    if (tier === 2) patchwork(ctx, rnd, x, y, R, PASTURE, 1, false);
    const n = tier === 2 ? 7 + Math.round(rnd() * 3) : 4;
    for (const [px, py] of pts(n, 0.66)) oak(ctx, px, py, R * (tier === 2 ? 0.24 : 0.3) * (0.8 + rnd() * 0.4));
  } else if (f === "crop") {
    patchwork(ctx, rnd, x, y, R, north ? CROPS_N : CROPS, tier, true);
    if (tier === 2 && rnd() < 0.5) { // um monte agrícola
      const [px, py] = pts(1, 0.4)[0];
      house(ctx, px - R * 0.1, py - R * 0.06, R * 0.2, R * 0.13, "#c4553a");
      tree(ctx, px + R * 0.2, py, R * 0.24, south ? 0 : 1, shade);
    }
  } else if (f === "grass") {
    // pastagens e campos de cultivo misto: mosaico suave + sebes + casario disperso no norte
    if (cell.terrain !== "mountain") patchwork(ctx, rnd, x, y, R, PASTURE, tier, false);
    if (tier === 2) {
      ctx.strokeStyle = "rgba(60,90,30,0.32)";
      ctx.lineWidth = Math.max(0.7, R * 0.03);
      ctx.beginPath();
      for (const [px, py] of pts(6)) { ctx.moveTo(px - R * 0.05, py); ctx.lineTo(px, py - R * 0.1); ctx.lineTo(px + R * 0.05, py); }
      ctx.stroke();
    }
    const nt = (tier === 2 ? 3 : 1) + (cell.trees >> 1);
    for (const [px, py] of pts(nt, 0.7)) tree(ctx, px, py, R * (tier === 2 ? 0.26 : 0.34), north ? treeKind() : 0, shade);
    if (north && cell.terrain !== "mountain" && rnd() < (tier === 2 ? 0.55 : 0.3)) {
      const roofs = ["#c4553a", "#b9472f", "#d06a45"];
      for (const [px, py] of pts(tier === 2 ? 2 + ((rnd() * 2) | 0) : 1, 0.55)) {
        const s = R * (tier === 2 ? 0.15 : 0.2);
        house(ctx, px - s * 0.6, py - s * 0.5, s * 1.2, s * 0.85, roofs[(rnd() * 3) | 0]);
      }
    }
  } else if (f === "vineyard") {
    ctx.save();
    ctx.beginPath(); hexPath(ctx, x, y, R * 0.9); ctx.clip();
    ctx.fillStyle = cell.terrain === "flat" ? "#a5845a" : "#9b7a4e";
    ctx.fillRect(x - R, y - R, R * 2, R * 2);
    // socalcos (terraços) como no Douro
    const rows = tier === 2 ? 9 : 5;
    const terr = cell.terrain !== "flat";
    for (let i = 0; i < rows; i++) {
      const yy = y - R * 0.85 + (i + 0.5) * (R * 1.7 / rows);
      if (terr) {
        ctx.strokeStyle = "rgba(70,50,30,0.45)";
        ctx.lineWidth = Math.max(0.6, R * 0.025);
        ctx.beginPath(); ctx.moveTo(x - R, yy + R * 0.24); ctx.quadraticCurveTo(x, yy + R * 0.02, x + R, yy + R * 0.24); ctx.stroke();
      }
      ctx.strokeStyle = i % 3 === 1 ? "#4c7a30" : "#3f6a2a";
      ctx.lineWidth = Math.max(1, R * (tier === 2 ? 0.075 : 0.1));
      ctx.setLineDash([R * 0.07, R * 0.05]);
      ctx.beginPath(); ctx.moveTo(x - R, yy + R * 0.2); ctx.quadraticCurveTo(x, yy - R * 0.02, x + R, yy + R * 0.2); ctx.stroke();
    }
    ctx.setLineDash([]);
    if (tier === 2) {
      ctx.fillStyle = "#6b2d5c";
      for (let i = 0; i < 7; i++) { ctx.beginPath(); ctx.arc(x + (rnd() - 0.5) * R, y + (rnd() - 0.5) * R, R * 0.045, 0, 7); ctx.fill(); }
      if (rnd() < 0.4) { const [px, py] = pts(1, 0.4)[0]; house(ctx, px - R * 0.12, py - R * 0.08, R * 0.24, R * 0.15, "#c4553a"); } // quinta
    }
    ctx.restore();
  } else if (f === "orchard") {
    const n = tier === 2 ? 5 : 3;
    const sp = 1.6 / n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const px = x + (i - (n - 1) / 2) * R * sp * 0.95 + (j % 2) * R * sp * 0.3, py = y + (j - (n - 1) / 2) * R * sp * 0.8;
      if (Math.hypot(px - x, py - y) > R * 0.8) continue;
      const s = R * (tier === 2 ? 0.085 : 0.11);
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.beginPath(); ctx.ellipse(px + s * 0.4, py + s * 0.7, s, s * 0.4, 0, 0, 7); ctx.fill();
      ctx.fillStyle = south ? "#7a9550" : "#6f9a4e";
      ctx.beginPath(); ctx.arc(px, py, s, 0, 7); ctx.fill();
      ctx.fillStyle = "#a3b986";
      ctx.beginPath(); ctx.arc(px - s * 0.3, py - s * 0.3, s * 0.45, 0, 7); ctx.fill();
      if (tier === 2 && (i + j) % 3 === 0) { ctx.fillStyle = south ? "#f0a030" : "#d9443a"; ctx.beginPath(); ctx.arc(px + s * 0.3, py + s * 0.1, s * 0.22, 0, 7); ctx.fill(); }
    }
  } else if (f === "urban") {
    const dens = cell.urban;
    const big = cell.concelho && cell.concelho.pop > 120000 && dens >= 6;
    if (tier === 2) { // ruas
      ctx.save();
      ctx.beginPath(); hexPath(ctx, x, y, R * 0.9); ctx.clip();
      ctx.strokeStyle = "rgba(235,230,215,0.55)";
      ctx.lineWidth = Math.max(0.8, R * 0.05);
      ctx.beginPath();
      const a = rnd() * Math.PI;
      for (let k = -1; k <= 1; k++) {
        const ox = Math.cos(a + Math.PI / 2) * k * R * 0.45, oy = Math.sin(a + Math.PI / 2) * k * R * 0.45;
        ctx.moveTo(x + ox - Math.cos(a) * R, y + oy - Math.sin(a) * R); ctx.lineTo(x + ox + Math.cos(a) * R, y + oy + Math.sin(a) * R);
      }
      ctx.moveTo(x - Math.cos(a + 1.3) * R, y - Math.sin(a + 1.3) * R); ctx.lineTo(x + Math.cos(a + 1.3) * R, y + Math.sin(a + 1.3) * R);
      ctx.stroke();
      ctx.restore();
    }
    const n = tier === 2 ? 7 + dens * 2 : 4 + (dens >> 1);
    const roofs = ["#c4553a", "#b9472f", "#d06a45", "#a94a35", "#cf7b52"];
    for (const [px, py] of pts(n, 0.7)) {
      const s = R * (tier === 2 ? 0.15 : 0.24) * (0.8 + rnd() * 0.5);
      if (big && rnd() < 0.45) block(ctx, px - s * 0.5, py - s * 1.6, s * 0.95, s * 2.1);
      else house(ctx, px - s * 0.6, py - s * 0.5, s * 1.2, s * 0.85, roofs[(rnd() * roofs.length) | 0]);
    }
    if (tier === 2 && dens < 6) for (const [px, py] of pts(2, 0.75)) tree(ctx, px, py, R * 0.22, 0, shade);
  } else if (f === "salt") {
    const n = tier === 2 ? 4 : 2;
    const w = (R * 1.3) / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      ctx.fillStyle = (i + j) % 2 ? "#f6f2f0" : (i * j) % 3 ? "#e9c9cf" : "#cfe3ea";
      ctx.fillRect(x - R * 0.65 + i * w + 1, y - R * 0.55 + j * w * 0.85 + 1, w - 2, w * 0.85 - 2);
    }
    if (tier === 2) { ctx.fillStyle = "#ffffff"; for (let i = 0; i < 2; i++) { const [px, py] = pts(1, 0.5)[0]; ctx.beginPath(); ctx.moveTo(px - R * 0.1, py); ctx.lineTo(px, py - R * 0.14); ctx.lineTo(px + R * 0.1, py); ctx.fill(); } }
  } else if (f === "greenhouse") {
    const n = tier === 2 ? 5 : 3;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = i % 2 ? "#e8eeee" : "#f7f9f9";
      ctx.beginPath();
      ctx.roundRect(x - R * 0.6, y - R * 0.55 + i * (R * 1.1 / n), R * 1.2, R * 1.1 / n - R * 0.05, R * 0.06);
      ctx.fill();
    }
  } else if (f === "quarry") {
    ctx.fillStyle = "#cfc7bb";
    ctx.beginPath(); ctx.ellipse(x, y, R * 0.55, R * 0.4, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = "rgba(90,80,70,0.6)";
    ctx.lineWidth = Math.max(1, R * 0.05);
    for (const k of [0.4, 0.28, 0.16]) { ctx.beginPath(); ctx.ellipse(x, y, R * k * 1.35, R * k, 0, 0, 7); ctx.stroke(); }
  } else if (f === "wetland") {
    ctx.fillStyle = "rgba(60,130,170,0.6)";
    for (let i = 0; i < (tier === 2 ? 3 : 1); i++) { ctx.beginPath(); ctx.ellipse(x + (rnd() - 0.5) * R * 0.8, y + (rnd() - 0.4) * R * 0.6, R * 0.22, R * 0.09, 0, 0, 7); ctx.fill(); }
    ctx.strokeStyle = "#3c6a4d";
    ctx.lineWidth = Math.max(1, R * 0.04);
    ctx.beginPath();
    for (let i = 0; i < (tier === 2 ? 12 : 6); i++) { const px = x + (rnd() - 0.5) * R * 1.1, py = y + (rnd() - 0.5) * R * 0.8; ctx.moveTo(px, py); ctx.lineTo(px + R * 0.03, py - R * 0.22); }
    ctx.stroke();
  } else if (f === "shrub" || f === "bare") {
    const n = tier === 2 ? 12 : 5;
    const c = f === "bare" ? ["#8f8577", "#a59a88"] : south ? ["#7d8448", "#9aa05a"] : ["#66793f", "#86985a"];
    for (const [px, py] of pts(n, 0.72)) {
      if (f === "bare") { ctx.fillStyle = c[(rnd() * 2) | 0]; ctx.beginPath(); ctx.ellipse(px, py, R * 0.09, R * 0.06, 0, 0, 7); ctx.fill(); }
      else bush(ctx, px, py, R * (tier === 2 ? 0.2 : 0.26) * (0.8 + rnd() * 0.4), c[0], c[1]);
    }
    if (f === "shrub" && tier === 2) for (const [px, py] of pts(1 + (cell.trees >> 1), 0.6)) tree(ctx, px, py, R * 0.26, treeKind(), shade);
  }

  if (cell.terrain === "mountain") {
    const snow = cell.h > 1350;
    const peaks = tier === 2 ? [[-0.42, 0.36, 0.42], [0.4, 0.38, 0.4], [-0.12, 0.12, 0.62], [0.22, 0.2, 0.55]] : [[-0.25, 0.3, 0.55], [0.15, 0.25, 0.7]];
    for (const [dx, dy, k] of peaks) peak(ctx, x + dx * R, y + dy * R, R * k * (0.9 + rnd() * 0.2), snow);
    if ((f === "forest" || f === "shrub") && tier === 2) for (const [px, py] of pts(5, 0.75)) if (py > y + R * 0.25) tree(ctx, px, py, R * 0.24, 1, shade);
  }
}

// ------------------------------------------------------------------ ícone de recurso (círculo)
export function paintResource(ctx, cell, x, y, R) {
  const st = RESOURCE_STYLE[cell.resource];
  if (!st) return;
  const r = Math.max(6, Math.min(20, R * (st.big ? 0.36 : 0.27)));
  const cx = x + R * 0.38, cy = y - R * 0.38;
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath(); ctx.arc(cx + 1, cy + 1.5, r, 0, 7); ctx.fill();
  ctx.fillStyle = st.big ? "#3a2a0c" : "#1d2a33";
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fill();
  ctx.lineWidth = Math.max(1.2, r * 0.18);
  ctx.strokeStyle = st.ring;
  ctx.stroke();
  if (cell.resource === "wind") windTurbine(ctx, cx, cy - r * 0.25, r * 0.85, (cell.seed % 628) / 100);
  else {
    ctx.font = `${Math.round(r * 1.15)}px "Noto Color Emoji","Apple Color Emoji","Segoe UI Emoji",sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(st.icon, cx, cy + r * 0.06);
  }
  if (cell.resCount > 1 && R > 16 && (cell.resource === "wind" || cell.resource === "castle")) {
    ctx.font = `700 ${Math.round(r * 0.7)}px "Alegreya Sans",sans-serif`;
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#000"; ctx.lineWidth = 2.5;
    ctx.strokeText("×" + cell.resCount, cx + r * 0.9, cy + r * 0.85);
    ctx.fillText("×" + cell.resCount, cx + r * 0.9, cy + r * 0.85);
  }
}

// ------------------------------------------------------------------ sede de concelho
export function paintCity(ctx, x, y, R, conc, color) {
  const tier = conc.pop > 150000 ? 3 : conc.pop > 50000 ? 2 : conc.pop > 15000 ? 1 : 0;
  const s = Math.max(5, R * (0.32 + tier * 0.08));
  ctx.save();
  ctx.translate(x, y + R * 0.1);
  ctx.fillStyle = "rgba(0,0,0,0.3)";
  ctx.beginPath(); ctx.ellipse(s * 0.15, s * 0.6, s * 1.25, s * 0.38, 0, 0, 7); ctx.fill();
  // muralha
  ctx.fillStyle = "#e3d6b8";
  ctx.strokeStyle = "#3a2c18";
  ctx.lineWidth = Math.max(1, s * 0.08);
  ctx.beginPath(); ctx.rect(-s * 1.0, -s * 0.15, s * 2.0, s * 0.7); ctx.fill(); ctx.stroke();
  // ameias
  ctx.fillStyle = "#e3d6b8";
  for (let i = -4; i <= 3; i++) { ctx.fillRect(i * s * 0.25 + s * 0.02, -s * 0.28, s * 0.13, s * 0.14); }
  for (const tx of [-1.05, 0.65]) {
    ctx.beginPath(); ctx.rect(tx * s, -s * 0.7, s * 0.42, s * 1.25); ctx.fill(); ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(tx * s - s * 0.05, -s * 0.7); ctx.lineTo(tx * s + s * 0.21, -s * 1.05); ctx.lineTo(tx * s + s * 0.47, -s * 0.7); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#e3d6b8";
  }
  // torre de menagem
  ctx.beginPath(); ctx.rect(-s * 0.28, -s * 1.0, s * 0.56, s * 1.0); ctx.fill(); ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.moveTo(-s * 0.38, -s * 1.0); ctx.lineTo(0, -s * 1.55); ctx.lineTo(s * 0.38, -s * 1.0); ctx.closePath(); ctx.fill(); ctx.stroke();
  // bandeira
  ctx.strokeStyle = "#2b1d0e"; ctx.lineWidth = Math.max(1, s * 0.05);
  ctx.beginPath(); ctx.moveTo(0, -s * 1.55); ctx.lineTo(0, -s * 1.95); ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.moveTo(0, -s * 1.95); ctx.lineTo(s * 0.38, -s * 1.85); ctx.lineTo(0, -s * 1.73); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "rgba(60,40,20,0.6)";
  ctx.fillRect(-s * 0.1, s * 0.2, s * 0.2, s * 0.35);
  ctx.restore();
}
