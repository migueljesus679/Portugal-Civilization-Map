import { Region, sunTimes } from "./geo.js";
import { ChunkMap, prepareVectors, reportOnce } from "./chunks.js";
import { Fx, outlineOf, boundarySegs, chainRings } from "./fx.js";
import { DISTRICT_COLORS } from "./art.js";
import { LENSES } from "./lenses.js";
import * as live from "./live.js";
import { Banners, Minimap, bindSearch, concelhoHtml, fillConcelhoLive, planeHtml, tooltipHtml, eventsList, toast, esc, districtHtml, districtMenuHtml } from "./ui.js";

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");

const S = {
  regions: [], districts: [], concelhos: [], wonders: [], resLabels: {},
  layers: {
    borders: true, grid: true, rivers: true, roads: true, rail: true, resources: true, banners: true,
    weather: true, weatherfx: true, daynight: true, planes: true, fires: true, quakes: true, warnings: true, fog: true,
  },
  lens: LENSES[0],
  live: { errors: {} },
  weather: null,
  planes: [],
  lights: [],
  hoverCell: null, selection: null, selectedPlane: null,
  cam: { x: 0, y: 0, z: 1 },
  now: () => new Date(),
};
window.ptmap = S; // útil para depuração na consola

// ?hora=22:30 simula outra hora do dia (para ver a noite)
if (params.get("hora")) {
  const [hh, mm] = params.get("hora").split(":").map(Number);
  S.now = () => { const d = new Date(); d.setHours(hh, mm || 0, 0, 0); return d; };
}

let map, fx, banners, minimap;
let camDirty = true;

async function boot() {
  status("A carregar o mapa…");
  const [mapData, conc, vec] = await Promise.all(["data/map.json", "data/concelhos.json", "data/vectors.json"].map((u) => fetch(u).then((r) => r.json())));
  S.districts = mapData.districts;
  S.concelhos = conc.concelhos;
  S.popSource = conc.source;
  S.resLabels = mapData.labels;
  S.regions = mapData.regions.map((r) => new Region(r, mapData.legend, S.districts, S.concelhos));
  const pv = prepareVectors(vec, S.regions);
  S.vectors = pv.vectors;
  S.riverLabels = pv.riverLabels;
  enrich(mapData);

  map = new ChunkMap($("#map"), S);
  fx = new Fx($("#fx"), S);
  banners = new Banners(S, openConcelho);
  Object.defineProperty(S, "dbg", { value: { map, fx, banners }, enumerable: false });
  resize();
  fitView();
  if (!DEMO) await live.detectProxy().catch(() => null);
  minimap = new Minimap($("#minimap"), S, (x, y) => { S.cam.x = x; S.cam.y = y; camDirty = true; });
  buildLensBar();
  bindUI();
  bindSearch(S, (it) => {
    if (it.d) openDistrict(it.d);
    else if (it.c) openConcelho(it.c);
    else if (it.w) flyTo(it.w.world, 8);
  });
  requestAnimationFrame(loop);
  refreshAll().then(() => {
    // aviso único: sem o servidor local o navegador bloqueia os aviões (e o fogos.pt pede chave)
    if (!DEMO && !live.hasProxy() && (S.live.errors.planes || S.live.errors.fires))
      toast("🧭", `Aviões e incêndios precisam de um <b>proxy</b> (Cloudflare Worker ou servidor local).<br><small>Passa o rato pela barra de baixo para ver como; instruções no README.</small>`);
  });
  setInterval(() => !document.hidden && refreshEvents(), 5 * 60e3);
  setInterval(() => !document.hidden && refreshWeather(), 15 * 60e3);
  setInterval(() => !document.hidden && S.layers.planes && refreshPlanes(), 15e3);
  setInterval(updateClock, 1000);
  updateClock();
}

function regionAt(lon, lat) { return S.regions.find((r) => r.containsLonLat(lon, lat)); }
function worldOf(lon, lat) { const r = regionAt(lon, lat); return r ? r.lonLatToWorld(lon, lat) : null; }
function cellAt(lon, lat) { const r = regionAt(lon, lat); return r ? r.worldToCell(...r.lonLatToWorld(lon, lat)) : null; }

