---
area: runtime-js
status: draft
title: "An `Immediate` has Node's own keys"
created: 2026-12-25
why: "`Object.keys(setImmediate(() => {}))` is `['id', '_onImmediate']`; in Node 24.16.0 `['_idleNext', '_idlePrev', '_onImmediate', '_argv', '_destroyed']`, so an inspected handle prints other fields"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/timers.ts]
---

## Context

What is left of `immediate-ref-unref` (PR #425 cross-review); `ref`/`unref`/`hasRef` are done. `_idleNext` and
`_idlePrev` are Node's queue links: rifty's queue is a map with one host turn per immediate, so constant `null`s
would lie about a pending neighbour. No program that reads them is known.

Owner: runtime-js (timers). Trigger: a package that reads them, or the next change to the immediate queue.

## Challenge

challenge: 2026-12-25 — finding capture; no premise critic (README §Challenge)
