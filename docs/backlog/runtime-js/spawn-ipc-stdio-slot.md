---
area: runtime-js
status: draft
title: "`spawn` refuses an `'ipc'` stdio slot"
created: 2026-12-23
why: "`execa(file, { ipc: true })` opens its channel by `spawn` with `stdio: [..., 'ipc']`; rifty has the channel for `fork` only"
sources: [PR-1054, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-worker.ts]
---

## Context

PR #1054 review, Chromium against Node v24.16.0: `spawn` throws `NotImplementedError('child_process.spawn.stdio')`;
execa 10.2.1 hides it behind "already exited or disconnected".

2026-12-28, COI Workbench (execa 9.6.1 and 10.2.1) and no-COI SDK (10.2.1).
`ok.cjs` sets `process.exitCode = 0`.
Each of `execaNode('ok.cjs')`, `execa('node', ['ok.cjs'], {ipc: true})` and the latter with
`gracefulCancel: true, cancelSignal: new AbortController().signal` (no abort) reports
`child_process.spawn.stdio` at fd 3 before launch, 20/20 each. Node v24.16.0 exits 0, 20/20 each.
Default `execaNode` cannot start even this file. Recheck [fork stdin timing](child-lifecycle-gaps.md)
once the IPC slot works.

## Next

Owner runtime-js. RED first: execa `ipc: true` with one message each way. `fork` already runs the whole
channel; the slot is admission, plus `child.send`/`channel` on a spawned `node`.
