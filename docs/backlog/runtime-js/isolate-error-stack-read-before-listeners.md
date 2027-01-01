---
area: runtime-js
status: draft
title: "The isolate guest reads the `stack` of an ES module entry's error or an unhandled rejection before the process listeners"
created: 2027-01-01
why: "Audit B28 (S4): the stack keeps the message it had at the throw, a listener's `err.message = …` is missing from `err.stack`, and a `stack` getter runs before the listeners (status 42 where Node exits 0)"
sources: [docs/backlog/runtime-js/reference/isolate-error-stack-read-before-listeners/probe-output.txt, docs/backlog/runtime-js/reference/isolate-error-stack-read-before-listeners/probe2-output.txt, docs/backlog/runtime-js/reference/isolate-error-stack-read-before-listeners/probe3-output.txt, docs/backlog/runtime-js/reference/isolate-error-stack-read-before-listeners/parity-case/output.txt, docs/public/compat/isolate-host.md]
code: [packages/runtime-js/src/internal/throw-place.ts, packages/runtime-js/src/internal/error-stack-hook.ts, packages/runtime-js/src/builtins/node-entry-main.ts, packages/runtime-js/src/internal/realm-error-traps.ts, packages/runtime-js/src/builtins/node-entry.ts]
---

## Context

Audit B28, S4. Parked, not fixed (manager, 2027-01-01): each fix below costs another divergence,
and an S4 fix with a cost is not made.

Live Node v24.16.0 against `@riftydev/isolate-host` built from `main` `45f45b5e25`, linux-x64 (WSL),
2027-01-01. `node probe.mjs <dist/index.js> e` (`reference/isolate-error-stack-read-before-listeners/`):
each program as `p.mjs` and `p.cjs` in a sandbox `exec`, and as `-e` in `runCode`. `H` = `process.on('uncaughtException', (err) => { err.message = 'my-cli failed: ' + err.message; console.log(err.stack.split('\n')[0]); console.log(String(err)); process.exit(3); });`

| program | Node | `.mjs` | `.cjs` | `-e` |
|---|---|---|---|---|
| `const e = new Error('initial'); process.on('exit', () => { e.message = 'updated'; }); throw e;` | report `Error: updated`, 1 (`-e`: `Error: initial`) | `Error: initial` ❌ | `Error: updated` | `Error: updated`, no header ❌ (other cause, below) |
| own `stack` getter setting `exitCode = 42`, printing; a listener prints `handled` | `handled`, 0 (`-e`: getter runs, 42) | getter runs, 42 ❌ | as Node | getter does not run, 0 ❌ (other cause) |
| `H` + `throw new Error('initial')`, or the throw in a function | stack's line 1 `Error: my-cli failed: initial`, 3 (`-e`: `[eval]:2`) | `Error: initial` ❌ | as Node | `Error: my-cli failed: initial` ❌ (other cause) |
| `H` + a rejected `await` (`.mjs`: top level; `.cjs`, `-e`: in an async function) | `Error: my-cli failed: initial`, 3 | `Error: initial` ❌ | `Error: initial` ❌ | `Error: initial` ❌ |
| `throw new Error('plain')` | header, `Error: plain`, 1 | as Node | no header (`isolate-fatal-report-header`) | as Node |

`String(err)` is Node's in every row. The `-e` rows marked «other cause» come from Node's own early read
of a script's throw (`node-eval-stack-getter-reads`), not from this path.

`probe2.mjs`, same build: an unhandled ES module error with a counting `stack` getter — Node reads it 0 times
before the `'exit'` listener and prints `[S3]`, rifty 1 and `[S4]` (`.cjs`: as Node). An `'exit'` listener
that sets `message` and then reads `stack`: Node `Error: updated`, `.mjs` `Error: initial`. A
`uncaughtExceptionMonitor` that reads `stack`: as Node, header included. An `'exit'` listener that sets
`message`, then `Promise.reject(e)` unhandled: Node's report `Error: updated`, rifty's `Error: initial`
(`.mjs`, `.cjs`, `-e`; status 1; rifty without the header but in `-e`).

`probe3.mjs`, same build: that getter on a rejection's reason, handled by `uncaughtException` (a rejected
`await`) or by `unhandledRejection` (`Promise.reject(e)`): Node `handled`, 0; rifty `stack getter ran`,
`handled`, 42 in all six (`.mjs`, `.cjs`, `-e`).