function enrich(mapData) {
  const byPop = [...S.concelhos].sort((a, b) => b.pop - a.pop);
  byPop.forEach((c, i) => (c.rank = i));
  for (const c of S.concelhos) {
    c.district = S.districts[c.d];
    c.isCapital = c.tags.some((t) => t.startsWith("Capital"));
    c.cells = [];
  }
  for (const reg of S.regions) for (const cell of reg.list) if (cell.concelho && cell.territory) cell.concelho.cells.push(cell);
  for (const c of S.concelhos) {
    let cell = cellAt(c.lon, c.lat);
    if (!cell || cell.concelho !== c || cell.water) {
      // sede junto à água: usar a célula do concelho mais próxima
      let best = null;
      const w = worldOf(c.lon, c.lat);
      for (const k of c.cells) { const d = Math.hypot(k.wx - w[0], k.wy - w[1]); if (!best || d < best[0]) best = [d, k]; }
      cell = best ? best[1] : cell;
    }
    c.cell = cell;
    c.world = cell ? [cell.wx, cell.wy] : worldOf(c.lon, c.lat);
  }
  S.concelhosByPriority = [...S.concelhos].sort((a, b) => (b.isCapital - a.isCapital) || b.pop - a.pop);
  // distritos: concelhos, células, limites e estatísticas somadas
  S.concelhos.forEach((c, i) => (c.idx = i));
  for (const d of S.districts) Object.assign(d, { concelhos: [], cells: [], area: 0, s: {}, bounds: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } });
  for (const c of byPop) {
    const d = c.district;
    if (!d) continue;
    d.concelhos.push(c);
    d.area += c.area;
    for (const [k, v] of Object.entries(c.s || {})) if (typeof v === "number") d.s[k] = k === "hmax" ? Math.max(d.s[k] || 0, v) : (d.s[k] || 0) + v;
  }
  for (const reg of S.regions) for (const cell of reg.list) {
    const d = cell.territory && cell.district;
    if (!d) continue;
    d.cells.push(cell);
    const b = d.bounds, R = reg.wR;
    b.x0 = Math.min(b.x0, cell.wx - R); b.x1 = Math.max(b.x1, cell.wx + R);
    b.y0 = Math.min(b.y0, cell.wy - R); b.y1 = Math.max(b.y1, cell.wy + R);
  }
  for (const d of S.districts) {
    d.capital = d.concelhos.find((c) => c.tags.includes("Capital") || c.tags.includes("Capital regional") || c.tags.includes("Capital de distrito")) || d.concelhos[0];
  }
  S.wonders = mapData.wonders.map((w) => {
    const cell = cellAt(w.lon, w.lat);
    return { ...w, world: worldOf(w.lon, w.lat), conc: cell?.concelho || null };
  });
  // luzes noturnas: zonas urbanas e sedes
  for (const reg of S.regions) for (const cell of reg.list) {
    if (cell.foreign || cell.water) continue;
    if (cell.feature === "urban" || cell.urban >= 3) S.lights.push({ reg, wx: cell.wx, wy: cell.wy, k: Math.min(1, 0.25 + cell.urban / 9) });
  }
  for (const c of S.concelhos) if (c.cell) S.lights.push({ reg: c.cell.region, wx: c.world[0], wy: c.world[1], k: Math.min(1, Math.max(0.2, Math.log10(c.pop) / 6)) * 0.8 });
}

// ------------------------------------------------------------------ câmara
function resize() {
  map.resize();
  fx.resize(map.w, map.h);
  camDirty = true;
}

function fitView() {
  const b = { x0: -560, y0: -20, x1: 380, y1: 640 };
  const padL = map.w > 1100 ? 70 : 0, padR = map.w > 1100 ? 250 : 0;
  const availW = map.w - padL - padR - 20;
  S.cam.z = Math.min(availW / (b.x1 - b.x0), (map.h - 20) / (b.y1 - b.y0));
  S.cam.x = (b.x0 + b.x1) / 2 + (padR - padL) / 2 / S.cam.z;
  S.cam.y = (b.y0 + b.y1) / 2;
  if (map.w < 700) { S.cam.z = Math.min(map.w / 390, map.h / 640); S.cam.x = 185; S.cam.y = 315; }
  camDirty = true;
}

// Enquadra um retângulo do mundo, deixando espaço para os painéis
function fitBounds(b, maxZ = 14) {
  const wide = map.w > 900;
  const padL = wide ? 95 : 12, padR = wide ? 400 : 12, padT = wide ? 24 : 70, padB = wide ? 24 : map.h * 0.5;
  const aw = Math.max(120, map.w - padL - padR), ah = Math.max(120, map.h - padT - padB);
  const z = Math.max(0.45, Math.min(maxZ, aw / (b.x1 - b.x0), ah / (b.y1 - b.y0)));
  const to = { x: (b.x0 + b.x1) / 2 + (padR - padL) / 2 / z, y: (b.y0 + b.y1) / 2 + (padB - padT) / 2 / z, z };
  flight = { from: { ...S.cam }, to, t0: performance.now(), dur: 1100 };
  vel = null;
}

