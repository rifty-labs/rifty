---
area: runtime-js
status: draft
title: "`fs.link` onto a read-only Workbench twin answers `EPERM`, Linux `EROFS`"
created: 2026-12-27
why: A program that tells a read-only target (`EROFS`) from a filesystem without hard links (`EPERM`) misreads a twin; the `EROFS` answer has no row on CI to guard it
sources: [ADR-0596, docs/public/compat/fs.md, docs/public/compat/wasi.md, tools/node-parity-runner/cases/fs/hard-link-cross-mount.test.ts]
code: [packages/workbench/src/workers/project-terminal-namespace.ts, packages/runtime-wasi/src/syscalls/shared.ts]
---

## Context

Measured 2026-12-27, Node 24.16.0 on Linux, a read-only squashfs mount (`/snap/core24/…`):
`fs.link`/`linkSync`/`promises.link` to a free name in a read-only mount → `EROFS`, after both
walks, `EEXIST` and a free name's trailing-slash `ENOENT`, before `EXDEV` (`filename_create`);
out of it → `EXDEV`. uvwasi `path_link` onto a read-only preopen → 69 (`ROFS`).
Rifty (Workbench, a twin as the new name's mount): `EPERM` (vfs `hardLink`), WASI 63 —
main's answer, kept by PR #1744: CI's parity lane has no read-only mount without root
(`rows ran: mqueue true, read-only none`, run 52048124519, `unit-and-conformance (run, 2, 2)`),
so an `EROFS` answer would have no row in a blocking gate. The case's read-only rows that
already match (`EEXIST`, `ENOENT`, `EXDEV` out of it) run where the machine has such a mount.
Also: `errToWasiErrno` maps `EROFS` to `E_INVAL` for every `path_*` write onto a twin (uvwasi 69).

## Question

What gives the parity lane a read-only mount reachable without root (a CI runner mount,
a user namespace, a container step), or another blocking oracle? Found → rows
`[a/f, <R>/new]`, `[<E>, <R>/new]`, WASI `[3,'f',5,'new']` RED, then the twin's `EROFS`
in `ProjectTerminalFsSync.assertLinkable` and `EROFS`→`E_ROFS` (69) in `errToWasiErrno`.

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
