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

Probes (re-taken 2026-12-23, branch head `3d84091ac`):

```sh
# Node v24.16.0 → v24.16.0 {"stdout":"ok","stderr":""}
node -e "require('util').promisify(require('child_process').exec)('printf ok').then(r=>console.log(process.version, JSON.stringify(r)))"
# rifty → custom undefined resolves "ok": save the file below as
# tests/conformance/builtins/exec-promisify.probe.test.ts, then
pnpm exec vitest run --project conformance tests/conformance/builtins/exec-promisify.probe.test.ts
```

```ts
import { it } from 'vitest';
import { installChildCommandExecutor } from '../../../packages/runtime-js/src/builtins/child_process-commands.ts';
import { exec } from '../../../packages/runtime-js/src/builtins/child_process.ts';
import { writeFileSync } from '../../../packages/runtime-js/src/builtins/fs.ts';
import { promisify } from '../../../packages/runtime-js/src/builtins/util.ts';
import { createShellChildCommands } from '../../../packages/shell/src/child-commands.ts';

it('probe', async () => {
  installChildCommandExecutor(createShellChildCommands());
  writeFileSync('/say.js', "__stdout_write('ok');");
  const custom = (exec as unknown as Record<symbol, unknown>)[promisify.custom];
  const got = await promisify(exec as never)('node /say.js', { cwd: '/' });
  console.log('custom', typeof custom, 'resolves', JSON.stringify(got));
  installChildCommandExecutor(null);
});
```
