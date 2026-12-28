---
area: runtime-js
status: draft
title: "A finished ES module's namespace can be changed: exports are redefined, added and deleted where Node refuses"
created: 2026-12-28
why: a test that spies on a package's ES module export passes in rifty and fails in Node; a program that patches a namespace goes on with the patch
user_story: As a developer running my tests in rifty, I want `vi.spyOn` on a package's ES module to fail as in Node, but today it is green here and red in my CI
sources: [docs/public/compat/modules.md, docs/backlog/runtime-js/esm-module-code-sloppy-mode.md]
code: [packages/runtime-js/src/module-loader/esm-job-state.ts, packages/runtime-js/src/module-loader/interop.ts]
---

## Context

`main` 807111db0c0, Node 24.16.0, 2026-12-28. `import * as ns` of a file `export let n = 1; …`, the calls made in an ES
module; `node:path` and a CommonJS file's namespace beside it:

| | Node, all three | rifty, ES module | rifty, builtin and CommonJS |
|---|---|---|---|
| `Object.isSealed`, `isExtensible` | `true`, `false` | `false`, `true` | as Node |
| descriptor of an export | `value, writable: true, configurable: false` | `get`, `configurable: true` | `get`, `configurable: false` |
| `ns.n = 7`, `ns.zzz = 7`, `delete ns.n` | `TypeError` | silent; the last two take effect | silent, no effect |
| `defineProperty(ns, 'n', { value: 9 })` | `TypeError` | takes effect | `TypeError` |
| `Object.freeze(ns)` | `TypeError` | succeeds | succeeds |
| `Object.isFrozen(ns)` | `false` | `false` | `true` |

Seen in a program: Vitest 4.1.12, forks, `vi.spyOn(ns, name)` on a package's ES module left outside Vite. Node:
`Cannot spy on export "hi". Module namespace is not configurable in ESM`; rifty: the spy works, the test is green. A
project's own file is spied on in both (Vite makes that object).

## Tried

`main` 46cdb4f126, 2026-12-28: `Object.seal(record.exports)` in `finishEvaluation`, not for merging.

- Alone it breaks the loader's own second `rebuildExports` of a finished module (`Cannot delete property … of
  [object Module]`): 5 of 532 loader unit tests, 5 of 150 `modules/` parity cases. Any ES module load that failed, a
  refused `require()` or `invalidate(id)` drops the link tables of all modules; the next import rebuilds every finished
  module it reaches, also one the failure had nothing to do with.
- With `rebuildExports` leaving a sealed namespace as it is: all 150 parity cases, and the failed link above. 3 unit tests
  still fail, all in `loader-invalidate.test.ts`: after a changed file is loaded again, a finished `export *` over it has
  to get the new names. Node has no such reload; a sealed object cannot take them.
- Programs, the same build: the `vi.spyOn` one gives Node's result and messages; `vi.mock` of a project's file under
  Vitest 3 and 4 ends as unsealed (one test fails, as in Node); a project under jest 30, Vite's dev server and its page
  work.
- Price, `Object.seal` of 11 000 plain objects with getters (a large program's modules) in Node: +1 ms with 1 export
  each, +2–3 ms with 5, +5–6 ms with 50.
- Then as Node: `isSealed`, `isExtensible`, `defineProperty`. No longer as Node: `isFrozen` is `true`, a sealed getter
  counts as frozen. Still not: the descriptor (a getter), `freeze`, and the silent write, add and delete: module code is
  sloppy (`esm-module-code-sloppy-mode`).

Neighbours: `esm-namespace-brand` (what tells a namespace), `builtin-esm-namespace-key-order` (its keys).

## Next

Parity case first: the table above; a finished module reached again after a failed link, after a refused `require()`, after
another module's failure; a module that threw (Node: sealed too) and one asked for while it runs (Node: not extensible;
`isSealed` is a `ReferenceError` until each export has a value).

## Question

`invalidate(id)` gives a finished namespace another set of names. Today only tests call it with an `id`; the runtime
clears the whole registry, which has no such trouble. Does the call for one file stay, and with a new object for the
modules over it (programs keep the old one), or does it go?
