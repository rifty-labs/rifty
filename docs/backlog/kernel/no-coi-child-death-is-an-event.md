---
area: kernel
status: draft
title: On no-COI a child is gone at once where Node's death takes time and comes as an event, so Stop's delivery waits a count of loop turns
created: 2026-12-31
why: a program whose SIGINT listener takes more loop turns than the count sees its child die too early, so a supervisor starts it again at Stop and `process.kill` gives `ESRCH`; a child's cleanup helper can be lost
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/child-lifecycle-gaps.md]
code: [packages/runtime-js/src/builtins/process-kill.ts, packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/kernel/src/process-signals.ts]
---

## Context

PR #2210 (audit B13), Chromium, no-COI SDK, Stop; Node v24.16.0, `process.kill(-pid, 'SIGINT')` to the command's group. In Node the
children get the key at once, their death reaches the parent milliseconds later as an event of its loop, and until then `kill` of the
pid is `true`. rifty ends a child at once, so `raiseGroupSignal` signals the children behind the parent's listener: a 0 ms timer, then
`afterJobs`. That is a count of loop turns, an approximation. On `main` before the PR Stop reached no child, so none of these showed.

A chain of zero-time work longer than the count (`setImmediate` in `setImmediate`, N deep, in the SIGINT listener), 20 runs a cell:

| at the end of the chain | as Node | rifty over the count | Node there |
|---|---|---|---|
| `stopping = true`, a supervisor | N = 3: 20 | N = 4: child started again, 20 | 2 |
| `await 0` first, `process.kill(child.pid, 'SIGINT')` | N = 2: 20 | N = 3: `'exit'`, then `ESRCH`, 20 | 0 (N = 4: 2) |
| `Promise.reject(new Error('boom'))` | N = 2: 20 | N = 3: the child's `'exit'` listener runs first, 20 | 0 |

A throw instead of the rejection: from N = 4. Behind an `await` each is one less at most. Rows `declared chain` of
`tests/no-coi/no-coi-stop.spec.ts` pin both sides of the line. 864 programs with such chains: nothing else of `main`'s was lost.

A real program over it, a supervisor with a log (its child a server that ends by itself never):

    process.on('SIGINT', async () => {
      for (let i = 0; i < 3; i++) await new Promise((r) => log.write('closing', r));
      log.end(() => { stopping = true; });
    });

| 20 runs | child started again | Stop ends |
|---|---|---|
| Node | 2 (another day 4) | at once; those 2 run on after the key |
| `main` before the PR | 0 | at 1 s, the Worker replaced, status `null`: the child never heard |
| rifty | 20 | at 1 s, the Worker replaced, status `null` |

What the wait itself costs, `process.on('unhandledRejection', () => {})` in the parent:

- its listener sends the child a message or a signal, then leaves handled rejections, one a turn; the child starts a helper for its
  cleanup, or takes its SIGINT listener off. From six of them on the wait can outlast the helper's start, and Stop ends the helper, its file lost
  (5 ms of them are enough). Not so with four, with 50 in one turn, 20 failing reads, 10 aborted requests, or without rejections
  whatever the parent does (268 combinations, 3 runs each: none lost);
- `const loop = () => { Promise.reject(1); setImmediate(loop); }` running since before Stop: the wait starts again at each, and the
  child never hears Stop (Node: at once; `main` before the PR: never).

The kernel half shows without Stop: two `process.kill(child.pid, 'SIGTERM')` in a row give `true`, `ESRCH` (Node: `true`, `true`).

## Question

What makes a child's death an event of its parent's loop on no-COI, its pid taking signals until then, so that the children can be
signalled at once and no turn is counted? A task alone is not it: the same chain outruns it. Prototype and its measurements:
rifty-manager `fixes-evidence/b13-child-death/`; programs: `fixes-evidence/b12-owner/b13-listeners/stop-to-children/`.
