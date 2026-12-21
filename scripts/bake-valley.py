#!/usr/bin/env python3
"""Stitch public-domain USGS imagery + AWS terrarium elevation for Yosemite Valley."""

from __future__ import annotations

import json
import math
import os
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageFilter

# Readable valley, not the whole park. South, west, north, east.
SOUTH, WEST, NORTH, EAST = 37.692, -119.725, 37.778, -119.478
LAT0 = 37.735
LON0 = -119.600
M_LAT = 111_132.0
M_LON = 111_132.0 * math.cos(math.radians(LAT0))

ROOT = Path("/workspace/public/terrain")
CACHE = Path("/tmp/yt-cache")
ZOOM_IMG = 15
ZOOM_ELEV = 14


def deg2num(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    n = 2.0**zoom
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def tile_range(zoom: int) -> tuple[int, int, int, int]:
    xw, ys = deg2num(SOUTH, WEST, zoom)
    xe, yn = deg2num(NORTH, EAST, zoom)
    return (
        math.floor(min(xw, xe)),
        math.floor(max(xw, xe)),
        math.floor(min(yn, ys)),
        math.floor(max(yn, ys)),
    )


def global_px(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    n = 256 * 2.0**zoom
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def fetch(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 400:
        try:
            Image.open(dest).verify()
            return
        except Exception:
            dest.unlink(missing_ok=True)
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "yosemite-flyover-personal/1.0"})
    last = None
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=45) as res:
                data = res.read()
            if len(data) < 400:
                raise RuntimeError(f"short {len(data)}")
            Image.open(BytesIO(data)).verify()
            dest.write_bytes(data)
            return
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"failed {url}: {last}")


def stitch(kind: str, zoom: int, urls) -> Image.Image:
    x0, x1, y0, y1 = tile_range(zoom)
    tw, th = x1 - x0 + 1, y1 - y0 + 1
    print(f"stitch {kind} z{zoom} {tw}x{th} tiles", flush=True)
    jobs = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            dest = CACHE / kind / str(zoom) / f"{tx}_{ty}.img"
            jobs.append((urls(zoom, tx, ty), dest, tx, ty))
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(fetch, url, dest) for url, dest, _, _ in jobs]
        done = 0
        for fut in as_completed(futs):
            fut.result()
            done += 1
            if done % 25 == 0 or done == len(futs):
                print(f"  {kind} {done}/{len(futs)}", flush=True)
    sample = Image.open(jobs[0][1])
    tile = sample.size[0]
    canvas = Image.new("RGB", (tw * tile, th * tile))
    for url, dest, tx, ty in jobs:
        im = Image.open(dest).convert("RGB")
        canvas.paste(im, ((tx - x0) * tile, (ty - y0) * tile))
    gx0, gy0 = x0 * tile, y0 * tile
    west_x, north_y = global_px(NORTH, WEST, zoom)
    east_x, south_y = global_px(SOUTH, EAST, zoom)
    left = max(0, math.floor(west_x - gx0))
    top = max(0, math.floor(north_y - gy0))
    right = min(canvas.width, math.ceil(east_x - gx0))
    bottom = min(canvas.height, math.ceil(south_y - gy0))
    cropped = canvas.crop((left, top, right, bottom))
    print(f"  {kind} cropped", cropped.size, flush=True)
    return cropped


