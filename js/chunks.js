// Renderização do mapa em blocos (chunks) com cache e níveis de detalhe.
// Cada bloco cobre C×C píxeis num nível de escala 2^k px/km e é desenhado uma vez.
import { VX, VY, neighbor } from "./geo.js";
import { baseColor, paintBase, paintBevel, paintBeach, paintDetail, paintResource, paintCity, hexPath, DISTRICT_COLORS, rgb, detailKey, protoCell } from "./art.js";

const C = 256; // tamanho do bloco em px CSS
const MIN_K = 0, MAX_K = 6; // abaixo de 1 px/km reaproveita os blocos de nível 0 (desenhar o país num só bloco era lento)
const SPRITE_MAX_R = 34;    // acima disto há poucas células por bloco: desenha-se diretamente

// cache de sprites por tamanho de hexágono (R em px) e densidade de píxeis
const spriteSets = new Map();
function spriteFor(cell, R, tier, dpr) {
  const setKey = R.toFixed(3) + "@" + dpr;
  let set = spriteSets.get(setKey);
  if (!set) {
    set = new Map();
    spriteSets.set(setKey, set);
    if (spriteSets.size > 10) spriteSets.delete(spriteSets.keys().next().value);
  }
  const key = detailKey(cell, tier);
  let sp = set.get(key);
  if (!sp) {
    const half = Math.ceil(R * 1.5) + 2; // margem para copas, casas e picos que saem do hexágono
    const cv = document.createElement("canvas");
    cv.width = cv.height = Math.ceil(half * 2 * dpr);
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintDetail(g, protoCell(cell), half, half, R, tier);
    if (R >= 7) paintBevel(g, half, half, R, cell.water);
    sp = { cv, half };
    set.set(key, sp);
  }
  return sp;
}
const reported = new Set();
export function reportOnce(what, e) {
  const k = what + ":" + (e?.message || e);
  if (reported.has(k)) return;
  reported.add(k);
  console.error(`[mapa] erro em ${what}:`, e);
}
const WARN = { yellow: "rgba(244,208,63,", orange: "rgba(243,140,18,", red: "rgba(231,56,40," };

