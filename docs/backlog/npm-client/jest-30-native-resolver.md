---
area: npm-client
status: draft
title: "jest 30 on the no-COI toolchain gets the WASI build of `unrs-resolver`"
created: 2026-12-24
why: "on the no-COI toolchain jest 30 installs but stops at start, because `unrs-resolver` has only native bindings installed"
user_story: As a developer with a jest 30 project on a page without cross-origin isolation, I want `npx jest` to run its tests as in Node, but today jest fails at start
sources: [ADR-0654, PR-1394, docs/public/compat/modules.md]
code: [packages/npm-client/src]
---

## Context

Measured 2026-12-25 in Chromium, no-COI toolchain, `host` engine,
`jest` 30.5.2 with `jest-environment-jsdom` 30.5.2; native Node runs the same project.

1. `npm install`: exit 0.
2. `npx jest`: exit 1, `Validation Error: Module
   /jest/node_modules/jest-circus/build/runner.js in the testRunner option was not found`. The file is there:
   `jest-resolve` 30 resolves through `unrs-resolver` 1.13.0, and no `@unrs/resolver-binding-*` is installed.
   `NAPI_RS_FORCE_WASI=1` changes nothing.

`unrs-resolver` lists 21 native bindings in `optionalDependencies` and no WASI one. Its loader asks
`napi-postinstall` for one at the first `require`: `execSync('npm install … --cpu=wasm32 --force
@unrs/resolver-binding-wasm32-wasi@<version>')`. In the Workbench that works (2026-12-26,
`tests/browser-unit/jest-30.spec.ts`); why it does not here is not looked at.

2026-12-26, the binding added to the project's `devDependencies` by hand: it loads and resolves, jest runs, jsdom and
happy-dom test files pass. One in the node environment fails with `TypeError: Illegal invocation` at
`@sinonjs/fake-timers` 15.5.0 `fake-timers-src.js:617`, which reads `scheduler`: `runtime-js/guest-browser-only-globals`.

1.13.0 is the first version since 1.3.0 that does not list it (registry, 2026-12-27). `oxc-parser` and
`@node-rs/*` did the same: `npm-client/napi-wasm-binding-not-listed`.
