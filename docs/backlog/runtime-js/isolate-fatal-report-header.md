---
area: runtime-js
status: draft
title: "The fatal report names the place of every throw"
created: 2026-12-26
why: "Node heads the report with `<file>:<line>`, the source line and `^`; the isolate guest prints them only for an ES module entry's error and an Error `-e`'s own code made, and the browser hosts leave them out where the place is not proven"
sources: [docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md, docs/public/compat/process.md, docs/public/compat/isolate-host.md]
code: [packages/runtime-js/src/builtins/fatal-source.ts, packages/runtime-js/src/internal/throw-place.ts, packages/runtime-js/src/module-loader/node-eval-error.ts]
---

## Context

The place is V8's message location, which JS cannot read. Chromium gives it in the realm's `error` event
(ADR-0445 2026-12-26). A wrong line is worse than none, so what is not proven is left out.

- **Isolate guest: isolated-vm gives no place.** Its error reaches the host as the value alone. Declined
  (manager, 2026-12-26): rewriting every `throw` to record its place — columns shift and every program
  pays for one line of a report. Trigger: isolated-vm (or a patch of ours to it) exposing `v8::Message`.
  For `-e` the place is read from the source and the error's first frame, where they leave one answer; no other
  value than an Error has a frame (`throw 5`). Pins: the isolate rows of `tests/browser-unit/fixtures/node-file-pins.json`.
- **Browser hosts: one file makes and throws.** Chromium then puts the error's creation place in the event.
  rifty prints it only where its own `throw` or the engine made the error, in a file with no `throw e` and
  no `yield`. Left out: every other error of such a file (rows `kept-error`, `class-captures-stack`,
  `engine-error-beside-a-check`, `rethrow-in-catch`), a non-Error thrown in a microtask, an error a library made thrown
  in a microtask. Trigger: a Chromium that keeps the throw's place.
- **Browser hosts: a throw inside the handling of a throw, an unheard `'error'`.** `reference/fatal-report-place/place.spec.ts`
  (Chromium 148.0.7778.96, COI, Node v24.16.0, 2026-12-31; exit codes equal). `act()` in a `'data'` listener of an upgraded
  socket to a server outside, main before #2189 (`0d87be97aa`) and after (`ab6998de28`):

      throw in the uncaughtException listener   Node  its line           before  its line            after  none
      emit('error') nobody hears                Node  node:events:487    before  where it was made   after  none
      throw of an error made before             Node  the throw's line   before  where it was made   after  none
      throw new Error(…)                        all   its line

  In a `'data'` listener of a `net` socket of the project and in a timer: the "after" column on both.
- **Node realm (parity runner), 2027-01-01.** No place: `-e` with a rethrowing `uncaughtException` listener, an ES
  module `-e`, an Error whose `stack` getter throws (sync, microtask, timer), a `node <file>` child's throw
  (`reference/fatal-report-place/node-realm-rows-2027-01-01.md`). Parity row `corked-stack-getter-throws` declares it.
- **Code of a string** (`eval`, `Function`, `vm`) and `JSON.parse`: Node prints `<anonymous_script>:N`.
  The text is not kept (rows `throw-in-direct-eval`, `throw-in-indirect-eval`, `throw-in-new-function`).

## Challenge

challenge: 2026-12-26 — finding capture; no premise critic (README §Challenge)
