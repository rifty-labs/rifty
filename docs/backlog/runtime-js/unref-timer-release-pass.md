---
area: runtime-js
status: draft
title: an unref'd timer at an idle loop — the timers pass a release belongs to is approximated
created: 2026-12-24
why: Node decides an unref'd timer by the time of the timers pass after the last release; rifty approximates that pass in four shapes, both ways (a timer Node runs parks; one Node skips runs).
sources: [docs/public/compat/process.md, docs/public/compat/isolate-host.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts, packages/workbench/src/workers/node-program-lifecycle.ts]
---

## Context

Owner: runtime-js. Trigger: a program in one of the shapes below, or the next change to
`event-loop-keepalive.ts` `idle`/`enterTimerPass`.

Since #935 the keepalive takes the moment its loop went idle from Node's last timers pass: a timer
callback's pass time (`enterTimerPass` … `leaveTimerPass`), none in the entry's turn (`entryEnds`),
and for an immediate or I/O callback the time read after it (`idle` → `read`, at once and in one
microtask). Where that differs from Node v24.16.0 (2026-12-24, 20 of 20 runs each; `out` writes
stdout, `busy(ms)` spins). (b)–(d) run the timer on `main` too (before #935 every unref'd timer ran
while the drain confirmed idleness); (a) parks one `main` ran.

- (a) A job queued after the releasing immediate/I/O callback (a host promise's reaction, a
  microtask it queues): Node's closing pass reads the time after every job and runs the timer;
  rifty parks it. `require('fs').promises.readFile('.').catch(()=>{setTimeout(()=>out('U'),1).unref();busy(10)})`,
  `setImmediate(()=>{setTimeout(()=>out('U'),1).unref();queueMicrotask(()=>busy(10))})` → Node `U`.
- (b) A release in a job of a timer callback: Node runs the callback's jobs inside its pass, so the
  pass time holds; rifty's pass ends with the callback and the job reads the clock, so the timer
  runs. `const t=setTimeout(()=>out('T'),15);setTimeout(()=>{Promise.resolve().then(()=>{busy(30);t.unref();out('unref')})},5)`
  → Node `unref`; rifty `unref T` (SDK 10/10, Workbench 3/3).
- (c) Callbacks of one Node pass: Node keeps one pass time for all of them; rifty gives each its own
  (`max(now, due)`), so a busy earlier callback moves a later one's past an unref'd due.
  `setTimeout(()=>{out('A');busy(30)},10);setTimeout(()=>out('B'),10);setTimeout(()=>out('U'),20).unref()`
  → Node `A B`; rifty `A B U`.
- (d) Ordinary use: `node main.ts` (or any entry loaded over a host turn) in the COI Workbench.
  Its serve path (`runNodeProgramLifecycle`, `drainFromLaunch`) drains with a bare `awaitDrain`, so
  `entryEnds` runs at the drain's start only; an entry evaluated after a host turn (the `.ts`
  transform, an async load step) is not the entry's turn, and a release in it reads the clock, not
  "no pass". `const t=setTimeout(()=>out('U'),1);busy(20);t.unref()` as `main.ts` → Node nothing;
  rifty `U`. Shown at the lifecycle level only (real `runNodeProgramLifecycle`, keepalive and
  timers, an entry with one host await before it), not yet in a browser.

Fix shapes: (a) read after the turn's last job (Chromium: `scheduler.postTask` `user-blocking`; a
Node host's check phase runs after its due timers, so the isolate host needs another signal);
(b) keep the pass until the next host turn; (c) one pass for a host task's due timers.
(d), known: `packages/workbench/src/workers/node-entry-main.ts` — the serve path drains through
`drainProgramEntry(entry, { capMs: Number.POSITIVE_INFINITY, hasRef })` (the entry promise captured
from `runEntry`), as its worker-thread and execSync paths already do (`runEntryToDrain`); the same
in its mirror `tools/node-parity-runner/src/worker-env-kernel-worker.ts` (`runNodeProgramLifecycle`
call). Side effect: a throwing entry now also rejects the drain (the lifecycle checks the entry's
outcome first). Red row it needs: a Workbench browser spec, `node main.ts` with the program above,
red before and green after — no Node-hosted harness loads an entry over a host turn (parity does not
compile `.mts`; `.cjs`/`.mjs` evaluate in one turn).
Declared under #1498's stop rule (no third model of the loop's time there; (d) changes how the
serve path drains and needs its own browser spec).

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
