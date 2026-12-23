---
area: shell
status: draft
title: Byte-exact text filters (grep, wc) over the ADR-0198 byte plane
created: 2026-06-25
why: The pipeline data plane is byte-transparent since ADR-0198 (Writer accepts bytes; capture/pipes/redirects byte-exact; cat is a byte pump; `head`/`tail` slice bytes), but `grep` and `wc` still decode their input to strings: a line that is not UTF-8 comes out changed, a leading BOM is dropped.
user_story: As a developer running `grep` over a file that is not UTF-8 in rifty, I want the matching line's bytes as they are, but today it is decoded to a string first, so invalid-UTF-8 bytes become U+FFFD.
sources: [ADR-0198, Q-2026-06-25-shell-research, ADR-0093, docs/backlog/terminal/byte-pty-mode-umbrella.md]
code: [packages/shell/src/commands/grep.ts, packages/shell/src/commands/wc.ts, packages/shell/src/commands/_shared.ts]
---

## Context

ADR-0198 (2026-07-05) delivered the plumbing: `Writer.write(string | Uint8Array)`,
byte-exact capture → pipe hand-off → `>`/`>>` flush, `cat` emitting raw bytes
(guard: packages/shell/tests/binary-transparency.test.ts). What remains is the
COMMAND layer: `grep` and `wc` read stdin/files as decoded strings, so their
pass-through lines and counts are still lossy for non-UTF-8 input. GNU coreutils are byte-oriented even in line mode (lines are
byte runs split on 0x0A, not decoded text).

2026-11-17 observation (REV-12, UTF-8 BOM decode fix sweep): the same decode
also drops a leading UTF-8 BOM. `_shared.ts:27` `dec = new TextDecoder()`
(`ignoreBOM:false`, one-shot) feeds grep.ts:137 (file), :172 (stdin),
wc.ts:35. Probe: rifty Shell + MemoryFsSync, Node
v24.16.0, file `EF BB BF` + `hello world\nline2 x\n`, stdout `> /out.bin` hex.
GNU = grep 3.8 / coreutils 9.1, docker node:24 (sweep):
- `grep -c ^hello` rifty `1`, GNU `0`; `grep hello` (file or `cat |`) rifty
  `68656c…`, GNU `efbbbf68656c…`
- `wc -m` rifty 20, GNU C.UTF-8 21; BOM-only `EF BB BF 0A` `wc -w -m` rifty
  `0 1`, GNU C.UTF-8 `1 2`, C `0 4`
Fault: corrupt-input (lossy decode) at the filter byte→text boundary. Option 1's
per-line match decode must keep the BOM too, else `^` anchors still shift.
RED trap: packages/shell/tests/_ctx.ts:8 `out()` decodes with a default `TextDecoder` (strips
BOM) — assert raw bytes.

## Options or Next

1. `grep`: split on 0x0A at the byte level,
   decode per line ONLY for regex matching; emit the original byte runs.
2. Extend binary-transparency.test.ts with per-filter byte fixtures.
3. Coordinate with stdin-filter-modes-for-builtins (shared byte readAllStdin).
4. RED first: BOM file above through grep/wc vs the GNU bytes/counts
   (frozen GNU fixture, cf. grep-find-frozen-gnu-fixtures).

## Reversibility

REVERSIBLE — command-internal changes over the already-landed ADR-0198 contract.
