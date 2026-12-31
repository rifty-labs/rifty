---
area: runtime-js
status: draft
title: "`import()` in text an indirect `eval` compiles loads the module Node loads"
created: 2026-12-23
why: "rifty rewrites the text of a direct `eval`, literal or built at run time; the text of `(0, eval)(…)`, `eval?.(…)`, `globalThis.eval(…)`, an aliased or a locally bound `eval`, and the SDK's `runtime.eval` code, compiles as written, so its `import()` is the engine's and fails with the engine's error where Node loads the module"
sources: [ADR-0641, docs/public/compat/modules.md, tools/node-parity-runner/cases/modules/runtime-built-import-scopes.case.ts]
code: [packages/runtime-js/src/module-loader/direct-eval-import.ts, packages/runtime-js/src/module-loader/function-construct-sites.ts]
---

## Context

`(0, eval)("import('./x.mjs')")` in `/w/m.cjs`: Node v24.16.0 loads `/w/x.mjs` (base = the calling
module). In a rifty Worker the engine resolves the text itself: a relative specifier fails with
Chromium's `Failed to fetch dynamically imported module` / `Failed to resolve module specifier`.
Also a local binding named `eval` that holds the real one (`function (eval) { eval("import(…)") }`).

Same for the code of the SDK's `runtime.eval` (`repl/eval.ts` compiles it with the host's
`Function`): `import('node:fs')` rejects with `Failed to fetch dynamically imported module: node:fs`
(Chromium 2026-12-31). A program that waits on nothing but such an `import()` ends with code 0 before
the rejection: the engine's request holds no process.

Until ADR-0641 a module whose literal text showed such a call was refused at load; composed text
never was. A direct `eval`'s text, composed too, goes through the loader since 2026-12-31 (F18). No
runtime check exists: a replaced `globalThis.eval` turns every direct `eval` in the realm into an
indirect one.

## Next

Owner runtime-js (module-loader). Trigger: a real program that builds an `import()` an indirect `eval` compiles.
