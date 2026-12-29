---
area: runtime-js
status: draft
title: "`module.register()`: asynchronous loader hooks run in a thread of their own, as in Node"
created: 2026-12-29
why: a package that adds its ES module loader by `module.register` stops with `NotImplementedError('module.register')`; `registerHooks` is there, but published packages still call `register`
sources: [docs/public/compat/modules.md, docs/adr/runtime-js/0652-module-registerhooks-runs-node-s-loading-steps-beside-the-loader-s-own.md]
code: [packages/runtime-js/src/builtins/module.ts]
---

## Context

mocha's own suite (`npm run test-node:integration`, 2026-12-29, Chromium with COI): six specs of
`compiler-esm.spec.cjs` and `compiler-esm-only-loader.spec.cjs` fail on it. Their loader:

```js
Module.register(new URL('./esm-loader.fixture.js', import.meta.url));
// esm-loader.fixture.js
export async function load(url, context, nextLoad) {
  if (!url.includes('compiler-esm')) return nextLoad(url, context);
  return { format: 'module', source: await readFile(fileURLToPath(url + '.compiled'), 'utf8'), shortCircuit: true };
}
```

Also import-in-the-middle's `hook.mjs` (OpenTelemetry's instrumentation of ES modules) and
testdouble's `replaceEsm` (compat row "Tools that load source on their own").

Node v24.16.0: one hooks thread per process, its own module graph and globals; `resolve`, `load` and
`initialize(data)` may be asynchronous; `register` returns once the hook module has run; `require` in a
program with such hooks waits for the thread synchronously.

## Question

A Worker for the hooks with a synchronous wait (COI has `Atomics.wait`, no-COI has none), or the hooks
in the program's own thread for `import` alone, with `require` of a hooked file refused by name?
