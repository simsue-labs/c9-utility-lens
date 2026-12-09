"""Extract bomb-plant positions from every VALORANT feed and cluster them into
site regions per map. Only aggregate cluster centroids and counts are written.

    python pipeline/build_sites.py --data-dir ../stl-data --out build/sites.json
"""
from __future__ import annotations

import argparse
import io
import json
import pathlib

import orjson
import zstandard

NEEDLE = b'"type":"player-completed-plantBomb"'
SITE_COUNT = {"haven": 3, "lotus": 3}


def kmeans(points, k, iters=30):
    pts = sorted(points)
    if len(pts) < k:
        return [(p, 1) for p in pts]
    step = max(1, len(pts) // k)
    cent = [pts[min(len(pts) - 1, i * step + step // 2)] for i in range(k)]
    buckets = [[] for _ in range(k)]
    for _ in range(iters):
        buckets = [[] for _ in range(k)]
        for p in pts:
            j = min(range(k), key=lambda j: (p[0] - cent[j][0]) ** 2 + (p[1] - cent[j][1]) ** 2)
            buckets[j].append(p)
        new = [
            (sum(q[0] for q in b) / len(b), sum(q[1] for q in b) / len(b)) if b else cent[j]
            for j, b in enumerate(buckets)
        ]
        if new == cent:
            break
        cent = new
    return [(cent[j], len(buckets[j])) for j in range(k)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", default="../stl-data")
    ap.add_argument("--out", default="build/sites.json")
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--shards", type=int, default=1)
    args = ap.parse_args()
    data = pathlib.Path(args.data_dir).resolve()

    feeds = sorted((data / "val").glob("events_*_grid.jsonl.zst"))[args.shard :: args.shards]
    points: dict[str, list] = {}
    hits = 0
    for feed in feeds:
        with open(feed, "rb") as fh:
            for line in io.BufferedReader(
                zstandard.ZstdDecompressor().stream_reader(fh), 1 << 20
            ):
                if NEEDLE not in line:
                    continue
                try:
                    env = orjson.loads(line)
                except orjson.JSONDecodeError:
                    continue
                for ev in env.get("events") or ():
                    if ev.get("type") != "player-completed-plantBomb":
                        continue
                    pid = (ev.get("actor") or {}).get("id")
                    for g in (ev.get("seriesState") or {}).get("games") or ():
                        gmap = (g.get("map") or {}).get("name")
                        if not gmap:
                            continue
                        for t in g.get("teams") or ():
                            for p in t.get("players") or ():
                                if p.get("id") == pid and p.get("position"):
                                    pos = p["position"]
                                    points.setdefault(gmap, []).append(
                                        (round(pos["x"], 1), round(pos["y"], 1))
                                    )
                                    hits += 1

    out_path = pathlib.Path(args.out)
    existing = (
        json.loads(out_path.read_text()) if out_path.exists() and args.shards > 1 else {}
    )
    for gmap, pts in points.items():
        existing.setdefault(gmap, []).extend(pts)
    out_path.write_text(json.dumps({m: [[p[0], p[1]] for p in v] for m, v in existing.items()}))
    print(f"files={len(feeds)} plant_points={hits}", flush=True)

    if args.shards == 1:
        sites = {}
        for gmap, pts in existing.items():
            k = SITE_COUNT.get(gmap, 2)
            clusters = sorted(kmeans([tuple(p) for p in pts], k), key=lambda c: c[0][0])
            labels = ["west", "central", "east"][: len(clusters)] if k == 3 else ["west", "east"]
            sites[gmap] = [
                {"label": labels[i], "x": round(c[0][0]), "y": round(c[0][1]), "plants": c[1]}
                for i, c in enumerate(clusters)
            ]
        out_path.write_text(
            json.dumps({"sites": sites, "plants": sum(len(v) for v in existing.values())}, indent=1)
        )
        print(json.dumps(sites, indent=1))


if __name__ == "__main__":
    main()
