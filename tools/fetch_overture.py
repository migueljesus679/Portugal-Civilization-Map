#!/usr/bin/env python3
"""Descarrega extratos da Overture Maps (dados abertos, sobretudo OpenStreetMap) para Portugal.

Guarda ficheiros GeoParquet em .cache/overture/. Usa apenas pedidos anónimos ao S3 público.
Requisitos: pip install pyarrow
Uso: python3 tools/fetch_overture.py [release]
"""
import os
import sys
import time

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as fs
import pyarrow.parquet as pq

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(os.environ.get("PTMAP_CACHE", os.path.join(ROOT, ".cache")), "overture")
os.makedirs(OUT, exist_ok=True)

S3 = fs.S3FileSystem(anonymous=True, region="us-west-2")
BUCKET = "overturemaps-us-west-2/release/"


def latest_release():
    infos = S3.get_file_info(fs.FileSelector(BUCKET, recursive=False))
    return sorted(i.path.rsplit("/", 1)[-1] for i in infos)[-1]


def bbox(x0, y0, x1, y1):
    return ((pc.field("bbox", "xmin") < x1) & (pc.field("bbox", "xmax") > x0)
            & (pc.field("bbox", "ymin") < y1) & (pc.field("bbox", "ymax") > y0))


# Continente + Madeira + Açores (inclui um pouco de Espanha; o build filtra)
BOXES = [(-9.6, 36.9, -6.15, 42.2), (-17.4, 32.35, -16.15, 33.15), (-31.4, 36.85, -24.95, 39.85)]


def any_box():
    f = None
    for b in BOXES:
        f = bbox(*b) if f is None else (f | bbox(*b))
    return f


JOBS = {
    "division": ("theme=divisions/type=division",
                 ["id", "subtype", "class", "names", "population", "geometry", "parent_division_id", "capital_of_divisions", "wikidata"],
                 lambda: (pc.field("country") == "PT") & pc.field("subtype").isin(["county", "region", "country", "locality"])),
    "division_area": ("theme=divisions/type=division_area",
                      ["id", "subtype", "names", "division_id", "geometry"],
                      lambda: (pc.field("country") == "PT") & pc.field("subtype").isin(["county", "region"])),
    "infrastructure": ("theme=base/type=infrastructure",
                       ["id", "subtype", "class", "names", "geometry", "source_tags"],
                       lambda: any_box() & pc.field("class").isin([
                           "generator", "plant", "dam", "airport", "international_airport", "regional_airport",
                           "military_airport", "pier", "quay", "breakwater", "defensive", "lighthouse"])),
    "land_use": ("theme=base/type=land_use",
                 ["id", "subtype", "class", "names", "geometry"],
                 lambda: any_box() & pc.field("class").isin([
                     "vineyard", "orchard", "salt_pond", "quarry", "greenhouse_horticulture", "industrial",
                     "golf_course", "military", "port", "aquaculture", "residential", "commercial", "retail"])),
    "water": ("theme=base/type=water",
              ["id", "subtype", "class", "names", "geometry"],
              lambda: any_box() & pc.field("class").isin(["river", "reservoir", "lake", "lagoon", "canal"])),
    "segments": ("theme=transportation/type=segment",
                 ["id", "subtype", "class", "names", "geometry"],
                 lambda: any_box() & (((pc.field("subtype") == "road") & pc.field("class").isin(["motorway", "trunk"]))
                                      | ((pc.field("subtype") == "rail") & pc.field("class").isin(["standard_gauge", "unknown", "narrow_gauge"])))),
    "places": ("theme=places/type=place",
               ["id", "names", "basic_category", "confidence", "geometry"],
               lambda: any_box()),
}


def main():
    rel = sys.argv[1] if len(sys.argv) > 1 else latest_release()
    print("Overture release", rel, file=sys.stderr)
    for name, (path, cols, filt) in JOBS.items():
        out = os.path.join(OUT, name + ".parquet")
        if os.path.exists(out):
            print("  já existe", name, file=sys.stderr)
            continue
        t = time.time()
        d = ds.dataset(BUCKET + rel + "/" + path, filesystem=S3, format="parquet")
        tb = d.to_table(columns=cols, filter=filt())
        pq.write_table(tb, out)
        print(f"  {name}: {tb.num_rows} linhas em {time.time() - t:.0f}s", file=sys.stderr)
    with open(os.path.join(OUT, "RELEASE"), "w") as f:
        f.write(rel)


if __name__ == "__main__":
    main()
