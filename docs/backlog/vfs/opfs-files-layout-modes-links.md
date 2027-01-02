---
area: vfs
status: draft
title: Per-file OPFS layout keeps modes in memory only and refuses symlinks
created: 2026-12-09
why: SDK `initBackend()` and worker boot without storage use the per-file layout; there a chmod is lost on reload and `symlink` throws, where the replica layout persists both (ADR-0596 §6)
sources: [ADR-0596, docs/public/compat/fs.md]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-preload.ts, packages/vfs/src/opfs.ts, packages/vfs/src/boot.ts, packages/rifty/src/default-vfs.ts, packages/runtime-js/src/worker-entry.ts]
---

## Context

`boot.ts`: no `storage` → `installOpfsFs(root)` (per-file `files` layout); with `storage` →
replica. Reached by SDK `initBackend()` (`default-vfs.ts`) and `worker-entry.ts` boot without
`startup.storage`. Workbench and playground use the replica (modes and links persisted).

Per-file layout: `chmodSync` sets the index entry only; the index rebuilt on reload
(`opfs-preload.ts` `walkOpfsTree`) gives every file 0o644, every dir 0o755. `symlinkSync` →
`NotImplementedError('opfs.files.symlink')`; async `OpfsVfs.chmod` keeps bits in its own
in-memory table (`opfs.ts`), lost on reload as well. Two tables also split one session: a
`chmodSync` is not in the paired `asyncVfs().stat(...).mode` (0o644), an async `chmod` not in
`statSync`. Fix shape: one table — the paired `OpfsVfs` reads/sets bits through the
`OpfsFsSync` index (`installOpfsFs` builds both); a standalone `OpfsVfs` keeps its own. Compat
fs.md ⚠️. Not built now: manager decision 2026-12-09 "B". `FsStat.modeKept` (`false` in this layout's stats) has `which`/`command -v` search as a start does, not by the bit (B39); it goes with this item. Same class (metadata not persisted
by the per-file layout): `vfs/opfs-mtime-atime-cross-reload-persistence`.

Declared with that field (B39, review of #2330): one `PATH` with files of both kinds, which only an embedder's own
`FsSync` over this layout and memory can have; no rifty host does. From the first file with
`modeKept: false` on the search is a start's (`CommandResolver.locate`), which reads the bit of a bash
script only (in `bash -c` of a file with an absent interpreter too), so `which` and `command -v` may name
another file than the real tools, or none. Measured:
main names `a/x`, a node file, in each (in the last row the nearer `.bin/x`); 0o644 but where said, `b/x` the one not
kept, "real" by the modes as they stand, the upward `.bin` as last `PATH` entries, `command -v` of bash 5.3.9 /
`which` and dash:

| `PATH` | rifty | real |
|---|---|---|
| `a:b`, `b/x` a node file | `b/x` | `a/x` / none |
| `a:b:c`, `b/x` a bash script | `c/x` | `a/x` / none |
| `a:b:c`, `b/x` with an absent interpreter | `c/x`, the terminal `b/x` (without `c/x` too) | `a/x` / none |
| `a:b:c`, `b/x` a node file, `c/x` 0o755 | `b/x` | `c/x` |
| `a:b:c`, `b/x` a bash script, `c/x` 0o755 with an absent interpreter | `c/x`, sh none | `c/x` |
| `dir:a:b`, `dir/x` a directory, `b/x` a bash script | bash's `command -v` `b/x`, else none | none |
| `a:b`, `b/x` a bash script, a `Shell` with `binSh` and no `shName` | `command -v` `b/x` | `a/x` / none |
| `a`, then the terminal's upward `.bin/x`, not kept | `.bin/x` | `a/x` / none |
| `a:b`, `b/x` a bash script, then the terminal's upward `.bin/x` 0o755 | `command -v` `a/x`, `which` none | `.bin/x` |
| a nearer `.bin/x` kept, a farther one a bash script not kept | the farther | the nearer / none |

`a:b` with `b/x` a bash script is as the real tools.

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
