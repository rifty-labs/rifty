# ADR 0638: A guest stack hook gets module CallSites with their file name

Status: Accepted
Date: 2026-12-23

> TL;DR: Once a module whose source assigns `Error.prepareStackTrace` is loaded, a guest's `Error.prepareStackTrace` hook gets the frames of loader-compiled modules with Node's file name, `isEval()` false and (browser hosts) source columns, through ADR-0450's accessor.

Widens ADR-0450 §3: the accessor comes with an offset script or with such a module.

## Context

The loader compiles a module as an eval script with a `sourceURL`, and V8 gives such a script no
file name: `getFileName()` is undefined, `isEval()` true. callsites, get-caller-file, depd, pino's
transports by name, import-fresh, cosmiconfig read the calling module there and fail or look beside
the wrong file. Measured on Node 24, isolated-vm and Chromium 148 (page and Worker): V8's
`CallSite.prototype` methods and the prototype slot are locked; a script gets a file name only from
its URL (`importScripts`, a module script), never a path; a getter on `Error.prepareStackTrace`
cannot tell V8's read from a guest's.

## Decision

1. The loader records each module it compiles under its `sourceURL` (`nameModuleFrames`): the path,
   for an ES module its `file:` URL, and the CommonJS wrapper's line-1 columns. The fatal report
   reads the same record. V8 drops a `sourceURL` with whitespace, so there it is percent-escaped
   (`sourceURLOf`) and the record keeps the path. A host-realm `vm` script with a `filename` is
   recorded too: jiti runs TypeScript through it.
2. A source that holds `prepareStackTrace =` (`??=`, `||=`, `&&=`, `['prepareStackTrace'] =`)
   installs ADR-0450's accessor before it runs. A program without that text keeps Node's data
   property. A guest's own accessor in the slot stays: it must see the assignment.
3. A guest hook then gets a projection of each frame of a recorded module: `getFileName()`,
   `getScriptNameOrSourceURL()`, `isEval()`, `getEvalOrigin()`, `getFunctionName()` (null for the
   wrapper and for a nameless function), CommonJS columns, and `toString()` made of them. The rest is
   V8's CallSite.
4. The default stack text stays V8's, and the isolate's fatal report corrects its line-1 columns. The
   report cannot tell from a finished text who wrote it, so in the isolate a hook reads V8's line-1
   columns, as before this ADR (`leaveColumnsToReport`), and the report is right for both.

## Alternatives

- The accessor in every realm from the start: every program would read back a wrapper of its hook.
- Rewrite `Error.prepareStackTrace = …` in guest source: a static rule for a run-time fact; an
  alias or `Object.defineProperty` escapes it.
- Isolate: compile a module with `isolateHandle.compileScript({ columnOffset: -<header> })`, so V8
  itself knows the place. Measured on isolated-vm 7.0.2: positions right, Express +5 ms of 150. But
  a compile from the host thread runs the guest's microtasks inside `require` (and reports a
  rejection handled later); from inside the guest it hands guest code the `isolated-vm` handle,
  whose constructor makes isolates past the memory limit.
- Isolate: source columns in the hook, and a report that leaves the hook's text alone. Known by the
  error, it misses the copy isolated-vm makes of a rejection's; known by the text, it misses each text
  that `emit('error')`, `assert.ifError` or axios adds frames to. A wrong place in an uncaught error
  is worse than a wrong column from a CallSite (`backlog/runtime-js/isolate-callsite-line-one-columns`).
- Compile from blob or Service Worker URLs: the name is a URL, and `require` has no synchronous
  form of it on every host.

## Consequences

- (+) The packages above find the calling module. A bound function or a Proxy as the hook is called,
  and errors keep Node's default text under a non-function hook, as in Node.
- (-) In a program that loads such a module `Error.prepareStackTrace` is an accessor, and an
  assigned hook reads back as a wrapper: `Error.prepareStackTrace === myHook` is false. Found one
  reader, `@cspotcode/source-map-support` (ts-node) at uninstall: it leaves its disabled hook, which
  delegates.
- (-) A hook assigned by a computed name (`Error['prepare' + x]`) in a program with no other assignment
  gets V8's CallSites. So does one put there with `Object.defineProperty`, and every hook set after
  it while the slot is a guest's accessor (`error-callsites`).
- (-) After `delete Error.prepareStackTrace` a hook gets V8's CallSites until the next such module.
- (-) In the isolate a CallSite's column on a module's first line stays right of the source by the wrapper.
- (-) A function really named `eval` and called without a receiver reads as nameless in a hook.
- (-) The default text of a frame in a path with whitespace reads `my%20app` (before: no path at all).
- Guard: parity `modules/callsite-file-names`, `modules/callsite-spaced-path-and-slot`,
  `modules/ts-stack-remap-spaced-path`; node-file rows `stack-callsite-shape`, `stack-guest-hooks`,
  `stack-callsite-text`, `throw-spaced-path`, `throw-line-one-hook-text`, `throw-line-one-callsites`,
  `throw-source-map-support`, `reject-line-one-source-map-support`, `throw-line-one-hook-copied` on
  three hosts; parity `worker_threads/eval-callsite`; Chromium `e2e/callsites`, `no-coi/no-coi-callsites`.
