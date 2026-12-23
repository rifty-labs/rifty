---
area: runtime-js
status: draft
title: util.promisify(child_process.exec) resolves stdout alone; Node's resolves { stdout, stderr }
created: 2026-12-23
why: rifty's exec has no `[util.promisify.custom]`, so the common `const { stdout } = await promisify(exec)(cmd)` reads undefined where Node gives the output
sources: [packages/runtime-js/src/builtins/child_process.ts]
code: [packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Found 2026-12-23 in PR `t3/absent-promise-functions-reject` (goal `no-coi-composable-sandbox` I5,
async clause), on `main` `6614e72af`.

| host | `util.promisify(exec)(cmd)` |
|---|---|
| Node v24.16.0, `promisify(exec)('printf ok')` | resolves `{"stdout":"ok","stderr":""}` |
| rifty, conformance harness with `createShellChildCommands()`, `/say.js` writing `ok`, `promisify(exec)('node /say.js', { cwd: '/' })` | resolves `"ok"` |

`exec[Symbol.for('nodejs.util.promisify.custom')]` reads `undefined` in rifty; Node's is
`customPromiseExecFunction(exec)` (`lib/child_process.js`). rifty's `execFile` has one
(`promisifiedExecFile`). With none, rifty's `util.promisify` takes the generic wrapper: the first
callback value, no `.stdout`/`.stderr` on a rejection, no `promise.child`.

Node's custom calls `exec` synchronously, so a refusal thrown at the launch (a set without the
shell) would throw at the call; goal I5 wants it as the promise's rejection, as rifty's `execFile`
custom gives it since that PR (a launch's `NotImplementedError` → rejection). Today
`promisify(exec)` on that set rejects only because the generic wrapper calls inside its promise.
Code marker: `exec` in `child_process.ts`.
