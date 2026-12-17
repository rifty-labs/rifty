---
area: runtime-js
status: draft
title: Hard links (`fs.link`, `fs.linkSync`, `fs.promises.link`) throw NotImplementedError
created: 2026-12-09
why: The VFS has no hard links (ADR-0596 §6); a program that hard-links fails loudly where Node links
sources: [ADR-0596, ADR-0443, docs/public/compat/fs.md, docs/public/compat/isolate-host.md, tests/browser-unit/pnpm-express.spec.ts]
code: [packages/runtime-js/src/builtins/loud-members.ts, packages/runtime-js/src/builtins/fs.ts]
---

## Context

`fs.link`/`linkSync`/`promises.link` → `NotImplementedError('fs.link' | 'fs.linkSync', 'the
rifty VFS has no hard links, ADR-0596')` (`loud-members.ts`; compat fs.md, isolate-host.md ❌).
Root (`loud-members.ts` comment): the OPFS index keys a file by its path, so one file under
two names has no store. WASI `path_link` is the same gap (`E_NOSYS`,
`runtime-wasi/vfs-symlinks`) — this item owns the VFS mechanism. Symbolic links are real
(ADR-0596).

2026-12-17 — pnpm 11.5.2 `add express`, repeat, then `install --frozen-lockfile`
after removing `node_modules` (Chromium Workbench, `tests/browser-unit/pnpm-express.spec.ts`).
Each tree has 563 files with `nlink > 1` on Linux Node 24.16.0, zero in Workbench.
Both stores have 526 content files. pnpm copies on link refusal. Contents and
189 symbolic link targets match. The Express-only terminal probe after
`npm install -g pnpm@11.5.2` also found 563 multiply linked files on Node
and zero in Workbench, with 189 matching symlink targets before and after
persistent reopen. Owner VFS. Trigger met for store import.

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
