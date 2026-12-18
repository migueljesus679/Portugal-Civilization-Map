// Interface: estandartes das cidades, dica de hexágono, ecrã do concelho, aviões, notícias, minimapa, pesquisa.
import { TERRAIN_PT, FEATURE_PT, RESOURCE_PT, haversineKm } from "./geo.js";
import { DISTRICT_COLORS, baseColor, rgb } from "./art.js";
import * as live from "./live.js";

const $ = (s) => document.querySelector(s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
export const fmtK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "K" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(n));
const fmt = (n) => Math.round(n).toLocaleString("pt-PT");
const fmtTime = (t) => new Date(t).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// ------------------------------------------------------------------ estandartes
const STAT_ICONS = [["biz", "🏢", "Negócios e serviços"], ["food", "🍽️", "Restauração"], ["lodging", "🛏️", "Alojamento"], ["edu", "🎓", "Ensino"], ["health", "🏥", "Saúde"], ["heritage", "🏛️", "Património e museus"]];

export class Banners {
  constructor(S, onClick) {
    this.S = S;
    this.box = $("#labels");
    this.onClick = onClick;
    this.els = new Map();
  }
  el(c) {
    let e = this.els.get(c);
    if (e) return e;
    e = document.createElement("div");
    e.className = "banner";
    e.style.setProperty("--dc", DISTRICT_COLORS[c.iso] || "#555");
    const tag = c.tags.find((t) => t !== "Capital de distrito") || (c.tags.includes("Capital de distrito") ? "Capital de distrito" : "");
    e.innerHTML =
      (tag ? `<div class="btag">${esc(tag)}</div>` : "") +
      `<div class="brow"><div class="bpop" title="População (Censos 2021)">${fmtK(c.pop)}</div>` +
      `<div class="bname">${c.tags.includes("Capital") || c.tags.includes("Capital regional") ? "<i>★</i>" : ""}${esc(c.name)}</div>` +
      `<div class="bwx"></div><div class="bwarn"></div></div>` +
      `<div class="bstats">${STAT_ICONS.map(([k, ic, t]) => `<span title="${t}">${ic}${fmtK(c.s?.[k] || 0)}</span>`).join("")}</div>`;
    e.addEventListener("click", (ev) => { ev.stopPropagation(); this.onClick(c); });
    e.style.display = "none"; e._hid = true;
    this.box.appendChild(e);
    this.els.set(c, e);
    c.textW = 46 + c.name.length * 8.2;
    this.fill(c, e);
    return e;
  }
  layout(cam, w, h) {
    const S = this.S;
    if (!S.layers.banners) { for (const e of this.els.values()) if (e._hid !== true) { e.style.display = "none"; e._hid = true; } return; }
    const z = cam.z;
    const minPop = z < 0.8 ? Infinity : z < 1.6 ? 90000 : z < 3 ? 35000 : z < 5 ? 15000 : z < 9 ? 5000 : 0;
    const placed = [];
    const shown = new Set();
    for (const c of S.concelhosByPriority) {
      if (!c.world) continue;
      const focus = S.focus?.d;
      const inFocus = focus && c.district === focus;
      if (focus && !inFocus && !(c.isCapital && z < 4)) continue;
      const isBig = inFocus ? z >= 1.2 && (z >= 3 || c.pop >= minPop / 4 || c.isCapital) : c.isCapital || c.pop >= minPop || (z >= 0.8 && c.rank < 12);
      if (!isBig) continue;
      const x = (c.world[0] - cam.x) * z + w / 2, y = (c.world[1] - cam.y) * z + h / 2;
      if (x < -120 || y < -60 || x > w + 120 || y > h + 80) continue;
      const detail = (z >= 4 && c.pop >= 30000) || (z >= 8 && c.pop >= 8000) || z >= 13;
      const tag = z >= 1.4 && c.tags.length > 0;
      const bw = Math.max((c.textW || 46 + c.name.length * 8.2) + 46, detail ? 250 : 0);
      const bh = 24 + (detail ? 20 : 0) + (tag ? 14 : 0);
      const off = Math.max(10, c.cell.region.wR * z * 0.9);
      const r = [x - bw / 2, y - off - bh, x + bw / 2, y - off];
      if (placed.some((p) => !(r[2] < p[0] || r[0] > p[2] || r[3] < p[1] || r[1] > p[3]))) continue;
      placed.push(r);
      const e = this.el(c);
      // só se escreve no DOM o que mudou (cada escrita pode obrigar o navegador a recalcular estilos)
      if (e._hid !== false) { e.style.display = ""; e._hid = false; }
      const tx = Math.round(x), ty = Math.round(y - off);
      if (tx !== e._x || ty !== e._y) { e.style.transform = `translate(${tx}px, ${ty}px) translate(-50%, -100%)`; e._x = tx; e._y = ty; }
      const cls = (detail ? 1 : 0) | (tag ? 2 : 0) | (S.selection?.conc === c ? 4 : 0);
      if (cls !== e._cls) {
        e.classList.toggle("detail", detail);
        e.classList.toggle("tagged", tag);
        e.classList.toggle("selected", !!(cls & 4));
        e._cls = cls;
      }
      shown.add(c);
    }
    for (const [c, e] of this.els) if (!shown.has(c) && e._hid !== true) { e.style.display = "none"; e._hid = true; }
  }
  updateLive() {
    const S = this.S;
    for (const [c, e] of this.els) this.fill(c, e);
    this.fillPending = true;
  }
  fill(c, e) {
    const S = this.S;
    const wx = S.weather?.ready && S.layers.weather ? S.weather.at(c.lon, c.lat, c.cell?.h) : null;
    e.querySelector(".bwx").textContent = wx ? `${live.wmo(wx.code)[1]} ${Math.round(wx.temp)}°` : "";
    const w = S.live.warnByIso?.[c.iso];
    e.querySelector(".bwarn").textContent = S.layers.warnings && w?.level ? ({ yellow: "🟡", orange: "🟠", red: "🔴" })[w.level] : "";
  }
}