function zoomAt(sx, sy, k) {
  const cam = S.cam;
  const wx = (sx - map.w / 2) / cam.z + cam.x, wy = (sy - map.h / 2) / cam.z + cam.y;
  cam.z = Math.max(0.45, Math.min(60, cam.z * k));
  cam.x = wx - (sx - map.w / 2) / cam.z;
  cam.y = wy - (sy - map.h / 2) / cam.z;
  camDirty = true;
}

let flight = null;
function flyTo(world, z) {
  if (!world) return;
  const from = { ...S.cam }, to = { x: world[0], y: world[1], z: z || Math.max(S.cam.z, 4) };
  flight = { from, to, t0: performance.now(), dur: 900 };
}

let vel = null;
let hoverAt = null, doHover = null, miniT = 0;
// O ciclo pede sempre o próximo quadro primeiro: um erro num quadro nunca pode parar o mapa.
function loop(t) {
  requestAnimationFrame(loop);
  try { frame(t); } catch (e) { reportOnce("quadro", e); }
}
function frame(t) {
  const cam = S.cam;
  if (flight) {
    const p = Math.min(1, (t - flight.t0) / flight.dur), e = p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
    cam.x = flight.from.x + (flight.to.x - flight.from.x) * e;
    cam.y = flight.from.y + (flight.to.y - flight.from.y) * e;
    cam.z = flight.from.z * Math.pow(flight.to.z / flight.from.z, e);
    camDirty = true;
    if (p >= 1) flight = null;
  } else if (vel && (Math.abs(vel.x) + Math.abs(vel.y) > 0.02)) {
    cam.x -= vel.x / cam.z; cam.y -= vel.y / cam.z;
    vel.x *= 0.9; vel.y *= 0.9;
    camDirty = true;
  }
  const fp = S.selectedPlane;
  if (fp?.follow && fp.last) { cam.x += (fp.last.wx - cam.x) * 0.08; cam.y += (fp.last.wy - cam.y) * 0.08; camDirty = true; }

  const camMoved = camDirty;
  if (camDirty || map.pending) {
    const more = map.draw(cam);
    if (camDirty) banners.layout(cam, map.w, map.h);
    camDirty = false;
    if (more) map.pending = 1;
  }
  if (hoverAt && doHover) { const h = hoverAt; hoverAt = null; doHover(h); }
  fx.draw(cam, t);
  // minimapa: só quando a câmara mexe, ou duas vezes por segundo (aviões, seleção)
  if (minimap && (camMoved || t - miniT > 500)) { minimap.draw(cam, map.w, map.h); miniT = t; }
}

// ------------------------------------------------------------------ interação
function cellAtScreen(sx, sy) {
  const wx = (sx - map.w / 2) / S.cam.z + S.cam.x, wy = (sy - map.h / 2) / S.cam.z + S.cam.y;
  for (const reg of S.regions) if (reg.containsWorld(wx, wy)) { const c = reg.worldToCell(wx, wy); if (c) return c; }
  return null;
}
function planeAtScreen(sx, sy) {
  let best = null;
  for (const p of S.planes) {
    if (!p.screen) continue;
    const d = Math.hypot(p.screen[0] - sx, p.screen[1] - sy);
    if (d < 14 && (!best || d < best[0])) best = [d, p];
  }
  return best?.[1];
}

