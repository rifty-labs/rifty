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

`runRuntimeSmokeChild` arms its only deadline at spawn (`setTimeout(…, options.timeoutMs)`), so `timeoutMs` = start-up + the wait the row is about. Each row needs a line the child prints first; the kill-error row needs it too but does not assert it (`runtime-smoke-child-pid-unasserted.md`).

Readings: 826 ms locally under load (spawn → first line); on the runner the `signal` row, spawn → close, took 770 ms (run 52979464805) and 1513 ms (run 52985514035, four of the five rows red at 500 ms). The rows' deadline is 4000 ms (#2222). Decision there: no third raise; a row red because its child took longer than 4 s to start is the trigger to pick this up.

Why the test alone could not do it: in all five rows the child never ends by itself, only the deadline ends it, so a generous limit is waited out in full (60 s limit = 60 s row, over the 30 s hang guard).

| row | what the deadline does in it |
|---|---|
| `timeout` | is the property |
| `timeout-exit` | its SIGTERM causes the later exit 7 that must not win |
| `timeout-ignore-term` | starts the escalation to SIGKILL |
| kill error | the error must fall in the timeout phase |
| `marker-before-close` | the only end of a leaked handle; a helper that accepts the marker at the deadline, or skips the kill once it saw the marker, is caught by nothing else |

Constraints on an answer:

- In the helper: the deadline would have to start at an event of the child (a line it prints), with start-up under its own, separate limit and its own message; today it exposes neither the child nor its output before it settles. Its other callers (`packages/runtime-js/src/ipc/install-process-gate.test.ts`, the opt-in live runs) mean spawn → exit by `timeoutMs`.
- A manual clock over the helper's timers needs no helper change, but AGENTS.md §Fidelity keeps ≥ 1 row per property on the real clock, and each row here is the only one for its property.