// ------------------------------------------------------------------ rendimentos (estilo jogo, a partir dos dados)
const FOOD = { crop: 3, grass: 2, montado: 2, orchard: 2, vineyard: 2, wetland: 2, greenhouse: 4, forest: 1, shrub: 1, urban: 1, salt: 1 };
const PROD = { forest: 2, shrub: 1, montado: 1, quarry: 3, urban: 2, bare: 1, greenhouse: 1 };
export function yields(c) {
  const y = { food: 0, prod: 0, gold: 0, sci: 0, cult: 0 };
  if (c.water) { y.food = c.terrain === "ocean" ? 1 : 2; if (c.resource === "port") y.gold += 3; return y; }
  y.food = (FOOD[c.feature] || 0) + (c.coastMask ? 1 : 0);
  y.prod = (PROD[c.feature] || 0) + (c.terrain === "hills" ? 1 : c.terrain === "mountain" ? 2 : 0);
  y.gold = Math.round((c.urban || 0) / 2) + (c.feature === "vineyard" ? 2 : 0) + (c.feature === "orchard" || c.feature === "salt" ? 1 : 0) + (c.beach ? 2 : 0);
  const r = c.resource;
  if (r === "wind" || r === "solar") y.prod += 2;
  if (r === "dam" || r === "mine") y.prod += 3;
  if (r === "port" || r === "airport") y.gold += 3;
  if (r === "university") y.sci += 3;
  if ((c.urban || 0) >= 6) y.sci += 1;
  if (r === "castle") y.cult += 2;
  if (r === "wonder") { y.cult += 5; y.gold += 2; }
  return y;
}
const Y_ICONS = [["food", "🌾"], ["prod", "⚙️"], ["gold", "💰"], ["sci", "🔬"], ["cult", "🎭"]];
export const yieldsHtml = (y) => Y_ICONS.filter(([k]) => y[k] > 0).map(([k, i]) => `<span class="yield y-${k}">${i}${y[k]}</span>`).join("");

export function tooltipHtml(S, c) {
  const lines = [];
  if (c.water) lines.push(`<b>${TERRAIN_PT[c.terrain]}</b>`);
  else {
    lines.push(`<b>${TERRAIN_PT[c.terrain]}</b> · ${FEATURE_PT[c.feature] || ""}${c.beach ? " · praia" : ""}`);
    lines.push(`<span class="dim">Altitude média</span> ${fmt(c.h)} m`);
  }
  if (c.resource) {
    const name = S.resLabels[`${c.region.id}:${c.i}`];
    lines.push(`<span class="res">${RESOURCE_PT[c.resource]}${c.resCount > 1 ? ` ×${c.resCount}` : ""}${name ? ` — ${esc(name)}` : ""}</span>`);
  }
  if (c.foreign) lines.push("<i class='dim'>Espanha — fora do mapa</i>");
  else if (c.concelho) lines.push(`${esc(c.concelho.name)} <span class="dim">· ${esc(c.district?.short || "")}</span>`);
  if (!c.water && S.weather?.ready) {
    const w = S.weather.at(c.lon, c.lat, c.h);
    if (w) lines.push(`${live.wmo(w.code)[1]} ${w.temp.toFixed(1)} °C · vento ${Math.round(w.wind)} km/h`);
  }
  const wr = c.district && S.live.warnByIso?.[c.district.iso];
  if (wr?.level && c.territory) lines.push(`⚠️ Aviso ${live.LEVEL_PT[wr.level]}`);
  if (!c.foreign) lines.push(`<div class="yields">${yieldsHtml(yields(c))}</div>`);
  return lines.join("<br>");
}

