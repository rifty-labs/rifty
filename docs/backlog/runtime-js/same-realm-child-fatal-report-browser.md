---
area: runtime-js
status: draft
title: "In Chromium a same-realm `node` child that ends in its first turn leaves its parent nothing on stdout and stderr"
created: 2027-01-01
why: a program that prints and calls `process.exit()`, as many CLIs do, ends with status 0 and no output; one that dies of an error, with status 1 and no message
sources: [tests/browser-unit/same-realm-shebang.spec.ts, PR-2276]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/child_process-child.ts]
---

## Context

Found by B09 (2027-01-01) in Chromium (Playwright 1.60.0 headless shell), `spawnRuntime` with
`packages/runtime-js/src/worker-entry.ts` (the SDK's `createSandbox()` without `toolchain`), parent
`cp.execFile('node', [f], (e, out, err) => …)`, each `f` with a `#!` and with a `//` first line (same on both; the
`//` ones the same on main 2d2a9d4be3, where a `#!` file is status 1, `""`, `""`):

| `f` | Node 24.16.0: status, `out`, `err` | rifty |
|---|---|---|
| `console.log('pre'); process.exit(0)` | 0, `pre\n`, `""` | 0, `""`, `""` (20 of 20 runs) |
| the same, `process.exit(0)` in the callback of `process.stdout.write` or in a promise job | 0, `pre\n`, `""` | 0, `""`, `""` |
| `console.log('pre'); console.error('perr'); process.exit(2)` | 2, `pre\n`, `perr\n` | 2, `""`, `""` |
| `console.log('pre'); console.error('perr'); null.f` | 1, `pre\n`, `perr` and the report | 1, `""`, `""` |
| `let b = ;` | 1, `""`, the report | 1, `""`, `""` |
| `console.log('pre'); setTimeout(() => process.exit(0), 5)` | 0, `pre\n`, `""` | as Node |
| `console.log('pre'); setTimeout(() => { throw new Error('late') }, 5)` | 1, `pre\n`, the report | 1, `pre\n`, `Error: late` and its stack |

With `spawn` the parent's `child.stdout` gives `'end'` and `'close'` and no `'data'`; the same after `process.reallyExit(0)`
and, on stderr, after `process.kill(process.pid, 'SIGKILL')`. A program whose first turn returns loses nothing.

The in-process parity runner (Node host, same `execScript`) gives the output and the message line (`parity
child_process/same-realm-shebang`, rows `bom-sb.js`, `line2-sb.js`). Why Chromium differs: not read. Declared rows:
`tests/browser-unit/same-realm-shebang.spec.ts` (`declared`: `exit`, `throw`, the two `SyntaxError` files; `sb-exit-timer.js`
is as Node). The other rows: a probe, the spec's fixture with those files, not kept in the repo. Dedup: `same-realm-child-entry-wrapper` (report head
and positions on every host), `same-realm-child-async-throw-ownership` (which listener hears a callback's throw),
`same-realm-child-after-await` (a rejection in the child's body: status 0), `default-realm-stdout-console-sink` (the
Worker's own output).
