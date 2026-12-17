// Desenho do mapa: terreno (canvas estático, redesenhado quando a câmara muda)
// e efeitos (canvas animado: incêndios, sismos).
import { VX, VY, neighbor, PLACEMENT } from "./geo.js";

export const DISTRICT_COLORS = {
  "PT-01": "#2f8fbf", "PT-02": "#d4a017", "PT-03": "#8e44ad", "PT-04": "#2e7d32",
  "PT-05": "#c0392b", "PT-06": "#e67e22", "PT-07": "#16a085", "PT-08": "#e84393",
  "PT-09": "#5d6d7e", "PT-10": "#27ae60", "PT-11": "#f1c40f", "PT-12": "#a0522d",
  "PT-13": "#2c3e8f", "PT-14": "#d35400", "PT-15": "#00a8a8", "PT-16": "#6c5ce7",
  "PT-17": "#b33771", "PT-18": "#7f8c3a", "PT-20": "#1abc9c", "PT-30": "#ff7f50",
};

const BASE = {
  ocean: [24, 66, 104], coast: [48, 112, 156], lake: [62, 138, 178],
  grass: [143, 172, 86], crop: [196, 178, 98], forest: [86, 128, 62], shrub: [150, 150, 88],
  urban: [176, 160, 136], bare: [170, 158, 132], wetland: [104, 150, 128], snow: [236, 240, 244],
};

export const LEGEND = [
  ["Pastagem / montado", BASE.grass], ["Cultivo", BASE.crop], ["Floresta", BASE.forest],
  ["Mato", BASE.shrub], ["Urbano", BASE.urban], ["Zona húmida", BASE.wetland],
  ["Montanha", [128, 116, 100]], ["Lago / costa", BASE.lake],
];

const WARN_COLORS = { yellow: "rgba(244,208,63,", orange: "rgba(243,140,18,", red: "rgba(231,56,40," };

function rgb(c, k = 1, a = 1) {
  return `rgba(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)},${a})`;
}

function cellColor(cell) {
  if (cell.terrain === "ocean" || cell.terrain === "coast" || cell.terrain === "lake") {
    const b = BASE[cell.terrain];
    return rgb(b, 0.94 + cell.seed * 0.1);
  }
  let b = BASE[cell.feature] || BASE.grass;
  let k = 0.93 + cell.seed * 0.12;
  if (cell.terrain === "hills") k *= 0.9;
  if (cell.terrain === "mountain") {
    b = [b[0] * 0.45 + 128 * 0.55, b[1] * 0.45 + 116 * 0.55, b[2] * 0.45 + 100 * 0.55];
  }
  return rgb(b, k);
}

export class Renderer {
  constructor(canvas, fx, world) {
    this.canvas = canvas;
    this.fx = fx;
    this.ctx = canvas.getContext("2d");
    this.fxc = fx.getContext("2d");
    this.world = world; // { regions, layers, live }
    this.cam = { x: 0, y: 0, z: 1 };
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.w = r.width; this.h = r.height;
    for (const c of [this.canvas, this.fx]) {
      c.width = Math.round(r.width * this.dpr);
      c.height = Math.round(r.height * this.dpr);
    }
  }

  toScreen(wx, wy) { return [(wx - this.cam.x) * this.cam.z + this.w / 2, (wy - this.cam.y) * this.cam.z + this.h / 2]; }
  toWorld(sx, sy) { return [(sx - this.w / 2) / this.cam.z + this.cam.x, (sy - this.h / 2) / this.cam.z + this.cam.y]; }

  hexPath(ctx, x, y, R) {
    ctx.moveTo(x + VX[0] * R, y + VY[0] * R);
    for (let k = 1; k < 6; k++) ctx.lineTo(x + VX[k] * R, y + VY[k] * R);
    ctx.closePath();
  }

  draw() {
    const { ctx, cam } = this;
    const L = this.world.layers;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // fundo: oceano profundo com textura leve
    const g = ctx.createLinearGradient(0, 0, 0, this.h);
    g.addColorStop(0, "#10324f"); g.addColorStop(1, "#0b2238");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.w, this.h);
    this.drawOceanWaves();

    const [vx0, vy0] = this.toWorld(-60, -60), [vx1, vy1] = this.toWorld(this.w + 60, this.h + 60);