// ------------------------------------------------------------------ ecrã do concelho
const FEATURE_BAR = [["forest", "#4c8a3a"], ["montado", "#c4b46a"], ["grass", "#8fb456"], ["crop", "#dcc56c"], ["vineyard", "#7a3c6b"], ["orchard", "#9bbd6a"], ["shrub", "#98a05a"], ["urban", "#c4553a"], ["wetland", "#6aa592"], ["bare", "#a89f8f"]];

export function concelhoHtml(S, c) {
  const s = c.s || {};
  const dname = S.districts.find((d) => d.iso === c.iso)?.name || "";
  const wx = S.weather?.ready ? S.weather.at(c.lon, c.lat, c.cell?.h) : null;
  const fires = (S.live.fires || []).filter((f) => f.cell?.concelho === c);
  const quakes = (S.live.quakes || []).filter((q) => haversineKm(q.lat, q.lon, c.lat, c.lon) < 60);
  const warns = S.live.warnByIso?.[c.iso]?.list || [];
  const total = s.cells || 1;
  const bar = FEATURE_BAR.map(([k, col]) => {
    const v = (s["f_" + k] || 0) / total;
    return v > 0.005 ? `<i style="width:${(v * 100).toFixed(1)}%;background:${col}" title="${FEATURE_PT[k]} ${(v * 100).toFixed(0)}%"></i>` : "";
  }).join("");
  const legend = FEATURE_BAR.filter(([k]) => (s["f_" + k] || 0) / total > 0.04).map(([k, col]) => `<span><b style="background:${col}"></b>${FEATURE_PT[k]} ${Math.round(((s["f_" + k] || 0) / total) * 100)}%</span>`).join("");
  const res = [["r_wonder", "🏛️", "Património Mundial"], ["r_castle", "🏰", "Castelos e fortes"], ["r_university", "🎓", "Ensino superior"], ["r_wind", "🌀", "Aerogeradores"], ["r_solar", "☀️", "Centrais solares"], ["r_dam", "💧", "Barragens"], ["r_mine", "⛏️", "Minas e pedreiras"], ["r_airport", "✈️", "Aeroportos"], ["r_port", "⚓", "Portos"]]
    .filter(([k]) => s[k]).map(([k, i, t]) => `<li>${i} ${t}: <b>${s[k]}</b></li>`).join("");
  const wonders = S.wonders.filter((w) => w.conc === c);
  const density = c.pop / Math.max(1, c.area);
  const y = { food: 0, prod: 0, gold: 0, sci: 0, cult: 0 };
  for (const cell of c.cells || []) { const v = yields(cell); for (const k in y) y[k] += v[k]; }
  const stat = (v, label, ic) => `<div class="stat"><b>${ic ? ic + " " : ""}${v}</b><span>${label}</span></div>`;
  return `
  <header style="--dc:${DISTRICT_COLORS[c.iso]}">
    <div class="tags">${c.tags.map((t) => `<span>${esc(t)}</span>`).join("")}</div>
    <h3>${esc(c.name)}</h3>
    <div class="sub"><a href="#" class="dlink" title="Ver o distrito">◂ ${c.district?.iso === "PT-20" || c.district?.iso === "PT-30" ? "" : "Distrito de "}${esc(dname)}</a>${c.seat && c.seat !== c.name && c.seat.length < 40 ? ` · sede: ${esc(c.seat)}` : ""}</div>
  </header>
  <div class="bigpop"><b>${fmt(c.pop)}</b> habitantes <span class="dim">· ${c.rank + 1}.º maior de ${S.concelhos.length}</span></div>
  <div class="stats">
    ${stat(fmt(c.area) + " km²", "Área")}
    ${stat(fmt(density), "hab / km²")}
    ${stat(fmt(s.hmax || 0) + " m", "Ponto mais alto*")}
  </div>
  <h4>Agora</h4>
  <div class="stats">
    ${stat(wx ? `${live.wmo(wx.code)[1]} ${wx.temp.toFixed(1)}°` : "—", wx ? live.wmo(wx.code)[0] : "sem dados")}
    ${stat(wx ? `${Math.round(wx.wind)} km/h` : "—", wx ? `Vento · rajada ${Math.round(wx.gust || 0)}` : "Vento")}
    <div class="stat" id="aq-now"><b>…</b><span>Qualidade do ar</span></div>
  </div>
  <div id="forecast" class="forecast"><span class="dim">A carregar previsão…</span></div>
  ${warns.length ? `<h4>Avisos IPMA no distrito</h4><ul class="list">${warns.map((w) => `<li class="lvl-${w.level}">${live.LEVEL_PT[w.level]} · ${esc(w.type)}${w.active ? "" : " (a partir de " + fmtTime(w.start) + ")"}</li>`).join("")}</ul>` : ""}
  ${fires.length ? `<h4>🔥 Incêndios ativos</h4><ul class="list">${fires.map((f) => `<li>${esc(f.nature)} · ${esc(f.status)} · ${f.man} operacionais</li>`).join("")}</ul>` : ""}
  ${quakes.length ? `<h4>〰️ Sismos a menos de 60 km (48 h)</h4><ul class="list">${quakes.map((q) => `<li>M${q.mag.toFixed(1)} · ${esc(q.place)} · ${fmtTime(q.time)}</li>`).join("")}</ul>` : ""}
  <h4>Economia e serviços</h4>
  <div class="grid6">${STAT_ICONS.map(([k, ic, t]) => `<div><b>${ic} ${fmt(s[k] || 0)}</b><span>${t}</span></div>`).join("")}
    <div><b>🏖️ ${fmt(s.beach || 0)}</b><span>Praias</span></div><div><b>⛪ ${fmt(s.worship || 0)}</b><span>Locais de culto</span></div></div>
  <h4>Território</h4>
  <div class="fbar">${bar}</div>
  <div class="flegend">${legend}</div>
  ${res || wonders.length ? `<h4>Recursos e maravilhas</h4><ul class="list">${wonders.map((w) => `<li>🏛️ <b>${esc(w.name)}</b> (UNESCO ${w.year})</li>`).join("")}${res}</ul>` : ""}
  <h4>Rendimentos do território <span class="dim">(estilo jogo)</span></h4>
  <div class="yields big">${yieldsHtml(y)}</div>
  <div class="src">População: Censos 2021 via OpenStreetMap/Overture · Serviços: contagem de lugares Overture Maps · Território: ESA WorldCover + OSM · *média do hexágono mais alto · Meteorologia: Open-Meteo</div>`;
}

