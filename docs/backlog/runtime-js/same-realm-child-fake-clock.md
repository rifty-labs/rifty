---
area: runtime-js
status: draft
title: A same-realm child finds its parent's fake clock and `queueMicrotask`
created: 2026-12-28
why: A test that fakes the clock and then starts a child gets a child that runs by the fake one; in Node a process has globals of its own.
sources: [docs/adr/runtime-js/0733-rifty-s-modules-keep-timers-of-their-own-under-a-program-s-fake-clock.md, PR #1889]
code: [packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

A child without a Worker of its own runs in its parent's realm, over what a test put on its globals (parity
runner, no physical Worker, Node v24.16.0 beside it, 2026-12-28; `main` the same):

- the parent's `Date.now = () => 0`: the child's `Date.now()` is 0. Node: the machine's.
- the parent's `queueMicrotask = () => {}`: the child's job never runs. Node: it does.

Sibling: `child-lifecycle-gaps`.