    for (const reg of this.world.regions) {
      const b = reg.bounds;
      if (b.x1 < vx0 || b.x0 > vx1 || b.y1 < vy0 || b.y0 > vy1) continue;
      if (reg.place.frame) this.drawFrame(reg);
      const R = reg.wR * cam.z; // raio no ecrã
      const vis = reg.list.filter((c) => c.wx > vx0 && c.wx < vx1 && c.wy > vy0 && c.wy < vy1);
      const Rf = R * 1.02;
      // 1) preenchimento
      for (const c of vis) {
        const [x, y] = this.toScreen(c.wx, c.wy);
        ctx.beginPath();
        this.hexPath(ctx, x, y, Rf);
        ctx.fillStyle = cellColor(c);
        ctx.fill();
      }
      // 2) relevo e elementos
      if (R > 5) for (const c of vis) this.drawGlyph(c, R);
      // 3) grelha
      if (L.grid && R > 6) {
        ctx.beginPath();
        for (const c of vis) { const [x, y] = this.toScreen(c.wx, c.wy); this.hexPath(ctx, x, y, R); }
        ctx.strokeStyle = "rgba(20,20,10,0.16)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // 4) avisos IPMA (tracejado por distrito)
      if (L.warnings) this.drawWarnings(reg, vis, R);
      // 5) névoa sobre território estrangeiro
      if (L.fog) {
        ctx.beginPath();
        for (const c of vis) if (c.foreign) { const [x, y] = this.toScreen(c.wx, c.wy); this.hexPath(ctx, x, y, Rf); }
        ctx.fillStyle = "rgba(40,38,34,0.72)";
        ctx.fill();
        if (R > 4) for (const c of vis) if (c.foreign && c.seed > 0.55) this.drawCloud(c, R);
      }
      // 6) fronteiras
      if (L.borders) this.drawBorders(reg, vis, R);
    }
    // 7) cidades
    for (const c of this.world.cities || []) if (c.world) this.drawCity(c);
  }

  drawCity(city) {
    const { ctx } = this;
    const [x, y] = this.toScreen(...city.world);
    if (x < -40 || y < -40 || x > this.w + 40 || y > this.h + 40) return;
    const s = Math.max(4, Math.min(22, this.cam.z * 3.2)) * (city.capital ? 1.15 : 1);
    ctx.save();
    ctx.translate(x, y);
    // base (muralha)
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath(); ctx.ellipse(0, s * 0.55, s * 1.1, s * 0.35, 0, 0, 7); ctx.fill();
    ctx.fillStyle = "#d8c7a0";
    ctx.strokeStyle = "#3a2c18";
    ctx.lineWidth = Math.max(1, s * 0.1);
    ctx.beginPath();
    ctx.rect(-s * 0.9, -s * 0.2, s * 1.8, s * 0.7);
    ctx.fill(); ctx.stroke();
    // torres
    for (const tx of [-0.9, 0.55]) {
      ctx.beginPath(); ctx.rect(tx * s, -s * 0.65, s * 0.38, s * 1.15); ctx.fill(); ctx.stroke();
    }
    // torre central com telhado na cor do distrito
    ctx.beginPath(); ctx.rect(-s * 0.25, -s * 0.85, s * 0.5, s * 0.75); ctx.fill(); ctx.stroke();
    ctx.fillStyle = DISTRICT_COLORS[city.iso] || "#a33";
    ctx.beginPath(); ctx.moveTo(-s * 0.35, -s * 0.85); ctx.lineTo(0, -s * 1.35); ctx.lineTo(s * 0.35, -s * 0.85); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  drawOceanWaves() {
    const { ctx, cam } = this;
    if (cam.z < 0.9) return;
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1.2;
    const step = 46;
    const ox = (-cam.x * cam.z) % step, oy = (-cam.y * cam.z) % step;
    ctx.beginPath();
    for (let y = oy - step; y < this.h + step; y += step) {
      for (let x = ox - step + ((Math.round((y - oy) / step) & 1) * step) / 2; x < this.w + step; x += step) {
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 6, y - 4, x + 12, y);
        ctx.quadraticCurveTo(x + 18, y + 4, x + 24, y);
      }
    }
    ctx.stroke();
  }