def elev_from_rgb(im: Image.Image):
    import numpy as np

    arr = np.asarray(im).astype(np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    return r * 256.0 + g + b / 256.0 - 32768.0


def sample_h(h, lat: float, lon: float) -> float:
    rows, cols = h.shape
    u = (lon - WEST) / (EAST - WEST)
    v = (NORTH - lat) / (NORTH - SOUTH)
    x = min(cols - 1.001, max(0.0, u * (cols - 1)))
    y = min(rows - 1.001, max(0.0, v * (rows - 1)))
    x0, y0 = int(x), int(y)
    tx, ty = x - x0, y - y0
    return float(
        h[y0, x0] * (1 - tx) * (1 - ty)
        + h[y0, x0 + 1] * tx * (1 - ty)
        + h[y0 + 1, x0] * (1 - tx) * ty
        + h[y0 + 1, x0 + 1] * tx * ty
    )


def to_xz(lat: float, lon: float) -> tuple[float, float]:
    x = (LAT0 - lat) * M_LAT
    z = (LON0 - lon) * M_LON
    return x, z


def main() -> None:
    import numpy as np

    ROOT.mkdir(parents=True, exist_ok=True)
    color = stitch(
        "usgs",
        ZOOM_IMG,
        lambda z, x, y: f"https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}",
    )
    # Long edge 4096 keeps the postcard sharp without a huge download.
    max_edge = 4096
    scale = min(1.0, max_edge / max(color.size))
    if scale < 1:
        color = color.resize((int(color.width * scale), int(color.height * scale)), Image.Resampling.LANCZOS)
    color.save(ROOT / "color.jpg", quality=84, optimize=True, progressive=True)
    print("color", color.size, (ROOT / "color.jpg").stat().st_size, flush=True)

    elev_im = stitch(
        "terr",
        ZOOM_ELEV,
        lambda z, x, y: f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
    )
    h = elev_from_rgb(elev_im)
    h = h.astype(np.float32)
    print(
        "elev",
        h.shape,
        "min",
        float(h.min()),
        "max",
        float(h.max()),
        flush=True,
    )

    checks = {
        "tunnel": (37.7156, -119.6772),
        "elcap": (37.7343, -119.6378),
        "halfdome": (37.7459, -119.5332),
        "floor": (37.7435, -119.596),
        "glacier": (37.7304, -119.5736),
        "bridal": (37.7164, -119.6464),
        "falls_top": (37.7572, -119.5972),
    }
    for name, (lat, lon) in checks.items():
        print(f"  {name:10} {sample_h(h, lat, lon):7.1f} m", flush=True)

    # 16-bit grayscale PNG, meters * 4, so the browser can decode real heights.
    hmin = float(np.percentile(h, 0.2))
    hmax = float(np.percentile(h, 99.8))
    h = np.clip(h, hmin - 30, hmax + 30)
    # Resize elevation to a flight mesh the GPU can hold. Bilinear.
    elev_w, elev_h = 960, 480
    elev_img = Image.fromarray(h, mode="F").resize((elev_w, elev_h), Image.Resampling.BILINEAR)
    elev_arr = np.asarray(elev_img, dtype=np.float32)
    # Store as uint16: round((meters + 500) * 8) → ~0.125 m steps, range -500..7691
    enc = np.clip(np.round((elev_arr + 500.0) * 8.0), 0, 65535).astype(np.uint16)
    Image.fromarray(enc, mode="I;16").save(ROOT / "elev.png")
    print("elev.png", (ROOT / "elev.png").stat().st_size, "range", float(elev_arr.min()), float(elev_arr.max()), flush=True)

    # Hillshade preview
    gy, gx = np.gradient(elev_arr)
    shade = np.clip(0.55 + (-gx * 0.55 - gy * 0.15) / 40.0, 0, 1)
    shade_im = Image.fromarray((shade * 255).astype(np.uint8), mode="L")
    shade_im.save("/workspace/artifacts/tiles/hillshade.png")
    color.resize((900, int(900 * color.height / color.width))).save("/workspace/artifacts/tiles/color-preview.jpg", quality=80)

    river_ll = [
        (37.7168, -119.690),
        (37.7195, -119.668),
        (37.7248, -119.650),
        (37.7312, -119.632),
        (37.7378, -119.612),
        (37.7432, -119.593),
        (37.7456, -119.575),
        (37.7442, -119.558),
        (37.7408, -119.545),
        (37.7372, -119.528),
        (37.7348, -119.508),
    ]
    river = []
    for lat, lon in river_ll:
        x, z = to_xz(lat, lon)
        river.append({"x": round(x, 1), "z": round(z, 1), "y": round(sample_h(h, lat, lon) + 1.4, 1)})

    def fall(name: str, top, foot, width: float):
        tx, tz = to_xz(*top)
        fx, fz = to_xz(*foot)
        return {
            "name": name,
            "top": [round(tx, 1), round(sample_h(h, *top), 1), round(tz, 1)],
            "foot": [round(fx, 1), round(sample_h(h, *foot) + 2, 1), round(fz, 1)],
            "width": width,
        }

    falls = [
        fall("Bridalveil Fall", (37.7148, -119.6480), (37.7166, -119.6462), 46),
        fall("Yosemite Falls", (37.7518, -119.5970), (37.7456, -119.5962), 28),
    ]

    places = [
        {
            "id": "tunnel",
            "name": "Tunnel View",
            "lat": 37.71555,
            "lon": -119.6771,
            "hover": 12,
            "lookLat": 37.734,
            "lookLon": -119.56,
            "lookAbove": 280,
        },
        {
            "id": "bridalveil",
            "name": "Bridalveil Fall",
            "lat": 37.7202,
            "lon": -119.6495,
            "hover": 28,
            "lookLat": 37.7160,
            "lookLon": -119.6472,
            "lookAbove": 80,
        },
        {
            "id": "elcap",
            "name": "El Capitan",
            "lat": 37.7268,
            "lon": -119.6325,
            "hover": 40,
            "lookLat": 37.7342,
            "lookLon": -119.6375,
            "lookAbove": 420,
        },
        {
            "id": "falls",
            "name": "Yosemite Falls",
            "lat": 37.7442,
            "lon": -119.5905,
            "hover": 36,
            "lookLat": 37.7505,
            "lookLon": -119.5968,
            "lookAbove": 380,
        },
        {
            "id": "glacier",
            "name": "Glacier Point",
            "lat": 37.73055,
            "lon": -119.5734,
            "hover": 18,
            "lookLat": 37.7459,
            "lookLon": -119.5332,
            "lookAbove": 40,
        },
        {
            "id": "halfdome",
            "name": "Half Dome",
            "lat": 37.7432,
            "lon": -119.5555,
            "hover": 70,
            "lookLat": 37.7459,
            "lookLon": -119.5336,
            "lookAbove": 160,
        },
    ]
    waypoints = []
    for p in places:
        x, z = to_xz(p["lat"], p["lon"])
        lx, lz = to_xz(p["lookLat"], p["lookLon"])
        waypoints.append(
            {
                "id": p["id"],
                "name": p["name"],
                "x": round(x, 1),
                "z": round(z, 1),
                "hover": p["hover"],
                "lookX": round(lx, 1),
                "lookZ": round(lz, 1),
                "lookY": round(sample_h(h, p["lookLat"], p["lookLon"]) + p["lookAbove"], 1),
                "ground": round(sample_h(h, p["lat"], p["lon"]), 1),
            }
        )

    # Labels sit on the real summits / falls.
    def label(name, lat, lon, above):
        x, z = to_xz(lat, lon)
        return {"name": name, "x": round(x, 1), "y": round(sample_h(h, lat, lon) + above, 1), "z": round(z, 1)}

    labels = [
        label("Tunnel View", 37.7156, -119.6771, 40),
        label("Bridalveil Fall", 37.7156, -119.6476, 70),
        label("El Capitan", 37.7343, -119.6378, 50),
        label("Yosemite Falls", 37.7488, -119.5966, 40),
        label("Merced River", 37.7395, -119.610, 50),
        label("Glacier Point", 37.7304, -119.5736, 40),
        label("Half Dome", 37.7459, -119.5332, 55),
    ]

    x_s, z_w = to_xz(SOUTH, WEST)
    x_n, z_e = to_xz(NORTH, EAST)
    meta = {
        "south": SOUTH,
        "west": WEST,
        "north": NORTH,
        "east": EAST,
        "lat0": LAT0,
        "lon0": LON0,
        "mPerLat": M_LAT,
        "mPerLon": M_LON,
        "elevBias": 500,
        "elevScale": 8,
        "cols": elev_w,
        "rows": elev_h,
        "xMin": round(min(x_s, x_n), 1),
        "xMax": round(max(x_s, x_n), 1),
        "zMin": round(min(z_w, z_e), 1),
        "zMax": round(max(z_w, z_e), 1),
        "waypoints": waypoints,
        "river": river,
        "falls": falls,
        "labels": labels,
    }
    (ROOT / "meta.json").write_text(json.dumps(meta, indent=2))
    print("world", meta["xMin"], meta["xMax"], meta["zMin"], meta["zMax"], flush=True)
    for w in waypoints:
        print(" wp", w["name"], "ground", w["ground"], "lookY", w["lookY"], flush=True)


if __name__ == "__main__":
    main()
