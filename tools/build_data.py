#!/usr/bin/env python3
"""Gera data/map.json: grelha hexagonal de Portugal com dados reais.

Fontes:
  - Distritos: Natural Earth admin-1 (domínio público) -> tools/pt_districts_naturalearth.geojson
  - Altitude: AWS Terrain Tiles (Terrarium), derivado de SRTM/ETOPO/etc.
  - Ocupação do solo: ESA WorldCover 10 m 2021 v200 (CC BY 4.0), lido por COG overviews.

Requisitos: pip install numpy pillow shapely rasterio
Uso: python3 tools/build_data.py
"""
import io
import json
import math
import os
import sys
import urllib.request
from collections import Counter

import numpy as np
from PIL import Image
from shapely.geometry import Point, shape
from shapely.prepared import prep

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("PTMAP_CACHE", os.path.join(ROOT, ".cache"))
os.makedirs(CACHE, exist_ok=True)

# --------------------------------------------------------------------------- regiões
REGIONS = [
    # id, nome, bbox (lon_min, lat_min, lon_max, lat_max), raio do hexágono (km), zoom de altitude
    dict(id="continente", name="Portugal Continental", bbox=(-10.0, 36.75, -5.85, 42.35), R=3.4, z=9),
    dict(id="madeira", name="Madeira", bbox=(-17.35, 32.35, -16.15, 33.15), R=1.0, z=11),
    dict(id="acores", name="Açores", bbox=(-31.4, 36.85, -24.95, 39.85), R=1.6, z=10),
]

WC_CLASSES = {
    10: "forest", 20: "shrub", 30: "grass", 40: "crop", 50: "urban", 60: "bare",
    70: "snow", 80: "water", 90: "wetland", 95: "wetland", 100: "grass",
}


def fetch(url, path):
    if not os.path.exists(path):
        print("  descarregar", url, file=sys.stderr)
        with urllib.request.urlopen(url, timeout=60) as r:
            data = r.read()
        with open(path, "wb") as f:
            f.write(data)
    with open(path, "rb") as f:
        return f.read()


# --------------------------------------------------------------------------- altitude
class Elevation:
    def __init__(self, z):
        self.z = z
        self.tiles = {}

    def tile(self, x, y):
        key = (x, y)
        if key not in self.tiles:
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{self.z}/{x}/{y}.png"
            raw = fetch(url, os.path.join(CACHE, f"terr_{self.z}_{x}_{y}.png"))
            a = np.asarray(Image.open(io.BytesIO(raw)).convert("RGB")).astype(np.float64)
            self.tiles[key] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        return self.tiles[key]

    def at(self, lon, lat):
        n = 2 ** self.z
        fx = (lon + 180) / 360 * n
        lr = math.radians(lat)
        fy = (1 - math.log(math.tan(lr) + 1 / math.cos(lr)) / math.pi) / 2 * n
        tx, ty = int(fx), int(fy)
        px = min(255, int((fx - tx) * 256))
        py = min(255, int((fy - ty) * 256))
        return float(self.tile(tx, ty)[py, px])


