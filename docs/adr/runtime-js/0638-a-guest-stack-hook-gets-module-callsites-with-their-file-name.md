# ADR 0638: A guest stack hook gets module CallSites with their file name

Status: Accepted
Date: 2026-12-25

> TL;DR: once a module whose source assigns `Error.prepareStackTrace` is loaded, a guest's hook reads Node's file name and `isEval()` false on the frames of modules the loader compiled, through ADR-0450's accessor.

Widens ADR-0450 §3: the accessor comes with an offset script or with such a module.

## Context

The loader compiles a module as an eval script with a `sourceURL`, and V8 gives such a script no
file name: `getFileName()` is undefined, `isEval()` true. callsites, get-caller-file, depd,
import-fresh and pino's transports by name read the calling module there and fail, or look beside the
wrong file. Measured on Node 24, isolated-vm and Chromium 148: V8's `CallSite.prototype` methods are
locked, a script gets a file name only from its URL, and a getter on `Error.prepareStackTrace` cannot
tell V8's read from a guest's.

## Decision

1. The loader records each module it compiles under its `sourceURL` (`setModuleFile`): the path, for
   an ES module its `file:` URL.
2. A source that holds `prepareStackTrace =` (`??=`, `||=`, `&&=`, `['prepareStackTrace'] =`)
   installs ADR-0450's accessor before it runs. A program without that text keeps Node's data
   property. A guest's own accessor or read-only slot stays: it must see the assignment.
3. A guest hook then gets a projection of each frame of a recorded module: `getFileName()`,
   `getScriptNameOrSourceURL()`, `isEval()`, `getEvalOrigin()`, `getFunctionName()` (null for the
   wrapper and a nameless function) and `toString()` made of them. They are non-enumerable own
   properties of V8's CallSite, not a Proxy: its prototype's methods and `structuredClone` take it.
   Each instance of a file (`?a`, `?b`) is a script named by its URL, as in Node.
4. The default stack text and the fatal report stay as they were, but for the name of such an
   instance.
5. A frozen `Error` refuses the assignment; the next in-place `node` starts with Node's hook in a
   sealed one.

## Alternatives

- The accessor in every realm from the start: every program would read back a wrapper of its hook.
- Rewrite `Error.prepareStackTrace = …` in guest source: a static rule for a run-time fact.
- Compile from blob or Service Worker URLs: the name is a URL, and `require` has no synchronous form
  of it on every host.

## Consequences

- (+) The packages above find the calling module.
- (-) In a program that loads such a module `Error.prepareStackTrace` is an accessor and an assigned
  hook reads back as a wrapper: `Error.prepareStackTrace === hook` is false.
- (-) A hook put there by a computed name, `Object.defineProperty`, `Object.assign` or a destructuring,
  in a program with no other assignment, gets V8's CallSites. So does any hook after `delete
  Error.prepareStackTrace`, until the next module that assigns the slot loads, and in an `Error`
  sealed before the first such module: a non-configurable data property takes no accessor.
- (-) `eval` and `Function` code in a module: V8 gives the origin without a position.
- (-) Told apart by name only: a guest function whose own `sourceURL` is a loaded module's path reads
  as that module (V8 gives its `sourceURL` for the eval origin too).
- (-) Not covered: the columns of a CommonJS module's first line
  (`backlog/runtime-js/cjs-wrapper-stack-positions`), a path with whitespace, `vm` scripts
  (`backlog/runtime-js/vm-host-realm-frame-naming`).
- Guard: parity `modules/callsite-file-names`, `modules/callsite-slot`; browser-unit `callsites`; no-COI `no-coi-callsites`.
