---
area: runtime-js
status: draft
title: child_process takes an unknown killSignal name; Node throws ERR_UNKNOWN_SIGNAL at the call
created: 2026-12-23
why: a typo in `killSignal` reads as rifty's gap (`NotImplementedError`), or not at all, where Node names the bad argument; through `util.promisify(execFile)` it is a rejection, not Node's throw
sources: [packages/runtime-js/src/builtins/child_process-output.ts, packages/runtime-js/src/builtins/child_process.ts]
code: [packages/runtime-js/src/builtins/child_process-output.ts]
---

## Context

Found 2026-12-23 in review of PR #1010 (`t3/absent-promise-functions-reject`, goal
`no-coi-composable-sandbox` I5), branch head `3d84091ac`. `{ killSignal: 'not-a-signal' }`:

| call | Node v24.16.0 (`node probe.mjs`) | rifty (`pnpm exec tsx probe.ts`, runtime-js sources) |
|---|---|---|
| `execFile('true', [], opts, cb)` | throws `TypeError` `ERR_UNKNOWN_SIGNAL` `Unknown signal: not-a-signal` | throws `NotImplementedError('child_process.execFile.killSignal')` |
| `exec('true', opts, cb)` | the same `TypeError` | the same `NotImplementedError` |
| `util.promisify(execFile)('true', [], opts)` | the same `TypeError`, at the call | a promise rejected with that `NotImplementedError` (its custom form takes a launch's refusal as its rejection since PR #1010) |
| `spawn('true', [], { ...opts, timeout: 1000 })` | the same `TypeError` | throws `NotImplementedError('child_process.spawn.killSignal')` |
| `spawn('true', [], opts)` | the same `TypeError` | no throw: a child |

Node validates the name first (`convertToValidSignal`, `lib/child_process.js`); rifty checks only
the type and then refuses any kill signal but SIGTERM (`normalizeBufferedExecutionOptions`, spawn's
timeout path). rifty has the error's shape (`child_process-child.ts` `Unknown signal`). Compat:
`docs/public/compat/process.md` rows `execFile()` buffered adapter and `spawn` `timeout` / `signal`
/ `killSignal`. Code marker: `killSignal` in `child_process-output.ts`.

Dedup (2026-12-23): `killSignal`, `ERR_UNKNOWN_SIGNAL`, `Unknown signal`, `signal name` across
`docs/backlog` (items, goal maps), `docs/process/traps.md`, `docs/adr/README.md` §Declined concepts:
no item on validating it (two name `ERR_UNKNOWN_SIGNAL` as an error class only).

Probes, from the repo root (`probe.mjs` for Node; `probe.ts`, the same with the two imports below,
for rifty; each prints one line per row above, `throws <name> <code> <message>` / `promise` /
`value object`):

```js
import cp from 'node:child_process'; // rifty: import * as cp from './packages/runtime-js/src/builtins/child_process.ts';
import { promisify } from 'node:util'; // rifty: import { promisify } from './packages/runtime-js/src/builtins/util.ts';
const said = (run) => {
  try {
    const r = run();
    return r && typeof r.then === 'function' ? (r.catch(() => {}), 'promise') : `value ${typeof r}`;
  } catch (e) {
    return `throws ${e.name} ${e.code ?? ''} ${e.message}`;
  }
};
const opts = { killSignal: 'not-a-signal' };
console.log(said(() => cp.execFile('true', [], opts, () => {})));
console.log(said(() => cp.exec('true', opts, () => {})));
console.log(said(() => promisify(cp.execFile)('true', [], opts)));
console.log(said(() => cp.spawn('true', [], { ...opts, timeout: 1000 })));
// Returned at once in rifty; its later `error` (no executor in the probe: ENOENT) is not the reading.
console.log(said(() => cp.spawn('true', [], opts).on('error', () => {})));
```