export class ChunkMap {
  constructor(canvas, state) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.S = state;
    this.cache = new Map(); // key -> {cv, t, v}
    this.latest = new Map(); // posKey -> key (para usar versões antigas enquanto se redesenha)
    this.version = 0;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.maxBytes = 160e6;
    this.pending = 0;
  }

  invalidate() { this.version++; }

  resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.canvas.getBoundingClientRect();
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
  }

  levelFor(z) { return Math.max(MIN_K, Math.min(MAX_K, Math.ceil(Math.log2(z) - 0.15))); }

  draw(cam, budgetMs = 9) {
    const { ctx } = this;
    const t0 = performance.now();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = "#0c2a44";
    ctx.fillRect(0, 0, this.w, this.h);
    this.drawInsetFrames(cam, false);
    const k = this.levelFor(cam.z), p = 2 ** k, cw = C / p; // largura do bloco em km
    const [wx0, wy0] = [cam.x - this.w / 2 / cam.z, cam.y - this.h / 2 / cam.z];
    const [wx1, wy1] = [cam.x + this.w / 2 / cam.z, cam.y + this.h / 2 / cam.z];
    const ix0 = Math.floor(wx0 / cw), ix1 = Math.floor(wx1 / cw), iy0 = Math.floor(wy0 / cw), iy1 = Math.floor(wy1 / cw);
    const todo = [];
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low"; // blocos são reduzidos no máximo 1,8×: bilinear chega e é mais barato
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        if (!this.chunkHasContent(ix * cw, iy * cw, (ix + 1) * cw, (iy + 1) * cw)) continue;
        const sx0 = Math.round((ix * cw - cam.x) * cam.z + this.w / 2), sx1 = Math.round(((ix + 1) * cw - cam.x) * cam.z + this.w / 2);
        const sy0 = Math.round((iy * cw - cam.y) * cam.z + this.h / 2), sy1 = Math.round(((iy + 1) * cw - cam.y) * cam.z + this.h / 2);
        const key = `${k}:${ix}:${iy}:${this.version}`;
        let ch = this.cache.get(key);
        if (!ch) {
          todo.push({ k, ix, iy, key, d: Math.hypot((ix + 0.5) * cw - cam.x, (iy + 0.5) * cw - cam.y) });
          // recurso: versão antiga do mesmo bloco, ou bloco do nível anterior
          const old = this.cache.get(this.latest.get(`${k}:${ix}:${iy}`));
          if (old) { ctx.drawImage(old.cv, sx0, sy0, sx1 - sx0, sy1 - sy0); old.t = t0; }
          else this.drawFallback(k, ix, iy, cw, sx0, sy0, sx1 - sx0, sy1 - sy0);
          continue;
        }
        ch.t = t0;
        ctx.drawImage(ch.cv, sx0, sy0, sx1 - sx0, sy1 - sy0);
      }
    }
    todo.sort((a, b) => a.d - b.d);
    // Os blocos em falta desenham-se aos bocados (geradores retomados de quadro em quadro):
    // nenhum quadro fica bloqueado à espera de um bloco inteiro.
    let queue = todo, prefetch = false;
    if (!todo.length) {
      // tempo livre: preparar os blocos à volta do ecrã, para o arrasto encontrar tudo pronto
      queue = [];
      for (let iy = iy0 - 1; iy <= iy1 + 1; iy++) for (let ix = ix0 - 1; ix <= ix1 + 1; ix++) {
        if (ix >= ix0 && ix <= ix1 && iy >= iy0 && iy <= iy1) continue;
        if (!this.chunkHasContent(ix * cw, iy * cw, (ix + 1) * cw, (iy + 1) * cw)) continue;
        const key = `${k}:${ix}:${iy}:${this.version}`;
        if (!this.cache.has(key)) queue.push({ k, ix, iy, key, d: Math.hypot((ix + 0.5) * cw - cam.x, (iy + 0.5) * cw - cam.y) });
      }
      queue.sort((a, b) => a.d - b.d);
      prefetch = true;
    }
    const job0 = this.job;
    if (job0 && (job0.v !== this.version || (queue.length && !queue.some((q) => q.key === job0.key)))) this.job = null;
    const limit = prefetch ? Math.min(budgetMs, 4) : budgetMs;
    let left = queue.length;
    while (performance.now() - t0 < limit) {
      if (!this.job) {
        const t = queue.find((q) => !this.cache.has(q.key));
        if (!t) break;
        this.job = { ...t, v: this.version, gen: this.chunkSteps(t.k, t.ix, t.iy) };
      }
      const r = this.job.gen.next();
      if (!r.done) continue;
      const t = this.job;
      this.job = null;
      this.store(t.key, `${t.k}:${t.ix}:${t.iy}`, r.value);
      left--;
      if (!prefetch) {
        const sx0 = Math.round((t.ix * cw - cam.x) * cam.z + this.w / 2), sx1 = Math.round(((t.ix + 1) * cw - cam.x) * cam.z + this.w / 2);
        const sy0 = Math.round((t.iy * cw - cam.y) * cam.z + this.h / 2), sy1 = Math.round(((t.iy + 1) * cw - cam.y) * cam.z + this.h / 2);
        ctx.drawImage(r.value.cv, sx0, sy0, sx1 - sx0, sy1 - sy0);
      }
    }
    this.drawInsetFrames(cam, true);
    this.pending = Math.max(0, left);
    return left > 0;
  }

  drawFallback(k, ix, iy, cw, sx, sy, sw, sh) {
    for (let kk = k - 1; kk >= Math.max(MIN_K, k - 3); kk--) {
      const pw = C / 2 ** kk, f = pw / cw;
      const px = Math.floor(ix / f), py = Math.floor(iy / f);
      const ch = this.cache.get(this.latest.get(`${kk}:${px}:${py}`));
      if (ch) {
        const scale = (ch.cv.width) / f;
        const ox = (ix - px * f) * scale, oy = (iy - py * f) * scale;
        this.ctx.drawImage(ch.cv, ox, oy, scale, scale, sx, sy, sw, sh);
        return;
      }
    }
  }

  store(key, posKey, ch) {
    const prev = this.latest.get(posKey);
    if (prev && prev !== key) { this.cache.delete(prev); }
    this.cache.set(key, ch);
    this.latest.set(posKey, key);
    // LRU por bytes
    let bytes = 0;
    for (const v of this.cache.values()) bytes += v.cv.width * v.cv.height * 4;
    if (bytes > this.maxBytes) {
      const arr = [...this.cache.entries()].sort((a, b) => a[1].t - b[1].t);
      for (const [kk, v] of arr) {
        if (bytes <= this.maxBytes * 0.8) break;
        this.cache.delete(kk);
        bytes -= v.cv.width * v.cv.height * 4;
      }
    }
  }

  chunkHasContent(x0, y0, x1, y1) {
    return this.S.regions.some((r) => !(r.bounds.x1 < x0 || r.bounds.x0 > x1 || r.bounds.y1 < y0 || r.bounds.y0 > y1));
  }

  drawInsetFrames(cam, front) {
    const { ctx } = this;
    for (const reg of this.S.regions) {
      if (!reg.place.frame) continue;
      const b = reg.bounds;
      const x0 = (b.x0 - 6 - cam.x) * cam.z + this.w / 2, y0 = (b.y0 - 6 - cam.y) * cam.z + this.h / 2;
      const x1 = (b.x1 + 6 - cam.x) * cam.z + this.w / 2, y1 = (b.y1 + 6 - cam.y) * cam.z + this.h / 2;
      if (x1 < 0 || y1 < 0 || x0 > this.w || y0 > this.h) continue;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 8);
      if (!front) {
        ctx.fillStyle = "#0f3150";
        ctx.fill();
      } else {
        ctx.strokeStyle = "#8c6b33"; ctx.lineWidth = 2; ctx.stroke();
        const fs = Math.max(11, Math.min(17, 13 * Math.sqrt(cam.z)));
        ctx.font = `600 ${fs}px Cinzel, serif`;
        const label = reg.place.frame.toUpperCase();
        const tw = ctx.measureText(label).width;
        ctx.beginPath();
        ctx.roundRect(x0 + 10, y0 - fs * 0.9, tw + 18, fs * 1.6, 5);
        ctx.fillStyle = "#1d1b18"; ctx.fill(); ctx.stroke();
        ctx.fillStyle = "#c9a35a";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(label, x0 + 19, y0 + fs * 0.35);
      }
      ctx.restore();
    }
  }

  // ------------------------------------------------------------------ desenho de um bloco
  // Versão síncrona (testes e medições): esgota o gerador de uma vez.
  renderChunk(k, ix, iy) {
    const g = this.chunkSteps(k, ix, iy);
    for (;;) { const r = g.next(); if (r.done) return r.value; }
  }

  // Gerador: desenha o bloco por fases e cede (yield) entre elas e a cada ~180 células,
  // para o trabalho poder ser repartido por vários quadros.
  *chunkSteps(k, ix, iy) {
    const p = 2 ** k, cw = C / p;
    const x0 = ix * cw, y0 = iy * cw, x1 = x0 + cw, y1 = y0 + cw;
    const cv = document.createElement("canvas");
    cv.width = cv.height = Math.round(C * this.dpr);
    const ctx = cv.getContext("2d");
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const S = this.S, L = S.layers;
    const X = (wx) => (wx - x0) * p, Y = (wy) => (wy - y0) * p;

    for (const reg of S.regions) {
      const b = reg.bounds;
      if (b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1) continue;
      try {
      const R = reg.wR * p;
      const m = reg.wR * 1.5;
      const cells = reg.cellsInRect(x0 - m, y0 - m, x1 + m, y1 + m);
      const tier = R < 5 ? 0 : R < 13 ? 1 : 2;
      const lens = S.lens && S.lens.color ? S.lens : null;

      // 1) base: células agrupadas por cor (quantizada), um preenchimento por grupo
      const q = R < 5 ? 3 : 2;
      const groups = new Map();
      for (const c of cells) {
        const col = baseColor(c);
        const key = ((col[0] >> q) << 16) | ((col[1] >> q) << 8) | (col[2] >> q);
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { col, cells: [] }));
        g.cells.push(c);
      }
      for (const g of groups.values()) {
        ctx.beginPath();
        for (const c of g.cells) hexPath(ctx, X(c.wx), Y(c.wy), R * 1.015);
        ctx.fillStyle = rgb(g.col);
        ctx.fill();
      }
      yield;
      if (R >= 4) for (const c of cells) if (!c.water && c.coastMask) paintBeach(ctx, c, X(c.wx), Y(c.wy), R);
      // 2) detalhe (+ bisel), a partir de sprites
      const dpr = this.dpr;
      const snap = (v) => Math.round(v * dpr) / dpr;
      const step = R > SPRITE_MAX_R ? 12 : tier === 0 ? 4000 : 180;
      let n = 0;
      for (const c of cells) {
        if (++n % step === 0) yield;
        const detail = tier >= 1 && !lens && (!c.foreign || tier === 2);
        if (detail && R <= SPRITE_MAX_R) {
          const sp = spriteFor(c, R, tier, dpr);
          ctx.drawImage(sp.cv, snap(X(c.wx) - sp.half), snap(Y(c.wy) - sp.half), sp.half * 2, sp.half * 2);
        } else {
          if (detail) paintDetail(ctx, c, X(c.wx), Y(c.wy), R, tier);
          if (R >= 7) paintBevel(ctx, X(c.wx), Y(c.wy), R, c.water);
        }
      }
      if (L.grid && R >= 5) {
        ctx.beginPath();
        for (const c of cells) hexPath(ctx, X(c.wx), Y(c.wy), R);
        ctx.strokeStyle = "rgba(20,20,10,0.13)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      yield;
      // 3) vetores: rios, estradas, ferrovia
      this.drawVectors(ctx, reg, x0, y0, x1, y1, p, X, Y);
      yield;
      // 4) lente
      if (lens) {
        for (const c of cells) {
          const col = lens.color(c, S);
          if (!col) continue;
          ctx.beginPath(); hexPath(ctx, X(c.wx), Y(c.wy), R * 1.015);
          ctx.globalAlpha = 0.72; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
        }
      }
      // 5) avisos IPMA
      if (L.warnings && S.live.warnByIso) this.drawWarnings(ctx, cells, X, Y, R);
      // 6) névoa sobre Espanha
      if (L.fog) {
        ctx.beginPath();
        for (const c of cells) if (c.foreign) hexPath(ctx, X(c.wx), Y(c.wy), R * 1.02);
        ctx.fillStyle = "rgba(34,32,30,0.74)";
        ctx.fill();
        if (R > 3) {
          ctx.fillStyle = "rgba(210,204,190,0.07)";
          for (const c of cells) if (c.foreign && c.seed % 5 === 0) {
            const x = X(c.wx), y = Y(c.wy);
            ctx.beginPath(); ctx.arc(x - R * 0.4, y, R * 0.7, 0, 7); ctx.arc(x + R * 0.4, y - R * 0.2, R * 0.85, 0, 7); ctx.fill();
          }
        }
      }
      yield;
      // 7) fronteiras
      if (L.borders) this.drawBorders(ctx, reg, cells, X, Y, R, p);
      yield;
      // 8) recursos
      if (L.resources && R >= 4) {
        for (const c of cells) {
          if (!c.resource || c.foreign) continue;
          if (R < 9 && c.resource !== "wonder" && !(R >= 6 && (c.resource === "airport" || c.resource === "port"))) continue;
          paintResource(ctx, c, X(c.wx), Y(c.wy), Math.max(R, 9));
        }
      }
      // 9) cidades (sedes de concelho)
      for (const conc of S.concelhos) {
        if (!conc.cell || conc.cell.region !== reg) continue;
        const cx = conc.cell.wx, cy = conc.cell.wy;
        if (cx < x0 - 6 || cx > x1 + 6 || cy < y0 - 6 || cy > y1 + 6) continue;
        const show = R >= 7 || (R >= 3.5 && conc.pop > 40000) || (R >= 1.5 && conc.rank < 25) || conc.isCapital;
        if (!show) continue;
        if (R < 5) {
          ctx.fillStyle = "#f3e6c4"; ctx.strokeStyle = "#2a1d0c"; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(X(cx), Y(cy), conc.isCapital ? 3.2 : 2.4, 0, 7); ctx.fill(); ctx.stroke();
        } else paintCity(ctx, X(cx), Y(cy), R, conc, DISTRICT_COLORS[conc.iso] || "#a33");
      }
      } catch (e) {
        // um erro num bloco não pode parar o mapa: regista e segue com o que já foi desenhado
        reportOnce("bloco do mapa", e);
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.globalAlpha = 1; ctx.setLineDash([]);
      }
    }
    // rótulos dos rios (por cima)
    try { if (L.rivers && p >= 5) this.drawRiverLabels(ctx, x0, y0, x1, y1, p, X, Y); } catch (e) { reportOnce("rótulos dos rios", e); }
    return { cv, t: performance.now() };
  }

  drawVectors(ctx, reg, x0, y0, x1, y1, p, X, Y) {
    const V = this.S.vectors?.[reg.id];
    if (!V) return;
    const L = this.S.layers;
    const vis = (ln) => !(ln.bx1 < x0 || ln.bx0 > x1 || ln.by1 < y0 || ln.by0 > y1);
    const path = (ln) => {
      const a = ln.pts;
      ctx.moveTo(X(a[0]), Y(a[1]));
      for (let i = 2; i < a.length; i += 2) ctx.lineTo(X(a[i]), Y(a[i + 1]));
    };
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    // estradas e ferrovia por baixo dos rios
    if (L.roads && p >= 1.2) {
      for (const cls of ["trunk", "motorway"]) {
        if (cls === "trunk" && p < 2.5) continue;
        const lines = V.roads.filter((l) => l.c === cls && vis(l));
        if (!lines.length) continue;
        const w = cls === "motorway" ? Math.min(5, 0.8 + p * 0.22) : Math.min(3.5, 0.5 + p * 0.14);
        ctx.beginPath(); for (const l of lines) path(l);
        ctx.strokeStyle = "rgba(70,45,20,0.75)"; ctx.lineWidth = w + 1.6; ctx.stroke();
        ctx.strokeStyle = cls === "motorway" ? "#f1dfb2" : "#dcc898"; ctx.lineWidth = w; ctx.stroke();
      }
    }
    if (L.rail && p >= 2) {
      const lines = V.rail.filter(vis);
      if (lines.length) {
        const w = Math.min(3, 0.8 + p * 0.1);
        ctx.beginPath(); for (const l of lines) path(l);
        ctx.strokeStyle = "#3b3530"; ctx.lineWidth = w + 1; ctx.stroke();
        if (p >= 6) {
          ctx.setLineDash([w * 1.2, w * 1.8]);
          ctx.strokeStyle = "#d8d0c0"; ctx.lineWidth = w * 0.6; ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }
    if (L.rivers) {
      for (let rank = 1; rank <= 4; rank++) {
        if (p < [0, 3, 1.5, 0.7, 0.25][rank]) continue;
        const lines = V.rivers.filter((l) => l.w === rank && vis(l));
        if (!lines.length) continue;
        const w = Math.max(0.8 + rank * 0.35, Math.min(2.5 + rank * 3.2, rank * 0.16 * p));
        ctx.beginPath(); for (const l of lines) path(l);
        ctx.strokeStyle = "rgba(20,70,110,0.85)"; ctx.lineWidth = w + Math.max(1, w * 0.35); ctx.stroke();
        ctx.strokeStyle = "#4f9fd6"; ctx.lineWidth = w; ctx.stroke();
        if (w > 4) { ctx.strokeStyle = "rgba(190,230,255,0.35)"; ctx.lineWidth = w * 0.25; ctx.stroke(); }
      }
    }
  }

  drawRiverLabels(ctx, x0, y0, x1, y1, p, X, Y) {
    ctx.save();
    for (const lab of this.S.riverLabels || []) {
      if (lab.w < (p >= 12 ? 1 : p >= 8 ? 2 : 3)) continue;
      if (lab.x < x0 - 80 || lab.x > x1 + 80 || lab.y < y0 - 40 || lab.y > y1 + 40) continue;
      ctx.translate(X(lab.x), Y(lab.y));
      ctx.rotate(lab.a);
      ctx.font = `italic 600 ${Math.min(16, 9 + lab.w * 1.5)}px "Alegreya Sans", sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.lineWidth = 3; ctx.strokeStyle = "rgba(10,40,70,0.8)"; ctx.strokeText(lab.n, 0, -8);
      ctx.fillStyle = "#cfe9ff"; ctx.fillText(lab.n, 0, -8);
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    ctx.restore();
  }

  drawWarnings(ctx, cells, X, Y, R) {
    const W = this.S.live.warnByIso;
    for (const level of ["yellow", "orange", "red"]) {
      const sel = cells.filter((c) => c.territory && W[c.district.iso]?.level === level);
      if (!sel.length) continue;
      ctx.save();
      ctx.beginPath();
      for (const c of sel) hexPath(ctx, X(c.wx), Y(c.wy), R * 1.02);
      ctx.fillStyle = WARN[level] + "0.12)";
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = WARN[level] + "0.42)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let d = -C; d < 2 * C; d += 11) { ctx.moveTo(d, 0); ctx.lineTo(d + C, C); }
      ctx.stroke();
      ctx.restore();
    }
  }

  drawBorders(ctx, reg, cells, X, Y, R, p) {
    const concSegs = [], distSegs = new Map(), outer = [], national = [];
    for (const c of cells) {
      if (!c.territory) continue;
      const x = X(c.wx), y = Y(c.wy);
      for (let i = 0; i < 6; i++) {
        const [nc, nr] = neighbor(c.c, c.r, i);
        const n = reg.get(nc, nr);
        const a = i, b = (i + 1) % 6;
        const nTerr = n && n.territory;
        if (nTerr && n.district === c.district) {
          if (n.concelho !== c.concelho && R >= 5 && c.c + c.r * 1000 < n.c + n.r * 1000) concSegs.push([x + VX[a] * R, y + VY[a] * R, x + VX[b] * R, y + VY[b] * R]);
          continue;
        }
        const ins = 0.84;
        const key = c.district.iso;
        if (!distSegs.has(key)) distSegs.set(key, []);
        distSegs.get(key).push([x + VX[a] * R * ins, y + VY[a] * R * ins, x + VX[b] * R * ins, y + VY[b] * R * ins]);
        outer.push([x + VX[a] * R, y + VY[a] * R, x + VX[b] * R, y + VY[b] * R]);
        if (n && n.foreign) national.push([x + VX[a] * R, y + VY[a] * R, x + VX[b] * R, y + VY[b] * R]);
      }
    }
    const stroke = (segs, style, w, dash) => {
      if (!segs.length) return;
      ctx.beginPath();
      for (const s of segs) { ctx.moveTo(s[0], s[1]); ctx.lineTo(s[2], s[3]); }
      ctx.strokeStyle = style; ctx.lineWidth = w;
      if (dash) ctx.setLineDash(dash);
      ctx.stroke();
      if (dash) ctx.setLineDash([]);
    };
    ctx.lineCap = "round";
    stroke(concSegs, "rgba(255,255,240,0.38)", Math.max(0.8, R * 0.05), R > 10 ? [R * 0.18, R * 0.12] : null);
    stroke(outer, "rgba(10,10,10,0.55)", Math.max(1, R * 0.06));
    const w = Math.max(1.4, Math.min(7, R * 0.17));
    for (const [iso, segs] of distSegs) {
      ctx.globalAlpha = 0.9;
      stroke(segs, DISTRICT_COLORS[iso] || "#ccc", w);
      ctx.globalAlpha = 1;
    }
    stroke(national, "#e7c46a", Math.max(1.5, Math.min(4, R * 0.1)));
    ctx.lineCap = "butt";
  }
}

// Projeta os vetores (lon/lat) para coordenadas do mundo, por região, com caixas envolventes.
export function prepareVectors(raw, regions) {
  const out = {};
  for (const r of regions) out[r.id] = { rivers: [], roads: [], rail: [] };
  const regionOf = (lon, lat) => regions.find((r) => r.containsLonLat(lon, lat));
  const push = (reg, kind, xy, extra) => {
    const pts = new Float32Array(xy.length * 2);
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    xy.forEach(([x, y], i) => {
      pts[i * 2] = x; pts[i * 2 + 1] = y;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
    });
    out[reg.id][kind].push({ pts, bx0, by0, bx1, by1, ...extra });
  };
  const add = (kind, coords, extra) => {
    const reg = regionOf(coords[0][0], coords[0][1]);
    if (!reg) return;
    const xy = coords.map(([lon, lat]) => reg.lonLatToWorld(lon, lat));
    if (kind !== "rivers") return push(reg, kind, xy, extra);
    // os rios só se desenham em terra: nos estuários e albufeiras já há hexágonos de água
    let run = [], prev = null;
    for (const p of xy) {
      const c = reg.worldToCell(p[0], p[1]);
      if (!c || !c.water) {
        if (!run.length && prev) run.push(prev);
        run.push(p);
      } else if (run.length) {
        run.push(p);
        if (run.length >= 2) push(reg, kind, run, extra);
        run = [];
      }
      prev = p;
    }
    if (run.length >= 2) push(reg, kind, run, extra);
  };
  const labels = [];
  for (const rv of raw.rivers) {
    let best = null;
    for (const ln of rv.l) {
      add("rivers", ln, { w: rv.w, n: rv.n });
      if (!best || ln.length > best.length) best = ln;
    }
    if (best && best.length > 3) {
      const reg = regionOf(best[0][0], best[0][1]);
      if (!reg) continue;
      const mid = Math.floor(best.length / 2);
      const [ax, ay] = reg.lonLatToWorld(...best[Math.max(0, mid - 1)]);
      const [bx, by] = reg.lonLatToWorld(...best[Math.min(best.length - 1, mid + 1)]);
      let a = Math.atan2(by - ay, bx - ax);
      if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
      const [x, y] = reg.lonLatToWorld(...best[mid]);
      labels.push({ n: rv.n, w: rv.w, x, y, a });
    }
  }
  for (const rd of raw.roads) for (const ln of rd.l) add("roads", ln, { c: rd.c });
  for (const rl of raw.rail) for (const ln of rl.l) add("rail", ln, {});
  return { vectors: out, riverLabels: labels };
}
