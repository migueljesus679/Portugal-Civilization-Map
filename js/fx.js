// Camada animada: dia/noite, luzes das cidades, nuvens e chuva reais, incêndios, sismos, aviões, seleção.
import { VX, VY, sunAltitude, neighbor } from "./geo.js";
import { reportOnce } from "./chunks.js";

function sprite(size, draw) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d"), size);
  return c;
}

const CLOUDS = [0, 1, 2].map((v) =>
  sprite(160, (g, s) => {
    let a = 12345 + v * 777;
    const rnd = () => ((a = (a * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 14; i++) {
      const x = s * (0.22 + rnd() * 0.56), y = s * (0.35 + rnd() * 0.3), r = s * (0.1 + rnd() * 0.16);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, "rgba(255,255,255,0.95)");
      gr.addColorStop(0.6, "rgba(245,248,252,0.6)");
      gr.addColorStop(1, "rgba(240,245,250,0)");
      g.fillStyle = gr;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
  }),
);
const SHADOWS = CLOUDS.map((cv) => sprite(160, (g) => { g.filter = "brightness(0)"; g.drawImage(cv, 0, 0); }));
const GLOW = sprite(64, (g, s) => {
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, "rgba(255,226,150,1)");
  gr.addColorStop(0.25, "rgba(255,190,90,0.55)");
  gr.addColorStop(1, "rgba(255,160,60,0)");
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
});

export class Fx {
  constructor(canvas, state) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.S = state;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.clouds = [];
    this.rain = [];
    this.smoke = [];
    this.flash = 0;
    this.last = performance.now();
  }

  resize(w, h) {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
  }

  // tempo numa posição do mundo, com cache por quadrícula de 4 km (evita projeções por gota de chuva)
  sampleWorld(wx, wy) {
    const W = this.S.weather;
    if (this.wFor !== W || this.wcache.size > 60000) { this.wcache = new Map(); this.wFor = W; } // novos dados = novo objeto
    const key = Math.round(wx / 4) * 100000 + Math.round(wy / 4);
    let f = this.wcache.get(key);
    if (f !== undefined) return f;
    f = null;
    for (const r of this.S.regions) if (r.containsWorld(wx, wy)) { const [lon, lat] = r.worldToLonLat(wx, wy); f = W.sample(lon, lat); break; }
    this.wcache.set(key, f);
    return f;
  }

  // camada a meia resolução para nuvens e sombras (são difusas: não se nota, e custa 4× menos a pintar)
  lowLayer() {
    const sc = 0.5, w = Math.ceil(this.w * sc), h = Math.ceil(this.h * sc);
    if (!this.low || this.low.width !== w || this.low.height !== h) {
      this.low = document.createElement("canvas");
      this.low.width = w; this.low.height = h;
      this.lowCtx = this.low.getContext("2d");
    }
    const g = this.lowCtx;
    g.setTransform(sc, 0, 0, sc, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    return g;
  }

  toScreen(cam, wx, wy) { return [(wx - cam.x) * cam.z + this.w / 2, (wy - cam.y) * cam.z + this.h / 2]; }

  draw(cam, t) {
    const { ctx, S } = this;
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const L = S.layers;
    // cada camada é independente: um erro numa (dados ao vivo inesperados) não apaga as outras
    const run = (name, fn) => {
      try { fn(); } catch (e) { reportOnce(name, e); }
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over"; ctx.setLineDash([]);
    };
    // nuvens antes da noite, para escurecerem com ela; luzes, fogos e aviões por cima
    if (L.weatherfx && S.weather?.ready) run("nuvens", () => this.drawWeather(cam, t, dt));
    if (L.daynight) run("dia/noite", () => this.drawNight(cam));
    if (S.focus) run("foco", () => this.drawFocus(cam, t));
    if (L.selection !== false) run("seleção", () => this.drawSelection(cam, t));
    if (L.fires) run("incêndios", () => this.drawFires(cam, t, dt));
    if (L.quakes) run("sismos", () => this.drawQuakes(cam, t));
    if (L.planes) run("aviões", () => this.drawPlanes(cam, t));
    run("cursor", () => this.drawHover(cam));
  }

  // ------------------------------------------------------------------ dia / noite
  nightFor(reg) {
    const b = reg.bounds;
    const [lon, lat] = reg.worldToLonLat((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    const alt = sunAltitude(this.S.now(), lat, lon);
    return Math.max(0, Math.min(1, (3 - alt) / 13));
  }

  drawNight(cam) {
    const { ctx, S } = this;
    for (const reg of S.regions) reg.night = this.nightFor(reg);
    // tonalidade do ecrã: a da região no centro da vista (o continente por omissão)
    const center = S.regions.find((r) => r.place.frame && r.containsWorld(cam.x, cam.y)) || S.regions[0];
    const n = center.night;
    if (n > 0.01) {
      ctx.fillStyle = `rgba(6,14,38,${0.58 * n})`;
      ctx.fillRect(0, 0, this.w, this.h);
    }
    // luzes das cidades
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const l of S.lights) {
      const n = l.reg.night || 0;
      if (n < 0.15) continue;
      const [x, y] = this.toScreen(cam, l.wx, l.wy);
      if (x < -60 || y < -60 || x > this.w + 60 || y > this.h + 60) continue;
      const s = Math.max(6, l.reg.wR * cam.z * (1.2 + l.k * 1.4));
      ctx.globalAlpha = Math.min(1, n * (0.25 + l.k * 0.6));
      ctx.drawImage(GLOW, x - s / 2, y - s / 2, s, s);
    }
    ctx.restore();
  }

  // ------------------------------------------------------------------ meteorologia animada
  drawWeather(cam, t, dt) {
    const { ctx, S } = this;
    const W = S.weather;
    const fadeZoom = Math.max(0, Math.min(1, (14 - cam.z) / 8));
    if (fadeZoom <= 0) return;
    // gerar nuvens segundo a nebulosidade real
    for (const reg of S.regions) {
      const b = reg.bounds;
      const area = (b.x1 - b.x0) * (b.y1 - b.y0);
      const target = Math.min(150, Math.round(area / (reg.place.frame ? 1400 : 1000)));
      let have = 0;
      for (const c of this.clouds) if (c.reg === reg) have++;
      for (let tries = 0; have < target && tries < 6; tries++) {
        const wx = b.x0 + Math.random() * (b.x1 - b.x0), wy = b.y0 + Math.random() * (b.y1 - b.y0);
        const [lon, lat] = reg.worldToLonLat(wx, wy);
        const f = W.sample(lon, lat);
        if (!f) break;
        have++;
        if (Math.random() * 100 > f.cover) continue;
        const sz = (14 + Math.random() * 24) * (reg.place.frame ? 0.55 : 1);
        this.clouds.push({ reg, wx, wy, sz, v: (Math.random() * 3) | 0, life: 0, max: 25 + Math.random() * 25, a: 0.35 + f.cover / 200, fog: f.fog });
      }
    }
    // mover (o vento de cada nuvem só é relido de meio em meio segundo), desenhar sombras e nuvens
    const alive = [];
    for (const c of this.clouds) {
      c.life += dt;
      if (c.life > c.max) continue;
      if (!(c.nt > c.life)) {
        const [lon, lat] = c.reg.worldToLonLat(c.wx, c.wy);
        const f = W.sample(lon, lat);
        c.u = f ? f.u * c.reg.place.s : 0; c.vv = f ? f.v * c.reg.place.s : 0;
        c.nt = c.life + 0.4 + Math.random() * 0.2;
      }
      c.wx += c.u * dt; c.wy += c.vv * dt;
      if (!c.reg.containsWorld(c.wx, c.wy)) continue;
      alive.push(c);
    }
    this.clouds = alive;
    const fade = (c) => Math.min(1, c.life / 4, (c.max - c.life) / 4);
    const g = this.lowLayer();
    let drawn = 0;
    for (const c of this.clouds) {
      if (c.fog) continue;
      const [x, y] = this.toScreen(cam, c.wx + 5, c.wy + 7);
      const s = c.sz * cam.z * 1.6;
      if (x + s < 0 || y + s < 0 || x - s > this.w || y - s > this.h) continue;
      g.globalAlpha = c.a * 0.22 * fade(c) * fadeZoom;
      g.drawImage(SHADOWS[c.v], x - s / 2, y - s / 2, s, s);
      drawn++;
    }
    for (const c of this.clouds) {
      const [x, y] = this.toScreen(cam, c.wx, c.wy);
      const s = c.sz * cam.z * 1.6;
      if (x + s < 0 || y + s < 0 || x - s > this.w || y - s > this.h) continue;
      g.globalAlpha = (c.fog ? 0.35 : c.a) * fade(c) * fadeZoom;
      g.drawImage(CLOUDS[c.v], x - s / 2, y - s / 2, s, s);
      drawn++;
    }
    g.globalAlpha = 1;
    if (drawn) ctx.drawImage(this.low, 0, 0, this.w, this.h);

    // chuva / neve em espaço de ecrã, onde há precipitação real
    const want = 700;
    while (this.rain.length < want) this.rain.push({ x: Math.random() * this.w, y: Math.random() * this.h, l: 0.4 + Math.random() * 0.6, r: Math.random() * 1.2 });
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(200,220,255,0.55)";
    ctx.beginPath();
    const snow = [];
    let storm = false;
    for (const d of this.rain) {
      d.y += (500 + d.l * 400) * dt; d.x -= 80 * dt;
      if (d.y > this.h || d.x < 0) { d.y = -10 - Math.random() * 40; d.x = Math.random() * this.w * 1.1; d.r = Math.random() * 1.2; }
      const f = this.sampleWorld((d.x - this.w / 2) / cam.z + cam.x, (d.y - this.h / 2) / cam.z + cam.y);
      if (!f || f.precip < 0.1 || d.r > f.precip) continue;
      if (f.storm) storm = true;
      if (f.snow) { snow.push(d); continue; }
      ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - 4 * d.l, d.y + 12 * d.l);
    }
    ctx.globalAlpha = fadeZoom; ctx.stroke();
    if (snow.length) {
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.beginPath();
      for (const d of snow) { ctx.moveTo(d.x + 1.6 * d.l, d.y); ctx.arc(d.x, d.y, 1.6 * d.l, 0, 7); }
      ctx.fill();
    }
    // relâmpagos onde há trovoada
    if (storm && Math.random() < dt * 0.25) this.flash = 1;
    if (this.flash > 0) {
      ctx.fillStyle = `rgba(230,240,255,${this.flash * 0.25})`;
      ctx.fillRect(0, 0, this.w, this.h);
      this.flash = Math.max(0, this.flash - dt * 4);
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ incêndios e sismos
  drawFires(cam, t, dt) {
    const { ctx, S } = this;
    for (const f of S.live.fires || []) {
      if (!f.world) continue;
      const [x, y] = this.toScreen(cam, ...f.world);
      if (x < -60 || y < -60 || x > this.w + 60 || y > this.h + 60) continue;
      const s = (7 + Math.min(10, Math.sqrt(f.man || 1) * 1.3)) * Math.max(0.8, Math.min(2.2, cam.z * 0.35));
      if (Math.random() < dt * (2 + f.man / 30)) this.smoke.push({ wx: f.world[0], wy: f.world[1], life: 0, s });
      this.flame(x, y, s, t / 120 + f.phase * 10);
    }
    const alive = [];
    for (const p of this.smoke) {
      p.life += dt;
      if (p.life > 4) continue;
      alive.push(p);
      const [x, y] = this.toScreen(cam, p.wx, p.wy);
      const k = p.life / 4;
      ctx.fillStyle = `rgba(70,65,60,${0.35 * (1 - k)})`;
      ctx.beginPath(); ctx.arc(x + k * p.s * 2.5, y - p.s - k * p.s * 4, p.s * (0.4 + k * 1.2), 0, 7); ctx.fill();
    }
    this.smoke = alive;
  }

  flame(x, y, s, ph) {
    const { ctx } = this;
    const fl = 1 + Math.sin(ph) * 0.08 + Math.sin(ph * 2.3) * 0.05;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, s * 2.4);
    glow.addColorStop(0, "rgba(255,140,40,0.5)");
    glow.addColorStop(1, "rgba(255,80,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(x, y, s * 2.4, 0, 7); ctx.fill();
    for (const [k, col] of [[1, "#e8461c"], [0.62, "#ffb627"], [0.32, "#fff3b0"]]) {
      const h = s * 1.6 * k * fl, w = s * 0.75 * k;
      ctx.beginPath();
      ctx.moveTo(x, y - h);
      ctx.bezierCurveTo(x + w * 1.2, y - h * 0.35, x + w, y + w * 0.6, x, y + w * 0.7);
      ctx.bezierCurveTo(x - w, y + w * 0.6, x - w * 1.2, y - h * 0.35, x, y - h);
      ctx.fillStyle = col; ctx.fill();
    }
  }

  drawQuakes(cam, t) {
    const { ctx, S } = this;
    for (const q of S.live.quakes || []) {
      if (!q.world) continue;
      const [x, y] = this.toScreen(cam, ...q.world);
      if (x < -120 || y < -120 || x > this.w + 120 || y > this.h + 120) continue;
      const ageH = (Date.now() - q.time) / 3.6e6;
      const fresh = Math.max(0.25, 1 - ageH / 48);
      const mag = Math.max(0, q.mag || 0);
      const base = (3 + mag * 3) * Math.max(0.7, Math.min(2.2, Math.sqrt(cam.z)));
      for (let k = 0; k < 3; k++) {
        const p = (t / 2200 + k / 3 + q.phase) % 1;
        ctx.beginPath();
        ctx.arc(x, y, base * (0.4 + p * 1.6), 0, 7);
        ctx.strokeStyle = `rgba(255,${Math.round(200 - mag * 25)},80,${(1 - p) * 0.85 * fresh})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(x, y, 3, 0, 7);
      ctx.fillStyle = `rgba(255,230,160,${fresh})`; ctx.fill();
      if (q.mag >= 2.5 || cam.z > 3) {
        ctx.font = "700 11px 'Alegreya Sans', sans-serif";
        ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.fillStyle = "#ffe9b0";
        ctx.strokeText("M" + q.mag.toFixed(1), x + 6, y - 6); ctx.fillText("M" + q.mag.toFixed(1), x + 6, y - 6);
      }
    }
  }

  // ------------------------------------------------------------------ aviões (unidades)
  drawPlanes(cam, t) {
    const { ctx, S } = this;
    const now = Date.now();
    const sel = S.selectedPlane;
    for (const p of S.planes || []) {
      const pos = p.posAt(now);
      if (!pos) continue;
      const [x, y] = this.toScreen(cam, pos.wx, pos.wy);
      p.screen = [x, y];
      if (x < -30 || y < -30 || x > this.w + 30 || y > this.h + 30) continue;
      const r = Math.max(7, Math.min(13, 5 + cam.z * 0.8));
      const ground = p.alt != null && p.alt < 300;
      const col = ground ? "#9e9e9e" : Math.abs(p.vr || 0) > 300 ? "#ffd166" : "#8fd3ff";
      // rasto
      if (!ground) {
        const a = ((p.track || 0) * Math.PI) / 180;
        const len = r * 3.2;
        const g = ctx.createLinearGradient(x, y, x - Math.sin(a) * len, y + Math.cos(a) * len);
        g.addColorStop(0, "rgba(255,255,255,0.55)"); g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.strokeStyle = g; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - Math.sin(a) * len, y + Math.cos(a) * len); ctx.stroke();
      }
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.beginPath(); ctx.arc(x + 1.5, y + 2, r, 0, 7); ctx.fill();
      ctx.fillStyle = "#13202b";
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
      ctx.lineWidth = p === sel ? 3 : 2;
      ctx.strokeStyle = p === sel ? "#f2c94c" : col;
      ctx.stroke();
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(((p.track || 0) * Math.PI) / 180);
      ctx.fillStyle = col;
      const k = r * 0.75;
      ctx.beginPath();
      ctx.moveTo(0, -k); ctx.lineTo(k * 0.14, -k * 0.55); ctx.lineTo(k * 0.14, -k * 0.15); ctx.lineTo(k * 0.85, k * 0.2);
      ctx.lineTo(k * 0.85, k * 0.35); ctx.lineTo(k * 0.14, k * 0.18); ctx.lineTo(k * 0.12, k * 0.62); ctx.lineTo(k * 0.38, k * 0.8);
      ctx.lineTo(k * 0.38, k * 0.92); ctx.lineTo(0, k * 0.82); ctx.lineTo(-k * 0.38, k * 0.92); ctx.lineTo(-k * 0.38, k * 0.8);
      ctx.lineTo(-k * 0.12, k * 0.62); ctx.lineTo(-k * 0.14, k * 0.18); ctx.lineTo(-k * 0.85, k * 0.35); ctx.lineTo(-k * 0.85, k * 0.2);
      ctx.lineTo(-k * 0.14, -k * 0.15); ctx.lineTo(-k * 0.14, -k * 0.55); ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (cam.z > 2.2 || p === sel) {
        const label = (p.flight || p.hex || "").trim();
        if (label) {
          ctx.font = "700 11px 'Alegreya Sans', sans-serif";
          ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.85)"; ctx.fillStyle = "#e8f6ff";
          ctx.strokeText(label, x + r + 3, y + 4); ctx.fillText(label, x + r + 3, y + 4);
        }
      }
    }
  }

  // ------------------------------------------------------------------ seleção e hover
  ringPath(cam, rings) {
    const { ctx } = this;
    for (const r of rings) {
      ctx.moveTo((r[0] - cam.x) * cam.z + this.w / 2, (r[1] - cam.y) * cam.z + this.h / 2);
      for (let i = 2; i < r.length; i += 2) ctx.lineTo((r[i] - cam.x) * cam.z + this.w / 2, (r[i + 1] - cam.y) * cam.z + this.h / 2);
      ctx.closePath();
    }
  }

  // foco num distrito: escurece o resto do mapa e contorna o distrito com a sua cor
  drawFocus(cam, t) {
    const f = this.S.focus;
    if (!f?.rings?.length) return;
    const { ctx } = this;
    const k = Math.min(1, (performance.now() - (f.t0 || 0)) / 600);
    ctx.beginPath();
    ctx.rect(-20, -20, this.w + 40, this.h + 40);
    this.ringPath(cam, f.rings);
    ctx.fillStyle = `rgba(5,9,18,${0.55 * k})`;
    ctx.fill("evenodd");
    ctx.beginPath();
    this.ringPath(cam, f.rings);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.lineWidth = 6; ctx.stroke();
    ctx.strokeStyle = f.color; ctx.globalAlpha = 0.75 + 0.25 * Math.sin(t / 500); ctx.lineWidth = 3; ctx.stroke();
    ctx.globalAlpha = 1; ctx.lineJoin = "miter";
  }

  drawSelection(cam, t) {
    const sel = this.S.selection;
    if (!sel || !sel.segs) return;
    const { ctx } = this;
    ctx.beginPath();
    for (const s of sel.segs) {
      const [ax, ay] = this.toScreen(cam, s[0], s[1]), [bx, by] = this.toScreen(cam, s[2], s[3]);
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    }
    ctx.lineCap = "round";
    ctx.strokeStyle = `rgba(242,201,76,${0.55 + 0.35 * Math.sin(t / 300)})`;
    ctx.lineWidth = 6; ctx.stroke();
    ctx.strokeStyle = "rgba(255,250,220,0.95)";
    ctx.lineWidth = 2; ctx.stroke();
    ctx.lineCap = "butt";
  }

  drawHover(cam) {
    const c = this.S.hoverCell;
    if (!c) return;
    const { ctx } = this;
    const [x, y] = this.toScreen(cam, c.wx, c.wy);
    const R = c.region.wR * cam.z;
    if (R < 4) return;
    ctx.beginPath();
    ctx.moveTo(x + VX[0] * R, y + VY[0] * R);
    for (let k = 1; k < 6; k++) ctx.lineTo(x + VX[k] * R, y + VY[k] * R);
    ctx.closePath();
    ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 2; ctx.stroke();
  }
}

// contorno de um concelho (segmentos no mundo) para destacar a seleção
// Arestas de fronteira do conjunto de células que satisfazem pred (orientadas, como os lados de cada hexágono).
export function boundarySegs(regions, pred) {
  const segs = [];
  for (const reg of regions) {
    for (const c of reg.list) {
      if (!pred(c)) continue;
      for (let i = 0; i < 6; i++) {
        const [nc, nr] = neighbor(c.c, c.r, i);
        const n = reg.get(nc, nr);
        if (n && pred(n)) continue;
        const R = reg.wR, a = i, b = (i + 1) % 6;
        segs.push([c.wx + VX[a] * R, c.wy + VY[a] * R, c.wx + VX[b] * R, c.wy + VY[b] * R]);
      }
    }
  }
  return segs;
}
export const outlineOf = (regions, conc) => boundarySegs(regions, (c) => c.concelho === conc && c.territory);

// Junta as arestas em anéis fechados (para preencher "tudo menos o distrito" com evenodd).
export function chainRings(segs) {
  const key = (x, y) => Math.round(x * 100) + "," + Math.round(y * 100);
  const from = new Map();
  segs.forEach((s, i) => { const k = key(s[0], s[1]); if (!from.has(k)) from.set(k, []); from.get(k).push(i); });
  const used = new Uint8Array(segs.length);
  const rings = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const ring = [segs[i][0], segs[i][1]];
    let j = i;
    for (let guard = 0; guard <= segs.length && j != null && !used[j]; guard++) {
      used[j] = 1;
      const s = segs[j];
      ring.push(s[2], s[3]);
      j = (from.get(key(s[2], s[3])) || []).find((m) => !used[m]);
    }
    if (ring.length >= 6) rings.push(Float32Array.from(ring));
  }
  return rings;
}
