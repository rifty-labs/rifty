---
area: runtime-js
status: draft
title: The origin of `eval` code made inside a `node:vm` script has no line and column
created: 2026-09-24
why: V8 writes `eval at f (file:line:col)` only for a script without a `sourceURL`; rifty names its scripts by one, so a frame of nested `eval` code says which script made it, not where, and one of `new Function` code names rifty's own file
sources: [docs/adr/runtime-js/0450-project-vm-script-offsets-through-one-owned-stack-hook.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/callsite-projection.ts]
---

## Context

`vm.runInThisContext('(0, eval)("nope")', { filename: '/v/a.js' })`, first frame:

```
Node v24.16.0   at eval (eval at <anonymous> (/v/a.js:1:9), <anonymous>:1:1)
rifty           at eval (eval at <anonymous> (/v/a.js), <anonymous>:1:1)
```

`new Function('return new Error()')()`, in a script or a module: `eval at <anonymous> (…/function-import-routing.ts:1:1033)`
(Node: the caller's place), rifty makes the function there.

`getEvalOrigin()` alike; context scripts and modules too. While the `eval` runs, the next frame of the
trace is its caller and has the place; a function made there and called later has no such frame.

## Next

Trigger: a program that maps a frame by the origin's place (`source-map-support` does, `mapEvalOrigin`).
