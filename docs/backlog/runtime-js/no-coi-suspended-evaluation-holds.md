---
area: runtime-js
status: draft
title: On no-COI a pending import holds the loop as on main, so an unsettled top-level await never ends and one on unref'd work runs on to exit 0, where Node ends 13
created: 2026-12-09
why: no-COI runs every `node` in one shared realm, which cannot make sure an ended run's code never runs again; ADR-0594 §7 keeps main's hold there, so a program Node stops with 13 hangs (never-settling await) or runs the rest of its body and its effects (await on unref'd work only)
blocked_by: [distribution/no-coi-node-process-realm]
sources: [docs/adr/runtime-js/0594-an-import-job-holds-the-event-loop-only-through-its-host-work-a-drained-loop-ends-an-unsettled-es-module-entry-as-node.md, docs/backlog/distribution/no-coi-node-process-realm.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/internal/pending-imports.ts, packages/workbench/src/workers/no-coi-owner-core.ts, tests/no-coi/no-coi-shared-realm.spec.ts]
---

## Context

ADR-0594 rule: a host may report a run ended only if it can make sure that run's code never runs
again. Isolate, COI and the parity runner end the run with its realm; the no-COI shared realm
outlives it. There rifty runs `main`'s hold (`markSharedRealm()` at toolchain owner init): a pending
import — the entry, an `import()` — holds the loop until its promise settles, the entry's
evaluation is awaited before the drain, and no top-level await site is marked. The outcome is
`main`'s for every program (no-COI pins equal `main`'s), declared in compat `modules.md` /
`process.md`:

- never-settling await (`await new Promise(() => {})`, a dependency's): Node prints the warning
  and exits 13; no-COI does not end (the entry's evaluation is awaited before the drain). A
  CommonJS entry's never-settling `import()`: Node 0, no warning; no-COI does not end
  (by the code; not measured). An uncaught error, an `exit(n)` or a signal meanwhile ends it as Node
  (2026-12-28, ADR-0594 §7: `tests/no-coi/no-coi-fatal-end.spec.ts`).
  Rows `tla-unsettled-*`, `tla-exit-*`, `tla-cjs-import-never-settles`, `tla-before-exit` are left
  out of the no-COI `node-file-parity` run (`noCoiNeverEnding`): a hang has no race-free row.
- `for await (const event of run({ files, isolation: 'none' }))` of `node:test` at a module's top level: Node's
  runner ends its stream in `'beforeExit'`, which comes after the evaluation here: Node ends, no-COI does not
  (2026-12-27; with COI as Node).
- an `import()` that settles while a module of its graph stays suspended (it rejects: a sibling
  threw): the run ends with the promise, and the suspended module resumes inside a later run.
  Repro (review round 3, Opus): `main.mjs` `import('./a.mjs').then(() => {}, (e) =>
  console.log('caught ' + e.message))`, `a.mjs` `import './b.mjs'; import './c.mjs';`, `b.mjs`
  awaits an `Atomics.waitAsync` of 200 ms then writes `late.out` and prints, `c.mjs` throws `c`. Node
  v24.16.0: `caught c`, exit 0, nothing after (20 plain + 20 beside a busy loop). `main` and
  no-COI: run 1 `caught c`, 0; `b.mjs` prints and writes inside run 2 (pinned:
  `no-coi-shared-realm.spec.ts` «resumes in the next run, as on main»).
- await on unref'd work only (`setTimeout(r, 200).unref()`, `AbortSignal.timeout(200)`): Node 13,
  nothing after the await; no-COI runs it and exits 0. Pinned: no-COI `node-file-parity`
  `tla-unref-timer`, `tla-abort-signal-timeout`; `no-coi-shared-realm.spec.ts` rows on
  `late-entry.mjs` / `late-import.mjs`, the same-line row.
- a project command that ended by an error, an `exit(n)` or a signal while suspended: a browser callback
  already due, or due in the few milliseconds before the border, still resumes it, so it prints and
  writes (review round 1: `await` of an `Atomics.waitAsync` of 10 ms that ran out in a busy loop before
  the tick with `exit(7)`: Node 7, no file; no-COI `late`, 7 and the file).
- the next `node` of the line (`node a.mjs && node b.mjs`, `npm run` with a `pre` script), after an end
  while suspended: refused by name (`no-coi.nodeAfterLiveExit`), status 1; Node runs it. Until
  2026-12-28 it ran if the await settled by itself, behind `a`'s code that had run on after its
  `exit()`. Kept refused (2026-12-28): the realm still holds `a`'s code. D runs it. An `exit()` whose
  way out meets a `finally` that awaits is one too (`try { process.exit(0) } finally { await rm(…) }`, a
  `for await` over a generator with such a `finally`): the await never settles, its timers and `fs`
  requests ended with the program. Before 2026-12-28 that line hung. Way round: `exit()` behind the `finally`.
- `runBin` that ended by an error or an `exit(n)` while suspended: the realm goes after the flush, so a
  continuation due during the flush still writes, and after a flush that fails (the realm stays, for
  the files) it can write into the next run.

A fatal error at a top-level await ends the run at once and the evaluation resumes later: it writes over the next
command's file (2026-12-28, Chromium, memory and OPFS; main a80d05aca0 too, before #1726 nothing landed late).
`main.mjs` = `process.nextTick(() => { throw Error('x') }); await new Promise((r) => {
AbortSignal.timeout(300).onabort = r }); fs.writeFileSync('/p/late', 'program')`, line `node main.mjs; echo next >
late; sleep 0.8; cat late` prints `program`. A timer's throw and a rejection do the same.

Why not end it as Node on no-COI (PR #735 review round 2, 2026-12-09): ending the run with the
evaluation suspended lets it resume after the run's end. Same-line repro, `main.mjs` =
`await new Promise((r) => { AbortSignal.timeout(200).onabort = r; }); fs.writeFileSync('late.txt',
'x'); console.log('LATE');`, line `node main.mjs; sleep 0.7; cat late.txt`: Node v24.16.0 `node`
13, no file, line status 1 (20 plain + 20 beside a busy loop); `main` 0, `LATE`, file written in
the run; the head with 13 on no-COI resumed it during `sleep` — file written after the end, line 0
(Sol), or the line hung on the sync-fs write (Opus, 3/3). Retiring the realm at the command's end
(the round-1 fix) cannot cover the rest of the same line. Options weighed:

- A — refuse the rest of the line loudly after such a `node` and retire at once: narrows the
  window to the command's flush, does not close it.
- B — rewrite each top-level await to park forever once its run ended: closes the class, but a new
  rewrite of every await risks the V8 error-text divergences round 1 found (`for await`).
- C (shipped) — `main`'s hold and drain on no-COI only; 13 stays on isolate, COI and the parity
  runner. Review round 3 found the first C (every suspended evaluation held: a model of `main`'s
  hold) differing from `main` where an import settles before its graph: it is now `main`'s sites.
- D — a realm per run on no-COI: an ended run's realm goes with it, so 13 is safe there.

## Kill condition

D lands (`distribution/no-coi-node-process-realm`): drop `markSharedRealm`, drain from launch as
the other hosts (`drainProgramEntry`), mark sites again, return the `noCoiNeverEnding` rows to the
no-COI run as `"node"`, repin the unref'd rows to Node's outcome. RED first: the pinned rows above turn red once a no-COI run ends at
its drain.
