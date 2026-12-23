---
area: vfs
status: draft
title: OpfsFsSync rmSync that throws mid-recursion drops the name from its parent's listing while the whole subtree stays
created: 2026-12-23
why: `rmSync` detaches the name from its parent before removing its subtree recursively (post-order); a throw inside the recursion (stack overflow on a deep tree) leaves `readdirSync(parent)` without the name while the whole subtree stays in the index (`lstatSync`, `readdirSync` below it answer) and `persistRmAsync` never runs
sources: [ADR-0628]
code: [packages/vfs/src/opfs-sync.ts]
---

## Context

Found in the cross-review of PR #1036 (ADR-0628 metadata mirror: a snapshot taken after the throw publishes the
tree as `readdir` lists it, so it answers ENOENT where the store's `lstat`/`exists` find the name). Pre-existing on
main, without any mirror: after the `RangeError` an ordinary program sees `readdir` and `lstat`/`exists` disagree. No match in `docs/backlog`, `docs/process/traps.md`, ADR
§Declined concepts (`grep -rliE "removeSubtree|detachChild|RangeError|stack"`); related, different mechanism:
`opfs-sync-rm-root-leaves-listed-orphans.md`.

`OpfsFsSync.rmSync`: `detachChild(normalized)`, then `removeSubtree(normalized)` (recursive, one frame per level,
deletes post-order), then `persistRmAsync`; a throw in `removeSubtree` skips both the deletes above the throw point
and the persist.

Probe 2026-12-23, Node v24.16.0 `--experimental-transform-types`, rifty @ 5c28d8679, `OpfsFsSync` over a rejecting
stub root (sync mirror only), chain `/d/a/a/…` built with `mkdirSync(…, { recursive: true })` in 125-level steps,
then `rmSync('/d', { recursive: true })`:

| stack | depth | `rmSync` | `readdirSync('/')` | `lstatSync('/d')` | `lstatSync(leaf)`, `readdirSync('/d')` |
|---|---|---|---|---|---|
| `--stack-size=144` | 1 000 | `RangeError` | `[]` | directory | directory, `['a']` |
| default | 2 000 | ok | `[]` | ENOENT | not probed |
| default | 6 500 | `RangeError` | `[]` | directory | not probed |

The 6 500 row (13 `mkdirSync(…, { recursive: true })` calls of 500 levels each, then `rmSync`) is reachable by a
program at the default Node stack, no flags; Chromium not measured. Cross-review probe at 8000 levels
(`initialImage` chain, default stack): `RangeError`, `readdirSync('/r')` = `[]`, `existsSync('/r/d')` = true.

Fix direction: detach the name only after the subtree is removed, or walk it iteratively (no stack depth limit).
