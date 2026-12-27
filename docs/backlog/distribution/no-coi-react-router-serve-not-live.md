---
area: distribution
status: draft
title: "No-COI: `startBin` refuses `react-router-serve` as not live on its port"
created: 2026-12-27
why: "`react-router-serve ./build/server/index.js`, the start script of React Router's template, does not start through `toolchain.startBin`; in Node it serves"
user_story: "As an embedder without cross-origin isolation, I want `startBin` to run the built React Router app by its own start command, but today it rejects as soon as the server opens its port."
sources: [docs/adr/service-worker/0690-a-preview-page-sees-its-own-address.md]
code: [packages/workbench/src/workers/resident-node-entry.ts, tests/no-coi/no-coi-preview-page-address.spec.ts]
---

## Context

Found by the built-app row of PR #1731, 2026-12-27, Chromium 148. `@react-router/serve` 8.5.5, express 5.3.0,
the build of React Router's template.

- Command: `startBin` of `node_modules/.bin/react-router-serve`, args `['./build/server/index.js']`, port 3000.
- Error, whole: `SandboxResidentPortOwnershipError: resident port 3000 is not live for the selected installed bin`,
  from `waitForLivePort` (`resident-node-entry.ts`, the check behind `await Promise.resolve()`).
- Node v24.16.0: the same command serves the app.

What the code says of it: the port was registered by this bin, and one microtask later was not.

Tried: a bin that sets `process.env.PORT = '3000'` before it imports the package's `dist/cli.js`, so that the
package looks for no free port first. The same error. So the port search is not the cause; the cause is unknown.

An own `node:http` server over `createRequestListener` of `@react-router/node` starts and serves the same build
(`tests/browser-unit/fixtures/page-address/framework/serve.mjs`): the row runs that.
