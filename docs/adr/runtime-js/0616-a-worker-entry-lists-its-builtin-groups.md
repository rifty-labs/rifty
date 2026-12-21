# ADR 0616: A worker entry lists its builtin groups

Status: Accepted
Date: 2026-12-17

> TL;DR: builtins come in coarse groups; each worker entry names the ones it carries in one call, and what no list names is not in that worker's files

> Correction 2026-12-19 (ADR-0621): an entry that leaves a group out lists its absence group; its
> modules import and throw by name on use. "Not found" only without either.

> Correction 2026-12-19: `zlib` is a group of its own (§2), no longer in base: base holds its place
> (`zlib: undefined`), `installRootStreams` rebinds it per process only through the group's hook. Its
> lib/zlib.js is `evaluateNodeZlib` in the stream core's generated file, apart from the core; the core
> binds only the constants adapters reads. Without the group a worker emits neither the engine nor
> its WASM, nor lib/zlib.js, nor the constants table (packed proof). Stock lists carry it: same
> modules, same order.

> Correction 2026-12-20 (map item 7): lib/zlib.js is a generated file of its own (`node-zlib.js`)
> that imports nothing; `createNodeZlib` (io's `streams/zlib.ts`, subpath `./internal/zlib`, imported
> only by what composes zlib) hands it io's primordials from its caller. io's root keeps the type
> `NodeZlibCore` alone; `host.ts` takes the core from `bindings.ts` and `node-streams.js`, not the
> `streams/node` barrel. Bundlers and dev servers place code by file: one file of the core's graph
> that reached zlib's put it in every realm that loads the core (io's `dist` chunk, a consumer's
> start chunk, a dev server's requests). Now a realm fetches it with the group, and io's `dist` keeps
> its chunks. A host loading io's `dist` unbundled sees one more file, `internal/zlib.js`, requested
> in the stage that fetches the zlib group. Stock no-COI start set −17544 B min, until built −387. Rows:
> packed toolchain (`provePackedZlibOutOfStartSet`), the set spec's owner start graph.

> Correction 2026-12-21 (cut U3; capability `readline` of its own: the manager's default, reversible):
> `readline` and `readline/promises` are a group of their own (§2), no longer in base: base holds
> their places (`readline: undefined`), stock lists carry the group after `worker-threads` (same
> modules, same order). Base's `FileHandle.readLines` reaches readline's internal `Interface` through
> io's `readLinesInterface`, which the group's `install()` fills, or `readlineAbsent`'s with a refusal
> naming `FileHandle.readLines` and 'readline' (as `netAbsent` fills `tls.connect`); a realm with
> neither refuses it by name alone. An io slot, not §4's hook: the absence lives in io and the refusal
> text must stay out of stock. It read `nodeReadline` statically, so every realm with base carried
> Node's lib/readline. `readLines` works where the realm registers the readline group: every shipped
> entry and every public runtime-js entry that registers builtins. A realm assembled without it, from
> internal groups or io's registry directly, refuses it by name (accepted by the manager: the cut itself,
> as zlib's, vm's and WASI's).

## Context

Epic `no-coi-composable-sandbox`: what an embedder does not take must not ship. Importing almost
any part of runtime-js registered all 49 builtins at load: the registry module imported every one,
and the loader, the resolver and `install-process` imported the registry. `@riftydev/net` added its
own by import side effect. What a worker carried could be read nowhere.

## Decision

1. `BuiltinGroup` (`@riftydev/io`) = named factories + an optional `install()`.
   `registerBuiltins(groups)` registers each group once per realm, in order. No ids, options or
   dependency solving.
2. Groups: base, child-process, worker-threads, readline, vm, wasi, zlib (`@riftydev/runtime-js/internal/builtins/*`),
   net (`@riftydev/net/internal/builtins`), sqlite (`@riftydev/net/internal/sqlite-builtins`;
   ADR-0035 holds). Under `internal`: no public promise until the epic's composable entry.
   One subpath each: leaving one out cuts the import, so no bundler has to tree-shake it. Measured
   with all of them exported from `./internal` (esbuild, min): without child-process a no-COI child
   still carries 45.6 KB of it; without vm 80 KB of lazy QuickJS files are still emitted.
   `./internal/worker-realm` (a kernel worker's setup and the RPC file system) is apart from
   `./internal` for the same reason: with the module loader beside it, splitting gave every kernel
   worker +219.5 KB min. `./internal/twin-substitution` (the twin hook) likewise: from
   `./internal` it put `semver` into every no-COI owner and child (+17.5 KB min).
3. The entry holds the list. `startRuntimeWorker(opfs)` (`./internal/runtime-worker`; `opfs`: the
   realm's OPFS storage or `undefined`, ADR-0072 2026-12-20) is the generic boot without one;
   `./worker` is a full list plus that call. A `kind:'url'` child realm has two entries, so two
   lists: the kernel worker entry's, then the program entry's.
4. Code in every realm reaches an optional group only through `internal/group-hooks.ts`, which the
   group's `install()` fills (the loader's own `child_process`, the threads of a same-realm child,
   the QuickJS preload). Unset = the realm does not carry the group.
5. A host that names no list keeps everything: `.`, `./loader`, `./install-process` and
   `./builtins/node-entry` register all at load and again in the functions that need them, as Rollup
   and webpack drop the load-time call. `./internal` registers nothing now: it is the repo's own seam.
   Only `./install-process` adds the QuickJS loader: the isolate guest takes the others, and the
   engine it cannot run would ship in it. Both lists register the same `vm` group, so a public entry
   loaded into a realm with a list replaces nothing.
   `check:arch` (`worker-entry-lists-its-builtins`) keeps the code of runtime-js, shell, workbench and the
   playground's workers off the registering entries; imports through another package it does not follow.
6. The order of a list is `module.builtinModules`' order. A group may hold a place in it for
   another's name (`child_process: undefined` in base).

## Consequences

- Shipped entries list everything: same modules, same order as before, in every realm.
- Leaving a group out is proven over the packed packages with esbuild and Rollup, each composition
  booted in a browser (`tests/integration/builtin-lists-proof.mjs`).
- An unlisted module is "not found" to a program. Telling which capability to add is the epic's next
  step; no shipped entry leaves one out until then.
- About 0.4 KB of list and registration per worker, and more names in the imports between chunks.
  Min, against `main` eef3413d2, what a worker loads before it runs: an embedder's generic worker
  +0.6 KB of 1.42 MB, its no-COI owner and child +2.3 KB of 1.62 / 1.59 MB (gzip +1.0 KB); the
  workbench's own graph: kernel worker +2.6 KB of 1.43 MB, with the owner +3.3 KB, no-COI owner and
  child +3.3 / +3.2 KB, with the dev server −5.7 KB of 2.21 MB (no `semver` now), the TypeScript
  worker −106.7 KB of 5.02 MB.
- ~3 KB of `vm/` stays without vm: every realm's error stacks use its call-site projection.
