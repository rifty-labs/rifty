---
area: runtime-js
status: draft
title: On no-COI a callback on a job of the browser's (`crypto.subtle`, `Atomics.waitAsync`) begun by an ended `node` run still runs, printing and writing files inside a later run
created: 2026-12-09
why: no-COI runs `node` programs one after another in one shared realm; rifty's own timers (`AbortSignal.timeout` among them since 2026-12-28) stop with their process, a job of the browser's does not, so an ended program's callback prints into the next program's output and writes into its cwd, where Node's process is gone
sources: [docs/backlog/runtime-js/no-coi-toolchain-run-builtin-state-leak.md, docs/adr/runtime-js/0594-an-import-job-holds-the-event-loop-only-through-its-host-work-a-drained-loop-ends-an-unsettled-es-module-entry-as-node.md]
code: [packages/workbench/src/workers/no-coi-project-command.ts]
---

## Context

2026-12-25 (review of #1566), a job the browser finishes, `crypto.subtle`: run 1, cwd `/a`,
`process.on('exit', () => { crypto.subtle.digest('SHA-256', new Uint8Array(3e8)).then(() => fs.writeFile('data.txt', 'FROM A', () => {})) })`;
run 2, cwd `/b`, has its own `data.txt`. Vitest (`runNoCoiProjectCommand`, MemoryFsSync, Node's WebCrypto): `/b/data.txt`
= `FROM A`. Chromium, no-COI SDK, one run: `B data`, not reproduced; the digest's end against run 2 was not timed, so
this does not show the browser safe. As read: `exitNodeProcessAfterJobs` waits for the listeners' jobs only, and the
drop of an ended program's `fs` requests (#1566) sees those made by its end, not one made later.

2026-12-28: an error of such a callback (or its `exit()`) while no program runs is reported and ends
nothing, as in Node's REPL; before, every timer of the line then stopped and `sleep` never ended
(`tests/no-coi/no-coi-fatal-end.spec.ts`). While the next `node` runs, the error still ends that one:
`node a.cjs; node b.cjs; echo $?`, `a.cjs` = `crypto.subtle.digest(…).then(() => process.nextTick(() => { throw … }))`,
its digest done during `b`: Node `b`, 0; no-COI the report of the error and 1 (seen with `AbortSignal.timeout`, by the code the same).

2026-12-29, Chromium, `tests/no-coi/no-coi-gap-writes.fault.spec.ts` (slow OPFS): after a fatal
`worker_threads.Worker` refusal in a child's message handler, both `setImmediate` → `queueMicrotask`
and `AbortSignal.timeout(250)` → `Promise.then` reached a JS marker before the Worker was replaced.
Neither appended to the file. The guest's death (ADR-0651) blocks effects, not engine jobs.

Open: the CommonJS case above (any native async callback — `AbortSignal.timeout`,
`Atomics.waitAsync`, `crypto.subtle` — outliving its run). Related class:
`no-coi-toolchain-run-builtin-state-leak` (module state shared between runs); a realm per run
(`distribution/no-coi-node-process-realm`) would end both.

## Question

What ends an ended run's work in the browser with its process, as Node's exit does: a realm per run, or retiring
the realm after any run that leaves such work begun? RED first, against live Node: a `crypto.subtle` job of run 1
that ends during run 2.
