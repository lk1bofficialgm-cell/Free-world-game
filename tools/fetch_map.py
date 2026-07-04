#!/usr/bin/env python3
"""
Naugatuck Drive — build-time map data pipeline.

Fetches the real road network, building footprints, water, parks, town
boundary and street addresses for Naugatuck, Connecticut from the Overture
Maps public S3 bucket (data derived from OpenStreetMap), plus real elevation
from the AWS Open Data Terrarium terrain tiles, and bakes everything into:

    public/data/map.json      — quantized vector map in local meters
    public/data/height.png    — heightmap aligned to game coordinates

This runs ONCE at build/dev time. The game never calls any map API at
runtime; it only loads the two baked files above.

Requires: pip install duckdb duckdb-extension-httpfs duckdb-extension-spatial pillow numpy

Usage: python3 tools/fetch_map.py
"""

import glob
import io
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict

import duckdb
import numpy as np
from PIL import Image

RELEASE = "2026-06-17.0"
HOST = "https://overturemaps-us-west-2.s3.amazonaws.com"
TERRAIN = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium"

# Rough Naugatuck bounding box (lat 41.46-41.53, lon -73.09 to -73.02),
# padded slightly; the real borough boundary polygon does the fine clipping.
BBOX = {"xmin": -73.105, "xmax": -73.005, "ymin": 41.450, "ymax": 41.540}
CLIP_BUFFER_DEG = 0.0018  # ~170 m so roads continue a bit past the town line

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "public", "data")

ROAD_CLASSES = {
    "motorway": 0, "trunk": 1, "primary": 2, "secondary": 3, "tertiary": 4,
    "residential": 5, "unclassified": 5, "living_street": 5, "service": 6,
}

LAND_KINDS = {
    "park": 0, "grass": 0, "garden": 0, "recreation_ground": 0, "pitch": 0,
    "golf_course": 0, "meadow": 0, "village_green": 0, "cemetery": 1,
    "forest": 2, "wood": 2,
}


def log(*a):
    print("[fetch_map]", *a, flush=True)
    sys.stdout.flush()


def http_get(url, timeout=120, retries=4):
    last = None
    for i in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 ** i)
    raise last


def list_parquet(theme, typ):
    prefix = f"release/{RELEASE}/theme={theme}/type={typ}/"
    keys, token = [], None
    while True:
        url = f"{HOST}/?list-type=2&prefix={urllib.parse.quote(prefix)}"
        if token:
            url += "&continuation-token=" + urllib.parse.quote(token)
        root = ET.fromstring(http_get(url).decode())
        ns = "{http://s3.amazonaws.com/doc/2006-03-01/}"
        for k in root.iter(ns + "Key"):
            if k.text.endswith(".parquet"):
                keys.append(f"{HOST}/{k.text}")
        tok = root.find(ns + "NextContinuationToken")
        if tok is None:
            break
        token = tok.text
    return keys


def connect():
    con = duckdb.connect(config={"allow_unsigned_extensions": "true"})
    site = os.path.dirname(os.path.dirname(duckdb.__file__))
    for ext in ("httpfs", "spatial"):
        bundled = glob.glob(
            os.path.join(site, f"duckdb_extension_{ext}", "extensions", "*", f"{ext}.duckdb_extension"))
        if bundled:
            con.execute(f"LOAD '{bundled[0]}'")
        else:
            con.execute(f"INSTALL {ext}; LOAD {ext};")
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or ""
    if proxy:
        con.execute(f"SET http_proxy='{proxy.replace('http://', '').replace('https://', '')}'")
        for ca in ("/root/.ccr/ca-bundle.crt", "/etc/ssl/certs/ca-certificates.crt"):
            if os.path.exists(ca):
                con.execute(f"SET ca_cert_file='{ca}'")
                break
    con.execute("SET http_timeout=120000")
    con.execute("SET http_retries=5")
    return con


def bbox_where():
    return (f"bbox.xmin < {BBOX['xmax']} AND bbox.xmax > {BBOX['xmin']} "
            f"AND bbox.ymin < {BBOX['ymax']} AND bbox.ymax > {BBOX['ymin']}")


def files_sql(theme, typ):
    urls = list_parquet(theme, typ)
    log(f"{theme}/{typ}: {len(urls)} parquet files")
    return "[" + ",".join(f"'{u}'" for u in urls) + "]"


# --- local projection -------------------------------------------------------
LAT0 = LON0 = None
M_PER_LON = M_PER_LAT = None


