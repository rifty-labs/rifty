---
area: runtime-js
status: draft
title: "A failed test's stack in jest has the program's frames only"
created: 2026-12-27
why: rifty's frames have `http:` names jest and mocha do not know as Node's, so a report shows them among the program's
user_story: As a developer whose test fails in a timer's callback, I want jest and mocha to show my frames only, but today a frame of rifty's `timers.ts` stands among them
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/internal/error-stack-hook.ts]
---

## Context

jest 29.7.0 and 30.5.2 in the Workbench against Node 24.16, 2026-12-27, the same in both:

- an error made in a `setTimeout` callback has one frame more, `timers.ts` (review of #1719).
- mocha: under the test's frame each failure has three frames of `timers.ts`; Node has one,
  `at process.processImmediate (node:internal/timers:504:21)` (acceptance of #1736, 2026-12-27);
  `tests/browser-unit/mocha-parse-args.spec.ts` leaves them out.
- seen in the review of #1719, not reproduced by a second run: one frame more (`async-context.ts`) for
  an error behind an `await` that ts-jest compiled to `.then`; a shorter stack of
  `console.error(new Error())`.

Node names its own frames `node:internal/…` and `node:assert`; jest drops them by that name.
`isolate-error-stack-runtime-frames` is the same question on the isolate host.

## Next

Hide rifty's frames or name them as Node does where the
stack is made. Acceptance: the errors above in jest and a failed
test in mocha report as in Node, `tests/browser-unit/{jest-30,mocha-parse-args}.spec.ts`.
