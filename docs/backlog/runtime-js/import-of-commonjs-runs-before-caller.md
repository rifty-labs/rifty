---
area: runtime-js
status: draft
title: "`import()` of a CommonJS file runs it inside the call, before the caller's next statement"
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

An ES module target (`p.mjs`) has Node's order. Files do it on main too; `-e`/stdin scripts share
the loader since that PR. Dedup: `esm-module-job-graph-parity`, `esm-loader-node-divergences`: neither
has the order against the caller. Promise jobs queued before a fatal throw also run
(`Promise.resolve().then(f); throw e`: Node runs none): process.md "Work already queued when
`process.exit()` runs".

## Next

Owner runtime-js module loader. Rows above as a parity case first; then evaluate a CommonJS target
after the caller's turn, the ESM graph matrix (`pnpm test:esm-graph-matrix`) and ADR-0594's drain
rows unchanged. Trigger: a program whose lazy CommonJS plugin logs or registers in order.
