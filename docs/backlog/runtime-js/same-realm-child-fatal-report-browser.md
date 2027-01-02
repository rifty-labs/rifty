---
area: runtime-js
status: draft
title: "In Chromium a same-realm `node` child that ends before its loop's next task loses what its body wrote; in `queueMicrotask` it ends the whole Worker"
created: 2027-01-01
why: a program that prints and calls `process.exit()`, as many CLIs do, ends with status 0 and no output; one that dies of an error, with status 1 and no message
sources: [tests/browser-unit/same-realm-shebang.spec.ts, PR-2276, docs/backlog/runtime-js/reference/same-realm-child-fatal-report-browser/early-end.js, "closed PR #2349 (the runs)"]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/child_process-child.ts]
---

## Context

Found by B09 (2027-01-01) in Chromium (Playwright 1.60.0 headless shell), `spawnRuntime` with
`packages/runtime-js/src/worker-entry.ts` (the SDK's `createSandbox()` without `toolchain`), parent
`cp.execFile('node', [f], (e, out, err) => …)`, each `f` with a `#!` and with a `//` first line (same on both; the
`//` ones the same on main 2d2a9d4be3, where a `#!` file is status 1, `""`, `""`):

Every row: the parent starts the child from its top level or after an `await`. Started from `setTimeout` by `execFile` or
`spawn`, the body's `process.exit(0)` and `null.f` rows are as Node but for the report's head, and the `queueMicrotask` exit ends the
Worker too (5 of 5 each). From a tick, an immediate or another callback, and `fork` from these and a timer: [below](#where-the-parent-starts-it).

| `f` | Node 24.16.0: status, `out`, `err` | rifty |
|---|---|---|
| `SAY process.exit(0)` | 0, `pre\n`, `perr\n` | 0, `""`, `""` |
| `process.stdout.write('pre\n', () => process.exit(0))` | 0, `pre\n`, `""` | 0, `""`, `""` |
| `SAY Promise.resolve().then(() => process.exit(0))` | 0, `pre\n`, `perr\n` | 0, `""`, `""` |
| `SAY (async () => { await null; process.exit(0) })()` | 0, `pre\n`, `perr\n` | 0, `""`, `""` |
| `SAY process.nextTick(() => process.exit(0))` | 0, `pre\n`, `perr\n` | 0, `""`, `""` |
| `SAY process.stdin.on('end', () => process.exit(0)).resume()`, the parent ends `child.stdin` | 0, `pre\n`, `perr\n` | 0, `""`, `""` |
| `process.on('uncaughtException', () => { console.log('caught'); process.exit(4) }); SAY null.f` | 4, `pre\ncaught\n`, `perr\n` | 4, `""`, `""` |
| `SAY process.nextTick(() => { null.f })` | 1, `pre\n`, `perr` and the report | 1, `""`, the `TypeError` and its stack |
| `SAY queueMicrotask(() => process.exit(0))` | 0, `pre\n`, `perr\n` | the Worker ends (`exit`, `reason: 'error'`); no callback in the parent |
| `SAY queueMicrotask(() => { null.f })` | 1, `pre\n`, `perr` and the report | the same end of the Worker |
| `SAY process.exit(2)` | 2, `pre\n`, `perr\n` | 2, `""`, `""` |
| `SAY null.f` | 1, `pre\n`, `perr` and the report | 1, `""`, `""` |
| `let b = ;` | 1, `""`, the report | 1, `""`, `""` |
| `SAY`, then `process.exit(0)` in `setImmediate`, `setTimeout(…, 0)`, or after `await` of a 5 ms timer; `SAY` alone | 0, `pre\n`, `perr\n` | as Node |
| `console.log('pre'); setTimeout(() => { throw new Error('late') }, 5)` | 1, `pre\n`, the report | 1, `pre\n`, `Error: late` and its stack |

`SAY` = `console.log('pre'); console.error('perr');`. The status 0 rows: 20 of 20 runs each by `execFile('node', [f])`,
`spawn('node', [f])` and `fork(f, { silent: true })`, but for the `nextTick` row (10 of 10) and the stdin one (5 of 5, `execFile`); `uncaughtException`, the
`nextTick` throw and the `queueMicrotask` rows: 5 of 5; the others: one run, `execFile`. What is written in the tick itself, or in a stdin `'data'` or `'end'` listener, arrives. By `spawn` the parent's `child.stdout`
gives `'end'` and `'close'` and no `'data'`; the same after `process.reallyExit(0)`, and `child.stderr` after
`process.kill(process.pid, 'SIGKILL')`.

Hosts whose `node` child has a Worker keep the output, 20 of 20 per program (the first, the `await null` and the
`setTimeout` one) and launcher: Workbench (COI) and the SDK's `createSandbox({ toolchain })` without COI, with a Service Worker.

## Where the parent starts it

Chromium 148, same host, main `aee92ae4ff`, Node v24.16.0, 504 cells, 5 runs a cell and side, one answer each
([early-end.js](reference/same-realm-child-fatal-report-browser/early-end.js) `<runs> <cell-regexp>`; answers `early-end-node.txt`,
`early-end-main.txt`; grid `early-end-table.txt`). The child writes `o1` and `e1`, then ends as the column says; the parent starts it
from where the row says (six places for a program at the root: after `await`, a tick, a timer, an immediate, an `fs` callback, another child's `'close'`) and reads its output through the sink (`stdin` = another child's stdin, a reader started in the same callback;
`nested` = a child that is itself a parent, from its top level). `=` Node's answer; `0` nothing of the output; `p` a part (the tick's
line, and its report, arrive, the body's do not); `O` all of it, the tick's line first; `L` all of it, `'exit'` before `'data'` (Node:
`'data'` first). Status is Node's in every cell.

| sink × from | exit, throw, `SIGKILL` in the body | exit, throw in a tick | exit in a job, after `await`, in a write callback | ends after a tick |
|---|---|---|---|---|
| `'pipe'` (`spawn`) × after `await` | 0 | p | 0 | O |
| `'pipe'` (`spawn`) × a tick, a timer, an immediate, an `fs` callback, another child's `'close'` | L, L, = | = | = | = |
| `fork` × all six | 0 | p | 0 | O |
| `execFile`, an fd of a file × after `await` | 0 | p | 0 | O |
| `execFile`, an fd of a file × a tick … `'close'` | = | = | = | = |
| `stdin` × all six | 0 | p | 0 | O |
| `nested`: `'pipe'`, `fork`, `execFile`, a file, `stdin`, `'inherit'` × its top level; `'inherit'` × after `await` | 0 | p | 0 | O |
| `nested` `'inherit'` × a tick … `'close'` | = | = | = | = |

Ends in `setImmediate`, `setTimeout` and at the body's end: `=` in every row.

`execFile` of a child that writes more than `maxBuffer` and calls `process.exit(0)` (main `aee92ae4ff`, 10 runs; Node 3 runs):

| child | Node | main |
|---|---|---|
| `process.stdout.write('x'.repeat(1024 * 1024) + 'y', () => process.exit(0))` | `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`, 1 MiB of output | no error, empty output |
| `process.stdout.write('12345'); process.exit(0)`, `{ maxBuffer: 3 }` (or stderr) | `RangeError` `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`, `123`, `killed` | no error, empty output, not `killed` |

Where it may go, by reading, not tested: `finish` in `child_process-exec.ts` ends the kernel process at once
(`a.io.complete`), while `deliverInline` (`node-callback.ts` `runNodeCallback` → `turnMustWait`, `io/src/util/turn.ts`) may put
the child's writes off to a later turn; `close` in `child_process-child.ts` has pushed the pipes' EOF by then.

The in-process parity runner (Node host, same `execScript`) gives the output and the message line (`parity
child_process/same-realm-shebang`, rows `bom-sb.js`, `line2-sb.js`). Why Chromium differs: not measured. Declared rows:
`tests/browser-unit/same-realm-shebang.spec.ts` (`declared`: `exit`, `throw`, the two `SyntaxError` files; `sb-exit-timer.js`
is as Node). The other rows: a probe, the spec's fixture with those files, not kept in the repo. Dedup: `same-realm-child-entry-wrapper` (report head
and positions on every host), `same-realm-child-async-throw-ownership` (which listener hears a callback's throw),
`same-realm-child-after-await` (a rejection in the child's body: status 0), `default-realm-stdout-console-sink` (the
Worker's own output).
