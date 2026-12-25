---
area: runtime-js
status: draft
title: an unref'd timer fires while the drain confirms the loop is idle
created: 2026-11-18
why: Node ends as soon as only unref'd handles remain; rifty's drain keeps the realm alive for its idle confirmation and runs any unref'd timer that comes due meanwhile — a file written, output printed, an exit code set by a timer Node never runs.
sources: [docs/public/compat/process.md, docs/public/compat/isolate-host.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Owner: runtime-js. Every host: COI Workbench, no-COI commands and SDK `runBin`, the isolate, a
same-realm child. Trigger: the next change to the drain's idleness check, or a consumer finding
effects of an `unref()`'d timer. Sandbox (ADR-0568): a member of the lifecycle class, compat ⚠️
(`reference/isolate-host-sandbox-lifecycle-class.md`).

`awaitDrain` confirms idleness over two host tasks; an unref'd timer due before that ends runs.
Node v24.16.0 (`out` writes stdout, `busy(ms)` spins):

- `setTimeout(()=>out('U'),1).unref()` (or 0 ms, or `setInterval`) → Node nothing. No-COI command
  harness, natural end: rifty `U` 20/20 (#1524 review, 2026-12-24).
- `setTimeout(()=>out('U'),20).unref()` → Node nothing (0/30). rifty `U` when the confirmation
  outlasts 20 ms. #935's red was the entry-throw row of `no-coi-project-command.test.ts` on a slow
  runner: its harness lacked the worker's active process, so the throw took the drain's path (with
  the drain's turns 30 ms apart — a probe, not shipped — it escaped 20/20 on `main`; #1524 fixed
  the harness). Its natural-end rows (20 ms) can still escape the same way: with the harness
  fixed, `setInterval` 1 of 25 file runs under 16 CPU spinners on 8 cores (#1524, 2026-12-25).
  Under main's harness (no active process) flake-sentry's logs, 2026-12-01..25 (~4400 `ci.yml`
  runs), list no red for them.
- `node -e "setInterval(() => console.log('fired'), 1).unref()"` → Node no output, status 0; isolate
  `fired` 2–3 times (10/10 @ 09337abe3).
- Same-realm child (2026-12-16): `setTimeout(() => process.exit(42), 0).unref()` exits 42 on
  339e55efb and #830, 0 on Node. The child's `drainGuestMicrotasks()` gives the timer a turn.
- ES module entry (2026-12-09, ADR-0594): `await new Promise((r) => setTimeout(r, MS).unref());
  console.log('b');`, isolate `sandbox.exec`: MS 1 → exit 0, `b` (10/10); Node 13, no `b` (20/20).
  MS 5 and 20 end as Node.
- On `main` (#1400 thread's 46 programs, 20 runs each, SDK and Workbench): a program that made a
  `MessageChannel`, `fetch(...).then(r=>r.text()).then(cb)`, and on the Workbench
  `import('node:fs').then(cb)` (U armed in `cb`): rifty `U`, Node nothing.
- With #1222 + #1400 overlaid (not `main`; SDK and Workbench, 20 runs each):
  `const L=(x)=>console.log(x);const busy=(ms)=>{const e=performance.now()+ms;while(performance.now()<e);};
  let n=0;process.on('beforeExit',()=>{L('BE');if(n++>3)process.exit(9);if(n>1)return;setTimeout(()=>L('U'),1).unref();busy(20);});`
  → Node `BE`; rifty `BE U` (20/20). And
  `const L=(x)=>console.log(x);const busy=(ms)=>{const e=performance.now()+ms;while(performance.now()<e);};
  setTimeout(()=>L('U0'),1).unref();
  let n=0;process.on('beforeExit',()=>{L('BE');if(n++)return;setTimeout(()=>L('U1'),1).unref();Promise.resolve().then(()=>process.nextTick(()=>{L('tick');busy(5);setTimeout(()=>L('R'),10);}));});`
  → Node `BE tick U0 U1 R BE`; rifty `U0 BE tick U1 R BE` (SDK: 1 of 20 as Node).

### A signal that came while the program was busy (2026-12-24)

`process.on('SIGTERM', () => { console.log('caught'); process.exit(3); })`, 700 ms of a busy loop,
`console.log('after')`, and the parent's `child.kill()` during the loop: Node v24.16.0 `after`, 0;
rifty (parity `child-worker`, 20e7683ff) `after`, `caught`, 3, 2/2. The same for
`execSync('kill ' + process.pid)` in the Workbench. A program with work left matches Node
(browser-unit `shell-jobs`). In Node the loop is not alive, so nothing reads the signal; here the
signal's message arrives in the turns that confirm the idle loop. A signal the program sends itself
(`process.kill(process.pid)`) already ends as Node's.

### Tried: #1498 (closed), model at f4975a3845

An unref'd root timer due after the loop's last release parks while the drain judges the loop
idle. The release's moment is read only for a timer's release (its end, `clearTimeout`, `unref()`:
the pass time in a timer callback, else the clock, never below the highest fired due time) and for
rifty's loader hold; every other release, and every `@riftydev/io` pool/task completion (a probe),
marks a turn rifty cannot time: nothing parks until the next timer pass, as on `main`. It cured the
cases above whose last release is a timer's or the program's load, and held for every entry it
marks, but the model is only safe if every path into guest code carries a mark. Mapped:

- marked by a non-timer hold release: immediates, `queueIoCompletion`, `pollCallbackQueue`
  (`fs.watch`), `holdHostIo` (fetch, `crypto.subtle`, async `WebAssembly`), WebSocket close,
  fs streams, fetch bodies, stdin, the isolate's `crypto.subtle` and `rifty:host` settles;
- marked by the io probe: `deferPool`/`admitPool`/`deferTask`/`admitTask`/`deferTickThenPool`
  (`crypto.randomBytes` in a microtask, `dns.lookup('localhost')` in the call);
- uncounted source (ADR-0447): `MessagePort`, `Worker`, a spawned child, in the program that made it;
- IPC `'message'` to a child: held while a listener exists, `channel.unref` is a NotImplemented gap;
- **unmarked**: control frames (`process.ts` `port.onmessage` → `#receiveProcessControl` →
  `emitSignal` / `#resizeTty`): a signal sent by another process, a tty resize. A child holding a
  ref'd `setInterval` whose `SIGUSR2` handler runs `setTimeout(()=>out('U'),1).unref();
  clearInterval(h); busy(20)` parks U there; Node `U` (20/20, self-sent from a timer), `main` `U`.
  Found by reading, not run in rifty.

## Next

A next attempt decides only where rifty positively knows Node's turn — a timer pass, the program's
load with nothing delivered in between — and treats every other moment as `main` does, so an entry
nobody listed stays safe by construction. Rows from #1498 worth keeping (branch `t3/unref-timer-idle-confirm`): its unit file
`timers-unref-idle.test.ts`, browser-unit `unref-timer-callback.spec.ts`, isolate corpus
`unref-timer-subtle-job`, the `rifty:host` row.

## Challenge

challenge: 2026-11-18 — finding capture; no premise critic (README §Challenge)
