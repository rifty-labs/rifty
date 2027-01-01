---
area: distribution
status: draft
title: "No-COI: an answer of the page's server, or the page's `SIGINT` listener, and a project command change each other's end"
created: 2027-01-01
why: "`sandbox.runtime.eval` and a project command run in one Worker (ADR-0418); beside an open answer of the page's server a command can fail to end, or its end can take the server or leave the answer open with no error"
user_story: "As an embedder whose page serves from `runtime.eval`, I want to run a project command while a client reads a long answer, but today the command can wait for that answer, and Stop can replace the Worker with my server in it"
sources: [docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/public/compat/process.md, tests/no-coi/no-coi-shared-with-page.spec.ts]
code: [packages/net/src/builtins.ts, packages/net/src/port-registrations.ts, packages/runtime-js/src/builtins/timers.ts, packages/workbench/src/workers/no-coi-project-command.ts, packages/runtime-js/src/internal/node-process-globals.ts]
---

## Context

- A client reading an answer of a server the page made with `sandbox.runtime.eval` can keep `node main.cjs` from ending, lose
  that server at the command's end, or wait for the rest of the answer with no error.
- A `SIGINT` listener of the page changes the exit status of a stopped `node main.cjs`.

Measured: Chromium, no-COI SDK, memory storage, main 93c2a836ff, 2027-01-01. "Row": in `tests/no-coi/no-coi-shared-with-page.spec.ts`;
"no row": a probe of that day, up to five browser contexts at once. The page's code, by `runtime.eval`, with `ANSWER` from the tables:

```js
const net = require('node:net'); const peers = []; const answers = []; let asked = false;
const echo = net.createServer((c) => peers.push(c)).listen(0);
require('node:http').createServer((q, s) => {
  if (q.url.endsWith('/finish')) { asked = true; for (const c of peers) c.write('x'); for (const a of answers) a.end('|'); return void s.end('serves'); }
  ANSWER
}).listen(4592);
```

The ends of `node main.cjs`, unless a line says another: its own, `console.log('up'); setTimeout(() => {}, 200)`; or `console.log('up');
setInterval(() => {}, 1000)` and, 200 ms after `up`, a Stop, `process.exit(3)`, a throw, a throw in `process.nextTick`. Statuses:
0; 130; 3; 1; 1. Node v24.16.0, the server and the command as two processes: these statuses (the throw in a tick: not run), the
answer whole and the server alive after its own end, `SIGINT`, `exit(3)` and a throw (1 run each of every `ANSWER` that has a row).
The other `ANSWER`s: not run in Node.

**The request comes once `up` is printed.** `ANSWER` is `s.write('head'); answers.push(s);`.

| End of the command | Observed | Runs | |
|---|---|---|---|
| its last timer fires once the answer is open | runs on for 100 more answers of the server; once asked to finish, exit 0 | 3 of 3 | row |
| `setTimeout` of 100 ms, no request to finish | runs on for the 6 s watched; then a Stop: 130, Worker replaced | 3 of 3 | no row |
| once the answer is open: Stop; `exit(3)`; a throw | Worker replaced, the answer cut, the next request 503 | 3 of 3 each | row |
| 200 ms after the answer's head: Stop; 200 ms after `up`: `exit(3)`; a throw; a throw in a tick. `s.end()` comes by itself after 1.5 s; the command wrote `kept.txt` first | the same; `kept.txt` is there | 3 of 3 each | no row |

**The answer is open before the command.** "Open": still open after the request to finish and 100 more answers of the server
(rows), or 1.5 s (no row).

| `ANSWER`, after `s.write('head');` | End of the command | Observed | Runs | |
|---|---|---|---|---|
| `const go = () => (asked ? s.end() : setTimeout(go, 50)); go();` | Stop; `exit(3)`; a throw | open, the server answers | 15 of 15 each | row |
| the same | a throw in a tick | the same | 15 of 15 | no row |
| `const go = () => (asked ? s.end() : setImmediate(go)); go();` | Stop; `exit(3)`; a throw | the same | 15 of 15 each | row |
| the same | a throw in a tick | the same | 15 of 15 | no row |
| `net.connect(echo.address().port)`, its `'data'`: `s.end()` | its own; Stop; `exit(3)`; a throw | the same | 15 of 15 each | row |
| the same | a throw in a tick | the same | 15 of 15 | no row |
| `setInterval` of 50 ms, `unref`'d: `if (asked) s.end()` | Stop; `exit(3)`; a throw | whole | 15 of 15 each | row |
| the same | its own; a throw in a tick | whole | 15 of 15 each | no row |

