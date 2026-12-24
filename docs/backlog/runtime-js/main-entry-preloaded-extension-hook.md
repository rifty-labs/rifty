---
area: runtime-js
status: draft
title: A `cli.foo` main that a `-r` preload already loaded as an ES module exits 0 as in Node
created: 2026-12-20
why: Node's load cache answers the main before its extension is looked at; rifty runs the module in the preload, then refuses the main
user_story: As a developer whose `-r` preload requires the entry itself, I want `node -r ./pre.cjs cli.foo` to end as in Node, but today it exits 1 after the module ran.
sources: [PR-971-review-r3-2026-12-20]
code: [packages/runtime-js/src/module-loader/loader.ts]
---

## Context

Node v24.16.0, `pre.cjs` = `require("./cli.foo")`, `cli.foo` = `import fs from "fs"; console.log("ran")`,
package without `type` or `"commonjs"`: `ran`, exit 0. rifty (2026-12-24): `ran`, then an error, exit 1.
The same with `cli`, `cli.js` and `cli.ts` is Node's. Mechanism: `nodeMainImports` resolves the main
without the loader's load-cache rule (`resolveModule`).

The hook order this item was opened for is parity `modules/main-hook-before-format`.
