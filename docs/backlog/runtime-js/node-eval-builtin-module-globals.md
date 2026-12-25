---
area: runtime-js
status: draft
title: "`node -e`/`-p`: the global `module` is Node's builtin outside the script's synchronous part"
created: 2026-11-18
why: Node's eval globals include the `module` builtin; in an ES module `-e` source, a timer or an `'exit'` listener rifty has none, or still the eval script's own `module`
sources: [docs/public/compat/process.md, tests/no-coi/no-coi-shared-realm.spec.ts]
code: [packages/runtime-js/src/internal/node-process-globals.ts, packages/runtime-js/src/module-loader/node-eval-globals.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

Narrowed 2026-12-23: the other builtin globals ship (parity `child_process/node-check-eval-globals`).
Node v24.16.0 defines `module` with them, and `runScriptInContext` puts it back after the script's
synchronous part. Live (PR #1040 review):
`node --input-type=module -e 'console.log(typeof module.createRequire)'` → `function`; rifty:
`ReferenceError: module is not defined`.
`node -e 'process.on("exit",()=>console.log(typeof module.createRequire))'` → `function`; rifty:
`undefined` (pinned as `eval-late` in `no-coi-shared-realm.spec.ts`).

## Next

Owner runtime-js. Failing rows in the parity case above, then define `module` with the rest and restore
it after the synchronous part; in no-COI it already joins `captureNodeProcessGlobals`'s restore.
