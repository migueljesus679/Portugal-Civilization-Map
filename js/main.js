import { Region, TERRAIN_PT, FEATURE_PT, haversineKm } from "./geo.js";
import { Renderer, DISTRICT_COLORS, LEGEND, rgb } from "./render.js";
import * as live from "./live.js";

const REFRESH_MS = 5 * 60 * 1000;
const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");

const DISTRICT_NAMES = { "PT-20": "Região Autónoma dos Açores", "PT-30": "Região Autónoma da Madeira" };

const $ = (s) => document.querySelector(s);
const state = {
  regions: [],
  cities: [],
  layers: { borders: true, grid: true, weather: true, warnings: true, fires: true, quakes: true, air: true, fog: true },
  live: { weather: null, air: null, warnings: null, warnByIso: null, quakes: null, fires: null, updated: null, errors: {} },
};

async function boot() {
  const [map, cities] = await Promise.all([
    fetch("data/map.json").then((r) => r.json()),
    fetch("data/cities.json").then((r) => r.json()),
  ]);
  const districts = map.districts.map((d) => ({ ...d, name: DISTRICT_NAMES[d.iso] || d.name }));
  state.districts = districts;
  state.regions = map.regions.map((r) => new Region(r, districts));
  state.cities = cities.cities.map((c, i) => ({ ...c, idx: i, world: worldOf(c.lon, c.lat) }));
  state.popSource = cities.source;
  districtStats();

  window.ptmap = state; // útil para depuração na consola
  const renderer = new Renderer($("#map"), $("#fx"), state);
  state.renderer = renderer;
  renderer.resize();
  fitView();
  buildBanners();
  buildLegend();
  bindUI();
  redraw();
  requestAnimationFrame(loop);
  refresh();
  setInterval(refresh, REFRESH_MS);
  setInterval(updateClock, 1000);
  updateClock();
}

function worldOf(lon, lat) {
  for (const r of state.regions) if (r.containsLonLat(lon, lat)) return r.lonLatToWorld(lon, lat);
  return null;
}
function cellAtLonLat(lon, lat) {
  for (const r of state.regions) if (r.containsLonLat(lon, lat)) { const w = r.lonLatToWorld(lon, lat); return r.worldToCell(...w); }
  return null;
}

// Estatísticas de terreno por distrito (a partir da grelha)
function districtStats() {
  const S = {};
  for (const reg of state.regions) for (const c of reg.list) {
    if (!c.district || c.foreign || c.terrain === "ocean" || c.terrain === "coast") continue;
    const s = (S[c.district.iso] ||= { n: 0, forest: 0, crop: 0, urban: 0, mountain: 0, maxH: 0 });
    s.n++;
    if (c.feature === "forest") s.forest++;
    if (c.feature === "crop") s.crop++;
    if (c.feature === "urban") s.urban++;
    if (c.terrain === "mountain") s.mountain++;
    s.maxH = Math.max(s.maxH, c.h);
  }
  state.dstats = S;
}

// ------------------------------------------------------------------ câmara
function fitView() {
  const R = state.renderer;
  const b = { x0: -530, y0: -10, x1: 370, y1: 630 };
  // área livre: à direita fica o painel de notícias
  const padR = R.w > 1100 ? 330 : 0, availW = R.w - padR - 20;
  R.cam.z = Math.min(availW / (b.x1 - b.x0), (R.h - 20) / (b.y1 - b.y0));
  R.cam.x = (b.x0 + b.x1) / 2 + padR / 2 / R.cam.z;
  R.cam.y = (b.y0 + b.y1) / 2;
  if (R.w < 700) { // telemóvel: centrar no continente
    R.cam.z = Math.min(R.w / 380, R.h / 640);
    R.cam.x = 180; R.cam.y = 315;
  }
}

let needsDraw = true;
function redraw() { needsDraw = true; }

function loop(t) {
  const R = state.renderer;
  if (needsDraw) {
    R.draw();
    positionBanners();
    needsDraw = false;
  }
  R.drawFx(t);
  requestAnimationFrame(loop);
}

