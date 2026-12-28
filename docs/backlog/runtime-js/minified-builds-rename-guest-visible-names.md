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
in a stack frame. `keepNames` gives `.name` back. Whether it gives frame type names back depends on
the engine. Probe: `var a=class{static{__name(this,"Timeout")}m(){throw new Error("x")}}` throws
`at Timeout.m` on Chromium 148, whose V8 reads the `name` property, and `at a.m` on Node v24.16.0
(isolate host). PR #1216 ran its browser-unit row `published-assets-names` with `minify` + `keepNames`
as a mutant: all names matched Node on Chromium.

**Wrong values a program acts on:**
- `fs-filehandle.ts:96` `fsCall` sets `err.syscall` to `fn.name`. The emitted code is
  `function Nn(e,t,...n){if(t.fd===-1)throw Object.assign(new Error("file closed"),{code:"EBADF",syscall:e.name})`.
  `stat()` on a closed handle gives Node `EBADF fstat`. With `minify` it gives `EBADF OD` on
  Chromium (PR #1216's `published-assets-names` mutant, COI graph; a reviewer saw `dF` on no-COI). The same holds for every `FileHandle` method routed through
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
- Frames: `Immediate` is emitted as `_l=class{…_onImmediate`. The frame type name inside a
  `setImmediate` and a `setTimeout` callback reads `_l` and `Su` (Node: `Immediate`, `Timeout`), and
  `util.inspect(fs.readFileSync)` gives `[Function: bg]` (Node: `[Function: readFileSync]`). All of
  these come from the same mutant, which also shows `In` and `tb` for the two classes above.
- Reported by reviewers, not run: renamed `http.IncomingMessage`, `http.ServerResponse`,
  `worker_threads.Worker`, `assert.AssertionError`, `fs.Dirent`, `fs.Dir`, `http2.*`,
  `DatabaseSync` and `TimersList` in inspect output, and in MaxListeners warnings.

**Not covered by any lane:** the parity runner bundles with `keepNames` + `minifyWhitespace`
(`kernel-worker-bundle.ts:151`), browser-unit runs the published graph
(`minifyWhitespace` only), and e2e-prod's names row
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

**The published `dist/assets` rename too, with `minifyWhitespace` only** (2026-12-28, COI graph,
source and published Workers against Node v24.16.0: every builtin export, the objects `http`, `net`
and `fs` make). esbuild gives a class that names itself in its body an inner name
(`var Socket = class _Socket {`), and a second binding of one name a digit.
- Closed, row `published-assets-names`: no exported class has a bundler's name (`net.Socket` was
  `_Socket`, in stack frames too; `http.ClientRequest` `ClientRequest2`), nor has a server's side of a
  connection (`_ServerSocket`; Node `Socket`).
- Left, a frame in a listener on that socket: `_ServerSocket.<anonymous>` (Node `Socket.<anonymous>`).
  For a class with `extends` Chromium 148 takes a frame's type from the class's own name, not from the
  `name` property, `static {}` or not. Its body names it in many places; `net.Socket`'s no
  longer does.
- Left, functions with a digit Node's do not have: `fs.promises.open`, `fs.{fstat,ftruncate,futimes,open,read,readFile,write,writeFile}`,
  `stream.{addAbortSignal,compose,getDefaultHighWaterMark,setDefaultHighWaterMark,isDisturbed,isErrored,isReadable,isWritable,pipeline}`,
  `stream.promises.{finished,pipeline}`, `http.createServer`, `crypto.randomFill`,
  `diagnostics_channel.channel`, `url.pathToFileURL`, `process.setSourceMapsEnabled`,
  `path.{basename,dirname,format,isAbsolute,parse}`, `os.{uptime,version}`. The digits move with any
  new binding, in stack frames too.
- `keepNames` for this graph adds an import to the kernel's start file, which
  `buildPublishedWorkerGraphs` refuses ("The kernel Worker starts with more than its start file").

## Question

Where should the name come from? One option: the source carries it on every public builtin, as
`Buffer`, `stream.*` and `fsyncOp` do, and `fsCall` takes the syscall as a string. Frame type names then follow on Chromium (not for a class with `extends`), but not on Node
24's V8. A second option: the builds rifty controls add `keepNames`, which keeps names (frames on
Chromium only) but still renames parameters in `String(fn)`. A third: they keep identifiers (`minifyWhitespace` only;
`minifySyntax` also drops names: `toolchain-build/node-source-generators-one-pipeline`). That changes
what the playground and consumers ship.

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)
