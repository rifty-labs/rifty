#!/usr/bin/env bash
# One command from a checkout (README.md here): install, build, template artifact (once), the measurement addon,
# the variant builds, then each hold's blocks under /tmp/rifty-heavy.lock, then the tables.
#   OUT=<dir> run.sh [h1|h2|h3|h4|all]      (default all; OUT default $TMPDIR/worker-retire-cost)
# The template in OUT is reused, addon and builds are made anew; a hold's dir (OUT/h1 …) not empty is refused (plan.mjs, layer.sh).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../../.." && pwd)
out=${OUT:-${TMPDIR:-/tmp}/worker-retire-cost}
which=${1:-all}
mkdir -p "$out"
out=$(cd "$out" && pwd) # a relative OUT, resolved before the cd below
cd "$repo"
node -e 'if (process.version !== "v24.16.0") console.error(`warning: Node ${process.version}, measured on v24.16.0`)'
pnpm install --frozen-lockfile
pnpm --dir packages/isolate-host run build
[ -s "$out/template.tar.gz" ] || node_modules/.bin/tsx "$here/../isolate-host-exec-phase-breakdown/make-template.ts" "$out/template.tar.gz"
node_include=$(dirname "$(dirname "$(command -v node)")")/include/node
gcc -O2 -shared -fPIC -I"$node_include" "$here/minfo.c" -o "$out/minfo.node"
gcc -O2 -shared -fPIC "$here/bigalloc.c" -o "$out/bigalloc.so" -ldl
node "$here/variants.mjs" "$repo/packages/isolate-host" "$out/v" "$out/minfo.node"
lock() { if command -v flock >/dev/null 2>&1; then flock /tmp/rifty-heavy.lock "$@"; else "$@"; fi; }
plan() { lock node "$here/plan.mjs" --variants "$out/v" --artifact "$out/template.tar.gz" --out "$out/$1" "${@:2}"; }
if [ "$which" = all ] || [ "$which" = h1 ]; then
  plan h1 main:rotation:1:600 away:rotation:1:600:30000 away:rotation:4:250 main:rotation:4:250 main:rotation:8:125 \
    away:rotation:8:125:15000 main:xlsx:1:150 away:xlsx:1:150:30000 away:pdf:1:150 main:pdf:1:150 main:docx:1:150 \
    away:docx:1:150 away:pptx:1:150 main:pptx:1:150 main:empty:1:200 away:empty:1:200 away:runCode:1:200 \
    main:runCode:1:200 trimref:rotation:1:300
  node "$here/analyze.mjs" "$out/h1" | tee "$out/h1.md"
fi
if [ "$which" = all ] || [ "$which" = h2 ]; then
  R=rotation:1:360
  plan h2 main:$R plain:$R L288:$R main:$R L320:$R L384:$R main:$R W10:$R W20:$R W50:$R main:$R pre:$R pretpl:$R \
    main:$R mmap128k:$R mmap32k:$R main:$R trim0:$R mmaptrim:$R mr:$R main:$R awaymmap:rotation:1:600:15000 \
    awaymr:rotation:1:600:15000 main:rotation:8:125 L384:rotation:8:125 mmap128k:rotation:8:125
  node "$here/analyze.mjs" "$out/h2" | tee "$out/h2.md"
  node "$here/pairs.mjs" "$out/h2" | tee -a "$out/h2.md"
  node "$here/penalty.mjs" "$out/h2" | tee -a "$out/h2.md"
fi
if [ "$which" = all ] || [ "$which" = h3 ]; then
  cyc="away awaymmap awaymmap32k awaytrim0 awaytrim0 awaymmap32k awaymmap away"
  b=(); for v in $cyc $cyc; do b+=("$v:rotation:1:180"); done
  plan h3 "${b[@]}" awaymmap:rotation:1:1500 awaymmap32k:rotation:1:1500 main:rotation:4:250 mmap128k:rotation:4:250 \
    mmap32k:rotation:4:250 trim0:rotation:4:250 mmap128k:xlsx:1:150 mmap128k:runCode:1:200 mmap128k:docx:1:150 \
    mmap32k:xlsx:1:150 mmap32k:runCode:1:200
  node "$here/analyze.mjs" "$out/h3" | tee "$out/h3.md"
  node "$here/warm.mjs" "$out/h3" | tee -a "$out/h3.md"
fi
if [ "$which" = all ] || [ "$which" = h4 ]; then
  lock "$here/layer.sh" "$out/h4" "$out/v" "$out/template.tar.gz" "$out/minfo.node"
fi
