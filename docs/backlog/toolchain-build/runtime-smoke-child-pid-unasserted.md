---
area: toolchain-build
status: draft
title: The smoke child kill-error row passes when the rejection carries no child pid
created: 2026-12-31
why: The row that proves "reject only after the child is gone" is green when the child printed nothing, so a helper that rejects with the child still alive can pass it.
sources: [docs/process/rules/testing.md]
code: [tests/integration/runtime-smoke-child.test.ts, packages/runtime-js/src/internal/runtime-smoke-child.test-helper.ts]
---

## Context

Row `keeps timeout primary and waits for exit after a timeout-phase kill error`. It reads the pid from the rejection's message (`TIMEOUT_PID:<n>`). No such line → `pid` is `NaN`, `aliveAtRejection` keeps its initial `false`, `waitForProcessExit` is skipped, and nothing asserts that the pid parsed. `expectTimedOutAndGone`, used by the other four timeout rows, does assert it.

Observed twice, on `main`'s test file (5da80f3d4c, 500 ms deadline; the row is the same at 4000 ms):

- Mutant: the helper's `error` listener, once timed out, rejects at once with `runtime smoke child timed out after <N>ms\n<error.message>`, the child's output left out. All 14 rows green, this one in 502 ms; a true pass takes the deadline + the helper's 2 s SIGKILL grace. The same mutant with the child's output in the message reds the row (`expected true to be false`).
- CI run 52985514035, job 164055065686: the row green in 561 ms, its four siblings red because the child had printed nothing by 500 ms.

Not fixed in #2222: present before it, outside its scope (the deadline number).
