# ADR 0616: A worker entry lists its builtin groups

Status: Accepted
Date: 2026-12-17

> TL;DR: builtins come in coarse groups; each worker entry names the ones it carries in one call, and what no list names is not in that worker's files

## Context

Epic `no-coi-composable-sandbox`: what an embedder does not take must not ship. Importing almost
any part of runtime-js registered all 49 builtins at load: the registry module imported every one,
and the loader, the resolver and `install-process` imported the registry. `@riftydev/net` added its
own by import side effect. What a worker carried could be read nowhere.

## Decision

1. `BuiltinGroup` (`@riftydev/io`) = named factories + an optional `install()`.
   `registerBuiltins(groups)` registers each group once per realm, in order. No ids, options or
   dependency solving.
2. Groups: base, child-process, worker-threads, vm, wasi (`@riftydev/runtime-js/internal/builtins/*`),
   net (`@riftydev/net/internal/builtins`), sqlite (`@riftydev/net/internal/sqlite-builtins`;
   ADR-0035 holds). Under `internal`: no public promise until the epic's composable entry.
   One subpath each: leaving one out cuts the import, so no bundler has to tree-shake it. Measured
   with all of them exported from `./internal` (esbuild, min): without child-process a no-COI child
   still carries 45.6 KB of it; without vm 80 KB of lazy QuickJS files are still emitted.
3. The entry holds the list. `startRuntimeWorker()` (`./internal/runtime-worker`) is the generic boot without
   one; `./worker` is a full list plus that call. A `kind:'url'` child realm has two entries, so two
   lists: the kernel worker entry's, then the program entry's.
4. Code in every realm reaches an optional group only through `internal/group-hooks.ts`, which the
   group's `install()` fills (the loader's own `child_process`, the threads of a same-realm child,
   the QuickJS preload). Unset = the realm does not carry the group.
5. A host that names no list keeps everything: `.`, `./loader`, `./install-process` and
   `./builtins/node-entry` register all at load and again in their factories, as a bundler may drop
   the load-time call. `./internal` registers nothing now: it is the repo's own seam.
   Only `./install-process` adds the QuickJS loader: the isolate guest takes the others, and the
   engine it cannot run would ship in it.
   `check:arch` (`worker-entry-lists-its-builtins`) keeps worker code off the registering entries.
6. The order of a list is `module.builtinModules`' order. A group may hold a place in it for
   another's name (`child_process: undefined` in base).

## Consequences

- Shipped entries list everything: same modules, same order as before, in every realm.
- Leaving a group out is proven over the packed packages with esbuild and Rollup, each composition
  booted in a browser (`tests/integration/builtin-lists-proof.mjs`).
- An unlisted module is "not found" to a program. Telling which capability to add is the epic's next
  step; no shipped entry leaves one out until then.
- About 0.4 KB of list and registration per worker, and more names in the imports between a
  consumer's chunks: +1.3 KB min of the generic worker's 1.39 MB, +3.0 KB of the no-COI one's 1.53 MB.
- ~3 KB of `vm/` stays without vm: every realm's error stacks use its call-site projection.