export async function fillConcelhoLive(S, c, demo, isCurrent = () => S.selection?.conc === c) {
  const fc = $("#forecast"), aq = $("#aq-now");
  try {
    let d;
    if (demo) {
      d = { time: [0, 1, 2, 3].map((i) => new Date(Date.now() + i * 864e5).toISOString().slice(0, 10)), weather_code: [3, 61, 2, 0], temperature_2m_max: [17, 15, 18, 20], temperature_2m_min: [9, 8, 9, 10], precipitation_probability_max: [20, 80, 10, 0] };
    } else d = await live.loadForecast(c.lat, c.lon);
    if (!isCurrent()) return;
    fc.innerHTML = d.time.map((t, i) => {
      const day = new Date(t + "T12:00").toLocaleDateString("pt-PT", { weekday: "short" });
      return `<div><span>${i === 0 ? "Hoje" : day}</span><b>${live.wmo(d.weather_code[i])[1]}</b><span>${Math.round(d.temperature_2m_max[i])}° / ${Math.round(d.temperature_2m_min[i])}°</span><small>💧${d.precipitation_probability_max?.[i] ?? "—"}%</small></div>`;
    }).join("");
  } catch (e) { fc.innerHTML = `<span class="dim">Previsão indisponível</span>`; }
  try {
    const a = demo ? { european_aqi: 28, pm2_5: 7 } : (await live.loadAir([c]))[0];
    if (!isCurrent()) return;
    const [t, col] = live.aqiInfo(a.european_aqi);
    aq.innerHTML = `<b style="color:${col}">${a.european_aqi ?? "—"}</b><span>Ar: ${t} · PM2.5 ${a.pm2_5 ?? "—"}</span>`;
  } catch (e) { aq.innerHTML = `<b>—</b><span>Qualidade do ar indisponível</span>`; }
}

