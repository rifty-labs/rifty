---
area: runtime-js
status: draft
title: On no-COI a CommonJS callback on a native host timer (`AbortSignal.timeout`) armed by an ended `node` run still runs, printing and writing files inside a later run
created: 2026-12-09
why: no-COI runs `node` programs one after another in one shared realm; rifty's own timers stop with their process, a native one does not, so an ended program's callback prints into the next program's output and writes into its cwd, where Node's process is gone
sources: [docs/backlog/runtime-js/no-coi-toolchain-run-builtin-state-leak.md, docs/adr/runtime-js/0594-an-import-job-holds-the-event-loop-only-through-its-host-work-a-drained-loop-ends-an-unsettled-es-module-entry-as-node.md]
code: [packages/workbench/src/workers/no-coi-project-command.ts]
---

## Context

PR #735 review round 1 (2026-12-09), no-COI SDK, two consecutive `project.run` calls, the second
lasting 700 ms; 3 of 3 each:

- CommonJS run 1 `AbortSignal.timeout(200).onabort = () => { fs.writeFileSync('late.txt', 'x');
  console.log('after-cjs'); }`: Node exits 0 with no output, no file. `main` and the head: run 1 exits
  0, then `after-cjs` is printed in run 2's stdout and `late.txt` is written in run 2's cwd.
- The same with an ES module evaluation suspended on the timer: ADR-0594 §7 holds the run until it
  resumes, as on `main` (declared: `runtime-js/no-coi-suspended-evaluation-holds`).

2026-12-25 (review of #1566), the same through a job the browser finishes, `crypto.subtle`: run 1, cwd `/a`,
`process.on('exit', () => { crypto.subtle.digest('SHA-256', new Uint8Array(3e8)).then(() => fs.writeFile('data.txt', 'FROM A', () => {})) })`;
run 2, cwd `/b`, has its own `data.txt`. Vitest (`runNoCoiProjectCommand`, MemoryFsSync, Node's WebCrypto): `/b/data.txt`
= `FROM A`. Chromium, no-COI SDK, one run: `B data`, not reproduced; the digest's end against run 2 was not timed, so
this does not show the browser safe. As read: `exitNodeProcessAfterJobs` waits for the listeners' jobs only, and the
drop of an ended program's `fs` requests (#1566) sees those made by its end, not one made later.

2026-12-28: an error of such a callback (or its `exit()`) while no program runs is reported and ends
nothing, as in Node's REPL; before, every timer of the line then stopped and `sleep` never ended
(`tests/no-coi/no-coi-fatal-end.spec.ts`). While the next `node` runs, the error still ends that one:
`node a.cjs; node b.cjs; echo $?`, `a.cjs` = `AbortSignal.timeout(200).onabort = () => { throw … }`:
Node `b`, 0; no-COI the report of `late` and 1.

2026-12-29, Chromium, `tests/no-coi/no-coi-gap-writes.fault.spec.ts` (slow OPFS): after a fatal
`worker_threads.Worker` refusal in a child's message handler, both `setImmediate` → `queueMicrotask`
and `AbortSignal.timeout(250)` → `Promise.then` reached a JS marker before the Worker was replaced.
Neither appended to the file. The guest's death (ADR-0651) blocks effects, not engine jobs.

Open: the CommonJS case above (any native async callback — `AbortSignal.timeout`,
`Atomics.waitAsync`, `crypto.subtle` — outliving its run). Related class:
`no-coi-toolchain-run-builtin-state-leak` (module state shared between runs); a realm per run
(`distribution/no-coi-node-process-realm`) would end both.

## Question

What ends an ended run's native host work with its process, as Node's exit does: a per-run
wrapper of the native timer sources (`AbortSignal.timeout` over rifty's unref'd timer, as Node's
`lib/internal/abort_controller.js`), or retiring the realm after any run that leaves native work
armed? RED first: the CommonJS pair above against live Node.