function bindUI() {
  const canvas = $("#fx").parentElement.querySelector("#map");
  const stage = $("#stage");
  const tip = $("#tooltip");
  window.addEventListener("resize", () => { resize(); });
  document.addEventListener("fullscreenchange", () => { resize(); setTimeout(resize, 250); });
  if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(stage);

  // duplo clique: aproximar (Shift: afastar), suavemente, mantendo o ponto debaixo do rato
  canvas.addEventListener("dblclick", (e) => {
    const z = Math.max(0.45, Math.min(60, S.cam.z * (e.shiftKey ? 0.5 : 2.2)));
    const wx = (e.offsetX - map.w / 2) / S.cam.z + S.cam.x, wy = (e.offsetY - map.h / 2) / S.cam.z + S.cam.y;
    flight = { from: { ...S.cam }, to: { x: wx - (e.offsetX - map.w / 2) / z, y: wy - (e.offsetY - map.h / 2) / z, z }, t0: performance.now(), dur: 450 };
  });

  $("#distbtn").addEventListener("click", (e) => { e.stopPropagation(); toggleDistrictMenu(); });
  $("#distmenu").addEventListener("click", (e) => { const b = e.target.closest("button[data-iso]"); if (b) goDistrict(b.dataset.iso); });
  document.addEventListener("click", (e) => { if (!e.target.closest("#distmenu, #distbtn")) $("#distmenu").hidden = true; });
  $("#fullscreen").addEventListener("click", toggleFullscreen);

  stage.addEventListener("wheel", (e) => {
    if (e.target.closest(".panel, .banner")) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0016));
    hoverAt = [e.clientX - r.left, e.clientY - r.top];
    flight = null;
  }, { passive: false });

  const pointers = new Map();
  let drag = null, pinch = null, moved = false, lastMove = null;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    moved = false; flight = null; vel = null;
    if (pointers.size === 1) drag = { x: e.offsetX, y: e.offsetY, cx: S.cam.x, cy: S.cam.y };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: S.cam.z };
      drag = null;
    }
    lastMove = { x: e.offsetX, y: e.offsetY, t: performance.now() };
    canvas.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (pinch.z * Math.hypot(a[0] - b[0], a[1] - b[1])) / pinch.d / S.cam.z);
      moved = true;
      return;
    }
    if (drag) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      S.cam.x = drag.cx - dx / S.cam.z;
      S.cam.y = drag.cy - dy / S.cam.z;
      const now = performance.now();
      if (lastMove) vel = { x: ((e.offsetX - lastMove.x) * 16) / Math.max(8, now - lastMove.t), y: ((e.offsetY - lastMove.y) * 16) / Math.max(8, now - lastMove.t) };
      lastMove = { x: e.offsetX, y: e.offsetY, t: now };
      camDirty = true;
      hideTip();
      if (S.selectedPlane) S.selectedPlane.follow = false;
      return;
    }
    // passar o rato: tratado uma vez por quadro (ratos de 1000 Hz geram muitos eventos)
    hoverAt = [e.offsetX, e.offsetY];
  });
  let tipFor = null, tipH = 0, cursor = "";
  const setCursor = (v) => { if (v !== cursor) { canvas.style.cursor = v; cursor = v; } };
  const hideTip = () => { if (!tip.hidden) tip.hidden = true; tipFor = null; };
  doHover = ([x, y]) => {
    const p = planeAtScreen(x, y);
    if (p) {
      S.hoverCell = null;
      if (tipFor !== p) {
        tip.innerHTML = `<b>✈️ ${esc(p.flight || p.hex)}</b><br>${p.alt == null ? "" : Math.round(p.alt).toLocaleString("pt-PT") + " m · "}${Math.round((p.gs || 0) * 1.852)} km/h<br><span class="dim">${esc(p.type || "")} ${esc(p.reg || "")}</span>`;
        tipFor = p; tip.hidden = false; tipH = tip.offsetHeight;
      }
      placeTip(x, y);
      setCursor("pointer");
      return;
    }
    setCursor("");
    const c = cellAtScreen(x, y);
    S.hoverCell = c;
    if (!c) { hideTip(); return; }
    // o conteúdo só muda quando se muda de hexágono
    if (tipFor !== c) { tip.innerHTML = tooltipHtml(S, c); tipFor = c; tip.hidden = false; tipH = tip.offsetHeight; }
    placeTip(x, y);
  };
  const placeTip = (x, y) => {
    if (tip.hidden) tip.hidden = false;
    tip.style.transform = `translate(${Math.min(x + 16, map.w - 280)}px, ${Math.min(y + 16, map.h - tipH - 10)}px)`;
  };
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) {
      canvas.classList.remove("dragging");
      if (drag && !moved) { vel = null; clickMap(e); }
      else if (vel && performance.now() - (lastMove?.t || 0) > 80) vel = null;
      drag = null;
    }
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("pointerleave", () => { hoverAt = null; hideTip(); S.hoverCell = null; });

  // camadas
  document.querySelectorAll("#layers input[data-layer]").forEach((inp) => {
    inp.checked = !!S.layers[inp.dataset.layer];
    inp.addEventListener("change", () => {
      const k = inp.dataset.layer;
      S.layers[k] = inp.checked;
      if (["borders", "grid", "rivers", "roads", "rail", "resources", "warnings", "fog"].includes(k)) map.invalidate();
      if (k === "planes" && inp.checked) refreshPlanes();
      banners.updateLive();
      camDirty = true;
    });
  });
  for (const id of ["layers", "events"]) {
    const p = $("#" + id);
    p.querySelector("h2").addEventListener("click", () => p.classList.toggle("collapsed"));
    if (map.w < 900) p.classList.add("collapsed");
  }
  $("#refresh").addEventListener("click", refreshAll);
  $("#city .close").addEventListener("click", closePanel);
  $("#unit .close").addEventListener("click", () => { $("#unit").hidden = true; if (S.selectedPlane) S.selectedPlane.follow = false; S.selectedPlane = null; });
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.key === "Escape") {
      $("#unit").hidden = true; S.selectedPlane = null;
      if (!$("#distmenu").hidden) $("#distmenu").hidden = true;
      else if (S.panel?.kind === "concelho" && S.focus) openDistrict(S.focus.d, false);
      else closePanel();
    }
    if (e.key === "d" || e.key === "D") toggleDistrictMenu();
    if (e.key === "f" || e.key === "F") toggleFullscreen();
    if (e.key === "]" || e.key === "PageDown") cycleDistrict(1);
    if (e.key === "[" || e.key === "PageUp") cycleDistrict(-1);
    if (e.key === "+" || e.key === "=") zoomAt(map.w / 2, map.h / 2, 1.3);
    if (e.key === "-") zoomAt(map.w / 2, map.h / 2, 0.77);
    if (e.key === "0") { closePanel(); fitView(); }
    if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
    const pan = 80 / S.cam.z;
    if (e.key === "ArrowLeft") { S.cam.x -= pan; camDirty = true; }
    if (e.key === "ArrowRight") { S.cam.x += pan; camDirty = true; }
    if (e.key === "ArrowUp") { S.cam.y -= pan; camDirty = true; }
    if (e.key === "ArrowDown") { S.cam.y += pan; camDirty = true; }
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= LENSES.length) setLens(LENSES[n - 1]);
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - (S.live.updated || 0) > 5 * 60e3) refreshAll(); });
}