The same, for an answer that ends by itself after about 900 ms, with no request to finish; its own end is `setTimeout(() => {}, 100)`; no rows.
The server is the same with `/alive` in place of `/finish`. "Waits": exit 0, 910–1244 ms after the command's start, the answer whole.
"Does not wait": exit 0, 291–470 ms after it, the answer whole. "Replaced": the Worker is replaced, the answer cut, the next request 503.
"Open": still open 10 s after the command's end.

| `ANSWER`, after `s.write('head');` | Its own end | Stop; `exit(3)`; a throw; a throw in a tick | Runs |
|---|---|---|---|
| `setInterval` of 100 ms, the ninth ends it | waits | replaced | 3 of 3 each |
| `setTimeout(() => s.end(), 900)` | waits | replaced | 3 of 3 each |
| `port1.onmessage` of a `MessageChannel`: `port1.close(); s.end()`; the message from an `unref`'d timer | waits | replaced | 3 of 3 each |
| `fs.watch` of a file: `w.close(); s.end()`; the file written from an `unref`'d timer | waits | replaced | 3 of 3 each |
| `fetch`, and `http.get`, to a second server of the page that answers from an `unref`'d timer | waits | replaced | 3 of 3 each |
| `spawn('node', ['-e', 'setTimeout(() => {}, 900)'])`, its `'exit'`: `s.end()` | waits | replaced | 3 of 3 each |
| `WebAssembly.compile(bytes).then(go)` again and again for 900 ms | waits | replaced | 3 of 3 each |
| `setTimeout(go, 100)`, eight times | waits | open | 1 of 1 each |
| `setImmediate(go)` again and again for 900 ms | waits | open | 1 of 1 each |
| `reader.read()` of a `ReadableStream` filled from an `unref`'d timer | does not wait | whole | 3 of 3 each |
| `setTimeout(() => s.end(), 900).unref()` | does not wait | whole | 3 of 3 each |
| `open = s;`, and the handler of the next request: `open.end()` | does not wait | whole | 3 of 3 each |

**A Stop at another moment**, so long after the page heard `up`, no rows, 15 runs a cell: open / the Worker replaced and the answer cut.

| | 0 ms | 1 ms | 5 ms | 20 ms | 200 ms |
|---|---|---|---|---|---|
| `setTimeout(go, 50)` | 0 / 15 | 2 / 13 | 3 / 12 | 1 / 14 | 15 / 0 |
| `setImmediate(go)` | 0 / 15 | 11 / 4 | 15 / 0 | 15 / 0 | 15 / 0 |
| the `net` socket | 15 / 0 | 15 / 0 | 15 / 0 | 15 / 0 | 15 / 0 |

**The page's listener, and a Stop** (no row: 200 ms after `up`). Node v24.16.0, a command with no listener: `SIGINT`, 130.

| The page's code | The command | Observed | Runs | |
|---|---|---|---|---|
| `process.on('SIGINT', () => { process.exitCode = 9; })` | a 20 ms interval that clears itself once `process.exitCode` is 9 | 9 | 3 of 3 | row |
| the same | a 1 s interval | `null`, Worker replaced | 3 of 3 | row |
| the same; `once` in place of `on` | `setTimeout` of 600 ms; a 1 s interval | 9; `null`, Worker replaced | 3 of 3 each | no row |
| `process.on('SIGINT', () => {})` | the same two | 0; `null`, Worker replaced | 3 of 3 each | no row |
| `process.on('SIGINT', () => process.exit(7))` | the same two | 7; 7 | 3 of 3 each | no row |
| `process.on('SIGTERM', () => { process.exitCode = 9; })` | the same two | 130; 130 | 3 of 3 each | no row |

Closed without a merge: #2157, #2226, #2160.

## Not measured, by reading

Where to start: `openProgramNet` and `endNet` (`packages/net/src/builtins.ts`), `clearTimersSince` and `runImmediateTurn`
(`packages/runtime-js/src/builtins/timers.ts`), `terminalExit` (`packages/workbench/src/workers/no-coi-project-command.ts`),
`captureNodeProcessIdentity` (`packages/runtime-js/src/internal/node-process-globals.ts`).

## Question

What tells, at a command's end, whether a resource is the command's or the page's? RED first: the rows above, with Node's
value. May a command start without the page's `process` listeners? For `runBin`: `distribution/no-coi-run-bin-in-its-own-worker`.
