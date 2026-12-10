# C9 Utility Lens

**Every VALORANT ability cast in GRID's pro corpus — from where, aiming where, in which round state, for which team — and what the other side should do about it.**

Built for the **Sky's The Limit 2026 – Cloud9 x JetBrains** hackathon, category 1:
*VAL/GC Utility Placement & Ability Analysis Engine*.

> **Live demo:** https://simsue-labs.github.io/c9-utility-lens/
> **Video:** _(3-minute walkthrough — linked from the Devpost submission)_

| Atlas | Cloud9 Scout |
|---|---|
| ![Atlas view](docs/screenshot-atlas.png) | ![Cloud9 scouting](docs/screenshot-scout.png) |

![Counter insights](docs/screenshot-insights.png)

---

## What it does

| Tab | Question it answers |
|---|---|
| **Atlas** | Where does utility get cast on this map, from which cells, aiming where, in which round phase, by which agent / ability / team / player / event band? The aim rays are drawn per origin cell from that cell's dominant cast direction in the selected slices. |
| **Cloud9 Scout** | What does Cloud9 (and Cloud9 GC) actually do with their utility — agent pool, phase profile, map load, and how it compares to a chosen opponent on the same map? |
| **Counter Insights** | What should the other side prepare for, band by band (VCT Americas / Masters / Game Changers)? Each card is generated from measured distributions, with its sample size. |
| **Method** | Full pipeline, coverage and data limits. |

## Coverage

| Metric | Value |
|---|---|
| Series (GRID feeds joined to ability supplements) | **856** |
| Maps (games) | **2,081** |
| Ability casts with an interpolated cast position + aim vector | **1,398,030** |
| Maps played | 13 (haven, lotus, pearl, split, ascent, sunset, bind, icebox, fracture, corrode, breeze, abyss, summit) |
| Agents / abilities / teams / players | 29 / 111 / 176 / 819 |
| Events | 39 (VCT Americas 2025 — 2026, Masters Toronto, Game Changers BR/LATAM/NA/EMEA/JPN/KR/SEA/Oceania/Pacific/Championship) |
| Date range | 2025-01-16 → 2026-09-03 |

## How it is built

```
GRID feed (JSONL.zst)            ability supplement (JSONL.zst)
  player-used-ability ────────────► grid_event_id join
  game-started-round                 position (x, y, z)
  round-ended-freezetime             view vector (aim)
  player-completed-plantBomb         quality flags
  game-ended-round
        │                                  │
        ▼                                  ▼
  round timeline per game          cast stream per series
        └──────────► pipeline/extract_casts.py ◄──────────┘
                            │  one row per cast (~1.4 M rows)
                            ▼
                pipeline/build_dashboard_data.py
                  · grid cells (32×32 over map bounds)
                  · aim sectors (16 bins)
                  · site clusters from bomb plants (k-means)
                  · aggregate cubes: all / agent / ability / team / player / band × side × phase
                            │
                            ▼
                 dashboard/data/*.json  (aggregates only)
                            │
                            ▼
                 dashboard/index.html + app.js  (no framework, no network)
```

**Round phases** are rebuilt from the feed itself: `freeze` (buy phase), `early` (0–25 s of round
time), `mid` (25–50 s), `late` (50 s+), `post-plant` (from the plant event to the round end). Side
comes from the live round state, so half-time and overtime swaps are respected.

**Site clusters** are not hand-drawn callouts: bomb-plant positions are k-means clustered per map
(2 clusters, 3 on Haven/Lotus) and labelled **west / central / east** purely geometrically. Every
"near site" number in the UI is a distance to those centroids (≤ 9 m), not to an official callout.

## Run it

The dashboard is a static site. Aggregates ship in `dashboard/data/`, so it runs from a plain
HTTP server with no build step and no network calls:

```bash
cd dashboard
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` straight from the filesystem will not work: the page fetches the JSON files.

## Rebuild the data (requires the GRID hackathon data)

The GRID data is licensed for the hackathon only and **is not in this repository**. Clone the
official starter repo next to this project and point the pipeline at it:

```bash
git clone --filter=blob:none --sparse https://github.com/cloud9esports/stl-hackathon-2026-grid-starter.git ../stl-data
cd ../stl-data && git sparse-checkout set val val-ability-supplements meta
cd -
pip install pandas numpy pyarrow orjson zstandard

python pipeline/build_bounds.py --data-dir ../stl-data --out build/bounds.json
python pipeline/extract_casts.py --data-dir ../stl-data --out build/casts.parquet
python pipeline/build_sites.py  --data-dir ../stl-data --out build/sites_raw.json
python pipeline/build_dashboard_data.py \
  --casts build/casts.parquet --bounds build/bounds.json --sites build/sites_raw.json \
  --out dashboard/data
```

Extraction streams every feed once (~1.4 GB compressed, ~120 GB decompressed) and takes about
6–7 minutes on four cores; `extract_casts.py --shard i --shards 4 --resume` splits the work and can
be resumed. Everything derived event-by-event lands in `build/`, which is git-ignored.

## Repository layout

```
pipeline/
  build_bounds.py           map playable bounds
  extract_casts.py          feed + supplement join → one row per cast
  build_sites.py            bomb-plant clustering → site centroids
  build_dashboard_data.py   aggregates → dashboard/data/*.json
dashboard/
  index.html, style.css, app.js   static UI (vanilla JS + canvas)
  data/                            aggregates: meta.json, map_<name>.json
docs/                              screenshots
tests/                             aggregate contract checks
```

## Data ethics / license

* The GRID event feeds, ability supplements, metadata tables and any per-event extract are **not**
  in this repository and never will be — `build/` is ignored and drops every `*.zst`, `*.jsonl`,
  `*.parquet`.
* Only aggregate counts (grid cells, direction histograms, cluster centroids, per-team/per-agent
  totals) are published. No single cast, position or round can be recovered from them.
* Code and documentation are MIT licensed (see [LICENSE](LICENSE)). Match data is © GRID eSports GmbH and Riot Games, Inc.,
  with the full notice in [DATA.md](DATA.md),
  used under the hackathon license. VALORANT is a trademark of Riot Games, Inc. This project is not
  endorsed by Riot Games.

## Built with JetBrains tooling

See [TOOLING.md](TOOLING.md) for exactly how JetBrains AI Assistant and the Junie CLI were used in
this build, plus the `.idea/` and `.junie/` project artifacts that ship with the repo.
