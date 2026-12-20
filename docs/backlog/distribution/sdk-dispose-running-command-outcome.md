---
area: distribution
status: draft
title: Can a project command running at sandbox.dispose() settle as exited 0 instead of failed with unknown effects?
created: 2026-12-20
why: A host that hands a namespace to another tab disposes the owner (README §One namespace across tabs); a command it reports as exited 0 that the Worker termination cut short would tell the host its effects landed when they are unknown
sources: [PR #980 author's probe (unpublished, 2026-12-20), PR #980 review round 1]
code: [packages/runtime-js/src/host.ts, packages/rifty/src/sandbox-project.ts]
---

## Question

Is there a path where a `project.run` command still running at `sandbox.dispose()`
settles `{status: 'exited', exitCode: 0}`? The README says an unsettled command
ends `failed` with unknown effects. If such a path exists, which one is it?

## Context

- PR #980's author ran a handover probe (Chromium 148, macOS, Apple M3 Pro). It
  reported CPU-bound commands still running at the owner's `dispose()` as
  `exited 0`, 8 of 8. Two later attempts by the author did not reproduce it. The
  probe source was not kept.
- Not reproduced on `origin/main` e38b1c978 (no-COI lane, Chromium, Playwright 1.60,
  macOS, Apple M3 Pro, 2026-12-20). Each row is one `project.run`, then `dispose()`,
  then `completion`:
  - `node -e "console.log('GO'); <30 s busy loop>"`, disposed 200 ms after `GO`:
    8/8 `failed`, `exitCode: null`, effects `{applied: 'unknown', persistence:
    'unknown'}`, "Worker was disposed" (`host.ts:547`).
  - Same command, disposed at `GO`: 8/8 the same.
  - `echo GO && sleep 30`: 4/4 the same.
- Side observation, not explained. `node parent.cjs` spawns
  `child_process.spawn(process.execPath, ['spin.cjs'], {stdio: 'inherit'})`
  (`spin.cjs` = a 30 s busy loop), then prints `GO` from a 500 ms `setTimeout`.
  - `GO` never reached `onOutput`.
  - At 30.2 s Playwright reported "Execution context was destroyed, most likely
    because of a navigation". 2/2 runs; no vite reload in the server log.
  - So in this variant the parent's timer did not fire while the child spun, and
    the page lost its context when the spin ended.
- Probe (uncommitted): a `tests/no-coi` spec. It calls `createSandbox` with
  `persistence: 'required'` and a fresh namespace, writes `/app/package.json`, runs
  the command, waits for `GO` on `onOutput`, calls `dispose()`, then races
  `completion` against 5 s.

## Out of scope

The handover recipe itself (PR #980). It does not depend on this answer: it never
disposes during a project command, because `flush()` refuses `busy` then.