// ------------------------------------------------------------------ avião
export function planeHtml(p) {
  const alt = p.alt == null ? "—" : p.alt < 30 ? "no solo" : `${fmt(p.alt)} m`;
  return `<h3>✈️ ${esc(p.flight || p.hex)}</h3>
  <div class="stats">
    <div class="stat"><b>${alt}</b><span>Altitude</span></div>
    <div class="stat"><b>${fmt((p.gs || 0) * 1.852)} km/h</b><span>Velocidade</span></div>
    <div class="stat"><b>${Math.round(p.track || 0)}°</b><span>Rumo</span></div>
    <div class="stat"><b>${p.vr > 150 ? "▲ a subir" : p.vr < -150 ? "▼ a descer" : "— nivelado"}</b><span>Vertical</span></div>
  </div>
  <div class="dim">${esc(p.type || "?")} · ${esc(p.reg || "")} · ICAO ${esc(p.hex)}${p.squawk ? " · squawk " + esc(p.squawk) : ""}</div>
  <div class="row"><button id="follow">${p.follow ? "Deixar de seguir" : "Seguir avião"}</button></div>`;
}

// ------------------------------------------------------------------ minimapa
export class Minimap {
  constructor(canvas, S, onMove) {
    this.cv = canvas; this.S = S; this.onMove = onMove;
    this.b = { x0: -560, y0: -20, x1: 380, y1: 640 };
    const W = 220, H = Math.round((W * (this.b.y1 - this.b.y0)) / (this.b.x1 - this.b.x0));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    canvas.width = W * this.dpr; canvas.height = H * this.dpr;
    this.W = W; this.H = H;
    this.base = document.createElement("canvas");
    this.base.width = canvas.width; this.base.height = canvas.height;
    const g = this.base.getContext("2d");
    g.scale(this.dpr, this.dpr);
    g.fillStyle = "#0c2a44"; g.fillRect(0, 0, W, H);
    const k = W / (this.b.x1 - this.b.x0);
    for (const reg of S.regions) {
      const s = Math.max(1, reg.wR * k * 1.9);
      for (const c of reg.list) {
        if (c.terrain === "ocean") continue;
        g.fillStyle = c.foreign ? "#2a2a28" : c.territory ? rgb(baseColor(c)) : rgb(baseColor(c));
        g.fillRect((c.wx - this.b.x0) * k - s / 2, (c.wy - this.b.y0) * k - s / 2, s, s);
      }
    }
    this.k = k;
    let drag = false;
    const go = (e) => {
      const r = canvas.getBoundingClientRect();
      this.onMove((e.clientX - r.left) / k + this.b.x0, (e.clientY - r.top) / k + this.b.y0);
    };
    canvas.addEventListener("pointerdown", (e) => { drag = true; canvas.setPointerCapture(e.pointerId); go(e); });
    canvas.addEventListener("pointermove", (e) => drag && go(e));
    canvas.addEventListener("pointerup", () => (drag = false));
  }
  draw(cam, w, h) {
    const g = this.cv.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.base, 0, 0);
    g.scale(this.dpr, this.dpr);
    const k = this.k;
    const x0 = (cam.x - w / 2 / cam.z - this.b.x0) * k, y0 = (cam.y - h / 2 / cam.z - this.b.y0) * k;
    g.strokeStyle = "#f2c94c"; g.lineWidth = 1.5;
    g.strokeRect(x0, y0, (w / cam.z) * k, (h / cam.z) * k);
    for (const p of this.S.planes || []) {
      const pos = p.last;
      if (!pos) continue;
      g.fillStyle = "#8fd3ff";
      g.fillRect((pos.wx - this.b.x0) * k - 1, (pos.wy - this.b.y0) * k - 1, 2, 2);
    }
    for (const f of this.S.live.fires || []) {
      if (!f.world) continue;
      g.fillStyle = "#ff6a2b";
      g.beginPath(); g.arc((f.world[0] - this.b.x0) * k, (f.world[1] - this.b.y0) * k, 2.5, 0, 7); g.fill();
    }
  }
}

