# Guidelines for Junie / JetBrains AI in this repository

You are working on **C9 Utility Lens**, a hackathon entry for *Sky's The Limit 2026 — Cloud9 x
JetBrains* (category 1: VAL/GC Utility Placement & Ability Analysis Engine).

## Hard rules

1. **Never commit GRID data.** The official hackathon data lives outside the repo (default
   `../stl-data`, override with `STL_DATA_DIR`). No `.zst`, `.jsonl`, `.parquet`, `.sqlite`,
   `.duckdb`, no copy of `meta/`, no per-event extract may be added, staged or pushed — not even in
   a private repo. Before any commit run
   `git diff --cached --name-only | grep -Ei '\.(zst|jsonl|parquet|sqlite|duckdb)$'` and expect no
   output.
2. **Derived event-level data stays in `build/`** (git-ignored). Only aggregates may ship:
   grid-cell counts, direction histograms, cluster centroids, per-team/per-agent totals.
3. **No network in the dashboard.** It is a static site: `dashboard/index.html` + `app.js` +
   `dashboard/data/*.json`. No CDN, no fonts, no analytics.

## Pipeline contracts

* `pipeline/extract_casts.py` — one row per ability cast; joins the supplement on `grid_event_id`.
  The game id for an event comes from `seriesStateDelta.games[0].id` first (`seriesState.games`
  can list every game in the series and points at the wrong one).
* Round phase rules: `freeze` before `round-ended-freezetime`; `post-plant` after
  `player-completed-plantBomb`; otherwise 0–25 s `early`, 25–50 s `mid`, 50 s+ `late` of round
  time.
* Side comes from the round state (`round-started-freezetime` actor state), never from the roster
  column, so half-time and overtime swaps stay correct.
* `pipeline/build_dashboard_data.py` must scan one map at a time (memory stays flat) and keep the
  sparse cell encoding.

## UI conventions

* Vanilla JS + canvas, no framework, no build step.
* Every number shown must carry its sample size; slices with < 3 casts are dropped in the pipeline
  and < 200 casts are flagged as "low sample" in the UI.
* Site labels are geometric (west/central/east) and must never be presented as official callouts.
