---
area: runtime-js
status: draft
title: "util.inspect colors: rows that differ from Node 24.16.0"
created: 2026-12-20
why: inspect `colors` landed as Node's over main's plain path (parity `util/inspect-colors*`); declared — options read as main (legacy depth, own `stylize`, `colors` through the chain), the style-call order main's layout fixes, stack-frame marks (builtin registry, `pathToFileURL`'s intrinsics, a Node hang rifty does not copy), keys inheriting plain-layout gaps
sources: [tools/node-parity-runner/cases/util/inspect-colors-declared.case.ts, tools/node-parity-runner/cases/util/inspect-colors-intrinsics.case.ts, packages/runtime-js/src/repl/inspect-colors.test.ts]
code: [packages/io/src/repl/inspect-colors.ts, packages/io/src/repl/inspect.ts]
---

## Context

Finding. `util.inspect` with `colors` prints Node's colours over main's plain path (colours off =
main, byte for byte, also under guest-replaced intrinsics: parity `util/inspect-colors-intrinsics`).
What that keeps from main, declared:

- Options are read as main (`depth`, `getters`, `customInspect` by plain `[[Get]]`), then
  `colors`. So: the legacy `inspect(v, showHidden, depth)` depth is ignored (Node: honoured; only
  the 4th argument's `colors` is read, by index); an own `stylize` option is ignored (Node: used
  while `colors` is off; `formatWithOptions({ stylize })` likewise); an inherited or
  non-enumerable `colors` colours (Node reads own enumerable keys only, via `Object.keys`, in
  key order: a Proxy options object sees `ownKeys` there, `get` here); own `colors: undefined`
  falls back to the 4th argument (Node: `undefined` wins). Parity `util/inspect-colors-declared`
  `legacy-depth`, `own-stylize`, `colors-inherited`, `colors-hidden`.
- The `colors` read is a `[[Get]]` main did not make. Options `new Proxy({}, { get(t, k) { if (k
  === 'colors') throw Error('absent colors'); return t[k] } })` → `inspect(1, opts)` (also
  `formatWithOptions(opts, '%O', 1)`): main `1`, Node `1` (reads options through `Object.keys`, so
  never an absent key), head throws `absent colors`; a trap that mutates the inspected value or
  revokes the Proxy there likewise.
- Style-call order follows main's layout, visible when a style changes during the inspection
  (`inspect.styles` written by a getter of the inspected value, or a style getter): a key is
  styled before its value (Node: the value first, `formatProperty`); a getter's `[Getter:` before
  a primitive value (Node: the value first, `null` after the label); a Buffer's extra keys read
  and styled one by one (Node reads them all first); a live `Timeout` at `depth: 0` styles each
  object-valued property's marker twice, a function's twice (Node once). E.g. `{ get x() {
  inspect.styles.special = 'red'; inspect.styles.name = 'blue'; return 1 } }` with `getters` and
  colours: Node `{ B(x): R([Getter:) Y(1)R(]) }`, rifty `{ x: C([Getter:) Y(1)R(]) }`; a Buffer
  whose 2nd extra key's getter sets `styles.number = 'red'`: Node both values red, rifty the 1st
  yellow. Plain output: main's.
- An own `colors` getter runs (as Node); main never read `colors`: `inspect(data, { get colors()
  { data.n++; return false } })` main `{ n: 0 }`, Node and rifty `{ n: 1 }`.
- A getter that throws prints main's `<Inspection threw (<err.message>)>`, unstyled; Node
  inspects the thrown value (`('str')`, `(5)`, an Error's stack, and with colours a grey
  `undefined`/bold `null`). The plain text differs from Node on main already
  (`inspect-default-format-gaps`); with colours only `undefined`/`null` would otherwise match.
- A Timeout's own `[inspect.custom]` replaced by a guest gets `{ stylize, depth, colors,
  customInspect, getters }` with colours on and main's `{ depth, getters, customInspect }` off
  (Node: `getUserOptions`, the user's options overlaid when they hold unknown keys).
- Colours on under a replaced `RegExp.prototype.exec` (an object's keys, a getter), Node's inspect
  throws; rifty prints. A guest `process.cwd` returning `null` leaves frames unmarked (Node throws).
- Colours on, a frame with a `file:` URL: `e.stack = 'Error: x\n    at f (file:///other/m.mjs:1:1)'`
  with `Array.prototype.unshift`, `String.prototype.includes`/`slice`, the array iterator or its
  `next` replaced → `inspect(e, { colors: true })`: main (plain path) prints the stack, Node prints
  it, head throws — the cwd's `pathToFileURL` (`path.resolve`, live intrinsics) runs whenever a
  line holds `file://`, even without the cwd. The frame walk's `split` dispatches to a guest
  `String.prototype[Symbol.split]`: main prints, Node and head throw.

Stack frames (`formatError` with colours, `io/src/repl/inspect-colors.ts`):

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
- Keys follow rifty's plain layout: an object's or Buffer's non-identifier key (`'a-b'`) prints
  unquoted with style `name` where Node quotes it with style `string`. The quotes are missing with
  colours off too (main): owner `runtime-js/inspect-default-format-gaps`.

compat: process.md «`util.inspect` `colors`» ⚠️ links here.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
