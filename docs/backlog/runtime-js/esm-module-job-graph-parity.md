---
area: runtime-js
status: draft
title: ESM link errors use Node's text; concurrent roots evaluate in Node's order
created: 2026-10-25
why: link-error messages name absolute ids and one generic reason where Node names the specifier and the specific cause; concurrent roots over a shared awaiting module evaluate in preparation order where Node keeps import order
user_story: As a developer whose ESM import fails to link, I want the same error text as in Node, but today rifty names absolute ids and one generic reason.
blocked_by: []
sources: [ADR-0348, PR-158-salvage-probe-2026-10-25]
code: [packages/runtime-js/src/module-loader/esm-job.ts, packages/runtime-js/src/module-loader/esm-job-state.ts, packages/runtime-js/src/module-loader/esm-job-evaluation.ts, packages/runtime-js/src/module-loader/esm-job-linker.ts, packages/runtime-js/src/module-loader/linked-exports.ts, packages/runtime-js/src/module-loader/esm-declaration-plan.ts]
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
   `contains conflicting star exports for name 'x'`; re-export-only cycle →
   `Detected cycle while resolving name 'x' in './b.mjs'` (rifty returns
   `null` at `:100`). TDZ `ReferenceError` names the export key
   (`esm-job-state.ts:283`) or, for a source ES module, the exporter's local
   via its slot getter (`esm-declaration-plan.ts:195`; `export { loc as t }` →
   `'loc'`, 2026-12-09) where Node names the
   importer's local binding.
3. A name two `export *` dispute one level down (F17, silent). `A`, `B`, `C`
   export `x`; `AB` = `export *` of A, B; `ABC` = `export *` of AB, C. After
   `import './ABC.mjs'` or `import { y }` of it in an earlier load,
   `import { x } from './ABC.mjs'` → Node v24.16.0 `SyntaxError`, rifty runs
   with C's `x` (main `6547174043`). With no earlier load both refuse; after
   `import()` / `require()` / `import * as` of ABC both give C's. V8 puts star
   names in a module's table when it makes the namespace
   (`GetModuleNamespace`), rifty at every link (`LinkedExportGraph.tableOf`),
   and `#resolve` reads the table first. The other way round, loud: an
   `import * as` of ABC and, in a later module of the same first link,
   `import { x }` → Node C's `x`, rifty `SyntaxError`. Silent too: in a
   circle of `export *`, after a namespace of one member, a name of another
   that V8 had not filled by then.
   Two tries, PR #2294, not merged: a mark "namespace made" that the table
   needs for a star name. Both refused programs Node and main run:
   - `b32cf15284`, mark on the job, set after the link: a namespace made by an
     earlier module of the same link; `import()` of a module a refused
     `require()` had read; a namespace made after a refusal (the failed link
     had dropped the tables);
   - `5158fb8511`, mark in the registry, set as each `import * as` module is
     checked, as an `import()` links (before it evaluates) and as `require()`
     answers: loads at once.
     `await Promise.all([import('./K.mjs'), import('./ABC.mjs')])`, K asking
     for `x`, ABC linked before: Node and main 3, the try `SyntaxError`; so
     too `import('./K.mjs')`, not awaited, then `require('./ABC.mjs')`. The mark also
     outlived a failed link where Node had made no namespace (a failed cycle,
     an `import()` not done yet): `x` ran where Node and main refuse.
   A mark does not mend it: the answer depends on the order of link steps of
   concurrent loads. Rifty links K inside the `import()` call, Node some
   microtasks later, after the neighbour made the namespace; with an
   `import * as` module as the neighbour Node refuses K, and runs a module
   that imports K. Needs Node's order there first.
   Cost: asking the stars for every name makes 1000 importers of a linked
   2000-star barrel several times slower (`b32cf15284`); a table that
   remembers the names disputed further down, and asks the stars for those
   alone, costs about as main (`5158fb8511`).
   Beside it, the same on main and the second try (its second review; rerun
   on Node v24.16.0 twice and main `6221840470`,
   `reference/esm-star-conflict-order/neighbours.mts`):
   - a failed link of another module drops ABC's table where Node keeps the
     names: ABC linked by `import * as`, not yet evaluated
     (`Promise.all` of it, a failing module and K; or `import()` of it, a
     failing `require()`, `import(K)`), and ABC (its C throwing) failed in
     evaluation after an `import * as` of it: K → Node C's `x` (in the second
     case K's evaluation error), rifty `SyntaxError`;
   - C's `x` where Node made no namespace: `import()` of the ABC that throws,
     then K: Node `SyntaxError`, rifty the evaluation error; the entry module
     `export * from './ABC.mjs'` and `await import('./K.mjs')` in its body:
     Node `SyntaxError`, rifty 3 (Node 3 too once the entry ran, in a timer);
     `require()` of a CommonJS file in a cycle with an ES module that
     `import * as` ABC (`ERR_REQUIRE_CYCLE_MODULE` in both), then K: Node
     `SyntaxError`, rifty 3;
   - loads at once, no earlier load: `import(K)` and, in the same turn,
     `require()` of a module `import * as` ABC: Node 3, rifty `SyntaxError`;
     after `import './ABC.mjs'`, `import(ABC)` and in the same turn
     `require(K)`: Node `SyntaxError`, rifty 3.
   Back only with random graphs against live Node that also load at once
   (`--at-once`), and with `--deep`, not in turn alone: the second try broke
   0 of 26405 loads in turn, 127 at once. Generator, programs, numbers:
   `reference/esm-star-conflict-order/README.md`.
4. Repeat import after a link error: Node import path rethrows the cached
   error, until another graph has linked the module; rifty retries (ADR-0348 D1 "link failures remain retryable"). An
   ADR-0348 question, not this item's to flip silently. By `require()` (live
   Node v24.16.0, main `6547174043`): `A`, `B` `export const x`, `T`
   `export *` of both, `K` `import { x } from './T.mjs'`; `require('./K.mjs')`
   three times → Node `SyntaxError`, then `ERR_REQUIRE_ESM_RACE_CONDITION`
   twice, and a later `import('./K.mjs')` `ERR_INTERNAL_ASSERTION`; rifty the
   `SyntaxError` each time. Node's own fault, as in residual 7: no parity
   goal.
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
its own first `import()` started (matrix `diamond+require-*+slow-*`).

## Question

Which link-error texts are in scope? Settled at PICKUP with Node RED parity
for residual 2; 3–7 need a recorded decision before any parity claim.