function bindUI() {
  const canvas = $("#map");
  const R = state.renderer;
  window.addEventListener("resize", () => { R.resize(); redraw(); });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  const pointers = new Map();
  let drag = null, pinch = null, moved = false;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    moved = false;
    if (pointers.size === 1) drag = { x: e.offsetX, y: e.offsetY, cx: R.cam.x, cy: R.cam.y };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: R.cam.z };
      drag = null;
    }
    canvas.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (pinch.z * d) / pinch.d / R.cam.z);
      moved = true;
      return;
    }
    if (drag) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      R.cam.x = drag.cx - dx / R.cam.z;
      R.cam.y = drag.cy - dy / R.cam.z;
      hideTooltip();
      redraw();
    } else hover(e);
  });
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) {
      canvas.classList.remove("dragging");
      if (drag && !moved) clickMap(e);
      drag = null;
    }
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("pointerleave", hideTooltip);

  document.querySelectorAll("#layers input").forEach((inp) => {
    inp.addEventListener("change", () => {
      state.layers[inp.dataset.layer] = inp.checked;
      updateBanners();
      redraw();
    });
  });
  $("#refresh").addEventListener("click", refresh);
  const layersPanel = $("#layers");
  if (window.innerWidth < 700) layersPanel.classList.add("collapsed");
  layersPanel.querySelector("h2").addEventListener("click", () => layersPanel.classList.toggle("collapsed"));
  $("#city .close").addEventListener("click", () => { $("#city").hidden = true; });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") $("#city").hidden = true;
    if (e.key === "+" || e.key === "=") zoomAt(R.w / 2, R.h / 2, 1.25);
    if (e.key === "-") zoomAt(R.w / 2, R.h / 2, 0.8);
    if (e.key === "0") { fitView(); redraw(); }
  });
}

function zoomAt(sx, sy, k) {
  const R = state.renderer;
  const [wx, wy] = R.toWorld(sx, sy);
  R.cam.z = Math.max(0.5, Math.min(40, R.cam.z * k));
  R.cam.x = wx - (sx - R.w / 2) / R.cam.z;
  R.cam.y = wy - (sy - R.h / 2) / R.cam.z;
  redraw();
}

function flyTo(world, z) {
  const R = state.renderer;
  const from = { ...R.cam }, to = { x: world[0], y: world[1], z: z || Math.max(R.cam.z, 3) };
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / 700), e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
    R.cam.x = from.x + (to.x - from.x) * e;
    R.cam.y = from.y + (to.y - from.y) * e;
    R.cam.z = from.z * Math.pow(to.z / from.z, e);
    redraw();
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function cellAtScreen(sx, sy) {
  const R = state.renderer;
  const [wx, wy] = R.toWorld(sx, sy);
  for (const reg of state.regions) {
    const b = reg.bounds;
    if (wx < b.x0 - 5 || wx > b.x1 + 5 || wy < b.y0 - 5 || wy > b.y1 + 5) continue;
    const c = reg.worldToCell(wx, wy);
    if (c) return c;
  }
  return null;
}

// ------------------------------------------------------------------ tooltip e clique
function hover(e) {
  const c = cellAtScreen(e.offsetX, e.offsetY);
  const tip = $("#tooltip");
  if (!c) return hideTooltip();
  const lines = [];
  if (c.terrain === "ocean" || c.terrain === "coast") lines.push(`<b>${TERRAIN_PT[c.terrain]}</b>`);
  else if (c.terrain === "lake") lines.push(`<b>${TERRAIN_PT.lake}</b>`);
  else {
    lines.push(`<b>${TERRAIN_PT[c.terrain]}</b> · ${FEATURE_PT[c.feature] || ""}`);
    lines.push(`Altitude média: ${c.h} m`);
  }
  if (c.foreign) lines.push("<i>Espanha (fora do mapa)</i>");
  else if (c.district && c.terrain !== "ocean") lines.push(`${c.district.name}`);
  const w = c.district && state.live.warnByIso?.[c.district.iso];
  if (w?.level && !c.foreign) lines.push(`⚠️ Aviso ${live.LEVEL_PT[w.level]}`);
  tip.innerHTML = lines.join("<br>");
  tip.hidden = false;
  const x = Math.min(e.offsetX + 14, state.renderer.w - 270);
  tip.style.left = x + "px";
  tip.style.top = e.offsetY + 14 + "px";
}
function hideTooltip() { $("#tooltip").hidden = true; }

function clickMap(e) {
  const c = cellAtScreen(e.offsetX, e.offsetY);
  if (!c || !c.district || c.foreign) return;
  // cidade mais próxima do mesmo distrito
  const [wx, wy] = [c.wx, c.wy];
  let best = null;
  for (const city of state.cities) {
    if (city.iso !== c.district.iso || !city.world) continue;
    const d = Math.hypot(city.world[0] - wx, city.world[1] - wy);
    if (!best || d < best[0]) best = [d, city];
  }
  if (best) openCity(best[1]);
}

