---
area: runtime-js
status: draft
title: "An accessor in a `vm` context object runs on each use, as in Node"
created: 2026-12-23
why: "rifty reads an accessor of a sandbox once, before the run, and assigns the value back after it: a getter without a setter ends the run in `TypeError: Cannot set property … which has only a getter`"
user_story: As a developer who passes an object with getters to `vm.runInContext`, I want the script to read them as in Node, but today the run throws
sources: [PR-1079, ADR-0142, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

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

So the owner must be live too: a key read or written across the boundary on use, for data and
accessors alike, instead of a copy per run. That also closes `vm-quickjs-stale-host-fields` and the
read-only half of `vm-quickjs-seed-readonly-and-brand`.

## Next

Owner runtime-js (vm). Trigger: a program that passes an object with getters to `vm`. First step: a
prototype of the live boundary, measured on a context of 3000 keys and on 1000 reads in a loop.
