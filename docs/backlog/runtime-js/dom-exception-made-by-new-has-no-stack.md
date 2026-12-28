---
area: runtime-js
status: draft
title: On browser hosts a DOMException the program makes has no `stack`
created: 2026-12-28
why: "`Promise.reject(new DOMException('m', 'X'))` nobody handles is reported as `ERR_UNHANDLED_REJECTION … with the reason \"\"`, without its name and message"
sources: [https://github.com/rifty-labs/rifty/pull/1920, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/rejection-reason-text.ts, tests/browser-unit/fixtures/stack-hook-programs.ts]
---

## Context

Found by a review of PR #1920 (2026-12-28), Chromium 148, COI and no-COI. Node v24.16.0 gives each
`DOMException` an own `stack`; Chromium gives one to those it makes itself, none to
`new DOMException()`. So `e.stack` is `undefined`, and `isErrorLike` (Node's own check: an own
`stack`) takes an unhandled one for a value: Node prints `DOMException [X]: m` and hands it to
`uncaughtException`, rifty hands over an `UnhandledPromiseRejection`. The isolate guest's class is
Node's. `AbortSignal.timeout()`'s reason has one (rows `abort-signal-timeout-un*`); node-file row
`stack-domexception-message` pins the missing one.

## Challenge

challenge: 2026-12-28 — finding capture; no premise critic (README §Challenge)
