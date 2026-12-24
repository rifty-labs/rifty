---
area: runtime-js
status: draft
title: An ES module `.js` or extensionless `node <file>` main reaches a preloaded require.extensions hook as in Node
created: 2026-12-20
why: Node's run_main hands such a main to Module._load, so a `-r` hook compiles it; rifty runs an ES module `.js` or extensionless main past the hook
user_story: As a developer running `node -r @babel/register ./bin/cli.js`, I want the hook to receive the entry as in Node, but today an entry with ES module syntax runs raw.
sources: [PR-971-review-r1-2026-12-20, PR-1224-review-r4-2026-12-24]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/resolved-module-read.ts, packages/runtime-js/src/module-loader/cjs-interop-authority.ts]
---

## Context

TypeScript and unknown-extension mains have Node's order (parity `modules/main-hook-before-format`,
PR #1224). Left, against live Node v24.16.0 (2026-12-24), `node [-r ./hook.cjs] <main>`, the main
`import fs from "fs"; console.log("esm", …)`. Hooks: `own` compiles to CommonJS (ts-node), `raw`
leaves the text, `wrap` calls the previous `.js`, `pirates` / `pirates-raw` replace `_compile` around it.

| main | hook | Node | rifty |
|---|---|---|---|
| `esm.js`, `esm`, no `type` | each of the five | `hook`, then the program | the program, no `hook` |
| `esm`, `"type": "commonjs"` | none, `wrap`, `pirates-raw` | nothing more, exit 0 | `ERR_REQUIRE_CYCLE_MODULE`, exit 1 |
| `esm`, `"type": "commonjs"` | `pirates` | `hook`, the program | `hook`, `ERR_REQUIRE_CYCLE_MODULE`, exit 1 |
| the same text with types, `esm`, `"type": "commonjs"` | none, `raw`, `wrap`, `pirates-raw` | nothing more, exit 0 | the syntax error, exit 1 |
| the same with types, `esm.js`, `"type": "commonjs"` | `raw`, `pirates-raw` | `hook`, exit 0 | `hook`, the syntax error, exit 1 |

Node's rule (`run_main.js` `shouldUseESMLoader`, `cjs/loader.js` `findLongestRegisteredExtension`):
`.mjs`, `.wasm` or a `"type": "module"` scope (`.cjs`, and `.cts` under type stripping, excepted) → ES
module loader, no hook; else the longest registered suffix's hook, and an ES module it leaves goes on
to `import` (`loadESMFromCJS`).

Asking the hook first for every main (PR #1224 at 01c87239b, narrowed after review) also needs, each
seen worse than going past the hook:

- a preload that has `require()`d the main as an ES module: Node runs it once, its load cache answers.
  A `.ts` main under a hook runs twice today;
- a preload whose `import()` of the main is in flight: Node ends 0, rifty `CJS import did not produce a
  loaded record`, exit 1. A `.ts` main has this today;
- the hook table read only once the main is in `require.cache` (an accessor on it). A `.ts` main
  and an ES module one of an unknown extension (`.tsx`) read it before.

A `cli.foo` main (a `.ts` one under `--no-strip-types`) its `-r` preload has `require()`d as an ES module:
rifty runs it there, then refuses the main (`ERR_UNKNOWN_FILE_EXTENSION`, exit 1); Node exits 0.