// ------------------------------------------------------------------ cidades
function cityLevel(pop) { return Math.max(1, Math.round(Math.sqrt(pop / 1000))); }

function buildBanners() {
  const box = $("#labels");
  box.innerHTML = "";
  for (const c of state.cities) {
    const el = document.createElement("div");
    el.className = "banner" + (c.capital ? " capital" : "");
    el.style.setProperty("--dc", DISTRICT_COLORS[c.iso]);
    el.innerHTML = `<div class="size" title="Tamanho (√ população/1000)">${cityLevel(c.pop)}</div>` +
      `<div class="name"><span class="aqi" hidden></span><span class="nm">${c.name}</span><span class="wx"></span><span class="badge"></span></div>`;
    el.addEventListener("click", () => openCity(c));
    box.appendChild(el);
    c.el = el;
  }
}

function positionBanners() {
  const R = state.renderer;
  const small = R.cam.z < 1.6;
  // cidades maiores primeiro; as que colidem ficam recolhidas (só o número)
  const order = [...state.cities].sort((a, b) => (b.capital - a.capital) || b.pop - a.pop);
  const placed = [];
  for (const c of order) {
    if (!c.world) continue;
    const [x, y] = R.toScreen(...c.world);
    const out = x < -150 || y < -40 || x > R.w + 150 || y > R.h + 60;
    c.el.style.display = out ? "none" : "";
    if (out) continue;
    c.el.style.left = x + "px";
    c.el.style.top = y - R.cam.z * 3 - 6 + "px";
    c.el.classList.toggle("small", small);
    c.el.classList.remove("collapsed");
    let r = c.el.getBoundingClientRect();
    if (placed.some((p) => !(r.right < p.left || r.left > p.right || r.bottom < p.top || r.top > p.bottom))) {
      c.el.classList.add("collapsed");
      r = c.el.getBoundingClientRect();
    }
    placed.push(r);
  }
}

function updateBanners() {
  const L = state.layers, lv = state.live;
  for (const c of state.cities) {
    const wx = lv.weather?.[c.idx];
    const aq = lv.air?.[c.idx];
    const wxEl = c.el.querySelector(".wx"), aqEl = c.el.querySelector(".aqi"), bd = c.el.querySelector(".badge");
    wxEl.textContent = L.weather && wx ? `${(live.WMO[wx.weather_code] || ["", ""])[1]} ${Math.round(wx.temperature_2m)}°` : "";
    if (L.air && aq?.european_aqi != null) { aqEl.hidden = false; aqEl.style.background = live.aqiInfo(aq.european_aqi)[1]; aqEl.title = "Qualidade do ar: " + live.aqiInfo(aq.european_aqi)[0]; }
    else aqEl.hidden = true;
    const w = lv.warnByIso?.[c.iso];
    bd.textContent = L.warnings && w?.level ? ({ yellow: "🟡", orange: "🟠", red: "🔴" })[w.level] : "";
  }
}

