---
area: runtime-js
status: draft
title: A Worker that called process.exit() can consume an Atomics wake after exit
created: 2026-12-16
why: A live waiter may never wake when the sole notification goes to a parked thread.
sources: [docs/public/compat/process.md, docs/adr/kernel/0548-ending-realms-leave-nested-workers-to-the-context-destruction-cascade.md]
code: [packages/runtime-js/src/builtins/process.ts, packages/kernel/src/worker-entry.ts]
---

## Context

COI Workbench, production Chromium 148.0.7778.96, main `3c00337aa`, 3/3.
Run `node owner.cjs` with these two files in the same directory.

`wait.cjs`
```js
const { workerData, parentPort } = require('worker_threads');
const flag = new Int32Array(workerData);
parentPort.postMessage(Atomics.waitAsync(flag, 0, 0).async);
process.exit(0);
```

`owner.cjs`
```js
const { Worker } = require('worker_threads');
const flag = new Int32Array(new SharedArrayBuffer(4));
const w = new Worker('./wait.cjs', { workerData: flag.buffer });
w.on('message', value => console.log('ready', value));
w.on('exit', c => {
  console.log('exit', c);
  setTimeout(() => {
    let got = false;
    Atomics.waitAsync(flag, 0, 0).value.then(() => got = true);
    console.log('woken', Atomics.notify(flag, 0, 1));
    setTimeout(() => console.log('received', got, 'remaining', Atomics.notify(flag, 0)), 100);
  }, 200);
});
```

Both print `ready true`, `exit 0`, `woken 1`. Node v24.16.0 prints
`received true remaining 0`, rifty `received false remaining 1`.
The explicit exit parks the thread in `awaitWorkerTermination` before entry
finalization. Its pending wait survives until physical shutdown. Without
`process.exit(0)`, main matches Node (natural thread exit, #826 regression row).

Owner: thread lifecycle. Trigger: changes to explicit exit or physical retirement.
Dedup: backlog, goal maps, traps and declined concepts cover blocked startup and
lost termination notices, not consumption of a wake after exit.
