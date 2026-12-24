#!/usr/bin/env bash
# One command from a fresh checkout of this branch (README.md here): install, build, the template
# artifact (once), then the probe — under /tmp/rifty-heavy.lock where `flock` exists. Extra
# arguments go to probe.mjs (e.g. --n 30). OUT: where raw outputs and the artifact go.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../../.." && pwd)
out=${OUT:-${TMPDIR:-/tmp}/exec-phase-breakdown}
mkdir -p "$out"
cd "$repo"
node -e 'if (process.version !== "v24.16.0") console.error(`warning: Node ${process.version}, the probe was made on v24.16.0`)'
pnpm install --frozen-lockfile
pnpm --dir packages/isolate-host run build
[ -s "$out/template.tar.gz" ] || node_modules/.bin/tsx "$here/make-template.ts" "$out/template.tar.gz"
stamp=$(date +%Y%m%d-%H%M%S)
cmd=(node "$here/probe.mjs" --artifact "$out/template.tar.gz" --out "$out/run-$stamp" "$@")
if command -v flock >/dev/null 2>&1; then
  flock /tmp/rifty-heavy.lock "${cmd[@]}" | tee "$out/run-$stamp.txt"
else
  "${cmd[@]}" | tee "$out/run-$stamp.txt"
fi
echo "printed output: $out/run-$stamp.txt" >&2
