---
area: runtime-js
status: draft
title: ESM link errors use Node's text; concurrent roots evaluate in Node's order
created: 2026-10-25
why: link-error messages name absolute ids and one generic reason where Node names the specifier and the specific cause; concurrent roots over a shared awaiting module evaluate in preparation order where Node keeps import order
user_story: As a developer whose ESM import fails to link, I want the same error text as in Node, but today rifty names absolute ids and one generic reason.
blocked_by: []
sources: [ADR-0348, PR-158-salvage-probe-2026-10-25]
code: [packages/runtime-js/src/module-loader/esm-job.ts, packages/runtime-js/src/module-loader/esm-job-state.ts, packages/runtime-js/src/module-loader/esm-job-evaluation.ts, packages/runtime-js/src/module-loader/esm-job-linker.ts, packages/runtime-js/src/module-loader/esm-declaration-plan.ts]
---

## Context

Salvaged from PR #158 (2026-07-19 audit draft); re-verified on main
`7d038adb0` against Node v24.16.0 (probes = uncommitted scratch vitest).
Most of the original draft is closed by the ADR-0348 job graph: link phase `linkPreparedGraph`
(`esm-job-linker.ts:192`) rejects missing named/default imports and
re-exports before effects; TDZ, star fixed point, ambiguity exclusion,
same-binding convergence, SCC order, sticky evaluation-error identity,
one-time bodies and top-level-await rejection (sync and in a cycle; probe
only, no test) match Node (`esm-job-regressions.test.ts`, parity
`modules/require-esm-cycle`, `modules/require-esm-evaluation-error`).

Residuals:

2. Link-error text: one message for every cause
   (`esm-job-linker.ts:147-155`). Node: missing export names the request
   specifier (rifty: absolute id + `(imported by …)`); ambiguity →
   `contains conflicting star exports for name 'x'`, naming the specifier of
   the module whose stars disagree (`./AB.mjs` for a name asked of `ABC`); re-export-only cycle →
   `Detected cycle while resolving name 'x' in './b.mjs'` (rifty returns
   `null` at `:100`). TDZ `ReferenceError` names the export key
   (`esm-job-state.ts:283`) or, for a source ES module, the exporter's local
   via its slot getter (`esm-declaration-plan.ts:195`; `export { loc as t }` →
   `'loc'`, 2026-12-09) where Node names the
   importer's local binding.
3. When a namespace settles a name two `export *` dispute one level down
   (`ABC`, `C` below; live Node v24.16.0, main `45f45b5e25` alike):
   - first link of `ABC` in the graph that asks: `import './ns.mjs'` (an
     `import * as` of ABC), then `import { x }` of ABC in a later module →
     Node `3`, rifty refuses; rifty's tables are filled after all names are
     checked;
   - the `import * as` module and the asking one in one import cycle, ABC
     linked before → Node refuses (V8 makes a cycle's namespaces once all of
     it is linked), rifty `3`;
   - while an `import()` of ABC is pending, or after one of a module that
     `export *` ABC and threw → Node refuses (`getNamespace()` comes after
     evaluation), rifty `3`: its mark is set at link;
   - a circle of `export *`: V8 leaves the members it met again without the
     others' names, so Node refuses where rifty gives the name; after a failed
     import V8 may also keep a name it found half-way round, which rifty
     refuses.
4. Repeat import after a link error: Node import path rethrows the cached
   error; rifty retries (ADR-0348 D1 "link failures remain retryable"). An
   ADR-0348 question, not this item's to flip silently. `require()` path
   (F17 PR, live Node v24.16.0, main `45f45b5e25` alike): `A`/`B` `export
   const x`, `T` `export *` of both, `K` `import { x } from './T.mjs'`;
   `require('./K.mjs')` ×3 then `import('./K.mjs')` → Node `SyntaxError`
   (conflicting star exports), then `Error [ERR_REQUIRE_ESM_RACE_CONDITION]
   Cannot require() ES Module <K> because it is not yet fully loaded.` twice,
   then `ERR_INTERNAL_ASSERTION` (`Unexpected status of a module that is
   imported again after being required. Status = 0`); rifty the `SyntaxError`
   every time. The same after a missing name (probed). Node's state there is
   its own fault, as in residual 7: matching it is no parity goal. Parity
   `modules/esm-star-conflict-order` loads once per CJS cell for it.
