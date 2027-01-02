---
area: runtime-js
status: draft
title: Indirect child callbacks can lose their process
created: 2026-07-28
why: An exception during nested spawn timeout handling can reach the root instead of the child.
sources: [ADR-0326, Node-v24.16.0-probe, docs/backlog/runtime-js/stream-core-node-sources.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/io/src/streams/child-pipe-callback.ts, packages/runtime-js/src/builtins/fs-dir.ts, packages/runtime-js/src/builtins/fs.ts]
---

## Remaining cases

PR #803 covers timer, IPC, parent-delivered SIGUSR2, stdio and `fs.stat` throws
on the direct file-child route. See parity `child_process/same-realm-callback-owner`.

The proxied stdin and stdout cases now match Node 24.16.0 in
`child_process/same-realm-child-stream-owner`. The immediate parent catches
the throw and observes close.

A nested spawn deadline invoking a guest override of `child.kill` that throws
can report to the root. Other fs callback adapters, promise jobs and
native await are outside the direct callback boundary. See `child-lifecycle-gaps`
for stdin and disconnect ordering.

### A bare microtask

A child's `queueMicrotask(() => { throw … })` is its parent's (B27 audit, 2027-01-01; Node v24.16.0, main
`45f45b5e25`; `reference/same-realm-child-microtask-throw/`). Parent `node -e` spawning `node micro.js` over pipes:
Node parent 0, child 1 with the report; rifty parent 1, the report on the parent's stderr. With the child's own
`uncaughtException` listener Node prints `child heard boom`, both 0; rifty calls no listener and the parent exits 1.
A sync or timer throw of the child is the child's. Kernel-Worker children (`child-worker` kind) are Node's. The `-e`
parent's report comes out of its eval terminal (`nodeEvalLifecycle`, one per realm:
`internal/event-loop-keepalive.ts`). Same-realm route for `worker_threads`: `worker-same-realm-fallback-shares-process`.
Chromium SDK Worker without a toolchain (B45, browser-unit `bare-worker-realm-errors` row `child microtask throw`): nobody's — the Worker goes on, stderr `rifty: an uncaught error no process is known to own (a same-realm child has run in this Worker)`, the child exits 0, no listener hears it (before B45 the Worker crashed); `same-realm-child-after-await`.

### Directory callbacks

`fs.opendir` and `fs.Dir` run some callbacks without the child's binding that `deliver`
(`fs-callback.ts`) gives `fs.stat` and an idle open directory's `close(cb)`. Found in the PR #1431 review.
Parity runner, main 8a317e5c0, Node v24.16.0: a parent in a Worker forks each row; both processes
listen to `uncaughtException`. Setup in every row:

```js
const fs = require('node:fs');
process.on('uncaughtException', (e) => process.stdout.write('child heard ' + e.message));
const dir = fs.opendirSync('sub'); // two files
const boom = () => { throw new Error('t'); };
```

| Child | Node: hears it | rifty: hears it |
|---|---|---|
| `dir.close(boom)` | child | child |
| `dir.closeSync(); dir.close(boom)` | child | parent |
| `dir.read(() => {}); dir.close(boom)` | child | parent |
| `dir.readSync(); dir.read(boom)` | child | parent |
| `fs.opendir('sub', boom)` | child | parent |

The first `dir.read(boom)` also reaches the parent; Node reports it to nobody
([own item](fs-dir-read-callback-throw.md)).

### Console colours in a promise job

