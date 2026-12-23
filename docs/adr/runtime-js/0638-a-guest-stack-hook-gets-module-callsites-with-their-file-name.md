# ADR 0638: A guest stack hook gets module CallSites with their file name

Status: Accepted
Date: 2026-12-23

> TL;DR: Once a module whose source assigns `Error.prepareStackTrace` is loaded, a guest's `Error.prepareStackTrace` hook gets the frames of loader-compiled modules with Node's file name, `isEval()` false and source columns, through ADR-0450's accessor.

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
   wrapper and for a nameless function), and CommonJS columns. The rest is V8's CallSite.
4. `toString()` and the default stack text stay V8's: the fatal report corrects that text itself and
   would correct it twice. A line-1 column a hook read is the source's, so the report leaves it
   (`columnsRead`): source-map-support writes its own text.

## Alternatives

- The accessor in every realm from the start: every program would read back a wrapper of its hook.
- Rewrite `Error.prepareStackTrace = …` in guest source: a static rule for a run-time fact; an
  alias or `Object.defineProperty` escapes it.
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
- (-) The default text of a frame in a path with whitespace reads `my%20app` (before: no path at all).
- Guard: parity `modules/callsite-file-names`, `modules/callsite-spaced-path-and-slot`,
  `modules/ts-stack-remap-spaced-path`; node-file rows `stack-callsite-shape`, `stack-guest-hooks`,
  `throw-spaced-path`, `throw-line-one-hook-text` on three hosts; Chromium `e2e/callsites`, `no-coi/no-coi-callsites`.