// ------------------------------------------------------------------ pesquisa
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export function bindSearch(S, onPick) {
  const inp = $("#search"), list = $("#searchlist");
  const items = [
    ...S.districts.map((d) => ({ label: d.name, sub: d.iso >= "PT-20" ? "Região autónoma" : "Distrito", key: norm(d.name + " distrito"), d, pop: 2e7 })),
    ...S.concelhos.map((c) => ({ label: c.name, sub: c.district?.short || "", key: norm(c.name + " " + c.seat), c, pop: c.pop })),
    ...S.wonders.map((w) => ({ label: w.name, sub: "Património Mundial", key: norm(w.name), w, pop: 1e7 })),
  ];
  let sel = 0, res = [];
  const render = () => {
    list.innerHTML = res.map((r, i) => `<li class="${i === sel ? "on" : ""}" data-i="${i}">${esc(r.label)}<small>${esc(r.sub)}</small></li>`).join("");
    list.hidden = !res.length;
  };
  inp.addEventListener("input", () => {
    const q = norm(inp.value.trim());
    res = q ? items.filter((it) => it.key.includes(q)).sort((a, b) => (b.key.startsWith(q) - a.key.startsWith(q)) || b.pop - a.pop).slice(0, 8) : [];
    sel = 0; render();
  });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(res.length - 1, sel + 1); render(); e.preventDefault(); }
    if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
    if (e.key === "Enter" && res[sel]) { onPick(res[sel]); inp.value = ""; res = []; render(); inp.blur(); }
    if (e.key === "Escape") { inp.value = ""; res = []; render(); inp.blur(); }
    e.stopPropagation();
  });
  list.addEventListener("pointerdown", (e) => {
    const li = e.target.closest("li");
    if (!li) return;
    onPick(res[+li.dataset.i]); inp.value = ""; res = []; render();
  });
  inp.addEventListener("blur", () => setTimeout(() => (list.hidden = true), 150));
}

