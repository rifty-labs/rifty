#!/usr/bin/env bash
# $1 = rev of protocol.test.ts (git rev, or WT = working tree), $2 = BOOT_MS, $3 = mutant, $4 = CPUQuota (or -),
# $5 = tag, $6 = -t filter. One vitest thread. Mutants (never committed) edit packages/isolate-host/src, dist rebuilt.
#  settled-call-starts: an ended/settled call's `call` frame starts f (host-calls.ts guard dropped)
#  partial-frame:       FrameReader hands a frame's payload over before it is whole
#  output-cap-1:        an output frame's legal size is 1 + room (was 2 + room): a legal full frame refused
#  views-kept:          FdBytes keeps each received view instead of copying into one buffer
#  none
# BOOT_MS: the hostile child.js waits that long at load (Atomics.wait), before reading stdin: a slow boot.
# READING lines: t0 = runCode, acts = the worker's marks, at = settle (ms on the machine's monotonic clock).
set -u
W=/home/user/.t3/worktrees/rifty/t3-flake-isolate-host-p-d0955fa012efb773
E=/home/user/rifty-manager/evidence/flake-isolate-host-3rows
T=packages/isolate-host/tests; S=packages/isolate-host/src
cd "$W" || exit 1
# Shared machine: no heavy run while the 5-minute load is above 24.
while awk '{ exit !($2 > 24) }' /proc/loadavg; do echo "load $(cut -d" " -f2 /proc/loadavg), waiting"; sleep 60; done
git diff --quiet -- $S || { echo "src not clean"; exit 1; }
TMP="$T/p3run.tmp.test.ts"; CFG="$T/p3.tmp.vitest.config.ts"
trap 'rm -f "$W/$TMP" "$W/$CFG"; git checkout -q -- '"$S"'; git diff --quiet -- '"$S"' && echo restored; env -u TMPDIR pnpm --dir packages/isolate-host run build > /dev/null 2>&1' EXIT
rev=$1 boot=$2 m=$3 q=$4 tag=$5 filter=$6
cp $E/quota.vitest.config.ts "$CFG"
if [ "$rev" = WT ]; then cp $T/protocol.test.ts "$TMP"; else git show "$rev:$T/protocol.test.ts" > "$TMP"; fi
python3 - "$TMP" "$m" "$S" <<'PY' || exit 1
import sys
tmp, m, S = sys.argv[1:]
def edit(path, pairs):
    s = open(path).read()
    for a, b in pairs:
        assert s.count(a) == 1, (path, a, s.count(a))
        s = s.replace(a, b)
    open(path, 'w').write(s)
# Slow boot, and the readings: t0 at runCode; the acts and the report printed per row.
edit(tmp, [
  ("     const raw = (bytes) => writeSync(3, Uint8Array.from(bytes));",
   "     Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${Number(process.env.BOOT_MS ?? 0)});\n     const raw = (bytes) => writeSync(3, Uint8Array.from(bytes));"),
  ("    runCode('1', ${options}).then(",
   "    process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(join(entry, '..', '..', 't0'))}, String(${CLOCK})); runCode('1', ${options}).then("),
  ("  const stdout = await childOut(process.execPath, [...flags, '--input-type=module', '-e', script]);\n  // The last line: an uncaught throw after the call settled is printed after its result.\n  return JSON.parse(stdout.trim().split('\\n').at(-1) ?? '');",
   "  const stdout = await childOut(process.execPath, [...flags, '--input-type=module', '-e', script]);\n  const rep = JSON.parse(stdout.trim().split('\\n').at(-1) ?? '');\n  const rd = (f: string) => { try { return readFileSync(join(entry, '..', '..', f), 'utf8').trim(); } catch { return ''; } };\n  const t0 = Number(rd('t0'));\n  const marks = rd('acts') === '' ? [] : rd('acts').split('\\n').map((l) => JSON.parse(l).at - t0);\n  console.log('READING ' + JSON.stringify({ row: expect.getState().currentTestName?.slice(-40), boot: process.env.BOOT_MS, acts: marks.map(Math.round), at: Math.round(rep.at - t0), out: rep.resolved?.stdout?.length, termination: rep.resolved?.termination, rejected: rep.rejected, held: Array.isArray(rep.held) ? JSON.stringify(rep.held) : rep.held }));\n  return rep;"),
])
import os
# A300=1: the settled-run row at its old 300 ms deadline (its other changes kept): the stuck-grace probe.
if os.environ.get('A300'):
    edit(tmp, [("      entry,\n      options,\n      [],\n      // What started once", "      entry,\n      options.replace('timeoutMs: 20000', 'timeoutMs: 300'),\n      [],\n      // What started once")])
