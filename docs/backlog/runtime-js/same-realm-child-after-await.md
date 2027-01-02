---
area: runtime-js
status: draft
title: A same-realm child loses its owner after an `await`
created: 2026-12-29
why: On a host with no Worker for it, a child's work started after an `await` is the parent's; the child ends early, or a file is written after its `process.exit()`
sources: [docs/public/compat/process.md, "PR #2011 and its review", "closed PR #2226 (B12, no-COI: an owner carried in the async frame, closed unconverged after four rounds)", tests/browser-unit/bare-worker-realm-errors.spec.ts]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/host-async-keepalive.ts, packages/runtime-js/src/builtins/process-bootstrap-identity.ts]
---

## Context

One realm has one job queue: a promise's continuation runs with the parent's process as the current one, so what it starts is not
held for the child, and `process.exit()` of the child stops no continuation. Linux Node v24.16.0 against rifty, same-realm route:

| Child | Node | rifty |
|---|---|---|
| three `await setTimeout(1)` of `timers/promises` in a loop | 3 steps | 1 step, exit 0 |
| a chain of three `crypto.subtle.digest` | 3 | 1 |
| a chain of three `WebAssembly.compile` or `instantiate` | 3 | 1 |
| a chain of three `CompressionStream` | 3 | 1 |
| a loop of `await` over `fs.realpath.native`, `util.promisify(fs.exists)` or `(await fs.promises.mkdtempDisposable(p)).remove()` | all | can end early, exit 0 |
| `Promise.resolve().then(writeFile)`, then `process.exit()`; the same after a `Blob` read, `subtle`, `WebAssembly`, `timers/promises`, `dns.promises.lookup('127.0.0.1')`, a step of `fs.promises.glob`, a buffered `dir.read(cb)` | no file | the file |
| `process.on('beforeExit', async () => { await null; throw new Error('x') })` | child exits 1 | child exits 0 with nothing on its stderr, as from its body; the realm has the rejection: a `createSandbox` Worker without a toolchain tells it as nobody's as the row below (from code, not measured for `beforeExit`), a Node process that runs `runtime-js` itself ends |
| an uncaught error or rejection of the child's after its first turn (`queueMicrotask`, a promise job); a continuation after its `exit()`, which can reject evaluations later | the child's: exits 1 with its report, its listener hears it; after `exit()` nothing runs | a `createSandbox` Worker without a toolchain (B45): once a same-realm child ran there, every asynchronous one goes to no process — `rifty: … no process is known to own (a same-realm child has run in this Worker)` on stderr, the child's status stays (0 in the rows), the program's own listeners are not called for asynchronous errors either (browser-unit `bare-worker-realm-errors`, compat ❌; `same-realm-child-async-throw-ownership` §A bare microtask) |
| the same with `process.exit(3)` for the throw | child exits 3 | child exits 3; the exit signal is such a rejection too, dropped where `installEventLoopKeepalive` runs |

`fs`, `zlib`, `exec`, `crypto.randomBytes`, `pbkdf2`, `generateKeyPair`, `dns` and `dgram` hold: each is bound to the child as a module of its
own (parity `dns/same-realm-child`, `child_process/same-realm-fs-after-await`, `child_process/same-realm-udp-*`), a `FileHandle`, a `Dir` and a glob to the child that opened them. Children with a Worker (Workbench, the SDK with a Service Worker) are not affected.

Beside it, not this cause: `globalThis.crypto.subtle` throws `ERR_INVALID_THIS` in such a child; the parent's
`process.getActiveResourcesInfo()` names the child's `dns` requests; a handled throw in a `nextTick` that a `'beforeExit'` listener queued
brings no second `'beforeExit'` (Node: one more), as in the main process.

## Next

The rest is not patched member by member: the cause goes with the shared realm, `kernel/process-equals-web-worker`.
An owner carried in the async frame — the mechanism #2226 (B12, no-COI page work against a command) closed unconverged
after four rounds — is what giving such an error its child would need; until a process has its own realm, the Worker
without a toolchain reports them as nobody's.
