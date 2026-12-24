---
area: runtime-js
status: draft
title: an unref'd timer at an idle loop — the entry's end and the passes rifty cannot time
created: 2026-12-24
why: since #935 an unref'd timer due after the loop's last release never runs when that release was a timer's or the program's load; one already due at the program's first end, and any after another release (an immediate, I/O, a pool completion, a host promise) or with an uncounted source, still runs as on `main`, where Node's loop has ended.
sources: [docs/public/compat/process.md, docs/public/compat/isolate-host.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts, packages/io/src/deferral.ts, packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/builtins/node-entry.ts]
---

## Context

Owner: runtime-js. Trigger: a program in one of the shapes below, or the next change to
`event-loop-keepalive.ts` `idle`.

Since #935 (#1498) an unref'd timer due after the loop's last release never runs when that release
was a timer's (its end, `clearTimeout`, `unref()`) or rifty's loader hold (the program's load). Its
moment (`idle`): a timer callback's pass time (the clock at its start, at least its due time), else
the clock, never below `floor` (the highest due time a fired timer had: a host timer may fire before
`performance.now()` reaches its ms). Every other release outside a timer's pass — an immediate, an
I/O completion, a host promise's reaction, a socket's event, any non-timer handle — and every pool
or task completion rifty delivers in a microtask or in the call (`@riftydev/io` deferral:
`crypto.randomBytes`, `dns.lookup`) is a turn rifty cannot time: nothing parks until the next timer's
pass (`untimedTurn`, +∞), as on `main`; nor in a program with an uncounted source (ADR-0447:
`hasUncountedSource`). Each shape below runs the timer on `main` too. Node v24.16.0, 2026-12-24
(20–30 runs each; `out` writes stdout, `busy(ms)` spins).

- (1) Already due when the program ends its first run: Node's loop never starts, rifty reads the
  clock at the release. `setTimeout(()=>out('U'),1).unref();busy(20)`,
  `const t=setTimeout(()=>out('U'),1);busy(20);t.unref()` → Node nothing; rifty `U` if it comes due
  while the drain confirms idleness. Also where the release is rifty's loader hold, after the entry
  (no-COI shared realm: SDK `runBin`, project commands) — the four programs the #1400 thread sent,
  each `const { setTimeout } = require('node:timers');
  setTimeout(() => require('node:fs').writeFileSync('/project/escaped.txt', 'U'), 1).unref();` then
  `busy(20);` / `Promise.resolve().then(() => busy(20));` / `process.nextTick(() => busy(20));` /
  nothing → Node 0/30 each; rifty escapes (the last when the release crosses a ms). And ordinary use:
  `node main.ts` in the COI Workbench, any entry loaded over a host turn (the `.ts` transform).
- (2) Not timed: after an immediate, an I/O or pool completion, a host promise or another non-timer
  release (a server's `close`), or with a `MessageChannel`, a `Worker` or a child, one due later may
  run (one armed in such a callback and due by its end runs, as in Node).
  `crypto.subtle.digest('SHA-256',new Uint8Array(1)).then(()=>{});setTimeout(()=>out('U'),20).unref()`,
  `require('fs').readFile('.',()=>{});setTimeout(()=>out('U'),20).unref()` → Node nothing (20/20);
  rifty `U` if due within the confirmation. Also `import('node:fs').then(cb)`, U armed in `cb` (the
  #1400 thread's set): COI Workbench `U`, Node nothing (the SDK as Node). Node-hosted parity cannot show the uncounted source or the
  host promise (`backlog/toolchain-build/parity-child-worker-native-port-ref`,
  `backlog/toolchain-build/parity-env-no-host-async-hold`); units `timers-unref-idle.test.ts`.
- (3) A release in a job of a timer callback: Node runs every job inside its pass, rifty reads the
  clock. `const t=setTimeout(()=>out('T'),15);setTimeout(()=>{Promise.resolve().then(()=>{busy(30);t.unref();out('unref')})},5)`
  → Node `unref` (20/20); rifty `unref T`. Also through a `nextTick` queued from such a job.
- (4) Callbacks of one Node pass: Node keeps one pass time for all of them; rifty gives each its own,
  so a busy earlier callback moves a later one's past an unref'd due.
  `setTimeout(()=>{out('A');busy(30)},10);setTimeout(()=>out('B'),10);setTimeout(()=>out('U'),20).unref()`
  → Node `A B`; rifty `A B U`.

## Fix

(1): the loader's signal at the end of the entry's synchronous evaluation (the CommonJS body ran;
the ES module evaluated to its first top-level `await` or its end, then its jobs): Node's loop starts
there only if the program holds something, else it runs no timer. Not a drain-time proxy: #1498
tried the drain's start and the entry promise's settle and dropped both — a top-level await settled
by a timer settles inside the loop's work
(`let d;const p=new Promise(r=>d=r);setTimeout(d,10);setTimeout(()=>out('U'),10).unref();busy(30);await p`
→ Node `U`, 20/20). Rows already guarding the untimed turns: `timers-unref-idle.test.ts`,
`tests/browser-unit/unref-timer-callback.spec.ts`, isolate corpus `unref-timer-subtle-job` and the
`rifty:host` row (`host-functions-programs.ts`). Red-first rows: the four SDK programs above (shape of
`packages/workbench/src/workers/no-coi-shared-realm-unref-timer.test.ts`), the two parity programs
of (1), and a Workbench browser spec for `node main.ts` (no Node-hosted harness loads an entry over a
host turn).
(2): read after the turn's last job (Chromium: `scheduler.postTask` `user-blocking`; a Node host's
check phase runs after its due timers, so the isolate host needs another signal); the uncounted
source: ADR-0447's gap first. (3): keep the pass through the callback's jobs. (4): one pass for a
host task's due timers.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
