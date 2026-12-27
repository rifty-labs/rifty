---
area: runtime-js
status: draft
title: "`fs.link` onto a read-only Workbench twin answers `EPERM`, Linux `EROFS`"
created: 2026-12-27
why: A program that tells a read-only target (`EROFS`) from a filesystem without hard links (`EPERM`) misreads a twin; the `EROFS` answer has no row on CI to guard it
sources: [ADR-0596, docs/public/compat/fs.md, docs/public/compat/wasi.md, tools/node-parity-runner/cases/fs/hard-link-cross-mount.test.ts]
code: [packages/workbench/src/workers/project-terminal-namespace.ts, packages/workbench/src/workers/project-terminal-links.test.ts, packages/runtime-wasi/src/syscalls/shared.ts]
---

## Context

Measured 2026-12-27, Node 24.16.0 on Linux, read-only squashfs `/snap/core24/1643`, with
`hard-link-cross-mount.test.ts` as at `d244b9f7aa` (PR #1744's first head; its read-only rows
`[a/f, <R>/rifty-link-new]`, `[<E>, <R>/rifty-link-new]` and WASI `[3,'f',5,'rifty-link-new']`
with a third preopen `/r` on that mount; dropped at `f068eb1bd3`): `fs.link`/`linkSync`/
`promises.link` to a free name on the mount → `EROFS`, after both walks, `EEXIST` and a free
name's trailing-slash `ENOENT`, before `EXDEV`; out of it → `EXDEV`. uvwasi `path_link` onto
the read-only preopen → 69 (`ROFS`). Again 2026-12-27, a one-off probe (not in the case): a file in `/dev/shm` linked
to a free name on `/snap/core24/1643` → `EROFS` (syscall `link`), uvwasi `path_link` from a
`/dev/shm` preopen onto that mount → 69; 31 runs, all alike. Rifty, a twin as the new name's mount: `EPERM` (vfs
`hardLink`; `project-terminal-links.test.ts`); WASI 63 by `shared.ts`'s mapping of that `EPERM`,
no twin preopen in any case. Main's answer: PR #1744 keeps it, as decided by its manager
(2026-12-27: `EROFS` only with a read-only mount reachable without root, here and on CI) —
CI's parity lane has none (`rows ran: mqueue true, read-only none`, run 52048124519,
`unit-and-conformance (run, 2, 2)`). The case's read-only rows that already match (`EEXIST`,
`ENOENT`, `EXDEV` out of it) run where the machine has such a mount.

## Question

What gives the parity lane a read-only mount reachable without root (a CI runner mount,
a user namespace, a container step), or another blocking oracle? With one: the rows above
RED, then the twin's `EROFS` in `ProjectTerminalFsSync.assertLinkable` and an `EROFS`→69
case (a new `E_ROFS`) in `errToWasiErrno`, which today has none (`E_INVAL`, as main, for
every WASI call meeting a twin's `EROFS`; uvwasi measured for `path_link` only).

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
