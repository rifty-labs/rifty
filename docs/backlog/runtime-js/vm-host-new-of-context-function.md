---
area: runtime-js
status: draft
title: "A node:vm context's function or class works as the host's constructor: its prototype, `new`, `instanceof`"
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
- `K.prototype` is the thunk's own empty object: `Object.getPrototypeOf(k) === K.prototype` is
  `false` for the context's `k` (`k instanceof K` is `true`), a
  method of the context's class is not on it, `F.prototype = { n: 7 }` is not told to the context.
- `Object.create(ctxObject).a = 2` writes to `ctxObject` (Node: to the new object);
  `Object.setPrototypeOf(ctxObject, p)` is lost.
- `Object.freeze`/`seal` of a context's array or function: `instanceof` and `Object.getPrototypeOf`
  throw `TypeError: 'getPrototypeOf' on proxy: …` (Node works).

Tried in PR #1393 and taken back after three review rounds: `K.prototype` = the wrapper of the context's
prototype. The host objects `new K()` makes then inherit from a membrane Proxy, and each round found
another loss against `main`: writes of one instance on all, `util.inherits` with a host class, setters
through a Proxy, a getter run early; and such an object goes in as `this`, so `#hostOrigins` holds the
prototype's wrapper and the QuickJS context is never freed (100 of 100). So first a `construct` trap that
constructs in the context (`callConstructor` is absent in the binding: a guest helper), then the prototype.
