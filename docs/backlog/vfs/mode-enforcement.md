---
area: vfs
status: draft
title: Permission bits are carried, never enforced (no EACCES on write, read or exec)
created: 2026-12-09
why: Node as a non-root user gets EACCES writing a 0o444 file or reading a 0o000 one; rifty does both (ADR-0596 §3, compat fs.md ⚠️)
sources: [ADR-0596, docs/public/compat/fs.md]
code: [packages/runtime-js/src/builtins/fs-modes.ts, packages/vfs/src/opfs-replica-codec.ts, packages/npm-client/src/linker.ts]
---

## Context

ADR-0596 §3: bits carried, not enforced. The one bit check is `access` (owner bits,
`fs-modes.ts` `accessAt`; parity `fs/access-modes`); every other op ignores them.

Probe 2026-12-09, Node v24.16.0, Linux (WSL), uid 1000: `chmodSync('ro', 0o444)` →
`writeFileSync('ro')` `EACCES`; `chmodSync('nr', 0)` → `readFileSync('nr')` `EACCES`;
`execFileSync('./sh')` of a 0o644 script → `EACCES`. rifty: write and read succeed (compat
fs.md); exec of a non-x file not probed.

`bash foo` and `bash -l foo`, `foo` 0o000 (bash 5.3.9, `packages/shell/tests/bash-program.test.ts` "a gap with and
without -l"): bash `Permission denied` (126), on `PATH` the next entry's file or 127; rifty runs it.

Not enforced now: manager decision 2026-12-09 "A". What enforcement breaks:

- trees persisted before ADR-0596 read with defaults 0o644/0o755 (OPFS replica `mode: null`,
  `opfs-replica-codec.ts` `modeValue`; isolate snapshot/template/layer v1; workspace and
  playground archives v1) — an executable there has no x;
- `.bin` targets/shims npm-client wrote before this change have no x (`linker.ts`
  `linkInstallPackageBins` chmods 0o755 from now on);
- git: real git writes loose objects 0o444 (probe: git 2.43.0 `git add f` → object `444`);
  isomorphic-git 1.38.5 `writeObjectLoose` skips an existing object ("avoid EPERM") — which
  iso-git writes would meet a read-only file is unprobed.

Open (unprobed): which uid rifty's process is (`process.getuid` absent; root skips read/write
bits on Linux); which surfaces enforce (node:fs, WASI `E_ACCES`, shell, spawn of a non-x
file, owner-side Workbench/agent writes); how pre-ADR-0596 trees migrate.

Readers of the bit today: `access`, `test -x`, git hooks, the start of a bash script (`deniedBash`), and since B39 `which` and `command -v`
(`packages/shell/tests/which-by-mode.test.ts`, declared row): in a tree saved before modes were stored (#733, 2026-12-10)
`which eslint` finds nothing while `eslint` runs (compat shell «Finding a command»). Not in the
per-file OPFS layout: there `FsSync.modesKept` is false and `which`/`command -v` find what a start finds (the bit counts for a bash script only).

One migration, measured 2027-01-01, not decided: before ADR-0596 (9f99f85a91) a `.bin` entry was a
launcher shim file (`#!/usr/bin/env node` + `import(…)`, `linker.ts` of 9f99f85a91^; no links then),
its target run by `import`, not executed. The OPFS replica's decoder knows each record's path at
`modeValue(value.mode, value.kind)` in `decodeSegment` (the encoder calls it too: the change goes
at the decode call): `mode: null` on a file under `/node_modules/.bin/` read as 0o755, as npm writes a
bin, is one function (~5 lines; its codec row needs pre-change bytes with a `.bin` path, from the
codec of 6a93cbc97), the format unchanged; 0o755 reaches the disk at the next whole-tree write
(compaction), each open derives it till then. Isolate snapshot v1 and workspace/playground archive v1
readers would each take the same rule separately; the per-file layout is another matter.

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
