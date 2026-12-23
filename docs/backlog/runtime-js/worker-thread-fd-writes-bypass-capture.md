---
area: runtime-js
status: draft
title: A worker_threads thread's fd 1/2 writes go through its parent's event loop and are lost when the parent is ending; Node writes the process's fd
created: 2026-12-07
why: a line `fs.write(1, …)` wrote is silently missing (pino-pretty as a transport, whenever the program just ends); and in a thread, `fs.writeSync(2, …)` and node:wasi guest fd 2 land in `worker.stderr` of a `new Worker(file, { stderr: true })`; in Node they reach the process's fd 2 and the captured stream stays empty
sources: [docs/public/compat/wasi.md, docs/public/compat/process.md, tests/e2e/fixtures/callsites.ts]
code: [packages/runtime-js/src/builtins/fs-stdio.ts, packages/runtime-js/src/builtins/wasi.ts, packages/kernel/src/inherited-worker.ts]
---

## Context

Found 2026-12-07 while routing `node:wasi` stdio (ADR-0589). Probe: `worker-env` parity shape
(physical thread realm), Node v24.16.0. Thread: `new WASI({version:'preview1'})` guest
`fd_write(2, "w2\n")`, then `require('node:fs').writeSync(2, 'fs2\n')`; parent:
`new Worker(thread, { stderr: true })`, collects `worker.stderr` until 'exit'.
- Node: captured `""`; process stderr `w2\nfs2\n`.
- rifty: captured `"w2\nfs2\n"` (`fs-stdio.ts` `writeStdio` writes the realm's
  `process.stderr` source, which in a thread is the Worker's stdio pipe).

Default Workers (no capture) end on the process's stderr in both, so incident #565's
shape is unaffected (`cases/wasi/thread-stderr-default.case.ts`). Also: in Node such a
write is synchronous on the host fd, so its order against the parent's own writes or a
`parentPort` message differs from rifty's piped delivery (not probed beyond this row).
Fault: observable-order / stdio routing at the thread → process boundary.
Dedup: git grep docs/backlog, traps.md, ADR §Declined for writeSync(2/fd-direct/
stderr: true/bypass: no match; `worker-threads-stdio-streams-empty-exec-argv-evidence.md`
covers the streams' own capture, not fd writes.

Lost output (2026-12-23, Workbench terminal, Chromium). The parent waits in its `'exit'` listener
(`Atomics.wait`) for the thread to write, then ends:

| thread writes with | Node v24.16.0 | rifty |
|---|---|---|
| `fs.writeSync(1)`, `fs.write(1)` | shown 20/20 | shown 0/16 |
| `console.log`, `process.stdout.write` | shown 0/20 | `console.log` shown 0/8 |

pino does exactly that: its `'exit'` listener blocks until the transport's thread has closed its
destination. `pino.transport({ target: 'pino-pretty' })` in a program that just ends: the line is
missing in 8 of 50 runs on a loaded machine; Node 0 of 40. `transport.end()` while the loop still
turns loses nothing (a thread's output precedes its Worker's `'exit'`, ADR-0449).

Red test, ready: files in the Workbench terminal, `node fd.js writeSync` and `node fd.js write`.
Node prints `line <how>`, then `main <how> done`; rifty only the second. `node fd.js console` prints
only the second in both.

```js
// fd.js
const { Worker } = require('worker_threads');
const how = process.argv[2];
const state = new Int32Array(new SharedArrayBuffer(8));
const w = new Worker('./w.cjs', { workerData: { state, how } });
w.on('message', () => w.unref());
process.on('exit', () => {
  Atomics.store(state, 0, 1);
  Atomics.notify(state, 0);
  const r = Atomics.wait(state, 1, 0, 5000);
  console.log('main', how, r === 'timed-out' ? r : 'done');
});
// w.cjs
const { workerData: { state, how }, parentPort } = require('worker_threads');
const fs = require('fs');
parentPort.postMessage('ready');
Atomics.wait(state, 0, 0);
const done = () => { Atomics.store(state, 1, 1); Atomics.notify(state, 1); };
if (how === 'writeSync') { fs.writeSync(1, 'line writeSync\n'); done(); }
if (how === 'write') fs.write(1, 'line write\n', done);
if (how === 'console') { console.log('line console'); done(); }
```

Acceptance: pino and pino-pretty transports without `transport.end()` (the program just ends, calls
`process.exit()`, dies of an uncaught error); the order of the main thread's lines and the thread's;
`new Worker(file, { stderr: true })` captures nothing of a thread's fd 2.

## Next

The thread's fd write as a synchronous call to the realm that holds the process's output, which
waits for the process's own earlier writes (`committedPrefix`) and projects the bytes, as an
inherited child's. It needs that realm to serve the thread's ring: today the parent does, and it
is blocked.

## Question

Give a thread realm the process's fds for fd-level writes (`fs.writeSync(1/2)`, `node:wasi`),
separate from its `process.stdout/stderr` streams? Trigger: a claimed package that captures
Worker stdio while a thread writes fd 1/2 directly (vitest threads pool + a WASI/`fs.writeSync`
writer).
