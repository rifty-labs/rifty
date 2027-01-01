---
area: runtime-js
status: draft
title: "`r+` and `a` open an existing file on a read-only Workbench mount, Linux refuses the open with `EROFS`"
created: 2026-12-29
why: A program that opens a file for writing to learn whether it may (or asks `access` with `W_OK`) is told yes for a read-only twin, and meets `EROFS` at its first write, or never when it writes nothing
sources: [PR-2102, docs/backlog/runtime-js/reference/fs-open-for-write-read-only-mount/run.ts, docs/backlog/runtime-js/reference/fs-open-for-write-read-only-mount/parity-diff.txt]
code: [packages/workbench/src/workers/project-terminal-namespace.ts, packages/runtime-js/src/builtins/fs-fd-sync.ts]
---

## Context

Found in the review of PR #2102; the same on main `217fc4b7b5` (the probe's output is byte-identical). Measured 2026-12-29 by
`reference/fs-open-for-write-read-only-mount/run.ts`: live Node 24.16.0 on Linux, a read-only bind mount, against rifty's
Workbench namespace with a read-only twin mount, in the program's own realm and over the remote store (equal). `f` is there.

| Call on the read-only mount | Node | rifty |
|---|---|---|
| `openSync(f, 'r+' \| 'a' \| 'a+' \| O_WRONLY \| O_RDWR)` | `EROFS` `open` | opens; `writeSync` is `EROFS` `write` |
| `promises.open(f, 'r+' \| 'a')` | `EROFS` `open` | opens |
| `createWriteStream(f, { flags: 'r+' \| 'a' })` | `error` `EROFS` `open`, no `'open'` event | `'open'`, then `EROFS` `write` |
| `appendFileSync(f, '')` | `EROFS` `open` | ok |
| `accessSync(f, W_OK)` | `EROFS` `access` | ok |

Equal already: `w`, `O_WRONLY|O_TRUNC`, `wx` and `ax` on `f`, every flag on a free name and on `f/x`, `appendFileSync` with bytes. Nothing
is ever written: the difference is when the program learns.

Not measured: the npm image and `/bin` themselves (the probe's mount is a twin; `ProjectTerminalFsSync` treats twin and `system`
mounts alike at an open, by code reading, the npm image is another layer, `readonly-mount.ts`).

Compat: `docs/public/compat/fs.md` does not say it; its rows are generated from `tools/compat-matrix-generator/fs-matrix.js`.
Owner: runtime-js. Trigger: a program that probes writability before it writes.

Dedup (2026-12-29): `EROFS`, «read-only», `W_OK` in titles, `code:`, traps, ADR §Declined: `fs-link-onto-read-only-mount-erofs`
(another call, `link`) only.

## Challenge

challenge: 2026-12-29 — none (finding capture; README §Challenge)
