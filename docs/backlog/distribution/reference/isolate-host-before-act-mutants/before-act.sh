#!/usr/bin/env bash
# Delay-before-the-act mutants (never committed), four files one at a time, one thread, per mutant.
#  none:       no change
#  late-req8:  a run's request reaches the worker 8 s later; writes after it keep their order behind it (pool.ts)
#  late-codec8: the codec's load in the consumer takes 8 s longer, once per process (codec-loader.ts)
# $1.. = mutants; env FILES = other test files of the package (names without .test.ts)
set -u
W=/home/user/.t3/worktrees/rifty/t3-flake-isolate-host-p-92de0e4d9b90a6e8
E=/home/user/rifty-manager/evidence/flake-isolate-host-5rows/review
S=packages/isolate-host/src; T=packages/isolate-host/tests
cd "$W" || exit 1
git diff --quiet -- $S || { echo "src not clean"; exit 1; }
restore() { git checkout -q -- $S/pool.ts $S/codec-loader.ts; git diff --quiet -- $S && echo restored; }
trap restore EXIT
for m in "$@"; do
  python3 - "$m" $S <<'PY' || exit 1
import sys
m, S = sys.argv[1:]
def rep(f, pairs):
    s = open(f).read()
    for a, b in pairs:
        assert s.count(a) == 1, (a, s.count(a))
        s = s.replace(a, b)
    open(f, 'w').write(s)
if m == 'late-req8':
    rep(S + '/pool.ts', [
        ("  #write(data: string | Uint8Array, done?: (error?: Error | null) => void): void {\n    this.child.stdin?.write(typeof data === 'string' ? Buffer.from(data, 'utf8') : data, done);\n",
         "  #late: Promise<unknown> | undefined;\n  #write(data: string | Uint8Array, done?: (error?: Error | null) => void): void {\n    const go = () =>\n      void this.child.stdin?.write(typeof data === 'string' ? Buffer.from(data, 'utf8') : data, done);\n    if (this.#late === undefined) go();\n    else void this.#late.then(go);\n"),
        ("    let reached = false;\n",
         "    const late: Promise<unknown> = Promise.all([\n      this.#late,\n      new Promise((r) => setTimeout(r, 8000).unref()),\n    ]).then(() => {\n      if (this.#late === late) this.#late = undefined;\n    });\n    this.#late = late;\n    let reached = false;\n"),
    ])
elif m == 'late-codec8':
    rep(S + '/codec-loader.ts', [
        ("  codec ??= import(new URL('../dist/codec.js', import.meta.url).href) as Promise<Codec>;",
         "  codec ??= new Promise((r) => setTimeout(r, 8000)).then(\n    () => import(new URL('../dist/codec.js', import.meta.url).href),\n  ) as Promise<Codec>;")])
elif m != 'none': raise SystemExit('unknown ' + m)
PY
  git diff -- $S > "$E/before-act-$m.diff"
  for f in ${FILES:-protocol limits child-trust host-functions-acceptance}; do
    O="$E/before-act-$m-$f"
    until [ "$(awk '{print ($2 <= 24)}' /proc/loadavg)" = 1 ]; do sleep 20; done
    echo "== $m $f $(uptime)" | tee "$O.txt"
    env -u TMPDIR timeout 3000 pnpm exec vitest run --project isolate-host --no-file-parallelism --reporter=verbose --reporter=json --outputFile.json="$O.json" $T/$f.test.ts 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >> "$O.txt"
    grep -E '^ +Tests |^ +Test Files ' "$O.txt"
  done
  restore
done