function toggleDistrictMenu() {
  const m = $("#distmenu");
  if (m.hidden) m.innerHTML = districtMenuHtml(S);
  m.hidden = !m.hidden;
}
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

function clickMap(e) {
  const p = planeAtScreen(e.offsetX, e.offsetY);
  if (p) return selectPlane(p);
  const c = cellAtScreen(e.offsetX, e.offsetY);
  if (c && c.concelho && c.territory) openConcelho(c.concelho, false);
  else closePanel();
}

function setFocus(d) {
  if (!d) { S.focus = null; camDirty = true; return; }
  if (S.focus?.d === d) return;
  if (!d.rings) d.rings = chainRings(boundarySegs(S.regions, (c) => c.district === d && c.territory));
  S.focus = { d, rings: d.rings, color: DISTRICT_COLORS[d.iso] || "#f2c94c", t0: performance.now() };
  camDirty = true;
}

function openDistrict(d, fly = true) {
  if (!d) return;
  setFocus(d);
  S.selection = null;
  S.panel = { kind: "district", d };
  const body = $("#citybody");
  body.innerHTML = districtHtml(S, d);
  $("#city").hidden = false;
  $("#city").scrollTop = 0;
  body.querySelector(".dlist").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-c]");
    if (li) openConcelho(S.concelhos[+li.dataset.c]);
  });
  body.querySelector(".clink")?.addEventListener("click", (e) => { e.preventDefault(); openConcelho(d.capital); });
  body.querySelectorAll(".dnav button").forEach((b) => b.addEventListener("click", () => goDistrict(b.dataset.go)));
  if (d.capital) fillConcelhoLive(S, d.capital, DEMO, () => S.panel?.kind === "district" && S.panel.d === d);
  if (fly) fitBounds(d.bounds, d.iso >= "PT-20" ? 14 : 11);
  $("#distmenu").hidden = true;
  camDirty = true;
}
function goDistrict(iso) {
  if (iso === "PT") {
    closePanel();
    const from = { ...S.cam };
    fitView();
    flight = { from, to: { ...S.cam }, t0: performance.now(), dur: 1100 };
    Object.assign(S.cam, from);
    $("#distmenu").hidden = true;
    return;
  }
  openDistrict(S.districts.find((d) => d.iso === iso));
}
function cycleDistrict(step) {
  const cur = S.focus?.d || S.panel?.d;
  const i = cur ? S.districts.indexOf(cur) : -1;
  openDistrict(S.districts[(i + step + S.districts.length) % S.districts.length]);
}
function closePanel() { closeConcelho(); setFocus(null); S.panel = null; }