// ------------------------------------------------------------------ notícias e notificações
export function toast(icon, html, onClick) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<i>${icon}</i><div>${html}</div>`;
  if (onClick) el.addEventListener("click", () => { onClick(); el.remove(); });
  box.prepend(el);
  setTimeout(() => el.classList.add("out"), 7000);
  setTimeout(() => el.remove(), 7800);
  while (box.children.length > 4) box.lastChild.remove();
}

export function eventsList(S) {
  const items = [];
  const now = Date.now();
  const rank = { red: 3, orange: 2, yellow: 1 };
  const groups = new Map();
  for (const [iso, e] of Object.entries(S.live.warnByIso || {})) {
    for (const w of e.list) {
      const k = [w.type, w.level, w.active, w.active ? w.end : w.start].join("|");
      if (!groups.has(k)) groups.set(k, { w, isos: new Set() });
      groups.get(k).isos.add(iso);
    }
  }
  for (const { w, isos } of groups.values()) {
    const ds = [...isos].map((iso) => S.districts.find((d) => d.iso === iso)).filter(Boolean);
    const names = ds.map((d) => d.short || d.name);
    const where = names.length > 4 ? `${names.slice(0, 4).join(", ")} e mais ${names.length - 4}` : names.join(", ");
    const cap = ds[0]?.capital;
    items.push({
      icon: { yellow: "🟡", orange: "🟠", red: "🔴" }[w.level], sort: 100 * rank[w.level] + (w.active ? 50 : 0) + Math.min(20, ds.length),
      html: `Aviso ${live.LEVEL_PT[w.level]} de ${esc(w.type)} — ${esc(where)}<small>${w.active ? "em vigor até" : "a partir de"} ${fmtTime(w.active ? w.end : w.start)}${ds.length > 1 ? ` · ${ds.length} distritos/regiões` : ""}</small>`,
      go: cap?.world, d: ds.length === 1 ? ds[0] : null, ds,
    });
  }
  for (const f of S.live.fires || []) {
    items.push({
      icon: "🔥", sort: 250 + (f.important ? 100 : 0) + Math.min(80, f.man / 5),
      html: `${esc(/inc[eê]ndio/i.test(f.nature) ? f.nature : "Incêndio · " + (f.nature || "?"))} em ${esc(f.concelho || f.district || "?")}<small>${esc(f.status)} · ${f.man} operacionais · ${f.terrain} meios terrestres · ${f.aerial} aéreos</small>`,
      go: f.world,
    });
  }
  for (const q of S.live.quakes || []) {
    items.push({ icon: "〰️", sort: 80 + q.mag * 30 - (now - q.time) / 3.6e6, html: `Sismo M${q.mag.toFixed(1)} · ${esc(q.place)}<small>${fmtTime(q.time)} · prof. ${Math.round(q.depth)} km${q.sensed ? " · sentido" : ""}</small>`, go: q.world });
  }
  return items.sort((a, b) => b.sort - a.sort);
}

// ------------------------------------------------------------------ distritos
const REGIONAL = (d) => d.iso === "PT-20" || d.iso === "PT-30";

export function districtMenuHtml(S) {
  const W = S.live.warnByIso || {};
  const dot = (d) => (W[d.iso]?.level ? ({ yellow: "🟡", orange: "🟠", red: "🔴" })[W[d.iso].level] : "");
  return `<button class="dchip all" data-iso="PT">🇵🇹 <b>Portugal inteiro</b><small>${fmtK(S.districts.reduce((a, d) => a + d.pop, 0))} hab.</small></button>` +
    S.districts.map((d) => `<button class="dchip" data-iso="${d.iso}" style="--dc:${DISTRICT_COLORS[d.iso]}"><b>${esc(d.name)}</b><small>${fmtK(d.pop)} hab. · ${d.concelhos.length} concelhos ${dot(d)}</small></button>`).join("");
}

export function districtHtml(S, d) {
  const s = d.s;
  const byPop = [...S.districts].sort((a, b) => b.pop - a.pop);
  const order = S.districts.indexOf(d);
  const prev = S.districts[(order - 1 + S.districts.length) % S.districts.length], next = S.districts[(order + 1) % S.districts.length];
  // tempo agora em todos os concelhos do distrito
  const wxs = S.weather?.ready ? d.concelhos.map((c) => [c, S.weather.at(c.lon, c.lat, c.cell?.h)]).filter(([, w]) => w) : [];
  const temps = wxs.map(([, w]) => w.temp);
  const codes = new Map();
  for (const [, w] of wxs) codes.set(w.code, (codes.get(w.code) || 0) + 1);
  const code = [...codes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const wind = wxs.length ? Math.max(...wxs.map(([, w]) => w.gust || w.wind || 0)) : null;
  const warns = [];
  const seen = new Set();
  for (const w of S.live.warnByIso?.[d.iso]?.list || []) { const k = w.type + w.level + w.active; if (!seen.has(k)) { seen.add(k); warns.push(w); } }
  const fires = (S.live.fires || []).filter((f) => f.cell?.district === d);
  const quakes = (S.live.quakes || []).filter((q) => d.concelhos.some((c) => haversineKm(q.lat, q.lon, c.lat, c.lon) < 25));
  const maxPop = d.concelhos[0]?.pop || 1;
  const rows = d.concelhos.map((c, i) => {
    const w = wxs.find(([k]) => k === c)?.[1];
    return `<li data-c="${c.idx}"><span class="n">${i + 1}</span><span class="nm">${c.isCapital ? "★ " : ""}${esc(c.name)}</span><span class="pb"><i style="width:${Math.max(3, (c.pop / maxPop) * 100).toFixed(0)}%"></i></span><span class="pp">${fmtK(c.pop)}</span><span class="wx">${w ? `${live.wmo(w.code)[1]} ${Math.round(w.temp)}°` : ""}</span></li>`;
  }).join("");
  const total = s.cells || 1;
  const bar = FEATURE_BAR.map(([k, col]) => { const v = (s["f_" + k] || 0) / total; return v > 0.005 ? `<i style="width:${(v * 100).toFixed(1)}%;background:${col}" title="${FEATURE_PT[k]} ${(v * 100).toFixed(0)}%"></i>` : ""; }).join("");
  const legend = FEATURE_BAR.filter(([k]) => (s["f_" + k] || 0) / total > 0.04).map(([k, col]) => `<span><b style="background:${col}"></b>${FEATURE_PT[k]} ${Math.round(((s["f_" + k] || 0) / total) * 100)}%</span>`).join("");
  const res = [["r_wonder", "🏛️", "Património Mundial"], ["r_castle", "🏰", "Castelos e fortes"], ["r_university", "🎓", "Ensino superior"], ["r_wind", "🌀", "Aerogeradores"], ["r_solar", "☀️", "Centrais solares"], ["r_dam", "💧", "Barragens"], ["r_mine", "⛏️", "Minas e pedreiras"], ["r_airport", "✈️", "Aeroportos"], ["r_port", "⚓", "Portos"]]
    .filter(([k]) => s[k]).map(([k, i, t]) => `<li>${i} ${t}: <b>${s[k]}</b></li>`).join("");
  const wonders = S.wonders.filter((w) => w.conc?.district === d);
  const y = { food: 0, prod: 0, gold: 0, sci: 0, cult: 0 };
  for (const cell of d.cells) { const v = yields(cell); for (const k in y) y[k] += v[k]; }
  const stat = (v, label) => `<div class="stat"><b>${v}</b><span>${label}</span></div>`;
  return `
  <header style="--dc:${DISTRICT_COLORS[d.iso]}">
    <div class="dnav"><button data-go="${prev.iso}" title="${esc(prev.name)} ( [ )">◂ ${esc(prev.short || prev.name)}</button><button data-go="PT" title="Ver Portugal inteiro">🇵🇹</button><button data-go="${next.iso}" title="${esc(next.name)} ( ] )">${esc(next.short || next.name)} ▸</button></div>
    <div class="tags"><span>${REGIONAL(d) ? "Região Autónoma" : "Distrito"}</span>${warns.some((w) => w.active) ? `<span class="warn">Aviso ${live.LEVEL_PT[S.live.warnByIso[d.iso].level] || ""}</span>` : ""}</div>
    <h3>${esc(d.name)}</h3>
    <div class="sub">${d.capital ? `Capital: <a href="#" class="clink" data-c="${d.capital.idx}">${esc(d.capital.name)}</a> · ` : ""}${d.concelhos.length} concelhos</div>
  </header>
  <div class="bigpop"><b>${fmt(d.pop)}</b> habitantes <span class="dim">· ${byPop.indexOf(d) + 1}.º de ${S.districts.length}</span></div>
  <div class="stats">
    ${stat(fmt(d.area) + " km²", "Área")}
    ${stat(fmt(d.pop / Math.max(1, d.area)), "hab / km²")}
    ${stat(fmt(s.hmax || 0) + " m", "Ponto mais alto*")}
  </div>
  <h4>Agora no distrito</h4>
  <div class="stats">
    ${stat(temps.length ? `${code != null ? live.wmo(code)[1] + " " : ""}${Math.round(Math.min(...temps))}° a ${Math.round(Math.max(...temps))}°` : "—", code != null ? live.wmo(code)[0] : "Temperatura")}
    ${stat(wind != null ? `${Math.round(wind)} km/h` : "—", "Rajada máxima")}
    <div class="stat" id="aq-now"><b>…</b><span>Ar na capital</span></div>
  </div>
  <div id="forecast" class="forecast"><span class="dim">A carregar previsão…</span></div>
  ${warns.length ? `<h4>Avisos IPMA</h4><ul class="list">${warns.map((w) => `<li class="lvl-${w.level}">${live.LEVEL_PT[w.level]} · ${esc(w.type)}${w.active ? " · até " + fmtTime(w.end) : " (a partir de " + fmtTime(w.start) + ")"}</li>`).join("")}</ul>` : ""}
  ${fires.length ? `<h4>🔥 Incêndios ativos</h4><ul class="list">${fires.map((f) => `<li>${esc(f.concelho || "")} · ${esc(f.nature)} · ${esc(f.status)} · ${f.man} operacionais</li>`).join("")}</ul>` : ""}
  ${quakes.length ? `<h4>〰️ Sismos (48 h)</h4><ul class="list">${quakes.map((q) => `<li>M${q.mag.toFixed(1)} · ${esc(q.place)} · ${fmtTime(q.time)}</li>`).join("")}</ul>` : ""}
  <h4>Concelhos <span class="dim">(clica para visitar)</span></h4>
  <ol class="dlist">${rows}</ol>
  <h4>Economia e serviços</h4>
  <div class="grid6">${STAT_ICONS.map(([k, ic, t]) => `<div><b>${ic} ${fmt(s[k] || 0)}</b><span>${t}</span></div>`).join("")}
    <div><b>🏖️ ${fmt(s.beach || 0)}</b><span>Praias</span></div><div><b>⛪ ${fmt(s.worship || 0)}</b><span>Locais de culto</span></div></div>
  <h4>Território</h4>
  <div class="fbar">${bar}</div>
  <div class="flegend">${legend}</div>
  ${res || wonders.length ? `<h4>Recursos e maravilhas</h4><ul class="list">${wonders.map((w) => `<li>🏛️ <b>${esc(w.name)}</b> (UNESCO ${w.year})</li>`).join("")}${res}</ul>` : ""}
  <h4>Rendimentos do território <span class="dim">(estilo jogo)</span></h4>
  <div class="yields big">${yieldsHtml(y)}</div>
  <div class="src">Previsão e qualidade do ar: capital do distrito (Open-Meteo) · População: Censos 2021 via OpenStreetMap/Overture · *média do hexágono mais alto · Teclas [ e ] mudam de distrito</div>`;
}
