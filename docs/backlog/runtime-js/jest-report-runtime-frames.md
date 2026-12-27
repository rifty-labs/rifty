---
area: runtime-js
status: draft
title: "A failed test's stack in jest has the program's frames only"
created: 2026-12-27
why: jest prints the code at the first frame that is not its own; rifty's frames have `http:` names jest does not know as Node's, so the code of the test is not shown
user_story: As a developer whose test fails in a timer's callback, I want jest and mocha to show my frames only, but today a frame of rifty's `timers.ts` stands among them
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/internal/error-stack-hook.ts]
---

## Context

jest 29.7.0 and 30.5.2 in the Workbench against Node 24.16, 2026-12-27, the same in both:

- an error made in a `setTimeout` callback has one frame more, `timers.ts` (review of #1719).
- mocha 12 prints the frames of `timers.ts` under every failed test's, where Node has `node:internal/timers`
  (`tests/browser-unit/mocha-parse-args.spec.ts` leaves both out).
- seen in the review of #1719, not reproduced by a second run: one frame more (`async-context.ts`) for
  an error behind an `await` that ts-jest compiled to `.then`; a shorter stack of
  `console.error(new Error())`.

Node names its own frames `node:internal/…` and `node:assert`; jest drops them by that name.
`isolate-error-stack-runtime-frames` is the same question on the isolate host.

## Next

Hide rifty's frames or name them as Node does where the
stack is made. Acceptance: the errors above in jest and a failed
test in mocha report as in Node, `tests/browser-unit/{jest-30,mocha-parse-args}.spec.ts`.
