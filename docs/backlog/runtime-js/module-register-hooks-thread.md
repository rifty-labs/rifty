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

Who else stops (2026-12-29; each tool in Node 24.16.0, as it is and with `register` throwing rifty's words; `--loader`
rifty refuses before the program starts):

| Tool | On the refusal |
|---|---|
| `@sentry/node` 11.29, `dd-trace` 5 and 6, `esmock` 3, `hot-hook` 1.1, `ts-blank-space/register`, `tsx` 4.23, OpenTelemetry's `auto-instrumentations-node/register` | Never ask for `register` on 24.16; the same output |
| `@sentry/node` 10.78 | Catches it, the server runs; in an ES module project Express's spans are lost, `http.server` stays |
| `@sentry/node` 8.55 | Catches it, the server runs; one GET span of two |
| `@sentry/node` 9.47 | Catches it, the server runs; the loss not measured |
| `newrelic` 12 and 14 (`--import newrelic/esm-loader.mjs`), OpenTelemetry's `hook.mjs` by `register` or `--experimental-loader` | The program stops |
| `ts-node/esm` by `--loader` or `register`; `@swc-node/register/esm-register`, `jiti/register`, `extensionless/register` | The program stops |
| `testdouble` 4 `replaceEsm`, `quibble` 0.13 `esm` | The test fails |
| `elastic-apm-node`, `@istanbuljs/esm-loader-hook` by `--experimental-loader` | The program stops |

In 283 lock files at hand: `newrelic`, `testdouble`, `quibble`, `extensionless`, `elastic-apm-node` in none, `@swc-node/register`
in 1, `ts-node` in 7, `@sentry/node` 10 in 2. A `package.json` with `--loader`: two examples of socket.io.

Node v24.16.0: one hooks thread per process, its own module graph and globals; `resolve`, `load` and
`initialize(data)` may be asynchronous; `register` returns once the hook module has run; `require` in a
program with such hooks waits for the thread synchronously.

## Return condition

Not now (the manager, 2026-12-29): maintained packages have moved to `registerHooks`, and Node 26 deprecates `register`
(DEP0205). Taken up when a real project stops on it; `--loader` and `register` together.

## Question

A Worker for the hooks with a synchronous wait (COI has `Atomics.wait`, no-COI has none), or the hooks
in the program's own thread for `import` alone, with `require` of a hooked file refused by name?