function openConcelho(c, fly = true) {
  S.selection = { conc: c, segs: outlineOf(S.regions, c) };
  if (S.focus && c.district && S.focus.d !== c.district) setFocus(c.district);
  S.panel = { kind: "concelho", c };
  $("#citybody").innerHTML = concelhoHtml(S, c);
  $("#city").hidden = false;
  $("#city").scrollTop = 0;
  $("#citybody .dlink")?.addEventListener("click", (e) => { e.preventDefault(); openDistrict(c.district); });
  fillConcelhoLive(S, c, DEMO);
  if (fly && c.world) flyTo(c.world, Math.max(S.cam.z, c.cell?.region.place.s !== 1 ? 9 : Math.min(9, 4 + 30000 / Math.max(800, c.area * 60))));
  camDirty = true;
}
function closeConcelho() { $("#city").hidden = true; S.selection = null; S.panel = null; camDirty = true; }

function selectPlane(p) {
  S.selectedPlane = p;
  const box = $("#unit");
  const render = () => {
    $("#unitbody").innerHTML = planeHtml(p);
    $("#follow").addEventListener("click", () => { p.follow = !p.follow; render(); });
  };
  render();
  box.hidden = false;
}

// ------------------------------------------------------------------ lentes
function buildLensBar() {
  const bar = $("#lensbar");
  bar.innerHTML = LENSES.map((l, i) => `<button data-i="${i}" title="${l.name} (tecla ${i + 1})"><span>${l.icon}</span><small>${l.name}</small></button>`).join("");
  bar.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => setLens(LENSES[+b.dataset.i])));
  setLens(S.lens);
}
function setLens(l) {
  S.lens = l;
  document.querySelectorAll("#lensbar button").forEach((b) => b.classList.toggle("on", LENSES[+b.dataset.i] === l));
  const lg = $("#lenslegend");
  if (l.legend) {
    lg.hidden = false;
    lg.innerHTML = `<b>${l.icon} ${l.name}</b>` + l.legend().map(([t, c]) => `<div><i style="background:${c}"></i>${esc(t)}</div>`).join("") + (l.live && !S.weather?.ready ? `<div class="dim">sem dados meteorológicos</div>` : "");
  } else lg.hidden = true;
  map.invalidate();
  camDirty = true;
}

// ------------------------------------------------------------------ dados ao vivo
class Plane {
  constructor(d) { this.update(d); }
  update(d) {
    if (this.last) this.blend = { from: { ...this.last }, t0: Date.now() };
    Object.assign(this, d);
    this.t0 = Date.now() - (d.seenPos || 0) * 1000;
    this.reg = regionAt(d.lon, d.lat) || S.regions[0];
  }
  posAt(now) {
    const dt = Math.min(DEMO ? 1e9 : 90, (now - this.t0) / 1000);
    const dist = ((this.gs || 0) * 1.852 * dt) / 3600;
    const a = ((this.track || 0) * Math.PI) / 180;
    const lat = this.lat + (dist * Math.cos(a)) / 111.2;
    const lon = this.lon + (dist * Math.sin(a)) / (111.2 * Math.cos((lat * Math.PI) / 180));
    let [wx, wy] = this.reg.lonLatToWorld(lon, lat);
    if (this.blend) {
      const k = Math.min(1, (now - this.blend.t0) / 1500);
      wx = this.blend.from.wx + (wx - this.blend.from.wx) * k;
      wy = this.blend.from.wy + (wy - this.blend.from.wy) * k;
      if (k >= 1) this.blend = null;
    }
    this.last = { wx, wy, lat, lon };
    return this.last;
  }
}

function applyPlanes(list) {
  const old = new Map(S.planes.map((p) => [p.hex, p]));
  S.planes = list.filter((d) => regionAt(d.lon, d.lat)).map((d) => {
    const p = old.get(d.hex);
    if (p) { p.update(d); return p; }
    return new Plane(d);
  });
  if (S.selectedPlane && !S.planes.includes(S.selectedPlane)) { S.selectedPlane = null; $("#unit").hidden = true; }
  setRes("planes", S.planes.length);
}

