---
area: npm-client
status: draft
title: "jest 30 installs with its native `unrs-resolver` replaced by the package's WASI build"
created: 2026-12-24
why: "`npm install` of a jest 30 project stops at the install script of `@parcel/watcher`; without scripts jest stops at start, because `unrs-resolver` has only native bindings installed"
user_story: As a developer with a jest 30 project, I want `npx jest` to run its tests as in Node, but today the install or the start fails
sources: [ADR-0649, PR-1394, docs/public/compat/modules.md]
code: [packages/npm-client/src]
---

## Context

Measured 2026-12-24 in Chromium, no-COI toolchain, `rewrite` engine, `require.resolve.paths` present (PR-1059),
`jest` 30.5.2 with `jest-environment-jsdom` 30.5.2; native Node runs the same project.

1. `npm install`: `Not implemented: npm-client.lifecycle.install (@parcel/watcher@2.6.0 has an install script …)`
   (`postinstall-scripts`).
2. `npm install --ignore-scripts`, then `npx jest`: `Validation Error: Module
   /jest/node_modules/jest-circus/build/runner.js in the testRunner option was not found`. The file is there:
   `jest-resolve` 30 resolves through `unrs-resolver` 1.13.0, and no `@unrs/resolver-binding-*` is installed.
   `NAPI_RS_FORCE_WASI=1` changes nothing.

`unrs-resolver` lists 21 native bindings in `optionalDependencies` and no WASI one, but its loader knows the
flavor `wasm32-wasi`, and `@unrs/resolver-binding-wasm32-wasi` 1.13.0 is on npm. Not tried: whether that build
loads and resolves in rifty. What stops jest 30 behind it is not known.
