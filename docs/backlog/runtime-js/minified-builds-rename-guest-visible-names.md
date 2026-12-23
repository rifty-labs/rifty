---
area: runtime-js
status: draft
title: Where rifty is served minified, guests see renamed builtin names and one wrong value
created: 2026-12-23
why: "The playground's production build and a consumer bundler that minifies rename rifty's classes and functions: `fs.Stats` prints as `In`, and a closed FileHandle's `err.syscall` comes from a renamed function; no lane runs a guest on a minified build"
sources: [https://github.com/rifty-labs/rifty/pull/1216, docs/backlog/runtime-js/builtin-function-names.md, docs/backlog/runtime-js/guest-builtin-names.md, docs/backlog/runtime-js/process-env-node-prototype.md, docs/public/compat/process.md]
code: [apps/playground/build/workbench-workers-plugin.ts, packages/runtime-js/src/builtins/fs-filehandle.ts, packages/runtime-js/src/module-loader/node-eval-error.ts, tools/node-parity-runner/src/kernel-worker-bundle.ts]
---

## Context

Found by the cross-review of PR #1216 (round 1, full `minify` of the published `dist/assets`; the PR
went on with `minifyWhitespace` only, which renames nothing). Facts below
were checked on `main` `806a0a49b` unless marked as reported. Probe: `buildWorkbenchWorkerGraph({ minify: true })`, the
playground production setting (`workbench-workers-plugin.ts:79`), with each match taken from the
emitted text. Oracle: Node v24.16.0. A consumer's bundler minifying rifty is the same path: the packed
events-names row exists for that reason (`tests/integration/node-events-names-browser-proof.mjs:13-16`).

The mechanism: esbuild's identifier minifier renames each class and function binding, and V8 takes
the new name for `.name`, for `constructor.name` (and so for inspect output), and for the type name
in a stack frame. `keepNames` gives `.name` back but not the frame type name: V8 takes that from the
function's own name, not from its `name` property. Probe:
`var a=class{static{__name(this,"Timeout")}m(){throw new Error("x")}}` gives `a.name` `Timeout`,
but the frame reads `at a.m`.

**Wrong values a program acts on:**
- `fs-filehandle.ts:96` `fsCall` sets `err.syscall` to `fn.name`. The emitted code is
  `function Nn(e,t,...n){if(t.fd===-1)throw Object.assign(new Error("file closed"),{code:"EBADF",syscall:e.name})`.
  `stat()` on a closed handle gives Node `EBADF fstat`. Reported (reviewer's probe, not kept): COI
  `EBADF OD`, no-COI `EBADF dF`. The same holds for every `FileHandle` method routed through
  `fsCall` (writeFile/appendFile, chmod, chown, read, readv, readFile, stat, truncate, utimes, write,
  writev). `sync` and `datasync` are not affected: their names are set explicitly (`:457`, `:461`).
- `node-eval-error.ts` `nodeEvalHasTimerWrapperFrame` keys on `/at Timeout\.(?:_onTimeout|…)/`, but
  `class Timeout` is emitted as `ku=class{_idleTimeout;…`. Its second branch (`/builtins/timers.ts`
  path) matches no bundle. A `node -e` timer throw then puts its caret at the frame's column
  (`new Error`), not at `throw`. This is inferred from the code; it was not run.

**Names in output:**
- `fs.Stats` is emitted as `In=class{dev=1;ino;`, so `console.log(fs.statSync('/'))` prints
  `In {…}` and an `ERR_INVALID_ARG_TYPE` message says "Received an instance of In". Node prints
  `Stats`.
- `dgram.Socket` is emitted as `ob=class{constructor(){throw new W("dgram.createSocket")`, so its
  name is `ob`. Node's is `Socket`, which the source names on purpose (`null-net-stubs.ts:107`).
- Frames: `Immediate` is emitted as `_l=class{…_onImmediate`. Node prints
  `at Immediate.<anonymous>` for a `setImmediate(() => { throw … })` callback. Reported on #1216's
  head: `at _l.<anonymous>`.
- Reported (reviewers): `util.inspect(fs.readFileSync)` → `[Function: bg]` (Node
  `[Function: readFileSync]`), plus renamed `http.IncomingMessage`, `http.ServerResponse`,
  `worker_threads.Worker`, `assert.AssertionError`, `fs.Dirent`, `fs.Dir`, `http2.*`,
  `DatabaseSync` and `TimersList` in inspect output, and in MaxListeners warnings.

**Not covered by any lane:** the parity runner bundles with `keepNames` + `minifyWhitespace`
(`kernel-worker-bundle.ts:151`), browser-unit runs Vite dev, and e2e-prod's names row
(`node-events-names.spec.ts`) covers `events` only.
- Named explicitly in source: `Buffer`, `stream.*`, `events`, `process` (`process.ts:842`),
  `http.Server`/`net.Server` (`net/src/builtins.ts:33`).
- Checked on a minified build: only `Buffer` and `stream.*` (`packages/io/tests/*-names-bundled.test.ts`)
  and `events` (`node-events-names.spec.ts`, `provePackedNodeEventsNames`).

This is the observation behind compat `process.md` "Builtin names in the browser hosts' production
bundles" (⚠️ "unproven") and the trigger of `runtime-js/guest-builtin-names` §Out of scope (browser
bundles). Neighbours: `runtime-js/builtin-function-names` (bundler suffixes, rifty names on every
host), `runtime-js/process-env-node-prototype` (`rA {…}` on the production Workbench). Not folded into
`builtin-function-names`: that one is source and bundler-suffix names on every host; this one is the
identifier minifier's renames, a wrong value and frame type names. Fault class `sibling-drift` (source binding vs public
name). Owner: runtime-js. Trigger: a playground or consumer-bundler user reports a renamed name, or
a production-build lane for the Workbench bundles.

## Question

Where should the name come from? One option: the source carries it on every public builtin, as
`Buffer`, `stream.*` and `fsyncOp` do, and `fsCall` takes the syscall as a string; frame type names
then stay renamed. The other: the minified builds keep identifiers (`minifyWhitespace` only;
`minifySyntax` also drops names: `toolchain-build/node-source-generators-one-pipeline`). That changes
what the playground and consumers ship.

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)
