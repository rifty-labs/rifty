---
area: runtime-js
status: draft
title: "`node:vm` `host` engine: a function over a fixed property of a Proxy sandbox's target, after the context used the name"
created: 2026-12-31
why: "over a fixed property a Proxy sandbox's target has, a function is refused or not by what the context's code did with the name before; rifty has no record of that and answers wrongly in two cases, one of them silent"
sources: ["PR #2188 review (Opus 5.6, 2026-12-31)", docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/scope-context.ts]
---

## Context

Default (`host`) engine, Node v24.16.0 vs rifty, 2026-12-31. `f` is on the target, fixed, the sandbox is a Proxy of it:

    const { createContext, runInContext } = require('node:vm');
    const over = (own, before) => {
      const g = createContext(new Proxy(Object.defineProperty({}, 'f', own), {}));
      runInContext(before, g);
      try { runInContext('function f() {}', g); return runInContext('typeof f', g); } catch (e) { return e.name; }
    };
    over({ value: 1, writable: true }, '')                          Node function     rifty function
    over({ value: 1, writable: true }, 'f = 2')                     Node SyntaxError  rifty function (silent)
    over({ value: 1, writable: true }, 'Object.keys(globalThis)')   Node function     rifty SyntaxError

- Assigned before: only writable, not enumerable, not configurable data; `f = 2`, `this.f = 2`, `f++`, `Reflect.set`,
  `Object.assign`, strict or not. With a `var f` before the first of them Node runs the function, as rifty. Before PR #2188 rifty refused,
  because it refused every such property, also with nothing before.
- Descriptor read before: any property read-only or not enumerable (data or accessor); whatever asks the global for it, as
  `Object.keys`, `for…in`, a spread, `Object.hasOwn` (not `Reflect.ownKeys`), or `Object.defineProperty(globalThis, 'f', {})`,
  a definition that changes nothing. So on main before the PR. Over a read-only property or a getter Node runs the script
  and keeps the value.
- `let f` after them, over a given object that is no Proxy too, `{ value: 1, writable: true }`: after `f = 2` Node
  `SyntaxError`, rifty runs; after `Object.keys(globalThis)` Node runs, rifty `SyntaxError`. So on main before the PR.

By behaviour: V8 asks its own global object, which gets `f` with the sandbox's attributes from an assignment, not from a
read. By code reading: `ScopeContext#refusesFunction` asks `inner`, which gets `f` from a read (`mirrored`: the proxy
invariant needs it on the target), not from an assignment (`s` helper: `sandbox.f = v`).
An exact answer needs a record of assignments and definitions through a Proxy, in the fast assignment helper too.

## Next

Owner runtime-js. No package seen to do this. Parity first: the three lines above, script and `eval`.
