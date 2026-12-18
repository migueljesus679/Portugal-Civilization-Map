#!/usr/bin/env python3
"""Gera os dados do mapa a partir de fontes abertas reais.

Saídas:
  data/map.json        grelha hexagonal (terreno, altitude, cobertura, concelho, recursos)
  data/concelhos.json  308 concelhos: sede, população, área, estatísticas
  data/vectors.json    rios, autoestradas/IP e ferrovia

Fontes:
  - Overture Maps (OpenStreetMap e outros, ODbL/CDLA) via tools/fetch_overture.py
  - ESA WorldCover 10 m 2021 v200 (CC BY 4.0), lido por COG overviews
  - AWS Terrain Tiles (Terrarium) para altitude
  - Lista curada: Património Mundial da UNESCO e principais portos (tools/curated.json)

Requisitos: pip install numpy pillow shapely rasterio pyarrow pandas pyproj
Uso: python3 tools/fetch_overture.py && python3 tools/build_data.py
"""
import io
import json
import math
import os
import sys
import urllib.request
from collections import Counter, defaultdict

import numpy as np
import pyarrow.parquet as pq
import shapely
from PIL import Image
from pyproj import Geod
from shapely import STRtree
from shapely.geometry import LineString, MultiLineString, Point
from shapely.ops import linemerge

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("PTMAP_CACHE", os.path.join(ROOT, ".cache"))
OV = os.path.join(CACHE, "overture")
os.makedirs(CACHE, exist_ok=True)
SQ3 = math.sqrt(3)
GEOD = Geod(ellps="WGS84")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


REGIONS = [
    dict(id="continente", name="Portugal Continental", bbox=(-10.0, 36.75, -5.85, 42.35), R=2.0, z=10),
    dict(id="madeira", name="Madeira", bbox=(-17.35, 32.35, -16.15, 33.15), R=0.75, z=12),
    dict(id="acores", name="Açores", bbox=(-31.4, 36.85, -24.95, 39.85), R=1.1, z=11),
]

DISTRICT_ISO = {
    "Aveiro": "PT-01", "Beja": "PT-02", "Braga": "PT-03", "Bragança": "PT-04", "Castelo Branco": "PT-05",
    "Coimbra": "PT-06", "Évora": "PT-07", "Faro": "PT-08", "Guarda": "PT-09", "Leiria": "PT-10",
    "Lisboa": "PT-11", "Portalegre": "PT-12", "Porto": "PT-13", "Santarém": "PT-14", "Setúbal": "PT-15",
    "Viana do Castelo": "PT-16", "Vila Real": "PT-17", "Viseu": "PT-18", "Açores": "PT-20", "Madeira": "PT-30",
}
DISTRICT_LABEL = {"Açores": "Região Autónoma dos Açores", "Madeira": "Região Autónoma da Madeira"}
DISTRICT_CAPITAL = {
    "PT-01": "Aveiro", "PT-02": "Beja", "PT-03": "Braga", "PT-04": "Bragança", "PT-05": "Castelo Branco",
    "PT-06": "Coimbra", "PT-07": "Évora", "PT-08": "Faro", "PT-09": "Guarda", "PT-10": "Leiria",
    "PT-11": "Lisboa", "PT-12": "Portalegre", "PT-13": "Porto", "PT-14": "Santarém", "PT-15": "Setúbal",
    "PT-16": "Viana do Castelo", "PT-17": "Vila Real", "PT-18": "Viseu", "PT-20": "Ponta Delgada", "PT-30": "Funchal",
}

# códigos (ordem = índice guardado no JSON)
TERRAIN = ["ocean", "coast", "lake", "flat", "hills", "mountain"]
FEATURE = ["", "forest", "shrub", "grass", "crop", "urban", "bare", "wetland", "snow",
           "vineyard", "orchard", "salt", "greenhouse", "quarry", "montado"]
RESOURCE = ["", "wonder", "airport", "port", "dam", "mine", "castle", "wind", "solar", "university"]
WC = {10: "forest", 20: "shrub", 30: "grass", 40: "crop", 50: "urban", 60: "bare", 70: "snow",
      80: "water", 90: "wetland", 95: "wetland", 100: "grass", 0: "water"}


# ---------------------------------------------------------------------------- utilidades raster
def fetch(url, path):
    if not os.path.exists(path):
        with urllib.request.urlopen(url, timeout=60) as r:
            data = r.read()
        with open(path, "wb") as f:
            f.write(data)
    with open(path, "rb") as f:
        return f.read()


