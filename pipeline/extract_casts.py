"""Stage 1: stream every VALORANT GRID series + ability supplement and extract one
row per ability cast with its context (map, team, side, agent, ability, round phase,
cast position, aim vector).

The GRID data is proprietary and must stay out of git; the row table written here is
an intermediate extract and lands in build/ (git-ignored).

Usage:
    python pipeline/extract_casts.py --data-dir ../stl-data --out build/casts.parquet
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import pathlib
import re
import sys
from collections import defaultdict

import orjson
import zstandard

COLS = [
    "series_id", "game_id", "map", "event", "team_id", "team", "side",
    "player_id", "player", "agent", "ability", "slot", "phase", "round",
    "x", "y", "z", "vx", "vy", "vz", "quality", "occurred_at", "session_valid",
]

PHASE_EVENTS = (
    b'"type":"game-started-round"',
    b'"type":"round-started-freezetime"',
    b'"type":"round-ended-freezetime"',
    b'"type":"player-completed-plantBomb"',
    b'"type":"game-ended-round"',
)

ROUND_ID_RE = re.compile(r"round-(\d+)")


# ---------------------------------------------------------------- meta tables
def load_meta(data_dir: pathlib.Path):
    games = {}
    with open(data_dir / "meta/games.csv", newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["title"] != "val":
                continue
            games[r["game_id"]] = {
                "series_id": r["series_id"],
                "game_number": r["game_number"],
                "map": r["map"],
                "team1_id": r["team1_id"],
                "team1_name": r["team1_name"],
                "team1_side": r["team1_side"],
                "team2_id": r["team2_id"],
                "team2_name": r["team2_name"],
                "team2_side": r["team2_side"],
                "valid": r["session_valid"],
                "session": r["session"],
            }
    roster = {}
    with open(data_dir / "meta/rosters.csv", newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["title"] != "val":
                continue
            roster[(r["game_id"], r["player_id"])] = {
                "team_id": r["team_id"],
                "team_name": r["team_name"],
                "side": r["side"],
                "player_name": r["player_name"],
                "character_name": r["character_name"],
            }
    series = {}
    with open(data_dir / "val/series.csv", newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            series[r["series_id"]] = {
                "event": r["event"],
                "stage": r["stage"],
                "start": r["scheduled_start"],
                "teams": r["teams"],
            }
    return games, roster, series


# ------------------------------------------------------------- feed timeline
def _round_number(obj):
    rid = obj.get("id") if isinstance(obj, dict) else None
    if isinstance(rid, str):
        m = ROUND_ID_RE.search(rid)
        if m:
            return int(m.group(1))
    return None


def read_timeline(feed_path: pathlib.Path):
    """Return (rounds_by_game, map_bounds) from one GRID feed.

    rounds_by_game[game_id] = list of {n, start, freeze_end, plant, end, sides},
    ordered by round number. All times are ISO strings, which compare correctly
    lexicographically.
    """
    rounds_by_game: dict[str, dict[int, dict]] = defaultdict(dict)
    open_round: dict[str, dict] = {}
    bounds: dict[str, dict] = {}

    def get_round(gid, n, ts=None):
        rd = rounds_by_game[gid].get(n)
        if rd is None and ts is not None:
            rd = {"n": n, "start": ts, "freeze_end": None, "plant": None,
                  "end": None, "sides": {}}
            rounds_by_game[gid][n] = rd
        return rd

    with open(feed_path, "rb") as fh:
        with zstandard.ZstdDecompressor().stream_reader(fh) as raw:
            for line in io.BufferedReader(raw, buffer_size=1 << 20):
                if not any(tag in line for tag in PHASE_EVENTS):
                    continue
                try:
                    env = orjson.loads(line)
                except orjson.JSONDecodeError:
                    continue
                ts = env.get("occurredAt")
                for ev in env.get("events") or ():
                    etype = ev.get("type")
                    actor = ev.get("actor") or {}
                    state = actor.get("state") or {}
                    delta = actor.get("stateDelta") or {}

                    # The delta names the game this event belongs to; seriesState
                    # may list every game in the series, so it is the fallback only.
                    gid = None
                    for g in (ev.get("seriesStateDelta") or {}).get("games") or ():
                        gid = g.get("id")
                        break
                    if gid is None and actor.get("type") == "game":
                        gid = actor.get("id")
                    if gid is None:
                        for g in (ev.get("seriesState") or {}).get("games") or ():
                            gid = g.get("id")
                            break
                    if gid is None:
                        continue

                    gmap = state.get("map") or delta.get("map")
                    if isinstance(gmap, dict) and gmap.get("bounds"):
                        bounds.setdefault(gmap.get("name"), gmap["bounds"])

                    if etype == "game-started-round":
                        segs = delta.get("segments") or state.get("segments") or []
                        n = segs[0].get("sequenceNumber") if segs else None
                        if n is None:
                            n = max(rounds_by_game[gid], default=0) + 1
                        rd = get_round(gid, n, ts)
                        rd["start"] = ts
                        open_round[gid] = rd
                    elif etype == "round-started-freezetime":
                        n = _round_number(actor) or max(rounds_by_game[gid], default=0) + 1
                        rd = get_round(gid, n, ts)
                        if rd["start"] is None or ts < rd["start"]:
                            rd["start"] = ts
                        sides = {t["id"]: t["side"] for t in state.get("teams") or ()
                                 if t.get("id") and t.get("side")}
                        if sides:
                            rd["sides"] = sides
                        open_round[gid] = rd
                    elif etype == "round-ended-freezetime":
                        n = _round_number(actor)
                        rd = get_round(gid, n, ts) if n is not None else open_round.get(gid)
                        if rd is not None:
                            rd["freeze_end"] = ts
                            sides = {t["id"]: t["side"] for t in state.get("teams") or ()
                                     if t.get("id") and t.get("side")}
                            if sides:
                                rd["sides"] = sides
                            open_round[gid] = rd
                    elif etype == "player-completed-plantBomb":
                        rd = open_round.get(gid)
                        if rd is not None and rd.get("plant") is None:
                            rd["plant"] = ts
                    elif etype == "game-ended-round":
                        rd = open_round.pop(gid, None)
                        if rd is not None:
                            rd["end"] = ts
    return ({g: [rounds_by_game[g][n] for n in sorted(rounds_by_game[g])]
             for g in rounds_by_game}, bounds)


def phase_for(rounds, ts):
    """Assign (round_number, phase) to a cast timestamp inside one game."""
    current = None
    for rd in rounds:
        if rd["start"] <= ts:
            current = rd
        else:
            break
    if current is None:
        return None, "unknown"
    freeze_end = current.get("freeze_end")
    plant = current.get("plant")
    if freeze_end is None or ts < freeze_end:
        return current["n"], "freeze"
    if plant is not None and ts >= plant:
        return current["n"], "post-plant"
    # elapsed seconds of round time; ISO strings sort correctly, so compare suffixes
    try:
        d = _seconds_between(freeze_end, ts)
    except ValueError:
        return current["n"], "early"
    if d <= 25:
        return current["n"], "early"
    if d <= 50:
        return current["n"], "mid"
    return current["n"], "late"


def _seconds_between(a: str, b: str) -> float:
    from datetime import datetime

    fmt = "%Y-%m-%dT%H:%M:%S.%fZ"
    return (datetime.strptime(b, fmt) - datetime.strptime(a, fmt)).total_seconds()


# --------------------------------------------------------------- cast stream
def iter_supplement(path: pathlib.Path):
    with zstandard.open(str(path), "rt", encoding="utf-8") as f:
        for line in f:
            try:
                yield orjson.loads(line)
            except orjson.JSONDecodeError:
                continue


def side_of(rounds, round_no, team_id, fallback):
    if round_no is not None:
        for rd in rounds:
            if rd["n"] == round_no and rd["sides"].get(team_id):
                return rd["sides"][team_id]
    return fallback


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", default="../stl-data")
    ap.add_argument("--out", default="build/casts.parquet")
    ap.add_argument("--limit", type=int, default=0, help="only first N series (debug)")
    ap.add_argument("--shard", type=int, default=0)
    ap.add_argument("--shards", type=int, default=1)
    ap.add_argument("--resume", action="store_true", help="skip series already extracted")
    args = ap.parse_args()

    data_dir = pathlib.Path(args.data_dir).resolve()
    out = pathlib.Path(args.out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    games, roster, series_meta = load_meta(data_dir)
    feeds = sorted((data_dir / "val").glob("events_*_grid.jsonl.zst"))
    if args.shards > 1:
        feeds = feeds[args.shard :: args.shards]
    if args.limit:
        feeds = feeds[: args.limit]

    rows = []
    bounds: dict[str, dict] = {}
    stats = {"series": 0, "feeds": 0, "casts_total": 0, "casts_in_grid": 0,
             "casts_without_roster": 0, "quality": defaultdict(int), "missing_round": 0}
    series_game_counts: dict[str, set] = defaultdict(set)

    done_file = out.parent / f".done_{out.stem}.json"
    jsonl_out = out.parent / f"{out.stem}.jsonl"
    done = set(json.loads(done_file.read_text())) if done_file.exists() else set()
    total_feeds = len([f for f in feeds if f.name.split("_")[1] not in done])

    def flush_rows(buffer):
        with open(jsonl_out, "a", encoding="utf-8") as fh:
            for r in buffer:
                fh.write(json.dumps(dict(zip(COLS, r))) + "\n")
        done_file.write_text(json.dumps(sorted(done)))

    for i, feed in enumerate(feeds, 1):
        sid = feed.name.split("_")[1]
        if args.resume and sid in done:
            continue
        rounds_by_game, fbounds = read_timeline(feed)
        for k, v in fbounds.items():
            bounds.setdefault(k, v)
        supp = data_dir / "val-ability-supplements" / f"{sid}.jsonl.zst"
        if not supp.exists():
            continue
        for cast in iter_supplement(supp):
            stats["casts_total"] += 1
            stats["quality"][cast.get("quality") or "unknown"] += 1
            if not cast.get("in_grid"):
                continue
            stats["casts_in_grid"] += 1
            gid = cast.get("game_id")
            pid = str(cast.get("player_id"))
            g = games.get(gid)
            ros = roster.get((gid, pid))
            if g is None or ros is None:
                stats["casts_without_roster"] += 1
                continue
            rounds = rounds_by_game.get(gid, [])
            ts = cast.get("occurred_at") or ""
            rn, phase = phase_for(rounds, ts)
            if rn is None:
                stats["missing_round"] += 1
            team_id = ros["team_id"]
            side = side_of(rounds, rn, team_id, ros["side"])
            pos = ((cast.get("interpolated") or {}).get("position")) or {}
            view = ((cast.get("interpolated") or {}).get("view")) or {}
            x, y, z = pos.get("x"), pos.get("y"), pos.get("z")
            vx, vy, vz = view.get("x"), view.get("y"), view.get("z")
            if x is None or y is None:
                continue
            rows.append(
                (
                    sid,
                    gid,
                    g["map"],
                    series_meta.get(sid, {}).get("event", ""),
                    team_id,
                    team_name(g, team_id),
                    side,
                    pid,
                    ros["player_name"],
                    ros["character_name"],
                    cast.get("ability"),
                    cast.get("slot"),
                    phase,
                    rn if rn is not None else -1,
                    round(x, 1),
                    round(y, 1),
                    round(z or 0.0, 1),
                    round(vx or 0.0, 4),
                    round(vy or 0.0, 4),
                    round(vz or 0.0, 4),
                    cast.get("quality") or "unknown",
                    ts,
                    g["valid"],
                )
            )
            series_game_counts[sid].add(gid)
        stats["feeds"] += 1
        done.add(sid)
        if i % 10 == 0:
            flush_rows(rows)
            rows.clear()
            print(f"[{i}/{len(feeds)}] done={len(done)}", flush=True)

    flush_rows(rows)

    stats["series"] = len(series_game_counts)

    import pandas as pd

    cols = COLS
    if jsonl_out.exists():
        df = pd.read_json(jsonl_out, lines=True, dtype=False)
        for c in ("round", "x", "y", "z", "vx", "vy", "vz"):
            df[c] = pd.to_numeric(df[c], errors="coerce")
        df.to_parquet(out, index=False)
    else:
        df = pd.DataFrame(rows, columns=cols)

    (out.parent / "bounds.json").write_text(json.dumps(bounds, indent=1))
    summary = {
        "series": stats["series"],
        "feeds": stats["feeds"],
        "casts_total": stats["casts_total"],
        "casts_in_grid": stats["casts_in_grid"],
        "casts_without_roster": stats["casts_without_roster"],
        "missing_round": stats["missing_round"],
        "quality": dict(stats["quality"]),
        "maps": sorted(df["map"].unique().tolist()),
        "games": int(df["game_id"].nunique()),
        "agents": int(df["agent"].nunique()),
        "abilities": int(df["ability"].nunique()),
        "teams": int(df["team"].nunique()),
        "players": int(df["player"].nunique()),
    }
    (out.parent / "extract_summary.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))


def team_name(game, team_id):
    if game["team1_id"] == team_id:
        return game["team1_name"]
    if game["team2_id"] == team_id:
        return game["team2_name"]
    return team_id


if __name__ == "__main__":
    sys.exit(main())
