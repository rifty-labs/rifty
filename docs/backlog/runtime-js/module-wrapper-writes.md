---
area: runtime-js
status: draft
title: "A program that writes `module.wrapper` changes how CommonJS files are compiled"
created: 2026-12-27
why: rifty compiles CommonJS with its own fixed wrapper, so a write to `Module.wrapper` throws; rewire changes it for the time of each load
user_story: As a developer whose tests use rewire, I want `rewire('./lib')` to give me the module with `__get__` and `__set__`, but today it throws `NotImplementedError('module.wrapper')`
sources: [docs/public/compat/modules.md, docs/adr/runtime-js/0708-a-replaced-member-of-module-sends-require-node-s-way.md]
code: [packages/runtime-js/src/builtins/module.ts, packages/runtime-js/src/module-loader/cjs.ts]
---

## Context

rewire 9.0.1 (`lib/moduleEnv.js`) puts its own text inside both halves of `Module.wrapper`, loads the
target and writes the halves back at the target's first `require`. Node 24.16.0: a write to `Module.wrapper` or `Module.wrap` sets
`patched`, and `wrapSafe` then compiles `Module.wrap(content)` with `vm.runInThisContext` in place of
`compileFunctionForCJSLoader`.