# C120=1: the flood row's deadline 120 s (a reading of the flood's length). C_BATCH=1: its 2^16 frames in one buffer, written whole.
if os.environ.get('C120'):
    edit(tmp, [("'{ timeoutMs: 20000, maxOutputBytes: 1 << 20 }'", "'{ timeoutMs: 120000, maxOutputBytes: 1 << 20 }'"), ("  }, 30_000);\n\n  it('a frame fed one byte", "  }, 300_000);\n\n  it('a frame fed one byte")])
if os.environ.get('C_ONE'):
    edit(tmp, [("'for (let i = 0; i < 1 << 16; i++) f(1, [1, 0, 65]); act()'",
      "'const one = Uint8Array.from([0, 0, 0, 3, 1, ...C, 1, 0, 65]); for (let i = 0; i < 1 << 16; i++) writeSync(3, one); act()'")])
if os.environ.get('C_BATCH'):
    edit(tmp, [("'for (let i = 0; i < 1 << 16; i++) f(1, [1, 0, 65]); act()'",
      "'const one = [0, 0, 0, 3, 1, ...C, 1, 0, 65], all = new Uint8Array(one.length << 16); for (let i = 0; i < 1 << 16; i++) all.set(one, i * one.length); for (let o = 0; o < all.length; ) o += writeSync(3, all, o); act()'")])
P = S + '/pool.ts'; H = S + '/host-calls.ts'; R = S + '/protocol.ts'
if m == 'settled-call-starts':
    edit(H, [("    if (!live || this.#ended) return undefined;\n", "")])
elif m == 'partial-frame':
    edit(R, [("      if (this.#len - at - HEADER < length) break;\n",
              "      if (this.#len - at - HEADER < length) {\n        const part = new Uint8Array(this.#buf.subarray(at + HEADER, this.#len));\n        at = this.#len;\n        const bad = onFrame(kind, call, part);\n        if (bad !== undefined) return bad;\n        break;\n      }\n")])
elif m == 'output-cap-1':
    edit(P, [("        return 2 + (call.spec.maxOutputBytes - call.kept);", "        return 1 + (call.spec.maxOutputBytes - call.kept);")])
elif m == 'views-kept':
    edit(P, [("""class FdBytes {
  #buf = new Uint8Array(0);
  #len = 0;
  append(bytes: Uint8Array): void {
    if (this.#len + bytes.byteLength > this.#buf.byteLength) {
      const grown = new Uint8Array(
        Math.max(this.#len + bytes.byteLength, this.#buf.byteLength * 2, 4096),
      );
      grown.set(this.#buf.subarray(0, this.#len));
      this.#buf = grown;
    }
    this.#buf.set(bytes, this.#len);
    this.#len += bytes.byteLength;
  }
  text(): string {
    return Buffer.from(this.#buf.buffer, 0, this.#len).toString('utf8');
  }
}""", """class FdBytes {
  #parts: Uint8Array[] = [];
  append(bytes: Uint8Array): void {
    this.#parts.push(bytes);
  }
  text(): string {
    return Buffer.concat(this.#parts).toString('utf8');
  }
}""")])
elif m != 'none':
    raise SystemExit('unknown ' + m)
PY
O="$E/$tag.txt"
{ echo "rev $rev boot $boot mutant $m quota $q A300=${A300:-} C120=${C120:-} C_BATCH=${C_BATCH:-} C_ONE=${C_ONE:-}; $(uptime)"; git diff -- $S; } > "$O"
env -u TMPDIR pnpm --dir packages/isolate-host run build >> "$O" 2>&1 || { echo build failed; exit 1; }
Q=(); [ "$q" != - ] && Q=(systemd-run --user --scope --quiet -p "CPUQuota=$q")
env -u TMPDIR BOOT_MS="$boot" "${Q[@]}" timeout 900 pnpm exec vitest run --config "$CFG" --no-file-parallelism --reporter=verbose "$TMP" -t "$filter" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >> "$O"
echo "== $tag"; grep -E 'READING|^ +[×✓] |AssertionError|^ +Tests ' "$O" | cut -c1-400