# --------------------------------------------------------------------------- ocupação do solo
class LandCover:
    DEC = 24  # 10 m * 24 ~ 240 m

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
            print("  ler", name, file=sys.stderr)
            try:
                with rasterio.open(url) as s:
                    arr = s.read(1, out_shape=(s.height // self.DEC, s.width // self.DEC))
            except Exception as e:  # tile inexistente (oceano)
                print("   (sem tile:", e, ")", file=sys.stderr)
                arr = np.zeros((1, 1), dtype=np.uint8)
            np.save(cpath, arr)
        self.tiles[key] = arr
        return arr

    def at(self, lon, lat):
        lat0 = math.floor(lat / 3) * 3
        lon0 = math.floor(lon / 3) * 3
        a = self.tile(lat0, lon0)
        if a.shape == (1, 1):
            return 0
        h, w = a.shape
        x = int((lon - lon0) / 3 * w)
        y = int((lat0 + 3 - lat) / 3 * h)
        return int(a[min(h - 1, max(0, y)), min(w - 1, max(0, x))])


# --------------------------------------------------------------------------- grelha
SQ3 = math.sqrt(3)


def build_region(reg, districts, elev_cache, lc):
    lon_min, lat_min, lon_max, lat_max = reg["bbox"]
    R = reg["R"]
    lat_c = (lat_min + lat_max) / 2
    kx = 111.32 * math.cos(math.radians(lat_c))  # km por grau de longitude
    ky = 110.57
    W = (lon_max - lon_min) * kx
    H = (lat_max - lat_min) * ky
    cols = int(W / (SQ3 * R)) + 1
    rows = int(H / (1.5 * R)) + 1
    el = elev_cache.setdefault(reg["z"], Elevation(reg["z"]))

    def to_ll(x, y):
        return lon_min + x / kx, lat_max - y / ky

    # pontos de amostragem dentro do hexágono (centro + 2 anéis)
    offs = [(0, 0)]
    for ring, rr in ((6, 0.45), (12, 0.8)):
        for i in range(ring):
            a = 2 * math.pi * i / ring
            offs.append((math.cos(a) * rr * R * 0.86, math.sin(a) * rr * R * 0.86))

    cells = {}
    for r in range(rows):
        for c in range(cols):
            cx = SQ3 * R * (c + 0.5 * (r & 1))
            cy = 1.5 * R * r
            lon, lat = to_ll(cx, cy)
            classes, heights = [], []
            for ox, oy in offs:
                plon, plat = to_ll(cx + ox, cy + oy)
                classes.append(lc.at(plon, plat))
                heights.append(el.at(plon, plat))
            land_n = sum(1 for k in classes if k not in (0, 80))
            water_n = len(classes) - land_n
            pt = Point(lon, lat)
            dist_idx = -1
            for i, (pg, g) in enumerate(districts):
                if pg.contains(pt):
                    dist_idx = i
                    break
            if dist_idx < 0:
                best = None
                for i, (pg, g) in enumerate(districts):
                    d = g.distance(pt)
                    if best is None or d < best[0]:
                        best = (d, i)
                if best and best[0] * kx < R * 1.6:
                    dist_idx = best[1]

            hs = np.array(heights)
            land_h = hs[[k not in (0, 80) for k in classes]] if land_n else hs
            mean_h = float(np.mean(np.clip(land_h, 0, None)))
            max_h = float(np.max(hs))
            relief = float(np.max(land_h) - np.min(land_h)) if land_n else 0.0

            if land_n * 2 < len(classes):
                # água: oceano se fora/limite, lago se rodeado por território
                kind = "water"
                inland = dist_idx >= 0 and districts[dist_idx][1].buffer(-R / kx).contains(pt)
                terrain = "lake" if inland else "ocean"
                feature = ""
            else:
                kind = "land"
                cnt = Counter(WC_CLASSES.get(k, "grass") for k in classes if k not in (0, 80))
                feature = cnt.most_common(1)[0][0]
                # zonas construídas ganham com 25 % de cobertura
                if cnt.get("urban", 0) >= 0.25 * land_n:
                    feature = "urban"
                if max_h > 1250 or (mean_h > 850 and relief > 350):
                    terrain = "mountain"
                elif mean_h > 450 or relief > 220:
                    terrain = "hills"
                else:
                    terrain = "flat"
            cells[(c, r)] = dict(c=c, r=r, kind=kind, terrain=terrain, feature=feature,
                                 h=round(mean_h), hmax=round(max_h), d=dist_idx,
                                 lon=round(lon, 4), lat=round(lat, 4))
        print(f"  {reg['id']}: linha {r + 1}/{rows}", file=sys.stderr, end="\r")
    print(file=sys.stderr)

    def neigh(c, r):
        if r & 1:
            ds = [(1, 0), (-1, 0), (0, -1), (1, -1), (0, 1), (1, 1)]
        else:
            ds = [(1, 0), (-1, 0), (-1, -1), (0, -1), (-1, 1), (0, 1)]
        return [(c + a, r + b) for a, b in ds]

    # território: terra em Portugal (d>=0) vs estrangeiro (d=-1)
    # costa = água adjacente a terra; guardar só água até 3 hexágonos da costa
    dist_land = {}
    frontier = [k for k, v in cells.items() if v["kind"] == "land"]
    for k in frontier:
        dist_land[k] = 0
    step = 0
    while frontier and step < 3:
        step += 1
        nxt = []
        for k in frontier:
            for n in neigh(*k):
                if n in cells and n not in dist_land:
                    dist_land[n] = step
                    nxt.append(n)
        frontier = nxt

    out = []
    for (c, r), v in cells.items():
        if (c, r) not in dist_land:
            continue
        if v["kind"] == "water" and v["terrain"] == "ocean" and dist_land[(c, r)] == 1:
            v["terrain"] = "coast"
        if v["kind"] == "land" and v["d"] < 0:
            v["foreign"] = 1
        out.append(v)

    T = {"ocean": 0, "coast": 1, "lake": 2, "flat": 3, "hills": 4, "mountain": 5}
    F = {"": 0, "forest": 1, "shrub": 2, "grass": 3, "crop": 4, "urban": 5, "bare": 6, "wetland": 7, "snow": 8}
    packed = [[v["c"], v["r"], T[v["terrain"]], F[v["feature"]], v["h"], v["d"], v.get("foreign", 0)] for v in out]
    return dict(id=reg["id"], name=reg["name"], R=R, cols=cols, rows=rows,
                lon0=lon_min, lat0=lat_max, kx=round(kx, 5), ky=ky, cells=packed)


def main():
    gj = json.load(open(os.path.join(ROOT, "tools", "pt_districts_naturalearth.geojson")))
    districts, meta = [], []
    for f in sorted(gj["features"], key=lambda f: f["properties"]["iso"]):
        g = shape(f["geometry"])
        districts.append((prep(g), g))
        meta.append(dict(name=f["properties"]["name"], iso=f["properties"]["iso"]))
    lc = LandCover()
    elev = {}
    regions = []
    for reg in REGIONS:
        print("Região", reg["id"], file=sys.stderr)
        regions.append(build_region(reg, districts, elev, lc))
    out = dict(
        generated="tools/build_data.py",
        legend=dict(
            terrain=["ocean", "coast", "lake", "flat", "hills", "mountain"],
            feature=["", "forest", "shrub", "grass", "crop", "urban", "bare", "wetland", "snow"],
            cell=["col", "row", "terrain", "feature", "elev_m", "district", "foreign"],
        ),
        districts=meta,
        regions=regions,
    )
    path = os.path.join(ROOT, "data", "map.json")
    with open(path, "w") as f:
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
    print("Escrito", path, os.path.getsize(path), "bytes", file=sys.stderr)


if __name__ == "__main__":
    main()
