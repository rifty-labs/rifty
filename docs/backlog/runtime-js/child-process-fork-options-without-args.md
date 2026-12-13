---
area: runtime-js
status: draft
title: child_process.fork(modulePath, options) throws TypeError args is not iterable
created: 2026-12-11
why: Node accepts the 2-argument overload fork(modulePath, options) without an args array; rifty spreads args unconditionally so passing an options object as the second argument throws TypeError
sources: [docs/public/compat/process.md, packages/runtime-js/src/builtins/child_process.ts]
code: [packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Found during PR #769 stream-object inventory review (`t3/browser-stream-objects-table`, 2026-12-11) on `main` (`5b0b9550e`), against live Node v24.16.0:

```js
const fs = require('node:fs');
fs.writeFileSync('k.cjs', 'process.exit(0);');
const c = require('node:child_process').fork('k.cjs', { silent: true });
```

| host | result |
|---|---|
| Node v24.16.0 | returns `ChildProcess` (`typeof c.stdout === 'object'`) |
| rifty (in-process) | throws `TypeError: args is not iterable` |

With `fork('k.cjs', [], { silent: true })`, rifty returns core stdin, stdout and stderr.
The #763 review independently reproduced the two-argument failure in a Workbench
`node -e` child using `fork(path, { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })`.
On Node the child sent `typeof process.stdout.fd` (`number`), disconnected and exited 0.
The #763 fixture uses `fork(path, [], opts)` in `tests/browser-unit/fixtures/exit-output-seal-programs.ts`.

The `fork` marker in `child_process.ts` points here. Spreading `[modulePath, ...args]`
throws for options and `null` and splits a string into arguments (code read).
Node v24.16.0 checked with a child reporting its argv and disconnecting over IPC.
Options alone and an explicit `[]`, `null` or `undefined` before options all gave an empty
argument list and exit 0. The string `'abc'` threw `ERR_INVALID_ARG_TYPE`.

See `docs/public/compat/process.md` (Child stdio and fork IPC ⚠️). The two-argument
overload is absent from the recursive fork row. The #769 search of backlog, ADRs and
traps found separate issues for COI IPC hangs and `execArgv` (ADR-0449).

## Next

Owner runtime-js. A guest passing options without an args array triggers this gap.
Add failing parity cases first for the options, null and string forms, with explicit
empty-array and undefined controls, against live Node.
