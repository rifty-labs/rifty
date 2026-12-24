---
area: runtime-js
status: draft
title: "`new K(…)` by the host of a node:vm context's function or class builds the context's object"
created: 2026-12-24
why: "`new (vm.runInNewContext('(function K(a){ this.a = a })'))(1).a` is `undefined`, silently (Node `1`); a context's class throws `TypeError: class constructors must be invoked with 'new'`; every host with vm"
sources: ["PR #1393 review round 1, 2026-12-24"]
code: [packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

Parity-runner, in-process, QuickJS vm, Node v24.16.0; the same on `main` before PR #1393.

- `const K = vm.runInNewContext('(function K(a){ this.a = a })'); new K(1)`: Node `{ a: 1 }`, rifty `{}`.
  The wrapper's thunk always calls the guest function (`callFunction`); `this` is a copy and what the
  function writes to it is not copied back.
- A method called on such an object (`x.inc()` with `this.a++`) loses its writes too.
- `vm.runInNewContext('class K {}; K')`, `new K()` and `class L extends K {}`: Node constructs,
  rifty throws the `TypeError` above.

Likely fix: a `construct` trap that constructs in the context.
