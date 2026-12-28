---
area: runtime-js
status: draft
title: "A write by position to fd 1 or 2 that is a file fails with ESPIPE"
created: 2026-12-28
why: "`fs.writeSync(1, 'x', 0)` works in Node when stdout is a file (`> out`, a file fd in `stdio`); rifty refuses it as if the output were a pipe"
sources: [docs/public/compat/fs.md]
code: [packages/runtime-js/src/builtins/fs-stdio.ts]
---

## Context

Observed 2026-12-28, live parity against Node 24.16.0 (physical Workers; review of PR #1832, the code is older).
`leaf.cjs`: `fs.writeSync(1, 'abc')`, `fs.writeSync(1, 'x', 0)` with the error code to fd 2, `fs.writeSync(1, 'd')`.

| Start | Node | rifty |
|---|---|---|
| `spawn('node', ['leaf.cjs'], { stdio: [0, fd, 2] })`, then the parent writes `Q` to `fd` | `xbcdQ` | `abcdQ`, `ESPIPE` |
| `node leaf.cjs > r` in a shell | `xbcd` | `abcd`, `ESPIPE` |

On a pipe Node gives `ESPIPE` too. `writeStdio` refuses any position; it does not ask what the output is on.
Loud, not silent. Dedup: `fs-write-sync-far-positions-and-encodings` is about ordinary fds.
