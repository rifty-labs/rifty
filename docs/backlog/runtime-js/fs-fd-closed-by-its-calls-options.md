---
area: runtime-js
status: draft
title: "`fstatSync` and an empty `writeSync` whose options close the fd answer as if it were open"
created: 2026-12-24
why: Node answers `EBADF` where rifty gives the stats taken before the close, and 0 for a write of no bytes
sources: [docs/backlog/runtime-js/reference/fs-fd-closed-by-its-calls-options/closed-by-options.cjs]
code: [packages/runtime-js/src/builtins/fs-fd-sync.ts, packages/runtime-js/src/builtins/fs-fd.ts, packages/runtime-js/src/builtins/fs-stats.ts]
---

## Context

Found in PR #1223's review. `closed-by-options.cjs`, a getter among the options closes the fd:

| call | Node v24.16.0, Linux | rifty, in process over its memory store |
|---|---|---|
| `fstatSync(fd, { get bigint() … })` | `EBADF fstat` | the stats |
| `writeSync(fd, bytes, { get length() … return 0 })` | `EBADF write` | 0 |

A call that reaches the file after its getters is `EBADF` there (`onFdFile`, parity `fs/open-file-outlives-its-name`).
`fstatSync` takes the stats before `shapeStats` reads `bigint`; `writeBytesAt` returns before `onFdFile` for no bytes.

No parity row or compat ❌ holds it. Argument corners of `fs` in general: `runtime-js/fs-js-layer-from-node-sources`.

Owner: runtime-js (`fs`). Trigger: the next change of `node:fs`'s descriptor calls; no PR of its own (the manager, 2026-12-24).
