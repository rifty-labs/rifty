---
area: runtime-js
status: draft
title: "A failed test's stack in jest has the program's frames only"
created: 2026-12-27
why: jest prints the code at the first frame that is not its own; rifty's frames have `http:` names jest does not know as Node's, so the code of the test is not shown
user_story: As a developer whose test fails in `node:assert`, I want jest to show the line of my test, but today it shows a frame of rifty's `assert.ts`
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/internal/error-stack-hook.ts]
---

## Context

jest 29.7.0 and 30.5.2 in the Workbench against Node 24.16, 2026-12-27, the same in both:

- a failed `assert.equal` or `assert.deepStrictEqual` shows `at assert2.equal (http:/…/assert.ts:37:11)`
  and no code; Node's report has the lines of the test with the mark under `assert.equal`. jest also
  prints the message a second time, under `Message:`.
- an error made in a `setTimeout` callback has one frame more, `timers.ts` (review of #1719).
- mocha: under the test's frame each failure has three frames of `timers.ts`; Node has one,
  `at process.processImmediate (node:internal/timers:504:21)` (acceptance of #1736, 2026-12-27).
- seen in the review of #1719, not reproduced by a second run: one frame more (`async-context.ts`) for
  an error behind an `await` that ts-jest compiled to `.then`; a shorter stack of
  `console.error(new Error())`.

Node names its own frames `node:internal/…` and `node:assert`; jest drops them by that name.
`isolate-error-stack-runtime-frames` is the same question on the isolate host.

## Next

Hide rifty's frames or name them as Node does where the
stack is made. Acceptance: a failed `node:assert` and
`node:assert/strict` in jest and mocha report as in Node, `tests/browser-unit/jest-30.spec.ts`.
