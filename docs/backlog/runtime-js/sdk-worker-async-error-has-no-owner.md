---
area: runtime-js
status: draft
title: In the SDK Worker without a toolchain an asynchronous error or exit has no process to go to
created: 2027-01-02
why: A program's `process.exit(n)` in a tick or an fs callback does nothing; a late throw or exit crashes the whole `runtime.eval` Worker; an unhandled rejection is reported nowhere the embedder looks; a same-realm child's do the same to its parent
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/reference/sdk-worker-async-error-has-no-owner/main-and-node.json, "closed PR #2351 (the runs)"]
code: [packages/runtime-js/src/runtime-worker.ts, packages/runtime-js/src/worker-entry.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

`createSandbox({ workerUrl })` with `@riftydev/runtime-js/worker` runs `runtime.eval` in a Worker whose realm has no
`error` and no `unhandledrejection` trap of rifty's (`startRuntimeWorker`). Chromium 148, main `5910f7eec2`, against Node
v24.16.0, every program 5 times a side, all 5 alike: programs and answers in
[main-and-node.json](reference/sdk-worker-async-error-has-no-owner/main-and-node.json). Five of them through `createSandbox`, the
rest through `spawnRuntime` with the same Worker; a cross-origin isolated page.

### Silent: an exit that does nothing (S2)

| Program | Node | main |
|---|---|---|
| `process.exit(3)` in `process.nextTick` or a `fs.readFile` callback | status 3 | `ok: true`, no output, no `pageerror`; the next evaluation runs |

### Loud: the Worker crashes

The host tells `exit` with `reason: 'error'` and `[worker error] Uncaught …` on stderr; a waiting evaluation rejects with
`WORKER_CRASHED`, the next one with `Runtime is not running`.

| Program | Node | main |
|---|---|---|
| a throw in `queueMicrotask`; in a timer of code that waits for ever | status 1, report | crash, this evaluation rejected |
| a throw in `setTimeout`, `setImmediate`, `process.nextTick`, a `fs.readFile` callback | status 1, report | answer `ok: true`, then the crash |
| `process.exit(3)` in `queueMicrotask`; in a timer of code that waits for ever | status 3 | crash, this evaluation rejected |
| `process.exit(3)` in `setTimeout`, `setImmediate` | status 3 | answer `ok: true`, then the crash |
| a throw in `queueMicrotask` or `setTimeout`, with the program's `uncaughtException` listener | the listener, status 0 | the same crash, the listener is not called |
| a same-realm child: a throw in `queueMicrotask`; `process.exit(3)` there | child 1, its report on its stderr; child 3 | the parent's Worker crashes, the parent's evaluation rejected |
| the child's throw with its own `uncaughtException` listener | that listener, child 0 | the same crash, the listener is not called |
| two evaluations wait, a timer of the first throws | — | both rejected |
| an answered evaluation's timer throws while the next one waits | — | the next one rejected |

A same-realm child's throw or `process.exit(3)` in `setTimeout` is the child's, as in Node (1 with its report; 3).

### Quiet: a rejection, and some exits

The answer is `ok: true`, stdout and stderr have nothing of it, the next evaluation runs.

| Program | Node | main |
|---|---|---|
| a rejection in the body, in `setTimeout`, a throw in a `.then` callback or after an `await` | status 1, report | `ok: true`; Playwright's `pageerror`; the page's `window` gets neither `error` nor `unhandledrejection` (looked at for the body's) |
| a body rejection with the program's `unhandledRejection` listener | the listener, status 0 | as above, the listener is not called |
| a same-realm child: a rejection in its body, a throw in a `.then` callback or after an `await` | child 1, its report on its stderr | child 0, its stderr empty; `pageerror` |
| the child's rejection with its own or its parent's `unhandledRejection` listener | its own is called, child 0; the parent's is not, child 1 | neither is called, child 0 |
| a child's rejection that comes after its `process.exit(0)` | nothing, child 0 | child 0; `pageerror` |
| `process.exit(3)` in a `.then` callback or after an `await` | status 3 | `ok: true`; `pageerror` |

### `worker_threads` (same-realm fallback) (S3)

| Program | Node | main |
|---|---|---|
| a thread's throw in `setTimeout` | the Worker's `'error'`, its `'exit'` 1, the program goes on | its `'exit'` 0, then the crash above |
| a thread's rejection | the Worker's `'error'`, its `'exit'` 1 | its `'exit'` 0; `pageerror` |

In a shared realm nothing tells whose an asynchronous error is: that needs an owner carried by the continuation, or a process in a
realm of its own (`kernel/process-equals-web-worker`; the same cause: `same-realm-child-after-await`,
`same-realm-child-async-throw-ownership`, `worker-same-realm-fallback-shares-process`).

## Question

Which of the two gives this Worker's errors their process, and what an evaluation answers when several wait or its own end comes
after its answer.
