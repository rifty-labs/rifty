---
area: runtime-js
status: draft
title: "Without COI should esbuild's unchanged lib/main.js run with a require of rifty's?"
created: 2026-12-27
why: without COI a plugin's `build.esbuild.transformSync` and an `esbuild` required after `esbuild-wasm` refuse, `buildSync` refuses everywhere, and after an install by the original npm every synchronous call does; in Node all answer
user_story: As an author of an esbuild plugin that compiles by `build.esbuild.transformSync`, I want my build to run in a no-COI project, but today it refuses `child_process.execFileSync`
sources: [docs/adr/runtime-js/0539-serve-no-coi-child-filesystem-calls-through-service-worker.md, docs/public/compat/esbuild-js-api.md]
code: [tools/shadow-registry/src/internal/esbuild-in-place.ts, docs/backlog/runtime-js/reference/no-coi-esbuild-own-require-prototype.cjs]
---

## Question

May the no-COI `esbuild` evaluate the unchanged text of `esbuild-wasm/lib/main.js` in an instance of its own, whose `require` gives
a `child_process` with `execFileSync` in place and has `worker_threads` throw unless the program set `ESBUILD_WORKER_THREADS`
(upstream catches it and takes its second way)? ADR-0539 §6 says "the untouched esbuild-wasm Node entry": the bytes stay, the
`require` does not. The user decides.

## Context

Review of #1824, both reviewers proposed it. Today the recipe wraps the package's exports and replaces the shared
`childProcess.execFileSync` while a call runs. Observed in no-COI Chromium (`createSandbox`), Node v24.16.0 answers the first three:

- `build.esbuild.transformSync(…)` in a plugin: `Not implemented: child_process.execFileSync`; upstream hands plugins its own exports.
- `require('esbuild-wasm')`, then `require('esbuild').transformSync(…)`: `Not implemented: worker_threads.Worker`; the module is cached
  with its first way chosen.
- `buildSync`: `Not implemented: child_process.execFileSync`.
- Seen only from a loader hook or an option's getter: `process.env.ESBUILD_WORKER_THREADS` is `0` while `esbuild-wasm` loads; the program's
  own `execFileSync` inside a call is refused as `esbuild.transformSync`, and `buildSync` there answers; `esbuild.default === esbuild`.
- Two `esbuild` packages over one `esbuild-wasm` share its service and its first choice: `stop()` of one ends a `context` of the other,
  and with `ESBUILD_WORKER_THREADS=1` at the first load both refuse. Node's two packages are apart.
- Any run without an exit is refused as "its run waits for something", a Go failure too (`NODE_PATH` of 10 KB; Node fails there as
  well, by another text). Go gets the program's `TMPDIR`, upstream's process `/tmp`: a `TMPDIR` of 2.4 KB with a `NODE_PATH` of 6 KB
  is refused, in Node it answers. A relative `TMPDIR` with an input over 1 MB after `process.chdir` answers, in Node it fails.
- An `esbuild` installed by the original npm (`npmImageUrl`) is redirected to its twin's `lib/main.js`, past the recipe. Observed
  2026-12-27 with npm 11.21.3, tsx 4.23.16, esbuild 0.28.2: `transform` answers; `transformSync`, `node -r tsx/cjs a.ts`,
  `node --import tsx a.ts`, `npx tsx a.ts` and `npx tsx -e` refuse `worker_threads.Worker`. The twin loads the same file, so
  a `require` of rifty's would serve both.
- No test sees the four variables and the `cwd` given to Go; for these three calls they may be code to drop.

The prototype (`reference/no-coi-esbuild-own-require-prototype.cjs`) has none of the first two nor the shared service, writes no `process.env`, leaves the shared
`child_process` alone. By both reviewers' runs in no-COI Chromium: the plugin and the `esbuild-wasm`-first
program print Node's output, 53 compared calls are equal (one reviewer), `tsx` and `tsx watch` run. `buildSync` starts to answer: three
probes (in memory, to a directory, an error in the entry) equal Node's.

Open:

- The module has to stay in the loader under its file name: stack frames, `require.cache`, `module.registerHooks`. The prototype's
  `new Function` has none of these.
- `buildSync`: a contract of its own (resolution, `outdir`, `tsconfig.json`, watch of large graphs) or a named refusal kept.
- The refusal has to name the call; the prototype says `esbuild.sync`.
- An edit of the recipe changes the catalog identity, so the snapshots (50 MB) are baked anew: the next edit of it should be this
  one, with the refusal's text.
