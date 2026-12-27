---
area: runtime-js
status: draft
title: The VFS has no hard links (`fs.link*`, WASI `path_link` answer EPERM on one mount)
created: 2026-12-09
why: The VFS has no hard links (ADR-0596 §6); on one mount a program with no copy fallback fails with `EPERM` where Linux links
sources: [ADR-0596, docs/public/compat/fs.md, docs/public/compat/isolate-host.md, tests/browser-unit/pnpm-express.spec.ts]
code: [packages/vfs/src/hard-link.ts, packages/runtime-js/src/builtins/fs-links.ts, packages/runtime-wasi/src/syscalls/path.ts, packages/workbench/src/workers/project-terminal-namespace.ts]
---

## Context

`fs.link`/`linkSync`/`promises.link` and WASI `path_link` answer `EPERM`, as Linux on a
filesystem without hard links (vfs `hard-link.ts`; compat fs.md, isolate-host.md,
wasi.md ⚠️). Across two Workbench guest mounts they answer `EXDEV` (a new name on a twin `EPERM`, Linux `EROFS`:
`backlog/runtime-js/fs-link-onto-read-only-mount-erofs`)
as Linux across two filesystems (ADR-0596 Correction 2026-12-27) — not a gap: no link is
possible there on Linux either. The gap is one mount. Root: the OPFS index keys a file by its path, so one file under two names has no
store. Symbolic links are real (ADR-0596).

2026-12-17 — pnpm 11.5.2 `add express`, repeat, then `install --frozen-lockfile`
after removing `node_modules` (Chromium Workbench, `tests/browser-unit/pnpm-express.spec.ts`).
Each tree has 563 files with `nlink > 1` on Linux Node 24.16.0, zero in Workbench.
Both stores have 526 content files. pnpm copies on link refusal. Contents and
189 symbolic link targets match. The Express-only terminal probe after
`npm install -g pnpm@11.5.2` also found 563 multiply linked files on Node
and zero in Workbench, with 189 matching symlink targets before and after
persistent reopen. Owner VFS. Trigger met for store import.

2026-12-23 — with no copy path (PR #1211 review; Node with `link` answering `EPERM` does the same):
`fs-extra` 11 `ensureLink` fails with `EPERM`; `tar` 7 `x()` of an archive with a hard-link entry
succeeds without that file, a `TAR_ENTRY_ERROR` warning its only sign (`strict`: rejects).

2026-12-27 — pnpm 11.5.2, Node 24.16.0 on Linux, `add express`: one disk, hard links (563); HOME on
another disk, project not a mount root: pnpm moves its store beside the project
(`<mount>/.pnpm-store`) and hard-links (563); store kept on the other disk (explicit store dir):
each worker's first two links `EXDEV`, then copies (2 per worker, 0 hard links). Workbench's
store (`/home/rifty`) and project are two mounts, so now the last: link calls per install = 5 on
the main thread (pnpm's store-path probes: HOME, `/`, `/home` `EXDEV`; `/home/project`,
`/home/project/app` `EPERM`) + 2 per importing worker (cold, frozen; none repeat/stale); how
many workers import varies by install and machine (pnpm's pool: up to available CPUs − 1). On
the 8-CPU review server 11 cold, 9 frozen,
5 repeat/stale; was 574, 574, 5, 5 there (every file `EPERM`, copied after). Tree, store and
output unchanged.
What stays: on one mount (a project's own files, the no-COI SDK, the isolate) no hard links.

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
