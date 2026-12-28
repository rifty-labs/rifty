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

Seen in a program: Vitest 4.1.12, forks, `vi.spyOn(ns, name)` on a package's ES module left outside Vite. Node:
`Cannot spy on export "hi". Module namespace is not configurable in ESM`; rifty: the spy works, the test is green. A
project's own file is spied on in both (Vite makes that object).

## Tried

`Object.seal(record.exports)` in `finishEvaluation`, not for merging:

- The only writer it broke is the loader: `rebuildExports` runs again on a finished module (3 unit tests and many
  `modules/` parity cases: `Cannot delete property … of [object Module]`). With an early return for a sealed namespace:
  523 of 523 loader unit tests, all 139 `modules/` parity cases.
- The `vi.spyOn` program above: Node's result and its messages, for the package and for `node:path`.
- A project under jest 30, `vite build`, Vite's dev server and its page: pass. `vi.mock` under Vitest 3 and 4, default pool:
  results as before.
- 11 000 modules: +1.0 ms with 1 export each, +2.0 ms with 5, +5.3 ms with 50. Reading an export costs the same.
- Then as Node: `isSealed`, `isExtensible`, `defineProperty`. Still not: the descriptor (a getter), `freeze`, and the
  silent write, add and delete: module code is sloppy (`esm-module-code-sloppy-mode`).

Neighbours: `esm-namespace-brand` (what tells a namespace), `builtin-esm-namespace-key-order` (its keys).

## Next

Parity case first: the table above. Seal where evaluation ends; no second rebuild of a finished namespace.
Open: a module whose evaluation threw, and one asked for while it still runs (Node: sealed from the link on).
