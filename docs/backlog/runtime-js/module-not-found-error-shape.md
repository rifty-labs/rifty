---
area: runtime-js
status: draft
title: A caught MODULE_NOT_FOUND from require is not Node's plain Error object
created: 2026-12-26
why: A program or library that checks the prototype or lists own property names (serializers, error reporters) sees rifty's loader class and its hidden loader keys.
sources: [packages/runtime-js/src/module-loader/errors.ts, docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/errors.ts, tools/node-parity-runner/cases/fs/error-brand-stack-forms.case.ts]
---

## Context

Observed (in-process parity runner, main `3a3ec1b70c`, Node v24.16.0):

```js
try { require('./nope.js'); } catch (e) {
  console.log(Object.getPrototypeOf(e) === Error.prototype, Object.getOwnPropertyNames(e).join());
}
```

Node: `true stack,message,code,requireStack`. rifty: `false
stack,message,constructor,code,specifier,importer,requireStack` — `ModuleLoadError` with
`constructor`, `specifier`, `importer` defined non-enumerable (`errors.ts` "loader-only fields
hidden"). Keys, `code`, brand and the stack head already match (`caught-loader-error.case.ts`).
Declared ⚠️ in compat modules.md «Caught loader errors» (hidden own names, a subclass prototype);
no backlog item owned it.
Parity `fs/error-brand-stack-forms` prints brand, code and stack only for this row until fixed.

Dedup: `esm-loader-node-divergences.md`, `cjs-node-path.md`, `process-module-loader-surface.md`
name other loader gaps, none this shape.
