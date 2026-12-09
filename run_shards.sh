#!/bin/bash
cd /workspace/work/inc050/c9-utility-lens
mkdir -p build/shards
for i in 0 1 2 3; do
  timeout 250 python3 pipeline/extract_casts.py --data-dir ../stl-data \
    --out build/shards/casts_$i.parquet --shard $i --shards 4 --resume \
    > build/shards/log_$i.txt 2>&1 &
done
wait
