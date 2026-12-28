---
area: runtime-js
status: draft
title: "`import()` runs its target too early: a CommonJS file inside the call, an ES module before the caller's queued promise jobs"
created: 2026-12-23
why: Node evaluates an `import()`ed module after the caller's synchronous code; rifty runs a CommonJS target inside the `import()` call, so output order differs and the module runs even when the caller then throws or exits
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/cjs.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

PR #1011 review, round 2. Node v24.16.0 against the parity runner, child-worker, each program as
`node <file>` and on stdin (`p.cjs` = `console.log("cjs loaded")`):

| Program | Node | rifty |
| --- | --- | --- |
| `import("./p.cjs");console.log("sync")` (`.js` and `.mjs`) | `sync`, `cjs loaded` | `cjs loaded`, `sync` |
| `import("./p.cjs");process.exit(0)` | nothing, 0 | `cjs loaded`, 0 |
| `import("./p.cjs");throw Error("x")` | nothing on stdout, 1 | `cjs loaded`, 1 |

An ES module target (`p.mjs` = `console.log("esm loaded")`) runs after the caller's synchronous code, as
Node, but before promise jobs queued after the call (round 3):
`import("./p.mjs");Promise.resolve().then(() => process.exit(2))`: Node prints nothing, exit 2; rifty
`esm loaded`, exit 2. Files do it on main too; `-e`/stdin scripts share
the loader since that PR. Dedup: `esm-module-job-graph-parity`, `esm-loader-node-divergences`: neither
has the order against the caller. Promise jobs queued before a fatal throw also run
(`Promise.resolve().then(f); throw e`: Node runs none): process.md "Work already queued when
`process.exit()` runs".

Node's cache of the files `require` found (`stat-cache.ts`) ends with a body no `require` asked for. An `import()` in a module's
body runs its target inside that body: from the main it ends the main's cache early, from a required module it does not end one a
thrown body left. Then a file replaced by a directory of its name is `ENOENT`, in Node the directory (review, 2026-12-27).

## Next

Owner runtime-js module loader. Rows above as a parity case first; then evaluate the target
after the caller's turn and its promise jobs, the ESM graph matrix (`pnpm test:esm-graph-matrix`) and ADR-0594's drain
rows unchanged. Trigger: a program whose lazy CommonJS plugin logs or registers in order.