let demoCache = null;
async function refreshPlanes() {
  if (DEMO) {
    demoCache ||= live.demoData();
    if (!S.planes.length) applyPlanes(demoCache.planes.list);
    else for (const p of S.planes) { // continuar o voo
      const pos = p.last || p.posAt(Date.now());
      if (!p.reg.containsWorld(pos.wx, pos.wy)) p.track = (p.track + 180) % 360;
      Object.assign(p, { lat: pos.lat, lon: pos.lon, t0: Date.now() });
    }
    S.live.planeSrc = "demo";
    return;
  }
  try {
    const r = await live.loadPlanes();
    applyPlanes(r.list);
    S.live.planeSrc = r.src;
    delete S.live.errors.planes;
  } catch (e) {
    S.live.errors.planes = e.message;
  }
  updateStatus();
}

async function refreshWeather() {
  try {
    const grid = DEMO ? (demoCache ||= live.demoData()).grid : await live.loadWeatherGrid();
    S.weather = new live.WeatherField(grid);
    delete S.live.errors.weather;
  } catch (e) { S.live.errors.weather = e.message; }
  // temperatura média (pontos do continente)
  const temps = S.weather?.points.filter((p) => p.lon > -10).map((p) => p.cur.temperature_2m) || [];
  setRes("temp", temps.length ? (temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1) + "°" : "—");
  if (S.lens.live) map.invalidate();
  banners.updateLive();
  camDirty = true;
  // qualidade do ar nas capitais
  try {
    const caps = S.concelhos.filter((c) => c.isCapital);
    const air = DEMO ? (demoCache ||= live.demoData()).air(caps.length) : await live.loadAir(caps);
    const vals = air.map((a) => a?.european_aqi).filter((v) => v != null);
    const worst = vals.length ? Math.max(...vals) : null;
    setRes("aqi", worst != null ? `${worst} · ${live.aqiInfo(worst)[0]}` : "—", worst > 60);
    delete S.live.errors.air;
  } catch (e) { S.live.errors.air = e.message; }
  updateStatus();
}

let firstEvents = true;
async function refreshEvents() {
  const L = S.live;
  const prevFires = new Set((L.fires || []).map((f) => f.id)), prevQuakes = new Set((L.quakes || []).map((q) => q.time + ":" + q.mag));
  if (DEMO) {
    const d = (demoCache ||= live.demoData());
    Object.assign(L, { warnings: d.warnings, quakes: d.quakes.list, quakeSrc: "demo", fires: d.fires });
  } else {
    const jobs = { warnings: live.loadWarnings(), quakes: live.loadQuakes(), fires: live.loadFires() };
    const keys = Object.keys(jobs);
    (await Promise.allSettled(Object.values(jobs))).forEach((r, i) => {
      const k = keys[i];
      if (r.status === "fulfilled") {
        if (k === "quakes") { L.quakes = r.value.list; L.quakeSrc = r.value.src; } else L[k] = r.value;
        delete L.errors[k];
      } else L.errors[k] = r.reason?.message || String(r.reason);
    });
  }
  const sig = JSON.stringify(L.warnings?.map((w) => w.area + w.level + (w.start <= Date.now())) || []);
  L.warnByIso = L.warnings ? live.warningsByIso(L.warnings) : null;
  if (sig !== L.warnSig) { L.warnSig = sig; map.invalidate(); }
  for (const q of L.quakes || []) { q.world = worldOf(q.lon, q.lat); q.phase = Math.random(); }
  for (const f of L.fires || []) { f.world = worldOf(f.lon, f.lat); f.cell = cellAt(f.lon, f.lat); f.phase = Math.random(); }
  L.updated = Date.now();
  // notificações de novidades
  if (!firstEvents) {
    for (const f of L.fires || []) if (!prevFires.has(f.id)) toast("🔥", `Novo incêndio em <b>${esc(f.concelho || f.district)}</b><br><small>${esc(f.nature)}</small>`, () => flyTo(f.world, 8));
    for (const q of L.quakes || []) if (!prevQuakes.has(q.time + ":" + q.mag)) toast("〰️", `Sismo <b>M${q.mag.toFixed(1)}</b><br><small>${esc(q.place)}</small>`, () => flyTo(q.world, 6));
  } else if (L.fires?.length || L.quakes?.length || Object.keys(L.warnByIso || {}).length) {
    const n = (L.fires?.length || 0);
    toast("📜", `Bem-vindo ao reino.<br><small>${n} incêndio(s) ativo(s), ${L.quakes?.length || 0} sismo(s) em 48 h, avisos em ${Object.keys(L.warnByIso || {}).length} distrito(s).</small>`);
  }
  firstEvents = false;
  setRes("fires", L.fires ? L.fires.length : "—", L.fires?.length > 0);
  const active = L.warnings ? L.warnings.filter((w) => w.start <= Date.now()) : null;
  setRes("warn", active ? active.length : "—", active?.some((w) => w.level !== "yellow"));
  setRes("quake", L.quakes ? L.quakes.length : "—", L.quakes?.some((q) => q.mag >= 3.5));
  renderEvents();
  banners.updateLive();
  updateStatus();
  camDirty = true;
}

