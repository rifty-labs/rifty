---
area: toolchain-build
status: draft
title: Five runtime smoke child timeout rows measure child start-up together with the deadline they test
created: 2026-12-31
why: A runner slow enough to start `node --import tsx` later than the row's deadline reds an innocent PR and ejects it from the merge queue (#2216, #2221).
sources: [docs/process/rules/flake-incidents.md]
code: [packages/runtime-js/src/internal/runtime-smoke-child.test-helper.ts, tests/integration/runtime-smoke-child.test.ts, tests/integration/fixtures/runtime-smoke-child-fault.ts]
---

## Question

Can the five rows stop depending on how fast the child starts, each still red on its own helper mutant?

## Context

`runRuntimeSmokeChild` arms its only deadline at spawn (`setTimeout(…, options.timeoutMs)`), so `timeoutMs` = start-up + the wait the row is about. Before it, the child must print its pid line and, in three rows, install its SIGTERM handler (the fixture prints first, installs second). The kill-error row does not assert the line: `docs/backlog/toolchain-build/runtime-smoke-child-pid-unasserted.md`.

Readings: 826 ms locally under load (spawn → first line); on the runner the `signal` row, spawn → close, took 770 ms (run 52979464805) and 1513 ms (run 52985514035, four of the five rows red at 500 ms). #2222 set the rows' deadline to 4000 ms and ruled out raising it again: a row red because its child took longer than 4 s to start is the trigger to pick this up.

A larger limit is no way out: in all five rows only the deadline ends the child, so the limit is waited out in full (60 s limit = 60 s row, over the 30 s hang guard).

| row | what the deadline does in it | helper mutant only this row caught (#2222) |
|---|---|---|
| `timeout` | is the property | none |
| `timeout-exit` | its SIGTERM causes the later exit 7 that must not win | exit code judged before the timeout |
| `timeout-ignore-term` | starts the escalation to SIGKILL | none (no SIGKILL reds the kill-error row too) |
| kill error | the error must fall in the timeout phase | the error rejects at once; the error is dropped |
| `marker-before-close` | the only end of a leaked handle | marker accepted at the deadline; kill skipped once the marker is seen |

Routes seen, none chosen:

- **`timeoutMs` as a getter, helper unchanged.** The helper reads the option after `spawn`; a getter that blocks until the child's ready file exists starts the real deadline at readiness. Probe on the helper with a child that starts in 1.5 s and a 300 ms deadline (Node 24.16.0): plain 300 → no child output; getter → pid line and `late exit 7 after timeout`. Cost: a ready file written by the fixture after its SIGTERM handler; the test leans on the helper's evaluation order (an options spread reads the getter before `spawn`); the worker's event loop stands still during start-up.
- **The helper starts the deadline at an event of the child.** Today it exposes neither the child nor its output before it settles, and its other callers (`packages/runtime-js/src/ipc/install-process-gate.test.ts`, the opt-in live runs) mean spawn → exit by `timeoutMs`.
- **A manual clock over the helper's timers, helper unchanged.** AGENTS.md §Fidelity keeps ≥ 1 row per guarded property on the real clock, so the three rows with a mutant of their own stay as they are.
