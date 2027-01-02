---
area: runtime-js
status: draft
title: "A same-realm `node` child's main script runs its promise jobs before its ticks"
created: 2027-01-02
why: a script that queues a tick and a promise job does them in the other order than Node, with its files and its state, whoever reads its output
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/next-tick-order-as-node.md, docs/backlog/runtime-js/reference/same-realm-child-jobs-before-ticks/own-order.js, "closed PR #2349 (the runs)"]
code: [packages/kernel/src/process-manager.ts, packages/io/src/util/turn.ts, packages/runtime-js/src/builtins/node-callback.ts]
---

## Context

Chromium 148, `spawnRuntime` with `worker-entry.ts` (the SDK's `createSandbox()` without `toolchain`), main `aee92ae4ff`, Node v24.16.0, 10 runs
a cell and side, one answer in all runs. The child prints nothing and appends to a file; stdio `'ignore'`:

```js
const fs = require('fs'), say = (x) => fs.appendFileSync(process.argv[2], x + ' ');
say('body'); process.nextTick(() => say('tick')); Promise.resolve().then(() => say('job'));
```

| the child's main script queues | Node | main |
|---|---|---|
| a tick, a promise job (either order in the source) | `body tick job` | `body job tick` |
| a tick, an `await null` continuation | `body tick await` | `body await tick` |
| a tick, a `queueMicrotask` | `body tick micro` | `body micro tick` |
| two ticks, two promise jobs | `body tick tick2 job job2` | `body job job2 tick tick2` |
| a tick, a promise job inside a timer, an immediate or a `fs.stat` callback | `body tick job` | as Node |

The same by `spawn`, `fork`, `execFile` and as a grandchild, started from a promise job or a timer of the parent (64 cells: 40 differ, the 24 of
the last row do not). A parent that reads `'pipe'` of a child that also prints each step: started from a timer it read `body tick job`, as from
Node, while the child recorded `body job tick`; started from a promise job it read `tick body job` (10 of 10 each).

Sweep and answers: [own-order.js](reference/same-realm-child-jobs-before-ticks/own-order.js) `<runs> <cell-regexp>`,
`own-order-node.txt`, `own-order-main.txt` beside it. Not measured: other hosts, an ES module entry.

By reading, not tested: `process-manager.ts:362` starts the body in a `queueMicrotask`, outside a turn, and there a tick waits for a task
(`turn.ts` `tickQueued`), behind the microtasks; `runNodeCallback` (`node-callback.ts:28`) puts a write off while a tick waits.

## Question

Does the body start as a turn of its own, and what moves with it (the body also runs at `spawn`, ahead of the parent's ticks:
`same-realm-child-body-starts-at-spawn`)?
