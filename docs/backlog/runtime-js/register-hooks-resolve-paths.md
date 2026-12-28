---
area: runtime-js
status: draft
title: "A forwarding resolve hook reads require.resolve options.paths once in Node"
created: 2026-12-26
why: A paths getter that changes or throws on a second read can select another package or fail only in rifty.
sources: [tools/node-parity-runner/cases/modules/require-resolve-workspaces.case.ts]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/require-resolve.ts]
---

## Context

`pnpm test:parity require-resolve-workspaces` pins the difference in `nodeDeclared`.
With 258 roots and a `module.registerHooks` resolve hook calling `next`, Node v24.16.0
prints `hook reads 1`, rifty `hook reads 518`. Without the hook both read 518 times.

Node's `resolveForCJSWithHooks` reads `paths` into fresh options at the default step.
Rifty's `requireResolveHooks` passes the original options to `lookupOf`.
