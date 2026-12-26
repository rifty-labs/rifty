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

Observed in the review of #1719 with jest 30.5.2 in the Workbench against Node 24.16 (not checked with
jest 29, so not known to be new):

- a failed `assert.equal` has no code of the test, its first frame is `assert.ts`; the test's line is
  further down the stack;
- ts-jest without a `target` compiles `await` to `.then`: an error behind it has one frame more,
  `async-context.ts`;
- the stack of `console.error(new Error())` is shorter.

Node names its own frames `node:internal/…` and `node:assert`; jest drops them by that name.
`isolate-error-stack-runtime-frames` is the same question on the isolate host.

## Next

Reproduce each with Node beside it, then hide rifty's frames or name them as Node does where the
stack is made. Acceptance: the three reports equal Node's in `tests/browser-unit/jest-30.spec.ts`.