  drawFrame(reg) {
    const { ctx } = this;
    const b = reg.bounds;
    const [x0, y0] = this.toScreen(b.x0 - 8, b.y0 - 8), [x1, y1] = this.toScreen(b.x1 + 8, b.y1 + 8);
    ctx.save();
    ctx.fillStyle = "rgba(16,44,70,0.85)";
    ctx.strokeStyle = "#8c6b33";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 8);
    ctx.fill();
    ctx.stroke();
    // etiqueta em "separador" por cima da moldura
    const fs = Math.max(11, Math.min(18, 14 * this.cam.z));
    ctx.font = `600 ${fs}px Cinzel, serif`;
    const tw = ctx.measureText(reg.place.frame.toUpperCase()).width;
    ctx.beginPath();
    ctx.roundRect(x0 + 10, y0 - fs * 0.9, tw + 18, fs * 1.6, 5);
    ctx.fillStyle = "#1d1b18";
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#c9a35a";
    ctx.fillText(reg.place.frame.toUpperCase(), x0 + 19, y0 + fs * 0.35);
    ctx.restore();
  }

  drawGlyph(c, R) {
    const { ctx } = this;
    const [x, y] = this.toScreen(c.wx, c.wy);
    const s = c.seed;
    if (c.terrain === "coast" || c.terrain === "ocean") {
      if (R > 10 && s > 0.6) {
        ctx.strokeStyle = "rgba(255,255,255,0.18)";
        ctx.lineWidth = Math.max(1, R * 0.06);
        ctx.beginPath();
        ctx.moveTo(x - R * 0.35, y); ctx.quadraticCurveTo(x - R * 0.17, y - R * 0.15, x, y); ctx.quadraticCurveTo(x + R * 0.17, y + R * 0.15, x + R * 0.35, y);
        ctx.stroke();
      }
      return;
    }
    if (c.terrain === "lake") return;

    // características de superfície
    const f = c.feature;
    if (f === "forest" && c.terrain !== "mountain") {
      const n = R > 14 ? 4 : 3;
      for (let i = 0; i < n; i++) {
        const a = s * 6.28 + i * 2.1, rr = R * (i === 0 ? 0.05 : 0.42);
        this.tree(x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.8, R * 0.42, (s * 10 + i) % 2 < 1);
      }
    } else if (f === "crop" && c.terrain === "flat") {
      ctx.strokeStyle = "rgba(120,96,40,0.55)";
      ctx.lineWidth = Math.max(1, R * 0.07);
      ctx.beginPath();
      for (let i = -2; i <= 2; i++) { ctx.moveTo(x - R * 0.55, y + i * R * 0.2 - R * 0.1); ctx.lineTo(x + R * 0.55, y + i * R * 0.2 + R * 0.1); }
      ctx.stroke();
    } else if (f === "urban") {
      ctx.fillStyle = "rgba(90,70,60,0.85)";
      for (let i = 0; i < 5; i++) {
        const a = s * 9 + i * 1.3, rr = R * 0.38 * ((i * 0.37 + s) % 1);
        const bw = R * 0.2, bh = R * (0.18 + ((s * 7 + i) % 1) * 0.2);
        const bx = x + Math.cos(a) * rr - bw / 2, by = y + Math.sin(a) * rr * 0.8 - bh / 2;
        ctx.fillRect(bx, by, bw, bh);
        ctx.fillStyle = "rgba(170,60,40,0.9)";
        ctx.fillRect(bx - 1, by - R * 0.05, bw + 2, R * 0.07);
        ctx.fillStyle = "rgba(90,70,60,0.85)";
      }
    } else if (f === "wetland") {
      ctx.strokeStyle = "rgba(30,70,60,0.7)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = -1; i <= 1; i++) { ctx.moveTo(x + i * R * 0.25, y + R * 0.25); ctx.lineTo(x + i * R * 0.25 + R * 0.05, y - R * 0.2); }
      ctx.stroke();
    } else if (f === "grass" && c.terrain === "flat" && R > 12 && s > 0.5) {
      // montado: sobreiros dispersos
      this.oak(x + (s - 0.5) * R * 0.6, y - R * 0.1, R * 0.17);
    }

    // relevo
    if (c.terrain === "hills") {
      ctx.lineWidth = Math.max(1, R * 0.09);
      for (const [dx, dy, k] of [[-0.32, 0.3, 0.3], [0.22, 0.12, 0.4]]) {
        const cx = x + dx * R, cy = y + dy * R + k * R * 0.5;
        ctx.beginPath();
        ctx.arc(cx, cy, k * R, Math.PI * 1.05, Math.PI * 1.95);
        ctx.fillStyle = "rgba(110,92,52,0.35)";
        ctx.fill();
        ctx.strokeStyle = "rgba(60,46,24,0.7)";
        ctx.stroke();
      }
    } else if (c.terrain === "mountain") {
      const peaks = [[-0.33, 0.3, 0.55], [0.3, 0.32, 0.5], [0, 0.18, 0.78]];
      for (const [dx, dy, k] of peaks) this.peak(x + dx * R, y + dy * R, R * k, c.h > 1300 || c.feature === "snow");
    }
  }

  tree(x, y, h, pine) {
    const { ctx } = this;
    ctx.fillStyle = "rgba(70,48,28,0.9)";
    ctx.fillRect(x - h * 0.06, y + h * 0.25, h * 0.12, h * 0.25);
    ctx.fillStyle = pine ? "#2f5a2a" : "#3e7a34";
    ctx.beginPath();
    if (pine) { ctx.moveTo(x, y - h * 0.55); ctx.lineTo(x + h * 0.32, y + h * 0.3); ctx.lineTo(x - h * 0.32, y + h * 0.3); }
    else ctx.arc(x, y - h * 0.05, h * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  oak(x, y, h) {
    const { ctx } = this;
    ctx.fillStyle = "rgba(70,48,28,0.8)";
    ctx.fillRect(x - h * 0.08, y, h * 0.16, h * 0.6);
    ctx.fillStyle = "rgba(68,100,48,0.9)";
    ctx.beginPath();
    ctx.ellipse(x, y, h * 0.55, h * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  peak(x, y, h, snow) {
    const { ctx } = this;
    const w = h * 0.75;
    ctx.beginPath();
    ctx.moveTo(x - w, y); ctx.lineTo(x, y - h); ctx.lineTo(x + w, y); ctx.closePath();
    ctx.fillStyle = "#8a7d6c"; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, y - h); ctx.lineTo(x + w, y); ctx.lineTo(x + w * 0.15, y); ctx.closePath();
    ctx.fillStyle = "#5e5448"; ctx.fill();
    if (snow) {
      ctx.beginPath();
      ctx.moveTo(x - w * 0.32, y - h * 0.58); ctx.lineTo(x, y - h); ctx.lineTo(x + w * 0.32, y - h * 0.58);
      ctx.lineTo(x + w * 0.1, y - h * 0.66); ctx.lineTo(x - w * 0.08, y - h * 0.55); ctx.closePath();
      ctx.fillStyle = "#f4f6f8"; ctx.fill();
    }
    ctx.strokeStyle = "rgba(30,24,16,0.6)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x - w, y); ctx.lineTo(x, y - h); ctx.lineTo(x + w, y);
    ctx.stroke();
  }

  drawCloud(c, R) {
    const { ctx } = this;
    const [x, y] = this.toScreen(c.wx, c.wy);
    ctx.fillStyle = "rgba(200,196,186,0.10)";
    ctx.beginPath();
    ctx.arc(x - R * 0.3, y, R * 0.45, 0, 7);
    ctx.arc(x + R * 0.25, y - R * 0.15, R * 0.55, 0, 7);
    ctx.arc(x + R * 0.6, y + R * 0.1, R * 0.35, 0, 7);
    ctx.fill();
  }

  drawWarnings(reg, vis, R) {
    const live = this.world.live;
    if (!live.warnByIso) return;
    const { ctx } = this;
    for (const level of ["yellow", "orange", "red"]) {
      const cells = vis.filter((c) => c.district && !c.foreign && c.terrain !== "ocean" && c.terrain !== "coast" && live.warnByIso[c.district.iso]?.level === level);
      if (!cells.length) continue;
      ctx.save();
      ctx.beginPath();
      for (const c of cells) { const [x, y] = this.toScreen(c.wx, c.wy); this.hexPath(ctx, x, y, R * 1.02); }
      ctx.fillStyle = WARN_COLORS[level] + "0.10)";
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = WARN_COLORS[level] + "0.38)";
      ctx.lineWidth = Math.max(1.5, R * 0.08);
      ctx.beginPath();
      const sp = Math.max(9, R * 1.1);
      for (let d = -this.h; d < this.w + this.h; d += sp) { ctx.moveTo(d, 0); ctx.lineTo(d + this.h, this.h); }
      ctx.stroke();
      ctx.restore();
    }
  }

  drawBorders(reg, vis, R) {
    const { ctx } = this;
    const isTerritory = (c) => c && c.district && !c.foreign && c.terrain !== "ocean" && c.terrain !== "coast";
    const segs = new Map();
    const outer = [];
    for (const c of vis) {
      if (!isTerritory(c)) continue;
      const [x, y] = this.toScreen(c.wx, c.wy);
      for (let i = 0; i < 6; i++) {
        const [nc, nr] = neighbor(c.c, c.r, i);
        const n = reg.get(nc, nr);
        if (isTerritory(n) && n.district === c.district) continue;
        const a = i, b = (i + 1) % 6;
        const inset = 0.86;
        const seg = [x + VX[a] * R * inset, y + VY[a] * R * inset, x + VX[b] * R * inset, y + VY[b] * R * inset];
        const key = c.district.iso;
        if (!segs.has(key)) segs.set(key, []);
        segs.get(key).push(seg);
        outer.push([x + VX[a] * R, y + VY[a] * R, x + VX[b] * R, y + VY[b] * R, !isTerritory(n)]);
      }
    }
    // linha exterior escura
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const s of outer) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
    ctx.strokeStyle = "rgba(10,10,10,0.55)";
    ctx.lineWidth = Math.max(1, R * 0.07);
    ctx.stroke();
    // faixa colorida por distrito
    const w = Math.max(1.6, R * 0.2);
    for (const [iso, list] of segs) {
      ctx.beginPath();
      for (const s of list) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
      ctx.strokeStyle = DISTRICT_COLORS[iso] || "#ccc";
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = w;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = "butt";
  }

  // ------------------------------------------------------------------ efeitos animados
  drawFx(t) {
    const { fxc: ctx } = this;
    const L = this.world.layers, live = this.world.live;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const z = this.cam.z;
    if (L.quakes && live.quakes) {
      for (const q of live.quakes) {
        if (!q.world) continue;
        const [x, y] = this.toScreen(...q.world);
        if (x < -100 || y < -100 || x > this.w + 100 || y > this.h + 100) continue;
        const ageH = (Date.now() - q.time) / 3.6e6;
        const fresh = Math.max(0.25, 1 - ageH / 48);
        const base = (3 + q.mag * 3) * Math.max(0.6, Math.min(2, z));
        for (let k = 0; k < 3; k++) {
          const p = ((t / 2200 + k / 3 + q.phase) % 1);
          ctx.beginPath();
          ctx.arc(x, y, base * (0.4 + p * 1.6), 0, 7);
          ctx.strokeStyle = `rgba(255,${Math.round(200 - q.mag * 25)},80,${(1 - p) * 0.8 * fresh})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, 7);
        ctx.fillStyle = `rgba(255,230,160,${fresh})`;
        ctx.fill();
        if (q.mag >= 2.5 || z > 2.5) {
          ctx.font = "700 11px 'Alegreya Sans', sans-serif";
          ctx.fillStyle = "#ffe9b0";
          ctx.strokeStyle = "rgba(0,0,0,.8)";
          ctx.lineWidth = 3;
          const txt = "M" + q.mag.toFixed(1);
          ctx.strokeText(txt, x + 6, y - 6);
          ctx.fillText(txt, x + 6, y - 6);
        }
      }
    }
    if (L.fires && live.fires) {
      for (const f of live.fires) {
        if (!f.world) continue;
        const [x, y] = this.toScreen(...f.world);
        if (x < -40 || y < -40 || x > this.w + 40 || y > this.h + 40) continue;
        const s = (7 + Math.min(10, Math.sqrt(f.man || 1) * 1.3)) * Math.max(0.8, Math.min(1.8, z * 0.8));
        this.flame(ctx, x, y, s, t / 120 + f.phase * 10);
      }
    }
  }

  flame(ctx, x, y, s, ph) {
    const fl = 1 + Math.sin(ph) * 0.08 + Math.sin(ph * 2.3) * 0.05;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, s * 2.2);
    glow.addColorStop(0, "rgba(255,140,40,0.45)");
    glow.addColorStop(1, "rgba(255,80,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(x, y, s * 2.2, 0, 7); ctx.fill();
    for (const [k, col] of [[1, "#e8461c"], [0.62, "#ffb627"], [0.32, "#fff3b0"]]) {
      const h = s * 1.6 * k * fl, w = s * 0.75 * k;
      ctx.beginPath();
      ctx.moveTo(x, y - h);
      ctx.bezierCurveTo(x + w * 1.2, y - h * 0.35, x + w, y + w * 0.6, x, y + w * 0.7);
      ctx.bezierCurveTo(x - w, y + w * 0.6, x - w * 1.2, y - h * 0.35, x, y - h);
      ctx.fillStyle = col;
      ctx.fill();
    }
  }
}

export { BASE, rgb, PLACEMENT };
