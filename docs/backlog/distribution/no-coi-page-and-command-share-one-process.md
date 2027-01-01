---
area: distribution
status: draft
title: "No-COI: an answer of the page's server and a project command change each other's end; the page's `SIGINT` listener changes the command's"
created: 2027-01-01
why: "`sandbox.runtime.eval` and a project command run in one Worker (ADR-0418); beside an open answer of the page's server a command can fail to end, or its end can take the server or leave the answer open with no error"
user_story: "As an embedder whose page serves from `runtime.eval`, I want to run a project command while a client reads a long answer, but today the command can wait for that answer, and Stop can replace the Worker with my server in it"
sources: [docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/public/compat/process.md, tests/no-coi/no-coi-shared-with-page.spec.ts, docs/backlog/distribution/reference/no-coi-page-and-command-matrix.probe.ts, docs/backlog/distribution/reference/no-coi-page-and-command-stop-moment.probe.ts]
code: [packages/net/src/builtins.ts, packages/net/src/port-registrations.ts, packages/runtime-js/src/builtins/timers.ts, packages/workbench/src/workers/no-coi-project-command.ts, packages/runtime-js/src/internal/node-process-globals.ts]
---

## Context

- A client reading an answer of a server the page made with `sandbox.runtime.eval` can keep `node main.cjs` from ending, lose
  that server at the command's end, or wait for the rest of the answer with no error.
- A `SIGINT` listener of the page changes the exit status of a stopped `node main.cjs`.

Chromium, main 93c2a836ff, Node v24.16.0, 2027-01-01. A cell is a name in a program, which holds the page's code, the command,
the moment of its end and what "open" means: `reference/no-coi-page-and-command-matrix.probe.ts` (matrix, 3 of 3 a cell) and
`reference/no-coi-page-and-command-stop-moment.probe.ts` (stop moment, 15 runs a cell). The cases with a row in
`tests/no-coi/no-coi-shared-with-page.spec.ts` are the table of compat process.md "No-COI project command: the page beside it, jobs
after its end"; the cells below are probes, no rows. Both repeated on 818102d13a (this branch with main 8284d7c708): the same outcomes but for
`before/setImmediate-chain/stop` (below); the counts of `stop-0` to `stop-20` moved by two runs at most.

**The page's server is asked once the command runs** (matrix).

| Cell | Observed |
|---|---|
| `beside/setTimeout-1500/own` | exit 0, Worker retained, answer whole, server 200 serves, kept.txt kept |
| `beside/setTimeout-1500/exit` | exit 3, Worker replaced, answer cut, server 503, kept.txt kept |
| `beside/setTimeout-1500/throw` | exit 1, Worker replaced, answer cut, server 503, kept.txt kept |
| `beside/setTimeout-1500/stop` | exit 130, Worker replaced, answer cut, server 503, kept.txt kept |
| `beside/setTimeout-1500/tick` | exit 1, Worker replaced, answer cut, server 503, kept.txt kept |
| `beside/never-ends/own` | held 6 s, then a Stop: exit 130, Worker replaced, answer cut, server 503 |

**The answer is open before the command** (matrix). Exit 0 of `own`, 130 of `stop`, 3 of `exit`, 1 of `throw` and `tick` in each.
"Whole", "open": the Worker stays, the server answers.

| Cells | `own`: the answer, the command's time | `stop`, `exit`, `throw`, `tick`, each |
|---|---|---|
| `before/setInterval` | whole, 3131–3206 ms | Worker replaced, cut, 503 |
| `before/setTimeout` | whole, 3014–3018 ms | Worker replaced, cut, 503 |
| `before/MessagePort` | whole, 3016–3021 ms | Worker replaced, cut, 503 |
| `before/fs.watch` | whole, 3131–3147 ms | Worker replaced, cut, 503 |
| `before/fetch` | whole, 3038–3059 ms | Worker replaced, cut, 503 |
| `before/http.get` | whole, 3024–3026 ms | Worker replaced, cut, 503 |
| `before/child` | whole, 3331–3643 ms | Worker replaced, cut, 503 |
| `before/WebAssembly.compile-chain` | whole, 3012–3015 ms | Worker replaced, cut, 503 |
| `before/setTimeout-chain` | whole, 3062–3132 ms | open |
| `before/setImmediate-chain` | whole, 3015–3017 ms | open; `stop` on 818102d13a: open 2, Worker replaced, cut, 503 1 |
| `before/net-socket` | open, 304–367 ms | open |
| `before/web-stream` | whole, 293–377 ms | whole |
| `before/unref-setTimeout` | whole, 301–327 ms | whole |
| `before/next-request` | whole, 300–334 ms | whole |

**By the moment of the end** (stop moment). "Replaced": the Worker, with the answer cut; "whole", "open" as above. `stop-N`: N ms after the page heard the command's first output.

| Cells | `stop-0` | `stop-1` | `stop-5` | `stop-20` | `stop-200` | `exit` | `throw` | `tick` | `own` |
|---|---|---|---|---|---|---|---|---|---|
| `setTimeout-chain` | open 1, replaced 14 | open 3, replaced 12 | open 3, replaced 12 | open 6, replaced 9 | open 15 | open 15 | open 15 | open 15 | — |
| `setImmediate-chain` | replaced 15 | open 10, replaced 5 | open 13, replaced 2 | open 15 | open 15; 150 runs more on each of the two heads: open 288, replaced 12 | open 15 | open 15 | open 15 | — |
| `net-socket` | open 15 | open 15 | open 15 | open 15 | open 15 | open 15 | open 15 | open 15 | open 15 |
| `unref-setInterval` | whole 15 | whole 15 | whole 15 | whole 15 | whole 15 | whole 15 | whole 15 | whole 15 | whole 15 |

Node, the server and the command as two processes (stop moment, cells `node/`, 1 run each): the answer whole and the server alive
in each of the 50.

**The page's listener, and a Stop** (matrix): the exit status. Node, a command with no listener: `SIGINT` in both.

| Cells | `ends-in-600-ms` | `runs-on` |
|---|---|---|
| `sigint/none` | 130, Worker retained | 130, Worker retained |
| `sigint/on-exitCode-9` | 9, Worker retained | null, Worker replaced |
| `sigint/once-exitCode-9` | 9, Worker retained | null, Worker replaced |
| `sigint/on-empty` | 0, Worker retained | null, Worker replaced |
| `sigint/on-exit-7` | 7, Worker retained | 7, Worker retained |
| `sigint/on-SIGTERM` | 130, Worker retained | 130, Worker retained |

Closed without a merge: #2157, #2226, #2160.

## Not measured, by reading

Where to start: `openProgramNet` and `endNet` (`packages/net/src/builtins.ts`), `clearTimersSince` and `runImmediateTurn`
(`packages/runtime-js/src/builtins/timers.ts`), `terminalExit` (`packages/workbench/src/workers/no-coi-project-command.ts`),
`captureNodeProcessIdentity` (`packages/runtime-js/src/internal/node-process-globals.ts`).

## Question

What tells, at a command's end, whether a resource is the command's or the page's? RED first: the `declared` rows of the
spec, with Node's value. May a command start without the page's `process` listeners? For `runBin`: `distribution/no-coi-run-bin-in-its-own-worker`.
