"""Stage 2: turn the per-cast extract into the static aggregate files the
dashboard reads. Only aggregate counts, histograms and cluster centroids are
written here — never individual casts or positions.

The per-cast table is scanned one map at a time so memory stays flat.

    python pipeline/build_dashboard_data.py --casts build/casts.parquet \
        --bounds build/bounds.json --sites build/sites_raw.json \
        --out dashboard/data
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from collections import Counter, defaultdict

import numpy as np
import pandas as pd
import pyarrow.dataset as ds

GRID = 32  # heatmap cells per axis
SECTORS = 16  # aim direction bins
PHASES = ["freeze", "early", "mid", "late", "post-plant"]
MIN_SLICE = 3  # drop filter slices with fewer casts
MIN_LAYER_TOTAL = {"team": 400, "player": 800, "ability": 30, "agent": 20}  # keep the static payload small
SITE_RADIUS = 900.0  # cm: casts within this radius of a site centroid count as "near site"

COLUMNS = [
    "series_id", "game_id", "map", "event", "team", "side", "player", "player_id",
    "agent", "ability", "phase", "x", "y", "vx", "vy", "occurred_at", "quality",
]
PLAYER_MIN_CASTS = 450  # per map: keeps the player heatmap layer small


def band_of(event: str) -> str:
    if "Masters" in event:
        return "masters"
    if "Game Changers" in event:
        return "game-changers"
    if "Americas" in event:
        return "americas"
    return "other"


def site_clusters(raw_sites, maps):
    sys.path.insert(0, str(pathlib.Path(__file__).parent))
    from build_sites import kmeans

    out = {}
    for m in maps:
        pts = raw_sites.get(m) or []
        k = 3 if m in ("haven", "lotus") else 2
        clusters = sorted(kmeans([tuple(p) for p in pts], k), key=lambda c: c[0][0])
        labels = ["west", "central", "east"][: len(clusters)] if k == 3 else ["west", "east"]
        total = sum(c[1] for c in clusters) or 1
        out[m] = [
            {"label": labels[i], "x": round(c[0][0]), "y": round(c[0][1]),
             "share": round(c[1] / total, 3)}
            for i, c in enumerate(clusters)
        ]
    return out


def pack(counter):
    return ",".join(f"{i}:{n}" for i, n in sorted(counter.items()))


def nearest_site(bounds, size, cell, sites_list):
    x = bounds["min"]["x"] + ((cell % GRID) + 0.5) * size[0] / GRID
    y = bounds["min"]["y"] + ((cell // GRID) + 0.5) * size[1] / GRID
    best, bestd = None, 1e18
    for s in sites_list:
        d = (x - s["x"]) ** 2 + (y - s["y"]) ** 2
        if d < bestd:
            best, bestd = s["label"], d
    return best


def site_distribution(sub, sites_list):
    if not len(sub):
        return {}
    total = len(sub)
    counts = Counter()
    for s in sites_list:
        near = ((sub["x"] - s["x"]) ** 2 + (sub["y"] - s["y"]) ** 2) < SITE_RADIUS ** 2
        counts[s["label"]] = int(near.sum())
    far = total - sum(counts.values())
    out = {k: round(v / total, 3) for k, v in counts.items()}
    out["elsewhere"] = round(max(0, far) / total, 3)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--casts", default="build/casts.parquet")
    ap.add_argument("--bounds", default="build/bounds.json")
    ap.add_argument("--sites", default="build/sites_raw.json")
    ap.add_argument("--out", default="dashboard/data")
    args = ap.parse_args()

    out_dir = pathlib.Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    bounds = json.loads(pathlib.Path(args.bounds).read_text())
    raw_sites = json.loads(pathlib.Path(args.sites).read_text()) if pathlib.Path(args.sites).exists() else {}
    dataset = ds.dataset(args.casts, format="parquet")
    phase_filter = ds.field("phase").isin(PHASES)

    # global accumulators
    g_agent = Counter()
    g_agent_ability = Counter()
    g_agent_phase = Counter()
    g_agent_side = Counter()
    g_agent_map = defaultdict(set)
    g_agent_team = defaultdict(set)
    g_team = Counter()
    g_team_agent = Counter()
    g_team_phase = Counter()
    g_team_side = Counter()
    g_team_series = defaultdict(set)
    g_team_map = defaultdict(set)
    g_team_map_casts = Counter()
    g_team_map_agent = Counter()
    g_team_map_phase = Counter()
    g_team_map_sites = {}
    g_team_player = Counter()
    g_band = Counter()
    g_band_phase = Counter()
    g_players = set()
    g_quality = Counter()
    g_series = set()
    g_games = set()
    g_events = set()
    date_min, date_max = None, None

    maps = sorted(bounds)
    sites = site_clusters(raw_sites, maps)
    totals = {}

    for m in maps:
        table = dataset.to_table(columns=COLUMNS, filter=(ds.field("map") == m) & phase_filter)
        if table.num_rows == 0:
            continue
        df = table.to_pandas()
        del table
        b, size = bounds[m], (bounds[m]["max"]["x"] - bounds[m]["min"]["x"],
                              bounds[m]["max"]["y"] - bounds[m]["min"]["y"])
        df["cx"] = np.clip(((df["x"] - b["min"]["x"]) / size[0] * GRID).astype(int), 0, GRID - 1)
        df["cy"] = np.clip(((df["y"] - b["min"]["y"]) / size[1] * GRID).astype(int), 0, GRID - 1)
        df["cell"] = df["cy"] * GRID + df["cx"]
        df["sector"] = (
            (np.degrees(np.arctan2(df["vy"], df["vx"])) % 360) / (360 / SECTORS)
        ).astype(int) % SECTORS
        df["band"] = [band_of(e) for e in df["event"]]
        pcounts = df.groupby("player_id").size()
        keep = set(pcounts[pcounts >= PLAYER_MIN_CASTS].index)

        cube = defaultdict(Counter)
        rays = defaultdict(Counter)
        cell_sectors = defaultdict(Counter)  # (slice, cell) -> sector counts
        for row in df[["side", "phase", "agent", "ability", "team", "cell", "sector",
                       "band", "player_id", "player"]].itertuples(index=False):
            side, phase, agent, ability, team, cell, sector, band, pid, pname = row
            sl = f"{side}|{phase}"
            cube[("all", "", sl)][cell] += 1
            cube[("agent", agent, sl)][cell] += 1
            cube[("ability", ability, sl)][cell] += 1
            cube[("team", team, sl)][cell] += 1
            cube[("band", band, sl)][cell] += 1
            if pid in keep:
                cube[("player", pname, sl)][cell] += 1
            rays[("all", "", phase)][sector] += 1
            rays[("agent", agent, phase)][sector] += 1
            rays[("ability", ability, phase)][sector] += 1
            rays[("band", band, phase)][sector] += 1
            rays[("team", team, phase)][sector] += 1
            if pid in keep:
                rays[("player", pname, phase)][sector] += 1
            cell_sectors[(sl, cell)][sector] += 1

        layers = {"all": {}, "agent": {}, "ability": {}, "team": {}, "band": {}, "player": {}}
        for (layer, key, sl), cnt in cube.items():
            if sum(cnt.values()) >= MIN_SLICE:
                layers[layer].setdefault(key, {})[sl] = pack(cnt)
        for layer, floor in MIN_LAYER_TOTAL.items():
            layers[layer] = {
                k: v for k, v in layers[layer].items()
                if sum(int(p.split(":")[1]) for c in v.values() for p in c.split(",")) >= floor
            }
        ray_out = {}
        for (layer, key, ph), cnt in rays.items():
            ray_out.setdefault(layer, {}).setdefault(key, {})[ph] = [
                cnt.get(s, 0) for s in range(SECTORS)
            ]

        def hotspot_list(cnt):
            if not cnt or sum(cnt.values()) < 10:
                return []
            total = sum(cnt.values())
            return [
                {"cell": c, "n": n, "share": round(n / total, 3),
                 "x": round(b["min"]["x"] + ((c % GRID) + 0.5) * size[0] / GRID),
                 "y": round(b["min"]["y"] + ((c // GRID) + 0.5) * size[1] / GRID),
                 "site": nearest_site(b, size, c, sites[m])}
                for c, n in cnt.most_common(4)
            ]

        # per-slice dominant aim direction per origin cell (for the aim rays overlay)
        cell_aim = {}
        for (sl, cell), cnt in cell_sectors.items():
            total = sum(cnt.values())
            if total < 25:
                continue
            sector, n = cnt.most_common(1)[0]
            cell_aim.setdefault(sl, []).append((cell, sector, n, total))
        cell_rays = {
            sl: ",".join(f"{c}:{sec}:{n}:{tot}" for c, sec, n, tot in sorted(items))
            for sl, items in cell_aim.items()
        }

        hotspots = {
            sl: hotspot_list(cube.get(("all", "", sl)))
            for sl in [f"{s2}|{p}" for s2 in ("attacker", "defender") for p in PHASES]
        }
        band_hotspots = {}
        for bn in ("americas", "masters", "game-changers"):
            band_hotspots[bn] = {
                sl: hotspot_list(cube.get(("band", bn, sl)))
                for sl in [f"{s2}|{p}" for s2 in ("attacker", "defender") for p in PHASES]
            }

        phase_counts = df["phase"].value_counts().to_dict()
        payload = {
            "name": m, "grid": GRID, "bounds": b,
            "casts": int(len(df)),
            "games": int(df["game_id"].nunique()),
            "series": int(df["series_id"].nunique()),
            "sites": sites[m],
            "layers": layers,
            "rays": ray_out,
            "cellRays": cell_rays,
            "hotspots": hotspots,
            "bandHotspots": band_hotspots,
            "bands": {
                bn: {
                    "casts": int((df["band"] == bn).sum()),
                    "phaseShare": {p: round((df[df["band"] == bn]["phase"] == p).mean(), 3) for p in PHASES},
                    "siteShare": site_distribution(df[df["band"] == bn], sites[m]),
                    "agents": [{"name": k, "casts": int(v)} for k, v in
                               df[df["band"] == bn].groupby("agent").size()
                               .sort_values(ascending=False).head(5).items()],
                }
                for bn in ("americas", "masters", "game-changers")
                if (df["band"] == bn).any()
            },
            "top": {
                "agents": [{"name": k, "casts": int(v)}
                           for k, v in df.groupby("agent").size().sort_values(ascending=False).head(14).items()],
                "abilities": [{"agent": a, "ability": ab, "casts": int(v)}
                              for (a, ab), v in df.groupby(["agent", "ability"]).size()
                              .sort_values(ascending=False).head(20).items()],
                "teams": [{"name": k, "casts": int(v)}
                          for k, v in df.groupby("team").size().sort_values(ascending=False).head(30).items()],
            },
            "phaseShare": {p: round(phase_counts.get(p, 0) / len(df), 3) for p in PHASES},
            "siteShare": site_distribution(df, sites[m]),
            "bytes": {k: sum(len(v) for v in val.values()) for k, val in layers.items()},
        }
        path = out_dir / f"map_{m}.json"
        path.write_text(json.dumps(payload, separators=(",", ":")))
        totals[m] = {"casts": payload["casts"], "games": payload["games"],
                     "bytes": path.stat().st_size, "slices": payload["bytes"]}

        # ---- global accumulation from this map's rows
        for (agent, ability), n in df.groupby(["agent", "ability"]).size().items():
            g_agent_ability[(agent, ability)] += int(n)
        for agent, n in df.groupby("agent").size().items():
            g_agent[agent] += int(n)
        for (agent, phase), n in df.groupby(["agent", "phase"]).size().items():
            g_agent_phase[(agent, phase)] += int(n)
        for (agent, side), n in df.groupby(["agent", "side"]).size().items():
            g_agent_side[(agent, side)] += int(n)
        for agent in df["agent"].unique():
            g_agent_map[agent].add(m)
        for (agent, team) in df[["agent", "team"]].drop_duplicates().itertuples(index=False):
            g_agent_team[agent].add(team)
        for team, n in df.groupby("team").size().items():
            g_team[team] += int(n)
        for (team, agent), n in df.groupby(["team", "agent"]).size().items():
            g_team_agent[(team, agent)] += int(n)
        for (team, phase), n in df.groupby(["team", "phase"]).size().items():
            g_team_phase[(team, phase)] += int(n)
        for (team, side), n in df.groupby(["team", "side"]).size().items():
            g_team_side[(team, side)] += int(n)
        for (team, pname), n in df.groupby(["team", "player"]).size().items():
            g_team_player[(team, pname)] += int(n)
        for (team, m2), n in df.groupby(["team", "map"]).size().items():
            g_team_map_casts[(team, m2)] += int(n)
        for (team, m2, agent), n in df.groupby(["team", "map", "agent"]).size().items():
            g_team_map_agent[(team, m2, agent)] += int(n)
        for (team, m2, phase), n in df.groupby(["team", "map", "phase"]).size().items():
            g_team_map_phase[(team, m2, phase)] += int(n)
        for team in df["team"].unique():
            g_team_map_sites[(team, m)] = site_distribution(df[df["team"] == team], sites[m])
        for (team, m2) in df[["team", "map"]].drop_duplicates().itertuples(index=False):
            g_team_map[team].add(m2)
        for (team, s) in df[["team", "series_id"]].drop_duplicates().itertuples(index=False):
            g_team_series[team].add(s)
        for bn, n in df.groupby("band").size().items():
            g_band[bn] += int(n)
        for (bn, ph), n in df.groupby(["band", "phase"]).size().items():
            g_band_phase[(bn, ph)] += int(n)
        g_players.update(df["player_id"].unique().tolist())
        g_series.update(df["series_id"].unique().tolist())
        g_games.update(df["game_id"].unique().tolist())
        g_events.update(df["event"].unique().tolist())
        for k, v in df["quality"].value_counts().items():
            g_quality[k] += int(v)
        dmin, dmax = df["occurred_at"].min(), df["occurred_at"].max()
        date_min = dmin if date_min is None or dmin < date_min else date_min
        date_max = dmax if date_max is None or dmax > date_max else date_max
        del df, cube, rays, cell_sectors, cell_aim, cell_rays
        print(f"{m}: {totals[m]['casts']:,} casts, {totals[m]['bytes']/1e6:.2f} MB", flush=True)

    # ------------------------------------------------------------------ meta
    agents_meta = []
    for agent, n in g_agent.most_common():
        abilities = sorted(
            ((ab, c) for (a, ab), c in g_agent_ability.items() if a == agent),
            key=lambda x: -x[1],
        )[:6]
        agents_meta.append({
            "name": agent, "casts": n,
            "abilities": [{"name": k, "casts": c} for k, c in abilities],
            "phases": {p: round(g_agent_phase.get((agent, p), 0) / n, 3) for p in PHASES},
            "sides": {s: round(g_agent_side.get((agent, s), 0) / n, 3) for s in ("attacker", "defender")},
            "maps": len(g_agent_map[agent]),
            "teams": len(g_agent_team[agent]),
        })

    teams_meta = []
    for team, n in g_team.most_common():
        tops = sorted(((a, c) for (t, a), c in g_team_agent.items() if t == team), key=lambda x: -x[1])[:6]
        teams_meta.append({
            "name": team, "casts": n,
            "series": len(g_team_series[team]),
            "maps": len(g_team_map[team]),
            "agents": [{"name": a, "casts": c} for a, c in tops],
            "players": [{"name": pl, "casts": c} for (t2, pl), c in
                        sorted(((k, v) for k, v in g_team_player.items() if k[0] == team),
                               key=lambda x: -x[1])[:8]],
            "phases": {p: round(g_team_phase.get((team, p), 0) / n, 3) for p in PHASES},
            "sides": {s: round(g_team_side.get((team, s), 0) / n, 3) for s in ("attacker", "defender")},
        })

    team_maps = []
    for (team, m2), n in sorted(g_team_map_casts.items(), key=lambda x: -x[1]):
        if n < 50:
            continue
        tops = sorted(((a, c) for (t, mm, a), c in g_team_map_agent.items()
                       if t == team and mm == m2), key=lambda x: -x[1])[:3]
        team_maps.append({
            "team": team, "map": m2, "casts": n,
            "agents": [{"name": a, "casts": c} for a, c in tops],
            "players": [{"name": pl, "casts": c} for (t2, pl), c in
                        sorted(((k, v) for k, v in g_team_player.items() if k[0] == team),
                               key=lambda x: -x[1])[:8]],
            "phases": {p: round(g_team_map_phase.get((team, m2, p), 0) / n, 3) for p in PHASES},
            "sites": g_team_map_sites.get((team, m2)),
        })

    meta = {
        "generated": pd.Timestamp.now("UTC").strftime("%Y-%m-%d"),
        "coverage": {
            "series": len(g_series), "games": len(g_games),
            "casts": sum(g_agent.values()), "maps": len(totals),
            "agents": len(g_agent), "abilities": len({ab for (_, ab) in g_agent_ability}),
            "teams": len(g_team), "players": len(g_players),
            "dateMin": str(date_min)[:10], "dateMax": str(date_max)[:10],
            "events": sorted(g_events), "quality": dict(g_quality),
        },
        "phases": PHASES, "grid": GRID, "sectors": SECTORS,
        "bands": {
            bn: {"casts": n,
                 "phaseShare": {p: round(g_band_phase.get((bn, p), 0) / n, 3) for p in PHASES}}
            for bn, n in g_band.most_common()
        },
        "maps": totals, "sites": sites, "agents": agents_meta, "teams": teams_meta,
        "teamMaps": team_maps,
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=1))
    print(f"map files total {sum(t['bytes'] for t in totals.values())/1e6:.1f} MB, "
          f"meta {(out_dir / 'meta.json').stat().st_size/1e6:.2f} MB")


if __name__ == "__main__":
    main()