class LandCover:
    DEC = 24  # 10 m × 24 ≈ 240 m

    def __init__(self):
        self.tiles = {}

    def tile(self, lat0, lon0):
        key = (lat0, lon0)
        if key in self.tiles:
            return self.tiles[key]
        ns = f"N{lat0:02d}" if lat0 >= 0 else f"S{-lat0:02d}"
        ew = f"W{-lon0:03d}" if lon0 < 0 else f"E{lon0:03d}"
        name = f"ESA_WorldCover_10m_2021_v200_{ns}{ew}_Map"
        cpath = os.path.join(CACHE, name + f"_d{self.DEC}.npy")
        if os.path.exists(cpath):
            arr = np.load(cpath)
        else:
            import rasterio
            url = f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/{name}.tif"
            log("  ler", name)
            try:
                with rasterio.open(url) as s:
                    arr = s.read(1, out_shape=(s.height // self.DEC, s.width // self.DEC))
            except Exception as e:
                log("   (sem tile)", e)
                arr = np.zeros((1, 1), dtype=np.uint8)
            np.save(cpath, arr)
        self.tiles[key] = arr
        return arr

    def lookup(self, lon, lat):
        out = np.zeros(lon.shape, dtype=np.uint8)
        lat0 = (np.floor(lat / 3) * 3).astype(int)
        lon0 = (np.floor(lon / 3) * 3).astype(int)
        for la, lo in set(zip(lat0.tolist(), lon0.tolist())):
            m = (lat0 == la) & (lon0 == lo)
            a = self.tile(la, lo)
            if a.shape == (1, 1):
                continue
            h, w = a.shape
            x = np.clip(((lon[m] - lo) / 3 * w).astype(int), 0, w - 1)
            y = np.clip(((la + 3 - lat[m]) / 3 * h).astype(int), 0, h - 1)
            out[m] = a[y, x]
        return out


class Elevation:
    def __init__(self, z):
        self.z = z
        self.tiles = {}

    def tile(self, x, y):
        if (x, y) not in self.tiles:
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{self.z}/{x}/{y}.png"
            raw = fetch(url, os.path.join(CACHE, f"terr_{self.z}_{x}_{y}.png"))
            a = np.asarray(Image.open(io.BytesIO(raw)).convert("RGB")).astype(np.float32)
            self.tiles[(x, y)] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        return self.tiles[(x, y)]

    def lookup(self, lon, lat):
        n = 2 ** self.z
        fx = (lon + 180) / 360 * n
        lr = np.radians(lat)
        fy = (1 - np.log(np.tan(lr) + 1 / np.cos(lr)) / math.pi) / 2 * n
        tx, ty = fx.astype(int), fy.astype(int)
        px = np.clip(((fx - tx) * 256).astype(int), 0, 255)
        py = np.clip(((fy - ty) * 256).astype(int), 0, 255)
        out = np.zeros(lon.shape, dtype=np.float32)
        keys = tx.astype(np.int64) * 100000 + ty
        for k in np.unique(keys):
            m = keys == k
            t = self.tile(int(k // 100000), int(k % 100000))
            out[m] = t[py[m], px[m]]
        return out


# ---------------------------------------------------------------------------- Overture
def read(name, **kw):
    path = os.path.join(OV, name + ".parquet")
    if not os.path.exists(path):
        sys.exit(f"Falta {path}: corre primeiro tools/fetch_overture.py")
    df = pq.read_table(path, **kw).to_pandas()
    df["geom"] = shapely.from_wkb(df["geometry"].values)
    return df


def pname(n):
    if n is None or (isinstance(n, float) and math.isnan(n)):
        return None
    return n.get("primary")


def tag(tags, k):
    if tags is None:
        return None
    try:
        return dict(tags).get(k)
    except Exception:
        return None


def geod_area_km2(g):
    try:
        a, _ = GEOD.geometry_area_perimeter(g)
        return abs(a) / 1e6
    except Exception:
        return 0.0


def geod_len_km(g):
    try:
        return GEOD.geometry_length(g) / 1000
    except Exception:
        return 0.0


# ---------------------------------------------------------------------------- grelha
def offsets(R):
    offs = [(0.0, 0.0)]
    for ring, rr in ((6, 0.33), (12, 0.62), (18, 0.88)):
        for i in range(ring):
            a = 2 * math.pi * (i + 0.5 * (ring == 12)) / ring
            offs.append((math.cos(a) * rr * R * 0.866, math.sin(a) * rr * R * 0.866))
    return np.array(offs)


def dilate(mask, steps):
    """Dilatação hexagonal (offset odd-r) de uma máscara booleana [rows, cols]."""
    out = mask.copy()
    rows, cols = mask.shape
    odd = (np.arange(rows) % 2 == 1)[:, None]
    for _ in range(steps):
        m = out.copy()
        sh = np.zeros_like(m)
        # E / W
        sh[:, 1:] |= out[:, :-1]
        sh[:, :-1] |= out[:, 1:]
        # linhas acima/abaixo: vizinhos dependem da paridade da linha destino
        up = np.zeros_like(m)
        up[1:, :] = out[:-1, :]  # célula (c, r-1)
        dn = np.zeros_like(m)
        dn[:-1, :] = out[1:, :]
        upl = np.zeros_like(m); upl[1:, 1:] = out[:-1, :-1]   # (c-1, r-1)
        upr = np.zeros_like(m); upr[1:, :-1] = out[:-1, 1:]   # (c+1, r-1)
        dnl = np.zeros_like(m); dnl[:-1, 1:] = out[1:, :-1]
        dnr = np.zeros_like(m); dnr[:-1, :-1] = out[1:, 1:]
        sh |= up | dn
        sh |= np.where(odd, upr | dnr, upl | dnl)
        out = m | sh
    return out


def build_region(reg, ctx):
    lon_min, lat_min, lon_max, lat_max = reg["bbox"]
    R = reg["R"]
    kx = 111.32 * math.cos(math.radians((lat_min + lat_max) / 2))
    ky = 110.57
    cols = int((lon_max - lon_min) * kx / (SQ3 * R)) + 1
    rows = int((lat_max - lat_min) * ky / (1.5 * R)) + 1
    log(f"Região {reg['id']}: {cols}×{rows} hexágonos (R={R} km)")
    rr, cc = np.mgrid[0:rows, 0:cols]
    cx = SQ3 * R * (cc + 0.5 * (rr & 1))
    cy = 1.5 * R * rr
    offs = offsets(R)
    S = len(offs)
    sx = cx[..., None] + offs[:, 0]
    sy = cy[..., None] + offs[:, 1]
    slon = lon_min + sx / kx
    slat = lat_max - sy / ky

    wc = ctx["lc"].lookup(slon.ravel(), slat.ravel()).reshape(rows, cols, S)
    land_s = (wc != 0) & (wc != 80)
    land_n = land_s.sum(-1)
    island = land_n * 2 >= S
    keep = dilate(island, 3)
    idx = np.argwhere(keep)  # (row, col)
    N = len(idx)
    r_k, c_k = idx[:, 0], idx[:, 1]
    lon_c = lon_min + cx[r_k, c_k] / kx
    lat_c = lat_max - cy[r_k, c_k] / ky
    s_lon = slon[r_k, c_k]  # N×S
    s_lat = slat[r_k, c_k]
    wc_k = wc[r_k, c_k]
    land_k = land_s[r_k, c_k]
    is_land = island[r_k, c_k]

    # altitude: só onde há terra
    el = np.zeros((N, S), dtype=np.float32)
    m = land_k
    el[m] = ctx["elev"].setdefault(reg["z"], Elevation(reg["z"])).lookup(s_lon[m], s_lat[m])
    el = np.where(land_k, np.maximum(el, 0), np.nan)
    import warnings
    with warnings.catch_warnings(), np.errstate(all="ignore"):
        warnings.simplefilter("ignore")
        h_mean = np.nan_to_num(np.nanmean(el, 1))
        h_max = np.nan_to_num(np.nanmax(el, 1))
        h_min = np.nan_to_num(np.nanmin(el, 1))
    relief = h_max - h_min

    # concelho por amostra (STRtree de polígonos)
    pts = shapely.points(s_lon.ravel(), s_lat.ravel())
    conc = np.full(N * S, -1, dtype=np.int32)
    pi, gi = ctx["county_tree"].query(pts, predicate="within")
    conc[pi] = ctx["county_idx"][gi]
    conc = conc.reshape(N, S)
    cell_conc = np.full(N, -1, dtype=np.int32)
    in_pt = np.zeros(N)
    for i in range(N):
        v = conc[i][conc[i] >= 0]
        if len(v):
            cell_conc[i] = Counter(v.tolist()).most_common(1)[0][0]
            in_pt[i] = len(v) / S

    # uso do solo (Overture) por amostra
    lu = {}
    land_pts_mask = is_land[:, None] & np.ones((N, S), bool)
    flat_idx = np.nonzero(land_pts_mask.ravel())[0]
    for cls, tree in ctx["lu_trees"].items():
        hits = np.zeros(N * S, dtype=bool)
        if len(flat_idx):
            pi, _ = tree.query(pts[flat_idx], predicate="within")
            hits[flat_idx[np.unique(pi)]] = True
        lu[cls] = hits.reshape(N, S).sum(1) / S

    terrain = np.zeros(N, dtype=np.int8)
    feature = np.zeros(N, dtype=np.int8)
    urban = np.zeros(N, dtype=np.int8)
    trees = np.zeros(N, dtype=np.int8)
    district = np.full(N, -1, dtype=np.int8)
    foreign = np.zeros(N, dtype=np.int8)
    for i in range(N):
        if not is_land[i]:
            # água: interior se a maior parte cai dentro de concelhos portugueses
            terrain[i] = 2 if in_pt[i] > 0.6 else 0
            continue
        cls = Counter(WC.get(int(k), "grass") for k in wc_k[i][land_k[i]])
        nl = max(1, land_k[i].sum())
        fr = {k: v / nl for k, v in cls.items()}
        urban[i] = min(9, round(fr.get("urban", 0) * 9 + lu["residential"][i] * 3))
        trees[i] = min(9, round(fr.get("forest", 0) * 9))
        if fr.get("urban", 0) >= 0.25 or lu["residential"][i] >= 0.45:
            f = "urban"
        elif lu["salt_pond"][i] >= 0.18:
            f = "salt"
        elif lu["vineyard"][i] >= 0.2:
            f = "vineyard"
        elif lu["greenhouse_horticulture"][i] >= 0.2:
            f = "greenhouse"
        elif lu["quarry"][i] >= 0.18:
            f = "quarry"
        elif lu["orchard"][i] >= 0.25:
            f = "orchard"
        else:
            f = cls.most_common(1)[0][0]
            if f == "water":
                f = "wetland"
            # montado: pastagem/cultivo arborizado a sul do Tejo
            if f in ("grass", "crop") and 0.12 <= fr.get("forest", 0) and lat_c[i] < 39.4 and reg["id"] == "continente":
                f = "montado"
        feature[i] = FEATURE.index(f)
        if h_max[i] > 1150 or (h_mean[i] > 650 and relief[i] > 330) or (reg["id"] != "continente" and h_mean[i] > 700):
            terrain[i] = 5
        elif h_mean[i] > 380 or relief[i] > 170:
            terrain[i] = 4
        else:
            terrain[i] = 3
        if cell_conc[i] < 0 or in_pt[i] < 0.25:
            foreign[i] = 1
            cell_conc[i] = -1
    for i in range(N):
        if cell_conc[i] >= 0:
            district[i] = ctx["county_district"][cell_conc[i]]

    # costa: água adjacente a terra
    land_grid = np.zeros((rows, cols), bool)
    land_grid[r_k[is_land], c_k[is_land]] = True
    near = dilate(land_grid, 1)
    for i in range(N):
        if terrain[i] == 0 and near[r_k[i], c_k[i]]:
            terrain[i] = 1

    cells = dict(c=c_k.tolist(), r=r_k.tolist(), t=terrain.tolist(), f=feature.tolist(),
                 h=np.round(h_mean).astype(int).tolist(), d=district.tolist(), m=cell_conc.tolist(),
                 u=urban.tolist(), w=trees.tolist(), x=foreign.tolist(),
                 res=[0] * N, rn=[0] * N, b=[0] * N)
    return dict(id=reg["id"], name=reg["name"], R=R, cols=cols, rows=rows, lon0=lon_min, lat0=lat_max,
                kx=round(kx, 5), ky=ky, cells=cells,
                _lookup={(int(c), int(r)): i for i, (r, c) in enumerate(zip(r_k, c_k))})


def cell_of(region, lon, lat):
    lon_min, lat_max, R, kx, ky = region["lon0"], region["lat0"], region["R"], region["kx"], region["ky"]
    x, y = (lon - lon_min) * kx, (lat_max - lat) * ky
    q = ((SQ3 / 3) * x - y / 3) / R
    r = ((2 / 3) * y) / R
    cxx, czz = q, r
    cyy = -cxx - czz
    rx, ry, rz = round(cxx), round(cyy), round(czz)
    dx, dy, dz = abs(rx - cxx), abs(ry - cyy), abs(rz - czz)
    if dx > dy and dx > dz:
        rx = -ry - rz
    elif dy > dz:
        ry = -rx - rz
    else:
        rz = -rx - ry
    row = int(rz)
    col = int(rx + (row - (row & 1)) // 2)
    return region["_lookup"].get((col, row))


def find_cell(regions, lon, lat):
    for reg in regions:
        b = [r for r in REGIONS if r["id"] == reg["id"]][0]["bbox"]
        if b[0] <= lon <= b[2] and b[1] <= lat <= b[3]:
            i = cell_of(reg, lon, lat)
            if i is not None:
                return reg, i
    return None, None


# ---------------------------------------------------------------------------- vetores
def lines_of(g):
    if g is None:
        return []
    if g.geom_type == "LineString":
        return [g]
    if g.geom_type == "MultiLineString":
        return list(g.geoms)
    return []


def pack_line(g, tol):
    g = g.simplify(tol)
    out = []
    for ln in lines_of(g):
        coords = [[round(x, 4), round(y, 4)] for x, y in ln.coords]
        if len(coords) >= 2:
            out.append(coords)
    return out


def build_vectors(ctx):
    log("Vetores: rios, estradas, ferrovia")
    water = read("water")
    rv = water[water["class"] == "river"].copy()
    rv["name"] = rv["names"].map(pname)
    rv = rv[rv["geom"].map(lambda g: g is not None and g.geom_type in ("LineString", "MultiLineString"))]
    rv = rv[rv["name"].notna()]
    pt_union = ctx["pt_union_buf"]
    rivers = []
    for name, grp in rv.groupby("name"):
        merged = linemerge(MultiLineString([l for g in grp["geom"] for l in lines_of(g)]))
        merged = merged.intersection(pt_union)
        L = geod_len_km(merged)
        if L < 18:
            continue
        rivers.append(dict(n=name, len=round(L), l=pack_line(merged, 0.0015)))
    rivers.sort(key=lambda r: -r["len"])
    for r in rivers:
        r["w"] = 4 if r["n"] in ("Rio Tejo", "Rio Douro", "Rio Guadiana") else 3 if r["len"] > 120 else 3 if r["len"] > 90 else 2 if r["len"] > 45 else 1
    log(f"  {len(rivers)} rios; maiores: {[r['n'] for r in rivers[:8]]}")

    seg = read("segments")
    roads, rail = [], []
    for (sub, cls), grp in seg.groupby(["subtype", "class"]):
        geoms = [l for g in grp["geom"] for l in lines_of(g)]
        merged = linemerge(MultiLineString(geoms)).intersection(pt_union)
        packed = pack_line(merged, 0.002)
        if sub == "road":
            roads.append(dict(c=cls, l=packed))
        else:
            rail.extend(packed)
    log(f"  estradas: {sum(len(r['l']) for r in roads)} troços; ferrovia: {len(rail)} troços")
    return dict(rivers=rivers, roads=roads, rail=[dict(c="rail", l=rail)])


# ---------------------------------------------------------------------------- recursos e estatísticas
PLACE_GROUPS = {
    "food": ("restaurant", "eatery", "cafe", "coffee", "bar", "bakery", "pub", "food_court"),
    "lodging": ("hotel", "lodging", "hostel", "guest_house", "resort", "campground", "bed_and_breakfast"),
    "edu": ("school", "learning", "education", "college", "university", "kindergarten", "preschool"),
    "health": ("hospital", "health", "clinic", "pharmacy", "medical", "doctor"),
    "heritage": ("historic", "monument", "museum", "castle", "landmark", "archaeological", "palace", "memorial"),
    "beach": ("beach",),
    "worship": ("place_of_worship", "church", "religious"),
}


def group_of(cat):
    if not cat:
        return None
    for g, keys in PLACE_GROUPS.items():
        if any(k in cat for k in keys):
            return g
    return None


def main():
    lc = LandCover()
    ctx = dict(lc=lc, elev={})
    curated = json.load(open(os.path.join(ROOT, "tools", "curated.json"), encoding="utf-8"))

    # --- divisões
    log("Divisões administrativas")
    div = read("division")
    area = read("division_area")
    regions_div = div[div.subtype == "region"]
    reg_name = {r.id: pname(r.names) for r in regions_div.itertuples()}
    districts = []
    for name, iso in sorted(DISTRICT_ISO.items(), key=lambda kv: kv[1]):
        districts.append(dict(name=DISTRICT_LABEL.get(name, name), short=name, iso=iso))
    iso_index = {d["iso"]: i for i, d in enumerate(districts)}

    reg_area = area[area.subtype == "region"]
    reg_polys = []
    for r in reg_area.itertuples():
        nm = reg_name.get(r.division_id)
        if nm in DISTRICT_ISO:
            reg_polys.append((iso_index[DISTRICT_ISO[nm]], r.geom))
    reg_tree = STRtree([g for _, g in reg_polys])

    counties = div[div.subtype == "county"].reset_index(drop=True)
    carea = {}
    for r in area[area.subtype == "county"].itertuples():
        carea[r.division_id] = r.geom if r.division_id not in carea else carea[r.division_id].union(r.geom)
    localities = div[div.subtype == "locality"]
    seat_of = {}
    for loc in localities.itertuples():
        caps = loc.capital_of_divisions
        if caps is None or (isinstance(caps, float)):
            continue
        for cdiv in caps:
            if cdiv.get("subtype") == "county":
                seat_of[cdiv["division_id"]] = loc

    conc = []
    polys = []
    for i, c in enumerate(counties.itertuples()):
        g = carea[c.id]
        seat = seat_of.get(c.id)
        sp = seat.geom if seat is not None else g.representative_point()
        # distrito: região que contém a sede
        di = -1
        hits = reg_tree.query(sp, predicate="within")
        if len(hits):
            di = reg_polys[hits[0]][0]
        else:
            hits = reg_tree.query(g.representative_point(), predicate="within")
            di = reg_polys[hits[0]][0] if len(hits) else -1
        conc.append(dict(name=pname(c.names), d=di, iso=districts[di]["iso"] if di >= 0 else None,
                         seat=pname(seat.names) if seat is not None else pname(c.names),
                         lon=round(sp.x, 4), lat=round(sp.y, 4), pop=int(c.population or 0),
                         area=round(geod_area_km2(g), 1), wikidata=c.wikidata if isinstance(c.wikidata, str) else None))
        polys.append(g)
    log(f"  {len(conc)} concelhos, {sum(c['pop'] for c in conc):,} habitantes")
    ctx["county_tree"] = STRtree(polys)
    ctx["county_idx"] = np.arange(len(polys))
    ctx["county_district"] = np.array([c["d"] for c in conc])
    union = shapely.union_all(polys)
    ctx["pt_union_buf"] = union.buffer(0.01)
    for d in districts:
        d["pop"] = sum(c["pop"] for c in conc if c["iso"] == d["iso"])

    # --- uso do solo
    log("Uso do solo (Overture)")
    lu = read("land_use")
    ctx["lu_trees"] = {}
    for cls in ("vineyard", "orchard", "salt_pond", "quarry", "greenhouse_horticulture", "residential"):
        gs = [g for g in lu.loc[lu["class"] == cls, "geom"] if g is not None and g.geom_type in ("Polygon", "MultiPolygon")]
        ctx["lu_trees"][cls] = STRtree(gs)
        log(f"  {cls}: {len(gs)} polígonos")

    # --- grelha
    import pickle
    pk = os.path.join(CACHE, "regions.pkl")
    if os.environ.get("PTMAP_REUSE") and os.path.exists(pk):
        regions = pickle.load(open(pk, "rb"))
    else:
        regions = [build_region(reg, ctx) for reg in REGIONS]
        pickle.dump(regions, open(pk, "wb"))

    # --- recursos pontuais
    log("Recursos")
    infra = read("infrastructure")
    infra["name"] = infra["names"].map(pname).fillna("")
    pts = []  # (lon, lat, resource, weight, label)
    dams = []
    for r in infra.itertuples():
        g = r.geom
        if g is None:
            continue
        c = g.centroid
        cls = r._3
        if cls == "generator":
            src = tag(r.source_tags, "generator:source")
            if src == "wind":
                pts.append((c.x, c.y, "wind", 1, None))
        elif cls == "plant":
            src = tag(r.source_tags, "plant:source") or ""
            a = geod_area_km2(g) if g.geom_type in ("Polygon", "MultiPolygon") else 0
            if "solar" in src and a > 0.15:
                pts.append((c.x, c.y, "solar", a, r.name))
        elif cls == "dam":
            # barragens com nome e com albufeira grande (ver abaixo)
            if r.name.startswith("Barragem"):
                dams.append((g, r.name))
        elif cls in ("international_airport", "regional_airport", "airport", "military_airport"):
            if r.name and ("Aeroporto" in r.name or cls != "airport"):
                pts.append((c.x, c.y, "airport", 3 if cls == "international_airport" else 1, r.name))
        elif cls == "defensive":
            pass
    # albufeiras grandes (> 1,5 km²): ícone de barragem na barragem com nome mais próxima
    water = read("water")
    resv = water[water["class"].isin(["reservoir", "lake"])]
    dam_tree = STRtree([g for g, _ in dams]) if dams else None
    for g, nm in zip(resv["geom"], resv["names"]):
        if g is None or g.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        a = geod_area_km2(g)
        if a < 1.5:
            continue
        label = pname(nm)
        pos = g.representative_point()
        if dam_tree is not None:
            j = dam_tree.nearest(g)
            dg, dn = dams[j]
            if dg.distance(g) < 0.01:
                pos, label = dg.centroid, dn
        pts.append((pos.x, pos.y, "dam", a, label))
    # minas/pedreiras grandes
    for g, nm in zip(lu.loc[lu["class"] == "quarry", "geom"], lu.loc[lu["class"] == "quarry", "names"]):
        if g is not None and g.geom_type in ("Polygon", "MultiPolygon") and geod_area_km2(g) > 0.5:
            c = g.centroid
            pts.append((c.x, c.y, "mine", geod_area_km2(g), pname(nm)))
    for m in curated["mines"]:
        pts.append((m["lon"], m["lat"], "mine", 10, m["name"]))
    for p in curated["ports"]:
        pts.append((p["lon"], p["lat"], "port", 5, p["name"]))
    wonders = []
    for w in curated["wonders"]:
        pts.append((w["lon"], w["lat"], "wonder", 100, w["name"]))
        wonders.append(w)

    # castelos e universidades a partir dos lugares
    log("Lugares (estatísticas por concelho)")
    places = read("places", columns=["names", "basic_category", "confidence", "geometry"])
    places = places[places["confidence"].fillna(0) >= 0.5]
    names = places["names"].map(pname).fillna("")
    cats = places["basic_category"].fillna("")
    for g, nm, cat in zip(places["geom"], names, cats):
        if cat in ("historic_site", "landmark_and_historical_building", "castle", "monument") and nm.startswith(("Castelo de", "Castelo da", "Castelo do", "Forte de", "Fortaleza de")):
            pts.append((g.x, g.y, "castle", 1, nm))
        elif cat == "college_university" and nm.startswith(("Universidade", "Instituto Politécnico", "Instituto Superior")):
            pts.append((g.x, g.y, "university", 1, nm))

    # atribuir recursos às células (prioridade = ordem em RESOURCE)
    per_cell = defaultdict(lambda: defaultdict(lambda: [0, 0.0, None]))
    for lon, lat, res, wgt, label in pts:
        reg, i = find_cell(regions, lon, lat)
        if reg is None or (reg["cells"]["t"][i] < 2 and res != "port") or reg["cells"]["x"][i]:
            continue
        e = per_cell[(reg["id"], i)][res]
        e[0] += 1
        if wgt >= e[1]:
            e[1], e[2] = wgt, label or e[2]
    reg_by_id = {r["id"]: r for r in regions}
    labels = {}
    for (rid, i), d in per_cell.items():
        if "wind" in d and d["wind"][0] < 3:
            del d["wind"]  # turbinas isoladas não contam como parque eólico
        if not d:
            continue
        best = min(d.keys(), key=RESOURCE.index)
        reg_by_id[rid]["cells"]["res"][i] = RESOURCE.index(best)
        reg_by_id[rid]["cells"]["rn"][i] = d[best][0]
        if d[best][2]:
            labels[f"{rid}:{i}"] = d[best][2]

    # praias: célula de terra com praia
    for g, cat in zip(places["geom"], cats):
        if cat == "beach":
            reg, i = find_cell(regions, g.x, g.y)
            if reg is not None and reg["cells"]["t"][i] >= 3:
                reg["cells"]["b"][i] = 1

    # --- estatísticas por concelho (lugares por polígono)
    pp = shapely.points(np.array([g.x for g in places["geom"]]), np.array([g.y for g in places["geom"]]))
    pi, ci = ctx["county_tree"].query(pp, predicate="within")
    stats = [Counter() for _ in conc]
    grp = [group_of(c) for c in cats.tolist()]
    for p, c in zip(pi, ci):
        stats[c]["biz"] += 1
        g = grp[p]
        if g:
            stats[c][g] += 1
    # recursos e território por concelho a partir das células
    for reg in regions:
        cl = reg["cells"]
        for i in range(len(cl["c"])):
            m = cl["m"][i]
            if m < 0:
                continue
            s = stats[m]
            s["cells"] += 1
            f = FEATURE[cl["f"][i]]
            s["f_" + f] += 1
            if TERRAIN[cl["t"][i]] == "mountain":
                s["mountain"] += 1
            s["hmax"] = max(s["hmax"], cl["h"][i])
    for lon, lat, res, wgt, label in pts:
        hits = ctx["county_tree"].query(Point(lon, lat), predicate="within")
        if len(hits):
            stats[hits[0]]["r_" + res] += 1

    for c, s in zip(conc, stats):
        c["s"] = {k: int(v) for k, v in s.items() if v}

    # títulos (com base nos dados)
    def top(key, minpop=0, exclude=()):
        cands = [c for c in conc if c["pop"] >= minpop and c["name"] not in exclude]
        return max(cands, key=key)
    for c in conc:
        c["tags"] = []
        if c["name"] == "Lisboa":
            c["tags"].append("Capital")
        elif c["name"] in ("Funchal", "Ponta Delgada"):
            c["tags"].append("Capital regional")
        elif c["iso"] and DISTRICT_CAPITAL.get(c["iso"]) == c["name"]:
            c["tags"].append("Capital de distrito")
    if not any("Capital" in t for t in next(c for c in conc if c["name"] == "Angra do Heroísmo")["tags"]):
        next(c for c in conc if c["name"] == "Angra do Heroísmo")["tags"].append("Capital histórica")
    titles = [
        ("Capital do Norte", lambda c: c["pop"] if c["name"] == "Porto" else 0, 0, ()),
        ("Polo universitário", lambda c: c["s"].get("r_university", 0) * 1000 + c["s"].get("edu", 0), 0, ("Lisboa",)),
        ("Capital do turismo", lambda c: c["s"].get("lodging", 0), 0, ("Lisboa",)),
        ("Capital do vento", lambda c: c["s"].get("r_wind", 0), 0, ()),
        ("Terra do vinho", lambda c: c["s"].get("f_vineyard", 0), 0, ()),
        ("Capital do sol", lambda c: c["s"].get("r_solar", 0), 0, ()),
        ("Rei das praias", lambda c: c["s"].get("beach", 0), 0, ()),
        ("Teto de Portugal", lambda c: c["s"].get("hmax", 0) if c["iso"] not in ("PT-20", "PT-30") else 0, 0, ()),
    ]
    taken = {"Lisboa"}
    for title, key, minpop, excl in titles:
        c = top(key, minpop, tuple(taken))
        taken.add(c["name"])
        c["tags"].append(title)
        log(f"  {title}: {c['name']}")

    # --- saída
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    rel = open(os.path.join(OV, "RELEASE")).read().strip() if os.path.exists(os.path.join(OV, "RELEASE")) else "?"
    for r in regions:
        r.pop("_lookup")
    out = dict(
        sources=dict(overture=rel, worldcover="ESA WorldCover 2021 v200", elevation="AWS Terrain Tiles"),
        legend=dict(terrain=TERRAIN, feature=FEATURE, resource=RESOURCE),
        districts=districts,
        regions=regions,
        labels=labels,
        wonders=wonders,
    )
    with open(os.path.join(ROOT, "data", "map.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
    with open(os.path.join(ROOT, "data", "concelhos.json"), "w", encoding="utf-8") as f:
        json.dump(dict(source=f"Overture Maps {rel} (população: OpenStreetMap / Censos 2021)", concelhos=conc), f,
                  separators=(",", ":"), ensure_ascii=False)
    vec = build_vectors(ctx)
    with open(os.path.join(ROOT, "data", "vectors.json"), "w", encoding="utf-8") as f:
        json.dump(vec, f, separators=(",", ":"), ensure_ascii=False)
    for fn in ("map.json", "concelhos.json", "vectors.json"):
        log(fn, os.path.getsize(os.path.join(ROOT, "data", fn)) // 1024, "KB")


if __name__ == "__main__":
    main()