Console colours read the active process's env (`tty-colors.ts` `colorProcess`), so a same-realm
child's console in a promise job decides by its parent's (PR #995 review, parity runner vs Node
24.16.0). Parent `process.env.FORCE_COLOR = '1'`, child spawned with `env: { FORCE_COLOR: '0' }`
running `console.log(1); Promise.resolve().then(() => { console.log(2); console.error(3); })`:
Node child stdout `1\n2\n`, stderr `3\n`; rifty `1\n\x1b[33m2\x1b[39m\n`, `\x1b[33m3\x1b[39m\n`
(a `setTimeout` callback is the child's: plain). On main the console never coloured.

### Descriptors opened in a promise job

A same-realm child's fd belongs to the process active at `open` (`fs-fd-sync.ts` `owner`), so one opened after an
`await` is its parent's and stays open after the child's end, until the parent's (PR #1223 review; ADR-0645):
child `await 0; fs.openSync('/f', 'r')`, parent on `close` counts open fds: Node its own, rifty one more.

### Shell output in a same-realm child

In a file child with captured stdout, run the following (`node child.cjs` on
Linux Node 24.16.0). Node routes `sh-datash-close` to the child pipe. On main
fe5552979 and #814 both strings go to the root descriptor and the child's
captured output is empty. The command runs through the host executor.

```js
const c = require('child_process').spawn('/bin/sh', ['-c', 'echo ok']);
c.stdout.once('data', () => require('fs').writeSync(1, 'sh-data'));
c.stdout.once('close', () => require('fs').writeSync(1, 'sh-close'));
```

### HTTP response callbacks and child output

In a same-realm file child, a direct HTTP response callback runs outside
the child's process. Run `child_process/same-realm-pipe-stdio` with the
`setImmediate` around the pipe removed. The server returns `body`.

```js
http.get({ host: '127.0.0.1', port }, res => {
  res.pipe(process.stdout);
  res.on('end', () => process.stdout.write('TAIL'));
});
```

Linux Node 24.16.0 prints `bodyTAIL`. Main a6af0e88f throws
`dest.end is not a function`. On #814 the pipe closes stdout, so the
last write fails with `ERR_STREAM_WRITE_AFTER_END` and only `body`
arrives. Stderr behaves the same way. Scheduling the pipe through the
child’s `setImmediate` preserves both writes. Cover direct piping when
binding net callbacks to their process.

### A chain of fs promises

After its first native `await` a same-realm child's next fs call counts as its parent's, so the
child ends with the chain unfinished. Child: `for (let i = 0; i < 4; i++) { await
fs.promises.readFile('/project/a.txt'); console.log(i); }` in an async function. Node 24.16.0 prints
`0 1 2 3`, exit 0; the parity runner's child `0`, exit 0. The same chain through callbacks, or over
timers, runs to its end. `fs.glob` walks through such a chain (PR #1426): a child with nothing else
pending can end before the walk. Not the no-COI child, a realm of its own: there the chain is Node's
(2026-12-24, Chromium). A fix has to carry the owner across `await` in a shared realm.

### One connection after another

A `'close'` listener of `net`, `http` or the global `WebSocket` runs outside the child's process, so the connection
it goes on to is the parent's: the child ends before it, and its error reaches the parent. Child:
`for (let i = 0; i < 5; i++) { await once(); console.log(i); }`, `once` a promise of `net.connect` … `'close'` (also
`http.get` … `'close'`, `new WebSocket` … `onclose`). Node 24.16.0 prints `0 1 2 3 4`, exit 0; the parity runner's
child `0`, exit 0 (`net` and `http` on main 3c866e11199). Over `fetch`, or with a `setTimeout` between, it is Node's.

What such a listener throws reaches the parent, not nobody: the child's `uncaughtException` listener does not hear
it, and a child without one lives on (Node: it exits 1). A parent without a listener dies of its child's error.
Same three listeners; `net` and `http` on main 3c866e11199 too.
So do an `http.Server`'s listeners (`listen(cb)`, a request) and the callback of `crypto.randomBytes`; those of
timers, `nextTick`, `fs.readFile`, streams, zlib, `dns.lookup` and dgram are the child's.

Who has such a child (Chromium, 2026-12-28): not the COI Workbench nor the no-COI SDK. There `fork`, `spawn`,
`exec`, `execFile`, an npm script and a child's own child each had a realm of their own, and all five throws tried
(`net`, `http`, `listen`, `randomBytes`, a timer) were heard as in Node. By the code (`spawnNodeEntry`), a
`spawnRuntime` of an embedder has one; its stock worker has no `node:http` and `node:net`.
