---
area: runtime-js
status: draft
title: "A QuickJS `vm` context works on the host's own objects, not on copies"
created: 2026-12-23
why: "a context function writes to a copy of its argument: `(function (window) { window.x = 1 })(w)` leaves `w.x` undefined, and a module loaded the way jest does it exports nothing"
user_story: As a developer who runs jest or a script wrapped in `(function (window) {…})(window)`, I want what the function writes to its argument to reach my object as in Node, but today the write is lost
sources: [PR-1079, ADR-0142, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

### 1. Writes to an argument

A host object handed to a context function is copied; the copy is written back only if a global leads to it.
Measured 2026-12-23, Node v24.16.0 vs rifty (QuickJS engine), same on main:

| Script | Node | rifty |
| --- | --- | --- |
| `vm.runInContext('(function (window) { window.x = 1 })', w)(w); w.x` | `1` | `undefined` |
| `({"Object.<anonymous>": function (module, exports) { module.exports = { answer: 42 } }})` from the context, called by the host with its `module` | `module.exports.answer` is `42` | `undefined` |
| the same with `exports.answer = 42` | `42` | `undefined` |

Programs on it:
- jest 29.7.0, every test file and every module, in any environment: `jest-runtime/build/index.js:1439` calls
  the compiled wrapper with the host's `module`, as in rows 2 and 3. It runs on the `rewrite` engine (ADR-0654);
  on QuickJS it stops at `global.Symbol.for` in its own setup (measured 2026-12-23).
- `jest-environment-jsdom` 29.7.0 needs more: its jsdom 20.0.3 with `runScripts` stops earlier, in
  `ReferenceError: 'Intl' is not defined` (measured on rifty's loader), as the engine has no `Intl`.
- jsdom 30 stops at `vm.constants.DONT_CONTEXTIFY`, a named `NotImplementedError`.

### 2. Accessors

An accessor of a sandbox is read once, before the run, and its value assigned back after it.
Measured 2026-12-23, Node v24.16.0 vs rifty (QuickJS engine). `run(o, code)` = `vm.runInContext(code, vm.createContext(o))`.

| Script | Node | rifty |
| --- | --- | --- |
| `let n = 0; run({ get now() { return ++n } }, '[now, now].join()')` | `1,2` | `TypeError`, only a getter |
| `run({ get bad() { throw new Error('read') }, ok: 1 }, 'ok')` | `1`, never read | `Error: read` |
| `o = { _x: 0, get x() { return this._x }, set x(v) { this._x = v } }; run({ o }, 'o.x = 3; [o.x, o._x].join()')` | `3,3` | `3,0` |
| `o = { first: 'a', get full() { return this.first + 'b' } }; run({ o }, 'o.first = "q"; o.full')` | `qb` | `TypeError`, only a getter |
| `s = { n: 0 }; run({ get st() { return s }, set st(v) { s = v } }, 'st.n = 5'); s.n` | `5` | `5` |
| `w = { _x: 0, get x() { return this._x }, set x(v) { this._x = v } }; run(w, 'x = 3'); w.x` | `3` | `3` |
| `f = run({ k: 7, get now() { return this.k } }, '() => now')`, then collect garbage, `f()` | `7` | `TypeError`, only a getter |

PR-1079 tried an accessor that calls the host's own, on top of the copy in and the copy back:
- The copy back then undid what a setter had stored in `this._x`, and lost changes to an object that only
  a getter returned: the two rows that equal Node today broke.
- Copying the owner's keys both ways around each call gave Node's answers, at about 4 ms per read for an
  owner with 100 keys (0.4 ms with 10), and kept a context object alive that held a guest object.

So the objects must be live: a key read or written across the boundary on use, for data and accessors
alike, instead of a copy per run. That also closes `vm-quickjs-stale-host-fields` and the read-only half of
`vm-quickjs-seed-readonly-and-brand`.

A prototype of the live boundary cost 3–4 µs per property read and 3–5 µs per write (2026-12-23), so jest would
take 4–9 s where the `rewrite` engine takes 1.3 s and Node 0.92 s (ADR-0654).

An argument write that does reach the host (its object is also a global) arrives at the end of the next run:
`[2, 2]` in Node, `[0, 2]` here.

## Next

Owner runtime-js (vm). Waits for the choice of the default engine: with `rewrite` as the default no program
is known to need this.
