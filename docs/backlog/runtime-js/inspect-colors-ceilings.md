---
area: runtime-js
status: draft
title: "util.inspect colors: rows that differ from Node 24.16.0"
created: 2026-12-20
why: inspect `colors` landed as Node's (parity `util/inspect-colors`); declared — stack-frame marks (rifty's builtin registry, `url.pathToFileURL`'s replaceable intrinsics, a Node hang rifty does not copy), the Timeout depth-0 marker's extra `stylize` reads, keys inheriting plain-layout gaps
sources: [tools/node-parity-runner/cases/util/inspect-colors-declared.case.ts, packages/runtime-js/src/repl/inspect-colors.test.ts]
code: [packages/io/src/repl/inspect-colors.ts]
---

## Context

Finding. `util.inspect(error, { colors: true })` marks the stack frames as Node's `formatError`
(`io/src/repl/inspect-colors.ts`). Declared rows:

- `    at x (node:internal/…:1:1)`: Node greys every `BuiltinModule` id, `internal/*` included;
  rifty checks its realm's builtin registry, which has no internal ids and no builtin the realm
  does not compose (`node:test`, `node:domain`, `node:trace_events`, …; `node:net`/`http` in a
  realm without net), so the frame prints plain. rifty's own stacks carry no such frames; a
  guest-made stack does. Parity `util/inspect-colors-declared` `internal-frame`.
- A frame holding the cwd only as a file URL (`file:///my%20project/m.mjs`) needs the cwd's
  `pathToFileURL(cwd).href`; rifty takes it from its `node:url` module function (installed before
  guest code, so a replaced `url.pathToFileURL` export does not reach it), which reads
  `String.prototype.split`/`endsWith`/`startsWith`, `Array.prototype.join`/`push` and URL's `href`
  live (main has the same gap on the direct call). A guest replacing them makes the coloured inspect throw where
  Node prints. Parity `util/inspect-colors-declared` `replaced-file-frame`.
- A frame with `node_modules/<pkg>` or `node_modules/@scope[/pkg]` and no separator after it
  (`at f (x/node_modules/pkg`): Node 24.16.0's `markNodeModules` restarts its search at -1 and
  loops until out of heap; rifty ends the marks there. Not runnable as parity; pinned in
  `inspect-colors.test.ts`.
- A live `Timeout` inspected at `depth: 0` (`io/src/repl/inspect.ts`, rifty's own layout of
  Node's hook): each object-valued property costs an extra `stylize('[Object]', 'special')` call
  (and so an extra `inspect.styles.special` read) to spot the depth marker it renames
  (`[TimersList]`). Visible only to a guest `stylize` that logs or returns a constant, or a
  `styles.special` getter that changes its answer; the default tables print as Node.
- A guest `stylize` (or a style getter) still sees rifty, not Node, in corners: it is called
  without Node's `ctx` as `this`; a Buffer's extra keys are read and styled one by one (Node reads
  them all first); a non-function `stylize` throws `TypeError: s is not a function` (Node `fn is
  not a function`). A guest `process.cwd` returning `null` leaves frames unmarked (Node throws).
- Keys follow rifty's plain layout: an object's or Buffer's non-identifier key (`'a-b'`) prints
  unquoted with style `name` where Node quotes it with style `string`. The quotes are missing with
  colours off too (main): owner `runtime-js/inspect-default-format-gaps`.

compat: process.md «`util.inspect` `colors`» ⚠️ links here.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