Other tiers:

- Node host (parity runner, `kind: child-worker`, `pnpm test:parity b28 <reference>/parity-case`): the same
  programs except `-e`, 12 files. Status, stdout and the error line are Node's in all 12. The 4 lines the diff
  shows (`control`, `exitMsg`, each `.mjs` and `.cjs`) lack only the `<file>:<line>` header. This path never
  runs there, because Node holds the `Error.prepareStackTrace` slot.
- Browser hosts: not run. Read in the code: the early read runs only where `reportError` is absent. There the
  place comes from the realm's `error` event, and nothing reads `stack` for it.

## Cause

`noteRejection` (`throw-place.ts`), where `reportError` is absent, calls `noteFirstFrame` → `thrownPlace` →
`thrownPlaceOf` (`error-stack-hook.ts`) → `sitesOf`, which swaps `Error.prepareStackTrace` and reads
`error.stack` to take the top frame. V8 formats `stack` once, at its first read, so the text keeps the
message of that moment, and a program's own `stack` getter runs then. Callers, each before the listeners run:
`entryFailed` with origin `unhandledRejection` (`node-entry.ts`: an ES module main, set by `onEsm`; a failed
`--import` preload; `-e` as a module), `runEsmMain`'s catch (`node-entry-main.ts`, a main that a replaced
`Module.runMain` imports) and the realm's unhandled-rejection trap (`realm-error-traps.ts` `unhandled`).

What depends on the read: only the report's header (`<file>:<line>`, source line, `^`), through `fatalSource`
→ `placeOf`. The status and the rest of the report do not depend on it. The isolate has no `ErrorEvent`, so
`thrownAt` is never asked there. `v8check.mjs` (Node v24.16.0): a later read through the swapped slot still
gives the top frame. After a program read `stack` it gives none. The native `stack` getter is one function for
every error (`nativeStack` in `error-stack-hook.ts`).

## Options (not taken)

- **A, defer.** `noteRejection` keeps the error alone, and `placeOf` takes the frame at its first ask
  (`fatalSource`, after the listeners and `'exit'`, which is Node's first read). `thrownPlaceOf` skips a
  `stack` accessor whose `get` is not the native one. One point, no new mechanism. Read from the code, not
  run: it fixes every ❌ of `.mjs` and of the rejection path, and gives the getter Node's count. Cost (by
  `v8check.mjs`'s second line): a program that reads `stack`
  before the report (`uncaughtExceptionMonitor`, an `'exit'` listener, a logger) loses the header it has
  today. Such code is judged (manager) more common than a listener that rewrites `message` or a getter with an effect.
- **B, stand in.** Take the CallSites at once and put a temporary `stack` accessor on the error. At the first
  read it formats with the message of that moment and puts the native descriptor back (the `lent` pattern of
  `callHook`, in a new place). Not built or run. It would keep the header. Cost: the descriptor is not V8's until the first read. A
  guest `prepareStackTrace` assigned after the throw needs handling of its own.

Guard rows for either: the programs above as node-file programs (`tests/browser-unit/fixtures/node-file-programs.ts`,
every tier against Node), the probe2 programs among them; `packages/isolate-host/tests/node-file.test.ts`;
`exit-differential-{thrown,places,attached,stream-site}.test.ts` (cells whose place matches `/^thrown:\w*[rR]eject$/`, `late:hook:*`);
`esm-files.test.ts`; `rejection-allocation-gc.test.ts`. Trigger: isolated-vm exposing `v8::Message` (which
also settles `isolate-fatal-report-header`), or a program that rewrites `message` or reads a `stack` getter
in a listener.

Dedup 2027-01-01: `docs/backlog` for `throw-place`, `noteRejection`, `thrownPlace`, `prepareStackTrace`,
«fatal report»; `docs/process/traps.md`; `docs/adr/README.md` §Declined concepts. Neighbours, not this defect:
`isolate-fatal-report-header` (the header this read feeds), `node-eval-stack-getter-reads` (`-e`),
`fatal-report-prepare-stack-trace-moment` (a guest hook's moment; this path skips a guest hook).

## Challenge

challenge: 2027-01-01 — finding capture; no premise critic (README §Challenge)