5. Two `import()`s in one tick, the second of a module the first one's graph
   holds, both failing in top-level await: Node v24.16.0 evaluates the smaller
   graph first, rifty in call order. `R → a, b`, `a → c, d`, `b → c`, a and b
   throw after an `await`: `import(R)`, `import(b)` → Node R fails with b's
   error, rifty with a's. Three cells of the ESM graph matrix (`diamond+b@0ms`,
   `diamond+d@0ms`), declared in `esm-graph-matrix-cli.ts`; seen since the
   matrix runs without an asynchronous preparation (ADR-0680), the same on the
   loader before it.
6. Resume order after an awaiting module settles. Node runs the gathered
   ancestors sorted by `[[AsyncEvaluationOrder]]`, synchronously, and
   settles `import()` promises after them: `R → G, B`, `G → A → s`, `B → s`,
   s `await null` → Node `s,A,G,B`, rifty `s,A,B,G` (main `s,B,A,G`);
   `import(c → s)` then `import(s)` while s awaits → Node `c,is`, rifty
   `is,c`; `import(b)`, `import(a)` of a pending cycle's member and root →
   Node in call order, rifty the root's first (a member settles a tick
   after its root). Rifty resumes each importer on a promise reaction in the
   order it reached the module (PR esm-tla-cycle-and-exit review, 2026-12-09).
7. Re-import after a failed link. Node keeps the jobs whose own link
   finished (an importer whose dependency was still on the link stack counts
   as linked) and a later import reaches them without linking them again;
   rifty drops the failed graph and walks it again. `R → a → b → c → a, d`,
   `b → missing-b`, `c → missing-c`: `import(R)`, `(a)`, `(b)` all
   `missing-c` on both; then `import(c)`: Node `missing-c` (a kept), rifty
   `missing-b` (main alike). 16 cycle groups of the ESM graph matrix
   (`pnpm test:esm-graph-matrix`), declared in `esm-graph-matrix-cli.ts`.
   Matching needs a mark that survives the failed graph's rollback (linked:
   skip its subtree when selecting a later graph's error). Node's state after such a partial
   link is unsound: from the operation after it Node v24.16.0 throws
   `ERR_INTERNAL_ASSERTION` or an internal `TypeError` (the matrix compares
   operations up to there), and in 8 groups aborts in V8
   (`Module::Evaluate` check, `import(b)` after a TLA-throw cycle failed;
   excluded).
8. Open, no repro: a job a rolled-back graph hands to another observing
   graph (`rollbackAsyncGraph`) gets no `ownerLinked` from its new owner, so
   an `import()` of it would not wait for that owner's link. No matrix cell
   reds it (PR esm-tla-cycle-and-exit review, 2026-12-09).

Namespace reflection over TDZ bindings (`Object.keys(ns)`) is owned by
`runtime-js/cjs-esm-static-named-exports`. Compat `modules.md` "ESM cycles"
row is ⚠️ for the TDZ naming in residual 2. Delivered: a cycle root's error
shared by every member (`[[CycleRoot]]`, parity `modules/esm-cycle-root-async`);
a graph's error chosen by Node's link order whatever order preparations
finish in, an unresolvable import counted at its place in its module's
imports, an evaluation error failing waiting importers at once, importers
before the module's own `import()`s (ESM graph matrix; parity
`modules/esm-preparation-errors`, `modules/esm-evaluation-rejection-order`);
a re-`import()` of a refused `require()`'s module waits for the evaluation
its own first `import()` started (matrix `diamond+require-*+slow-*`); a
name disputed by two `export *` one level down (`ABC` = `export *` of `AB`,
`C`): `import { x }` of ABC refused until Node makes a namespace of ABC or
of a module whose `export *` reach it, then C's `x`, as V8
(`GetModuleNamespace` adds ABC's star names; a link alone does not), also for
later modules of the link that makes it, after a link that failed and after a
refused `require()`, F17, parity `modules/esm-star-conflict-order`,
`modules/esm-star-conflict-namespace-time`; left: residual 3.

## Question

Which link-error texts are in scope? Settled at PICKUP with Node RED parity
for residual 2; 3–7 need a recorded decision before any parity claim.
