#!/usr/bin/env bash
# The «Is it the layer's?» hold (README): the no-isolated-vm control, then the big-malloc counter in the worker.
# Recorded in two holds: `control 2 0 16` and the counter, then `control 3 1 4` alone (`hold-b.sh` in runs/h4.tar.gz).
#   layer.sh <out dir> <variants dir> <template.tar.gz> <minfo.node>     (run.sh h4 calls it under the lock)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$1 variants=$2 artifact=$3 addon=$4
# Its files are appended to: a second run into the same dir would mix with the first.
if [ -n "$(ls -A "$out" 2>/dev/null)" ]; then echo "$out not empty: give a fresh dir" >&2; exit 1; fi
mkdir -p "$out"
while [ "$(cut -d' ' -f1 /proc/loadavg | cut -d. -f1)" -ge 20 ]; do sleep 10; done
echo "[$(date -Is)] load $(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$out/loads.txt"
T=glibc.malloc.mmap_threshold=131072
control() { # <reps> <threads…>
  local reps=$1 rep threads pins tun; shift
  for rep in $(seq "$reps"); do for threads in "$@"; do for pins in "" --no-pins; do for tun in "" "$T"; do
    env ${tun:+GLIBC_TUNABLES=$tun} node --expose-gc "$here/no-ivm.mjs" --addon "$addon" --threads $threads --iters 300 $pins >> "$out/no-ivm.jsonl"
  done; done; done; done
}
control 2 0 16
control 3 1 4
echo "[$(date -Is)] load $(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$out/loads.txt"
node "$here/no-ivm-table.mjs" "$out/no-ivm.jsonl" | tee "$out/no-ivm.md"
node "$here/plan.mjs" --variants "$variants" --artifact "$artifact" --out "$out/blocks" bigalloc:rotation:1:300 bigalloc:runCode:1:200
echo "[$(date -Is)] load $(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$out/loads.txt"
for b in "$out"/blocks/*-c1; do node "$here/bigalloc.mjs" "$b" --sigs 14; done | tee "$out/bigalloc.md"
