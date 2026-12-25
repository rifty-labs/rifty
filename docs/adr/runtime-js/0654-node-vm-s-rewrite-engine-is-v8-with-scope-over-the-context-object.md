# ADR 0654: node:vm's rewrite engine is V8 with scope over the context object

Status: Accepted
Date: 2026-12-23

> TL;DR: `vmEngine: 'rewrite'` runs context scripts in the realm's own V8 with every free name looked up in the context. It replaces the old AST-rewrite engine; when it is selected does not change. Its one gap by design: contexts share the realm's built-in classes.

## Context

jest calls every module as a context function with the host's `module` object. QuickJS copies that object, so the
module exports nothing (`backlog/runtime-js/vm-context-live-boundary`). The old `rewrite` engine kept live objects but
read each name through a `Proxy` (~290 ns), let `eval` and `Function` write to the host's global and showed host
names to a context. Three ways out were measured on 2026-12-23:

| | QuickJS with a live boundary | V8 with scope over the context | old `rewrite` |
|---|---|---|---|
| read of a free name | 11 ns own, 3–4 µs per host property | 13 ns | 290 ns |
| JSON / closures / tree walk, V8 = 1 | 14 / 11 / 23 | 1 / 1 / 1.8 | 1 / 1 / 22 |
| jest, 20 files, 180 tests (Node 0.92 s) | 4–9 s (estimate) | 1.3 s | 2.7 s |
| `instanceof` across contexts | as Node | shared classes | shared classes |

## Decision

1. A script is parsed by acorn and only gets inserts: a free name becomes a call of a small helper of its own
   (`$rvmg_name()`), which reads the lexical record, the sandbox, then the built-ins with plain property reads V8 can
   cache. A `with` over a proxy serves what has no helper: `eval`'d code, compound assignment, destructuring targets.
2. The sandbox object itself takes every write. `eval`, the `Function` kinds, `Date`, `console` and the namespace
   objects are the context's own. `Map`, typed arrays and the rest stay the realm's: V8 makes their instances itself
   (`Map.groupBy`, `[]`, errors), so own copies would make `instanceof` false inside the context.
3. No line moves; columns, source text (`Function.prototype.toString`) and quoted code in messages are mapped back
   where they are read (ADR-0450's owner, the `toString` mask, `catch`). The async context rewrite (ADR-0636) runs on the
   source before this one; both share that way back.
   A read is `(q=$rvmg_q())`, `q` a variable of the runner that nothing else reads: V8 quotes an assignment as its
   target, so `q.r is not a function` is right with no way back. Measured cost: none (loops, `typescript.js`).
   Not so for `this` of a sloppy function: through a variable, a loop over objects made in it took 48–93 ms instead of
   27–47 (2M objects, three pairs of runs), so `this.r()` keeps the inexact `message` the compat row names.
4. Compiled scripts are kept, 16M characters at most: a test runner makes the same scripts again for each file.
5. The engine is a file, `vm-engine.js` (42 KB, 13 KB gzipped), read by the first context or script (ADR-0640's
   way): in the bundle it cost every start 5.9 KB gzipped;
   as a file the start is 2.3 KB smaller than with the old engine. A guest may have changed its globals by then, so the bundle keeps
   their descriptors from its load (`realm-snapshot.ts`).
   The isolate guest has no files: its bundle holds the text (`isolate-guest/scripts/node-stream-core.mjs`).
6. Selection stays ADR-0142 D1 / ADR-0383: default in the no-COI toolchain, opt-in elsewhere, one stderr line.

ADR-0142's "the rewrite engine is kept" now means this engine; ADR-0383 D2's degraded row names shared classes only.

## Fidelity against Node 24.16.0, 2026-12-24

| 3900 random programs, one to four scripts in a context | Differ, error texts ignored | Differ at all |
|---|---|---|
| this engine | 32 | 52 |
| QuickJS | 881, part of them a `var` without a value missing on the context object | 3872 |

Of the 52, 48 are another error or its text (19 texts; 28 after a refused redeclaration or a failed `const`; 1 syntax
acorn refuses), 4 are silent: 3 strict writes to an undeclared name, 1 `delete` of a redeclared one. No script changed a
property of the host's global, also in 7500 programs written to do so.
3946 script files of 965 npm packages (the registry locks, jest 29.7, jsdom, happy-dom, vite-node) ran bare and as
CommonJS with Node's outcome, error text and exports; the exceptions follow from the shared classes.

## Consequences

- `instanceof` is true across contexts, and a change to `Array.prototype` in one jest file is seen by the next.
- jest 29.7 runs with the node, jsdom and happy-dom environments (`tests/no-coi/no-coi-jest.spec.ts`).
- Syntax acorn does not know is a named `NotImplementedError('vm.rewrite.syntax')`.

Gaps: `docs/public/compat/modules.md` §`node:vm`.

## Corrections (active)

2026-12-25: ADR-0674 renames the engine to `host` (`vm.host.syntax`), makes it the default everywhere and drops point 6's
stderr line.
