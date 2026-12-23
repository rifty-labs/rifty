---
area: shell
status: draft
title: Byte-exact `wc` over the ADR-0198 byte plane
created: 2026-06-25
why: The pipeline data plane is byte-transparent since ADR-0198 (Writer accepts bytes; capture/pipes/redirects byte-exact; cat is a byte pump; `head`, `tail`, `grep` keep bytes), but `wc` still decodes its input to a string: a leading BOM is not counted.
user_story: As a developer running `wc` over a file with a BOM in rifty, I want the characters GNU counts, but today the BOM is dropped before the count.
sources: [ADR-0198, Q-2026-06-25-shell-research, ADR-0093, docs/backlog/terminal/byte-pty-mode-umbrella.md]
code: [packages/shell/src/commands/wc.ts, packages/shell/src/commands/_shared.ts]
---

## Context

ADR-0198 (2026-07-05) delivered the plumbing: `Writer.write(string | Uint8Array)`,
byte-exact capture → pipe hand-off → `>`/`>>` flush, `cat` emitting raw bytes
(guard: packages/shell/tests/binary-transparency.test.ts). What remains is the
COMMAND layer: `wc` reads stdin/files as decoded strings, so its counts are
lossy for non-UTF-8 input.

2026-11-17 observation (REV-12, UTF-8 BOM decode fix sweep): the same decode
also drops a leading UTF-8 BOM. `_shared.ts:27` `dec = new TextDecoder()`
(`ignoreBOM:false`, one-shot) feeds wc.ts:35. Probe: rifty Shell + MemoryFsSync, Node
v24.16.0, file `EF BB BF` + `hello world\nline2 x\n`, stdout `> /out.bin` hex.
GNU = coreutils 9.1, docker node:24 (sweep):
- `wc -m` rifty 20, GNU C.UTF-8 21; BOM-only `EF BB BF 0A` `wc -w -m` rifty
  `0 1`, GNU C.UTF-8 `1 2`, C `0 4`
Fault: corrupt-input (lossy decode) at the filter byte→text boundary.
RED trap: packages/shell/tests/_ctx.ts:8 `out()` decodes with a default `TextDecoder` (strips
BOM) — assert raw bytes.

## Options or Next

1. `wc`: read the bytes through `_line-text.ts` `decodeText`, as `grep` does.
2. Extend binary-transparency.test.ts with per-filter byte fixtures.
3. Coordinate with stdin-filter-modes-for-builtins (shared byte readAllStdin).
4. RED first: BOM file above through wc vs the GNU bytes/counts
   (frozen GNU fixture, as `packages/shell/fixtures/grep/`).

## Reversibility

REVERSIBLE — command-internal changes over the already-landed ADR-0198 contract.