def set_origin(lat0, lon0):
    global LAT0, LON0, M_PER_LON, M_PER_LAT
    LAT0, LON0 = lat0, lon0
    M_PER_LAT = 110574.0
    M_PER_LON = 111320.0 * math.cos(math.radians(lat0))


def to_local(lon, lat):
    # x east, z south (three.js ground plane: +x right, +z toward camera)
    return ((lon - LON0) * M_PER_LON, -(lat - LAT0) * M_PER_LAT)


def q(v):  # quantize to decimeters
    return int(round(v * 10))


def enc_line(coords):
    """Delta-encoded decimeter int stream: x0,z0,dx1,dz1,..."""
    out = []
    px = pz = 0
    for lon, lat in coords:
        x, z = to_local(lon, lat)
        xi, zi = q(x), q(z)
        if out:
            if xi == px and zi == pz:
                continue
            out.extend((xi - px, zi - pz))
        else:
            out.extend((xi, zi))
        px, pz = xi, zi
    return out


def geo_coords(geom):
    """Flatten a GeoJSON geometry into a list of linestring coordinate arrays."""
    t, c = geom["type"], geom["coordinates"]
    if t == "LineString":
        return [c]
    if t == "MultiLineString":
        return list(c)
    if t == "Polygon":
        return [c[0]]  # exterior ring only
    if t == "MultiPolygon":
        return [p[0] for p in c]
    return []


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    con = connect()

    # ---- 1. Borough boundary ------------------------------------------------
    log("fetching Naugatuck borough boundary...")
    rows = con.execute(f"""
        SELECT ST_AsGeoJSON(geometry) FROM read_parquet({files_sql('divisions', 'division_area')}, hive_partitioning=0)
        WHERE {bbox_where()} AND country='US' AND region='US-CT'
          AND subtype='locality' AND names.primary='Naugatuck'
        LIMIT 1""").fetchall()
    if not rows:
        raise SystemExit("Naugatuck boundary not found")
    boundary_geo = json.loads(rows[0][0])
    ring = max(geo_coords(boundary_geo), key=len)
    lons = [p[0] for p in ring]
    lats = [p[1] for p in ring]
    lat0 = (min(lats) + max(lats)) / 2
    lon0 = (min(lons) + max(lons)) / 2
    set_origin(lat0, lon0)
    log(f"boundary ring: {len(ring)} pts, origin lat={lat0:.5f} lon={lon0:.5f}")

    con.execute(f"""CREATE TABLE clipzone AS
        SELECT ST_Buffer(ST_GeomFromGeoJSON('{json.dumps(boundary_geo)}'), {CLIP_BUFFER_DEG}) g""")

    # ---- 2. Roads ------------------------------------------------------------
    log("fetching roads (Overture transportation segments, OSM-derived)...")
    road_rows = con.execute(f"""
        SELECT names.primary AS name,
               class,
               TRY(routes[1].ref) AS ref,
               ST_AsGeoJSON(ST_Intersection(geometry, (SELECT g FROM clipzone))) AS gj
        FROM read_parquet({files_sql('transportation', 'segment')}, hive_partitioning=0)
        WHERE {bbox_where()} AND subtype='road'
          AND class IN ({",".join(f"'{c}'" for c in ROAD_CLASSES)})
          AND ST_Intersects(geometry, (SELECT g FROM clipzone))""").fetchall()
    log(f"roads: {len(road_rows)} segments")

    # ---- 3. Buildings ----------------------------------------------------------
    log("fetching building footprints...")
    bld_rows = con.execute(f"""
        SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(geometry, 0.000004)) AS gj,
               height, num_floors, class, ST_Area(geometry) AS deg_area
        FROM read_parquet({files_sql('buildings', 'building')}, hive_partitioning=0)
        WHERE {bbox_where()}
          AND ST_Intersects(geometry, (SELECT g FROM clipzone))""").fetchall()
    log(f"buildings: {len(bld_rows)}")

    # ---- 4. Water -------------------------------------------------------------
    log("fetching water (Naugatuck River etc.)...")
    water_rows = con.execute(f"""
        SELECT subtype, ST_AsGeoJSON(ST_Intersection(geometry, (SELECT g FROM clipzone))) AS gj,
               ST_GeometryType(geometry) AS gt
        FROM read_parquet({files_sql('base', 'water')}, hive_partitioning=0)
        WHERE {bbox_where()}
          AND ST_Intersects(geometry, (SELECT g FROM clipzone))""").fetchall()
    log(f"water: {len(water_rows)}")

    # ---- 5. Parks / green ------------------------------------------------------
    log("fetching land use (parks, greens, woods)...")
    land_rows = con.execute(f"""
        SELECT class, ST_AsGeoJSON(ST_Intersection(ST_SimplifyPreserveTopology(geometry, 0.00001),
                                                   (SELECT g FROM clipzone))) AS gj
        FROM read_parquet({files_sql('base', 'land_use')}, hive_partitioning=0)
        WHERE {bbox_where()} AND class IN ({",".join(f"'{c}'" for c in LAND_KINDS)})
          AND ST_Intersects(geometry, (SELECT g FROM clipzone))""").fetchall()
    log(f"land use: {len(land_rows)}")

    # ---- 6. Addresses ------------------------------------------------------------
    log("fetching real street addresses...")
    addr_rows = con.execute(f"""
        SELECT number, street, ST_X(geometry) AS lon, ST_Y(geometry) AS lat
        FROM read_parquet({files_sql('addresses', 'address')}, hive_partitioning=0)
        WHERE {bbox_where()} AND street IS NOT NULL AND number IS NOT NULL
          AND ST_Within(geometry, (SELECT g FROM clipzone))""").fetchall()
    log(f"addresses: {len(addr_rows)}")

    # ---- assemble roads + graph -------------------------------------------------
    # Split polylines at shared points so the game gets a routable graph
    # (Overture/OSM geometries share exact coordinates at intersections).
    raw_lines = []
    for name, cls, ref, gj in road_rows:
        if not gj:
            continue
        geom = json.loads(gj)
        for coords in geo_coords(geom):
            if len(coords) >= 2:
                raw_lines.append((name, ROAD_CLASSES[cls], ref, coords))

    use_count = defaultdict(int)
    for _, _, _, coords in raw_lines:
        seen = set()
        for lon, lat in coords:
            k = (round(lon, 7), round(lat, 7))
            if k not in seen:
                use_count[k] += 1
                seen.add(k)
    for _, _, _, coords in raw_lines:  # endpoints always split
        for p in (coords[0], coords[-1]):
            use_count[(round(p[0], 7), round(p[1], 7))] += 10

    roads = []
    for name, cls, ref, coords in raw_lines:
        cur = [coords[0]]
        for p in coords[1:]:
            cur.append(p)
            k = (round(p[0], 7), round(p[1], 7))
            if use_count[k] > 1 and len(cur) >= 2 and p is not coords[-1]:
                roads.append((name, cls, ref, cur))
                cur = [p]
        if len(cur) >= 2:
            roads.append((name, cls, ref, cur))

    road_out = []
    for name, cls, ref, coords in roads:
        pts = enc_line(coords)
        if len(pts) >= 4:
            e = {"c": cls, "p": pts}
            if name:
                e["n"] = name
            if ref:
                e["r"] = ref
            road_out.append(e)

    # ---- water ----
    water_polys, water_lines = [], []
    for subtype, gj, gt in water_rows:
        if not gj:
            continue
        geom = json.loads(gj)
        target = water_lines if "LineString" in geom["type"] else water_polys
        for coords in geo_coords(geom):
            pts = enc_line(coords)
            if len(pts) >= 6:
                target.append(pts)

    # ---- buildings ----
    bld_out = []
    for gj, height, floors, cls, deg_area in bld_rows:
        if not gj:
            continue
        geom = json.loads(gj)
        area_m2 = (deg_area or 0) * M_PER_LON * M_PER_LAT
        if height:
            h = float(height)
        elif floors:
            h = float(floors) * 3.3
        elif cls in ("industrial", "commercial", "retail", "school", "church"):
            h = 7.5
        elif area_m2 > 600:
            h = 8.0
        else:
            h = 5.5 + (hash(gj) % 20) / 10.0  # 5.5-7.4 m houses, deterministic
        for coords in geo_coords(geom):
            pts = enc_line(coords)
            if len(pts) >= 6:
                bld_out.append({"h": int(round(h * 10)), "p": pts})

    # ---- land ----
    land_out = []
    for cls, gj in land_rows:
        if not gj:
            continue
        geom = json.loads(gj)
        for coords in geo_coords(geom):
            pts = enc_line(coords)
            if len(pts) >= 6:
                land_out.append({"k": LAND_KINDS[cls], "p": pts})

    # ---- addresses (thin out to a useful set for delivery missions) ----
    addr_out = []
    seen_cell = set()
    for number, street, lon, lat in addr_rows:
        x, z = to_local(lon, lat)
        cell = (int(x // 120), int(z // 120))  # at most one address per 120 m cell
        if cell in seen_cell:
            continue
        seen_cell.add(cell)
        addr_out.append({"n": str(number), "s": street, "x": q(x), "z": q(z)})

    boundary_pts = enc_line(ring)

    # ---- 7. elevation --------------------------------------------------------
    log("fetching real elevation (AWS Terrarium tiles, z14)...")
    Z = 14
    n = 2 ** Z

    def tile_of(lon, lat):
        xt = (lon + 180.0) / 360.0 * n
        yt = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
        return xt, yt

    x0f, y0f = tile_of(BBOX["xmin"], BBOX["ymax"])
    x1f, y1f = tile_of(BBOX["xmax"], BBOX["ymin"])
    tx0, ty0, tx1, ty1 = int(x0f), int(y0f), int(x1f), int(y1f)
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), np.float32)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            data = http_get(f"{TERRAIN}/{Z}/{tx}/{ty}.png")
            img = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"), np.float32)
            hgt = img[:, :, 0] * 256 + img[:, :, 1] + img[:, :, 2] / 256 - 32768
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = hgt
    log(f"terrain mosaic {mosaic.shape}, height range {mosaic.min():.0f}..{mosaic.max():.0f} m")

    # Resample onto a regular grid in local meter space (game coordinates).
    margin = 400.0
    xs = [p[0] for p in (to_local(BBOX["xmin"], lat0), to_local(BBOX["xmax"], lat0))]
    zs = [p[1] for p in (to_local(lon0, BBOX["ymax"]), to_local(lon0, BBOX["ymin"]))]
    gx0, gx1 = min(xs) - margin, max(xs) + margin
    gz0, gz1 = min(zs) - margin, max(zs) + margin
    STEP = 10.0  # meters per heightmap pixel
    W = int((gx1 - gx0) / STEP)
    H = int((gz1 - gz0) / STEP)
    gx = gx0 + np.arange(W, dtype=np.float64) * STEP
    gz = gz0 + np.arange(H, dtype=np.float64) * STEP
    lon_g = LON0 + gx / M_PER_LON
    lat_g = LAT0 - gz / M_PER_LAT
    xt = (lon_g + 180.0) / 360.0 * n
    yt = (1.0 - np.arcsinh(np.tan(np.radians(lat_g))) / math.pi) / 2.0 * n
    px = np.clip((xt - tx0) * 256.0, 0, mosaic.shape[1] - 1.001)
    py = np.clip((yt - ty0) * 256.0, 0, mosaic.shape[0] - 1.001)
    px0 = px.astype(int); py0 = py.astype(int)
    fx = (px - px0)[None, :]; fy = (py - py0)[:, None]
    a = mosaic[py0[:, None], px0[None, :]]
    b = mosaic[py0[:, None], np.minimum(px0 + 1, mosaic.shape[1] - 1)[None, :]]
    c = mosaic[np.minimum(py0 + 1, mosaic.shape[0] - 1)[:, None], px0[None, :]]
    d = mosaic[np.minimum(py0 + 1, mosaic.shape[0] - 1)[:, None],
               np.minimum(px0 + 1, mosaic.shape[1] - 1)[None, :]]
    grid = (a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy)

    # Encode with the Terrarium formula so the game decodes with one canvas read.
    enc = np.clip((grid + 32768.0), 0, 65535)
    r = np.floor(enc / 256.0)
    g = np.floor(enc - r * 256.0)
    bch = np.clip(np.floor((enc - np.floor(enc)) * 256.0), 0, 255)
    png = np.stack([r, g, bch], axis=-1).astype(np.uint8)
    Image.fromarray(png, "RGB").save(os.path.join(OUT_DIR, "height.png"), optimize=True)

    # ---- 8. write map.json -----------------------------------------------------
    out = {
        "meta": {
            "name": "Naugatuck, Connecticut",
            "lat0": lat0, "lon0": lon0,
            "mPerLon": M_PER_LON, "mPerLat": M_PER_LAT,
            "scale": 10,
            "height": {"x0": gx0, "z0": gz0, "step": STEP, "w": W, "h": H},
            "source": f"OpenStreetMap via Overture Maps {RELEASE}; elevation: Mapzen/AWS Terrarium",
            "generated": time.strftime("%Y-%m-%d"),
        },
        "boundary": boundary_pts,
        "roads": road_out,
        "buildings": bld_out,
        "water": {"polys": water_polys, "lines": water_lines},
        "land": land_out,
        "addr": addr_out,
    }
    path = os.path.join(OUT_DIR, "map.json")
    with open(path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    log(f"wrote {path}: {os.path.getsize(path) / 1e6:.2f} MB, "
        f"{len(road_out)} road edges, {len(bld_out)} buildings, "
        f"{len(water_polys)} water polys, {len(addr_out)} addresses")
    log("done")


if __name__ == "__main__":
    main()
