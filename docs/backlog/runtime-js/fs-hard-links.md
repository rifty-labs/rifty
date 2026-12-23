---
area: runtime-js
status: draft
title: The VFS has no hard links (`fs.link*`, WASI `path_link` answer EPERM)
created: 2026-12-09
why: The VFS has no hard links (ADR-0596 §6); a program with no copy fallback fails with `EPERM` where Linux links
sources: [ADR-0596, docs/public/compat/fs.md, docs/public/compat/isolate-host.md, tests/browser-unit/pnpm-express.spec.ts]
code: [packages/vfs/src/hard-link.ts, packages/runtime-js/src/builtins/fs-links.ts, packages/runtime-wasi/src/syscalls/path.ts]
---

## Context

`fs.link`/`linkSync`/`promises.link` and WASI `path_link` answer `EPERM`, as Linux on a
filesystem without hard links (vfs `hard-link.ts`; compat fs.md, isolate-host.md,
wasi.md ⚠️). Root: the OPFS index keys a file by its path, so one file under two names has no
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

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
