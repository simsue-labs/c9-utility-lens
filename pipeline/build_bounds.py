"""Collect each map's playable bounds (min/max in game units) from the feeds.

    python pipeline/build_bounds.py --data-dir ../stl-data --out build/bounds.json
"""
from __future__ import annotations

import argparse
import io
import json
import pathlib

import orjson
import zstandard

NEEDLE = b'"type":"game-started-round"'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", default="../stl-data")
    ap.add_argument("--out", default="build/bounds.json")
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--shards", type=int, default=1)
    args = ap.parse_args()
    data = pathlib.Path(args.data_dir).resolve()

    feeds = sorted((data / "val").glob("events_*_grid.jsonl.zst"))[args.shard :: args.shards]
    bounds: dict[str, dict] = {}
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
                    if ev.get("type") != "game-started-round":
                        continue
                    actor = ev.get("actor") or {}
                    m = (actor.get("state") or {}).get("map") or {}
                    if m.get("name") and m.get("bounds"):
                        bounds.setdefault(m["name"], m["bounds"])

    out_path = pathlib.Path(args.out)
    existing = json.loads(out_path.read_text()) if out_path.exists() and args.shards > 1 else {}
    existing.update(bounds)
    out_path.write_text(json.dumps(existing, indent=1))
    print(f"files={len(feeds)} maps={len(existing)}", flush=True)


if __name__ == "__main__":
    main()
