---
area: runtime-js
status: draft
title: "`import()` in text an indirect or composed `eval` compiles loads the module Node loads"
created: 2026-12-23
why: "rifty rewrites the text of a direct `eval` it can read; the text of `(0, eval)(…)`, `globalThis.eval(…)`, an aliased `eval`, a nested one or a composed string compiles as written, so its `import()` is the engine's and fails with the engine's error where Node loads the module"
sources: [ADR-0641, docs/public/compat/modules.md, tools/node-parity-runner/cases/modules/runtime-built-import-scopes.case.ts]
code: [packages/runtime-js/src/module-loader/direct-eval-import.ts, packages/runtime-js/src/module-loader/function-construct-sites.ts]
---

## Context

`(0, eval)("import('./x.mjs')")` in `/w/m.cjs`: Node v24.16.0 loads `/w/x.mjs` (base = the calling
module). In a rifty Worker the engine resolves the text itself: a relative specifier fails with
Chromium's `Failed to fetch dynamically imported module` / `Failed to resolve module specifier`.
Also a local binding named `eval` that holds the real one (`function (eval) { eval("import(…)") }`).

Until ADR-0641 a module whose literal text showed such a call was refused at load; composed text
never was. No runtime check exists: a replaced `globalThis.eval` turns every direct `eval` in the
realm into an indirect one.

## Next

Owner runtime-js (module-loader). Trigger: a real program that builds an `import()` this way.
