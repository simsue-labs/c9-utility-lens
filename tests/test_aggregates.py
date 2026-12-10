"""Contract checks for the shipped aggregates.

Run: python3 tests/test_aggregates.py
Exit code 0 means every shipped dashboard file is internally consistent.
"""
from __future__ import annotations

import json
import pathlib
import sys

DATA = pathlib.Path(__file__).resolve().parents[1] / "dashboard" / "data"
PHASES = {"freeze", "early", "mid", "late", "post-plant"}
SIDES = {"attacker", "defender"}
failures: list[str] = []


def check(cond, msg):
    if not cond:
        failures.append(msg)


def decode(s):
    out = []
    for part in s.split(","):
        if not part:
            continue
        i, c = part.split(":")
        out.append((int(i), int(c)))
    return out


meta = json.loads((DATA / "meta.json").read_text())
cov = meta["coverage"]

check(cov["casts"] > 1_000_000, f"cast count too low: {cov['casts']}")
check(cov["series"] >= 850, f"series coverage too low: {cov['series']}")
check(cov["games"] >= 2000, f"game coverage too low: {cov['games']}")
check(len(meta["teams"]) > 100, "team table too small")
check(meta["grid"] in (32, 36, 48) and meta["sectors"] == 16, "grid/sector constants changed")

team_names = {t["name"] for t in meta["teams"]}
check("Cloud9" in team_names, "Cloud9 missing from team table")
check("Cloud9 GC" in team_names, "Cloud9 GC missing from team table")

total = 0
for name, info in meta["maps"].items():
    path = DATA / f"map_{name}.json"
    check(path.exists(), f"missing {path.name}")
    if not path.exists():
        continue
    md = json.loads(path.read_text())
    total += md["casts"]
    check(md["name"] == name, f"{name}: name mismatch")
    check(len(md["sites"]) in (2, 3), f"{name}: expected 2-3 site clusters, got {len(md['sites'])}")
    check(0.95 <= sum(s["share"] for s in md["sites"]) <= 1.02, f"{name}: plant share off")

    all_layer = md["layers"]["all"][""]
    check(set(all_layer) == {f"{s}|{p}" for s in SIDES for p in PHASES},
          f"{name}: expected 10 side|phase slices, got {len(all_layer)}")
    layer_total = 0
    for sl, cells in all_layer.items():
        side, phase = sl.split("|")
        check(phase in PHASES and side in SIDES, f"{name}: bad slice {sl}")
        vals = decode(cells)
        check(all(0 <= i < md["grid"] ** 2 for i, _ in vals), f"{name}:{sl} cell out of range")
        check(all(c > 0 for _, c in vals), f"{name}:{sl} has non-positive counts")
        layer_total += sum(c for _, c in vals)
    check(layer_total == md["casts"], f"{name}: layer total {layer_total} != casts {md['casts']}")
    check(abs(sum(md["phaseShare"].values()) - 1) < 0.02, f"{name}: phase share does not sum to 1")

    for layer in ("agent", "ability", "team", "band", "player"):
        check(layer in md["layers"], f"{name}: missing layer {layer}")
        for key, slices in md["layers"][layer].items():
            check(len(slices) > 0, f"{name}:{layer}:{key} empty")
            for sl, cells in slices.items():
                check("|" in sl, f"{name}:{layer}:{key} bad slice {sl}")
                check(len(decode(cells)) > 0, f"{name}:{layer}:{key}:{sl} empty cells")

    # rays must line up with the phase vocabulary
    for layer, keys in md["rays"].items():
        for key, per_phase in keys.items():
            for ph, arr in per_phase.items():
                check(ph in PHASES, f"{name}: ray phase {ph}")
                check(len(arr) == meta["sectors"], f"{name}: ray sector width {len(arr)}")

check(abs(total - cov["casts"]) <= cov["casts"] * 0.01,
      f"map cast sum {total} vs coverage {cov['casts']}")

# Cloud9 must actually own utility in the shipped data
c9_maps = [r for r in meta["teamMaps"] if r["team"] == "Cloud9"]
check(len(c9_maps) >= 5, f"Cloud9 has only {len(c9_maps)} map rows")

if failures:
    print(f"FAIL ({len(failures)})")
    for f in failures:
        print(" -", f)
    sys.exit(1)

print(f"OK — {len(meta['maps'])} maps, {total:,} casts, {len(meta['teams'])} teams, "
      f"Cloud9 across {len(c9_maps)} maps")