async function refreshAll() {
  $("#refresh").classList.add("spin");
  await Promise.allSettled([refreshEvents(), refreshWeather(), S.layers.planes ? refreshPlanes() : null]);
  $("#refresh").classList.remove("spin");
}

function renderEvents() {
  const ol = $("#eventlist");
  const items = eventsList(S);
  ol.innerHTML = "";
  if (!items.length) ol.innerHTML = `<li class="muted">${Object.keys(S.live.errors).length ? "Sem eventos (algumas fontes indisponíveis)." : "Tudo calmo no reino: sem avisos, incêndios ou sismos."}</li>`;
  for (const it of items.slice(0, 40)) {
    const li = document.createElement("li");
    li.dataset.icon = it.icon;
    li.innerHTML = it.html;
    if (it.d) li.addEventListener("click", () => openDistrict(it.d));
    else if (it.go) li.addEventListener("click", () => flyTo(it.go, 7));
    ol.appendChild(li);
  }
  $("#events h2 .count").textContent = items.length ? `(${items.length})` : "";
}

function setRes(k, v, alert) {
  const li = document.querySelector(`#resources li[data-k="${k}"]`);
  if (!li) return;
  li.querySelector("b").textContent = v;
  li.classList.toggle("alert", !!alert);
}

function status(t) { $("#status").textContent = t; }
function updateStatus() {
  const names = { weather: "meteorologia", air: "qualidade do ar", warnings: "avisos IPMA", quakes: "sismos", fires: "incêndios", planes: "aviões" };
  const failed = Object.keys(S.live.errors).map((k) => names[k]).filter(Boolean);
  let txt = DEMO ? "⚠ MODO DEMONSTRAÇÃO — dados ao vivo fictícios · " : "";
  if (S.live.updated) txt += `Atualizado às ${new Date(S.live.updated).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })}`;
  if (!DEMO && S.live.planeSrc) txt += ` · aviões: ${S.live.planeSrc}`;
  if (!DEMO && live.hasProxy()) txt += live.proxyKind() === "nuvem" ? " · via proxy na nuvem" : " · via servidor local";
  if (failed.length >= 5) txt += " · sem ligação às fontes (experimenta ?demo=1)";
  else if (failed.length) txt += ` · indisponível: ${failed.join(", ")} (passa o rato para ver porquê)`;
  status(txt);
  const why = Object.entries(S.live.errors).map(([k, m]) => `${names[k] || k}: ${m}`);
  const blocked = /bloqueio do navegador|HTTP 403/.test(why.filter((w) => !w.startsWith(names.fires)).join(" "));
  $("#status").title = why.join("\n") + (blocked && !live.hasProxy()
    ? "\n\nO navegador está a bloquear os aviões. É preciso um proxy:\n  no GitHub Pages: o Cloudflare Worker (tools/cloudflare-worker.js; endereço em js/config.js) — ver README\n  no teu computador: iniciar-mapa.bat (Windows) ou python3 tools/servidor.py"
    : "");
  for (const w of why) if (!updateStatus.seen?.has(w)) { (updateStatus.seen ||= new Set()).add(w); console.warn("[fonte indisponível]", w); }
}

function updateClock() {
  const d = S.now();
  $("#clock").textContent = d.toLocaleString("pt-PT", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (Date.now() - (updateClock.t || 0) > 5000) {
    updateClock.t = Date.now();
    const { rise, set } = sunTimes(d, 38.72, -9.14);
    const night = S.regions[0]?.night ?? 0;
    const hm = (t) => (t ? t.toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) : "—");
    $("#sun").innerHTML = `${night > 0.5 ? "🌙" : night > 0.05 ? "🌇" : "☀️"} <small>${hm(rise)}–${hm(set)}</small>`;
    updateClock.sun = true;
  }
}

boot().catch((e) => {
  console.error(e);
  status("Erro ao carregar o mapa: " + e.message);
});