function openCity(c) {
  const lv = state.live;
  const wx = lv.weather?.[c.idx], aq = lv.air?.[c.idx];
  const st = state.dstats[c.iso] || {};
  const dname = state.districts.find((d) => d.iso === c.iso)?.name || "";
  const fires = (lv.fires || []).filter((f) => f.cell?.district?.iso === c.iso);
  const quakes = (lv.quakes || []).filter((q) => haversineKm(q.lat, q.lon, c.lat, c.lon) < 80);
  const warns = (lv.warnByIso?.[c.iso]?.list || []).filter((w) => c.warn.includes(w.area) || c.iso === "PT-20");
  const pct = (k) => (st.n ? Math.round((100 * st[k]) / st.n) : 0);
  const fmt = (n) => n.toLocaleString("pt-PT");
  const [aqTxt, aqCol] = live.aqiInfo(aq?.european_aqi);
  const wmo = wx ? live.WMO[wx.weather_code] || ["—", ""] : ["sem dados", ""];
  $("#citybody").innerHTML = `
    <h3>${c.capital ? "★ " : ""}${c.name}</h3>
    <div class="district" style="border-left:4px solid ${DISTRICT_COLORS[c.iso]};padding-left:6px">${dname}</div>
    <div class="stats">
      <div class="stat"><b>${fmt(c.pop)}</b><span>Habitantes (concelho)</span></div>
      <div class="stat"><b>${wx ? `${wmo[1]} ${wx.temperature_2m.toFixed(1)} °C` : "—"}</b><span>${wmo[0]}</span></div>
      <div class="stat"><b>${wx ? `${Math.round(wx.wind_speed_10m)} km/h` : "—"}</b><span>Vento · Hum. ${wx ? wx.relative_humidity_2m + "%" : "—"}</span></div>
      <div class="stat"><b style="color:${aqCol}">${aq?.european_aqi ?? "—"}</b><span>Ar: ${aqTxt}${aq ? ` · PM2.5 ${aq.pm2_5}` : ""}</span></div>
      <div class="stat"><b>${fires.length}</b><span>Incêndios no distrito</span></div>
      <div class="stat"><b>${quakes.length}</b><span>Sismos &lt;80 km (48 h)</span></div>
    </div>
    <div><b>Território do distrito</b> (grelha): ${pct("forest")}% floresta · ${pct("crop")}% cultivo · ${pct("mountain")}% montanha · ponto alto ≈ ${fmt(st.maxH || 0)} m</div>
    ${warns.length ? `<div style="margin-top:8px"><b>Avisos IPMA</b><ul>${warns.map((w) => `<li class="lvl-${w.level}">${live.LEVEL_PT[w.level]} · ${w.type}${w.active ? "" : " (a partir de " + new Date(w.start).toLocaleString("pt-PT", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) + ")"}${w.text ? `<br><small>${escapeHtml(w.text)}</small>` : ""}</li>`).join("")}</ul></div>` : ""}
    ${fires.length ? `<div style="margin-top:6px"><b>Incêndios</b><ul>${fires.slice(0, 8).map((f) => `<li>${escapeHtml(f.concelho || "")} — ${escapeHtml(f.nature)} · ${escapeHtml(f.status)} · 👨‍🚒 ${f.man}</li>`).join("")}</ul></div>` : ""}
    <div class="src">Meteorologia e ar: Open-Meteo · Avisos e sismos: IPMA · Incêndios: fogos.pt/ANEPC · População: ${escapeHtml(state.popSource)}</div>`;
  $("#city").hidden = false;
  if (c.world) flyTo(c.world, Math.max(state.renderer.cam.z, c.iso === "PT-20" || c.iso === "PT-30" ? 4 : 2.6));
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function buildLegend() {
  $("#legend").innerHTML = LEGEND.map(([n, c]) => `<span><i style="background:${rgb(c)}"></i>${n}</span>`).join("");
}

// ------------------------------------------------------------------ dados ao vivo
async function refresh() {
  const btn = $("#refresh");
  btn.classList.add("spin");
  const lv = state.live;
  lv.errors = {};
  const cities = state.cities;
  if (DEMO) {
    const d = live.demoData(cities);
    Object.assign(lv, { weather: d.weather, air: d.air, warnings: d.warnings, quakes: d.quakes.list, quakeSrc: "demo", fires: d.fires });
  } else {
    const jobs = {
      weather: live.loadWeather(cities),
      air: live.loadAir(cities),
      warnings: live.loadWarnings(),
      quakes: live.loadQuakes(),
      fires: live.loadFires(),
    };
    const keys = Object.keys(jobs);
    const res = await Promise.allSettled(Object.values(jobs));
    res.forEach((r, i) => {
      const k = keys[i];
      if (r.status === "fulfilled") {
        if (k === "quakes") { lv.quakes = r.value.list; lv.quakeSrc = r.value.src; }
        else lv[k] = r.value;
      } else {
        lv.errors[k] = r.reason?.message || String(r.reason);
        console.warn("Fonte falhou:", k, r.reason);
      }
    });
  }
  // enriquecer
  lv.warnByIso = lv.warnings ? live.warningsByIso(lv.warnings, cities) : null;
  for (const q of lv.quakes || []) { q.world = worldOf(q.lon, q.lat); q.phase = Math.random(); }
  for (const f of lv.fires || []) { f.world = worldOf(f.lon, f.lat); f.cell = cellAtLonLat(f.lon, f.lat); f.phase = Math.random(); }
  lv.updated = new Date();
  btn.classList.remove("spin");
  updateResources();
  updateBanners();
  updateEvents();
  updateStatus();
  redraw();
}

function updateResources() {
  const lv = state.live;
  const set = (k, v, alert) => {
    const li = document.querySelector(`#resources li[data-k="${k}"]`);
    li.querySelector("b").textContent = v;
    li.classList.toggle("alert", !!alert);
  };
  const temps = (lv.weather || []).map((w) => w?.temperature_2m).filter((v) => v != null);
  set("temp", temps.length ? (temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1) + "°" : "—");
  set("fires", lv.fires ? lv.fires.length : "—", lv.fires?.length > 0);
  const active = lv.warnings ? lv.warnings.filter((w) => w.start <= Date.now()) : null;
  set("warn", active ? active.length : "—", active?.some((w) => w.level !== "yellow"));
  set("quake", lv.quakes ? lv.quakes.length : "—", lv.quakes?.some((q) => q.mag >= 3.5));
  const aqis = (lv.air || []).map((a) => a?.european_aqi).filter((v) => v != null);
  const worst = aqis.length ? Math.max(...aqis) : null;
  set("aqi", worst != null ? `${worst} · ${live.aqiInfo(worst)[0]}` : "—", worst > 60);
}

function updateEvents() {
  const lv = state.live;
  const items = [];
  const now = Date.now();
  const rank = { red: 3, orange: 2, yellow: 1 };
  const isoName = (iso) => state.districts.find((d) => d.iso === iso)?.name || iso;
  if (lv.warnByIso) {
    for (const [iso, e] of Object.entries(lv.warnByIso)) {
      const seen = new Set();
      for (const w of e.list) {
        const key = w.type + w.level + w.active;
        if (seen.has(key)) continue;
        seen.add(key);
        const city = state.cities.find((c) => c.iso === iso);
        items.push({
          icon: { yellow: "🟡", orange: "🟠", red: "🔴" }[w.level], sort: 100 * rank[w.level] + (w.active ? 50 : 0),
          html: `Aviso ${live.LEVEL_PT[w.level]} de ${w.type} — ${isoName(iso)}<small>${w.active ? "em vigor até" : "a partir de"} ${fmtTime(w.active ? w.end : w.start)}</small>`,
          go: city?.world,
        });
      }
    }
  }
  for (const f of lv.fires || []) {
    items.push({
      icon: "🔥", sort: 250 + (f.important ? 100 : 0) + Math.min(80, f.man / 5),
      html: `${escapeHtml(/inc[eê]ndio/i.test(f.nature) ? f.nature : "Incêndio · " + (f.nature || "?"))} em ${escapeHtml(f.concelho || f.district || "?")}<small>${escapeHtml(f.status)} · ${f.man} operacionais · ${f.terrain} meios terrestres · ${f.aerial} aéreos</small>`,
      go: f.world,
    });
  }
  for (const q of lv.quakes || []) {
    items.push({
      icon: "〰️", sort: 80 + q.mag * 30 - (now - q.time) / 3.6e6,
      html: `Sismo M${q.mag.toFixed(1)} · ${escapeHtml(q.place)}<small>${fmtTime(q.time)} · prof. ${Math.round(q.depth)} km${q.sensed ? " · sentido" : ""}</small>`,
      go: q.world,
    });
  }
  items.sort((a, b) => b.sort - a.sort);
  const ol = $("#eventlist");
  ol.innerHTML = "";
  if (!items.length) {
    const ok = Object.keys(lv.errors).length === 0;
    ol.innerHTML = `<li class="muted">${ok ? "Tudo calmo no reino: sem avisos, incêndios ou sismos registados." : "Sem eventos (algumas fontes indisponíveis)."}</li>`;
  }
  for (const it of items.slice(0, 40)) {
    const li = document.createElement("li");
    li.dataset.icon = it.icon;
    li.innerHTML = it.html;
    if (it.go) li.addEventListener("click", () => flyTo(it.go, 4));
    ol.appendChild(li);
  }
}

function fmtTime(t) {
  return new Date(t).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function updateStatus() {
  const lv = state.live;
  const names = { weather: "meteorologia", air: "qualidade do ar", warnings: "avisos IPMA", quakes: "sismos", fires: "incêndios" };
  const failed = Object.keys(lv.errors).map((k) => names[k]);
  let txt = DEMO ? "⚠ MODO DEMONSTRAÇÃO — dados fictícios · " : "";
  txt += `Atualizado às ${lv.updated.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })}`;
  if (lv.quakeSrc && !DEMO) txt += ` · sismos: ${lv.quakeSrc}`;
  if (failed.length === 5) txt += " · sem ligação às fontes de dados (experimenta ?demo=1 para ver o mapa com dados fictícios)";
  else if (failed.length) txt += ` · indisponível: ${failed.join(", ")}`;
  $("#status").textContent = txt;
}

function updateClock() {
  const d = new Date();
  $("#clock").textContent = d.toLocaleString("pt-PT", { weekday: "short", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

boot().catch((e) => {
  console.error(e);
  $("#status").textContent = "Erro ao carregar o mapa: " + e.message;
});
