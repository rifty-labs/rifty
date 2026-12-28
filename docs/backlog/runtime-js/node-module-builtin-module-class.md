---
area: runtime-js
status: draft
title: "A patched `Module` hook changes what a file's `require` does, as in Node"
created: 2026-11-18
why: "PR #954 made `require('node:module')` Node's `Module` function, but the loader's own `require` never reads its hook points: require-in-the-middle, pirates, module-alias, tsconfig-paths and app-module-path patch them and get rifty's unpatched answer"
sources: [docs/public/compat/modules.md, PR-954-cross-review]
code: [packages/runtime-js/src/builtins/module.ts, packages/runtime-js/src/module-loader/module-binding.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

2026-12-27 — tracers stay silent for the same reason: `@opentelemetry/instrumentation-http` 0.303 and `dd-trace` 6.32 patch `http` from
`Module.prototype.require` (`require-in-the-middle`, dd-trace's own `ritm.js`). A program with either sends its requests and gets no span, no
`traceparent`, no word of it; Node: a span per request on both sides. (Parity host; main 90e2fe55bd.)

PR #954 (decision 197) ships `Module` as callable defaults over the loader: an explicit
`module.require`/`_load`/`_resolveFilename` call honours a patched peer, a file's `require` reads
none of them (compat modules.md "node:module"; parity `modules/module-function-hooks` pins Node's
reading beside rifty's). Start from branch `t3/node-module-hooks` (d40a846bc): it routed `require`
through the hooks, with parity `module-function-gaps`, `module-is-preloading` and the members
below; three review rounds found the corners listed here.

Node v24.16.0 readings (PR #954 probes, `runCase`/plain `node`, 2026-12-20) — the acceptance rows:

1. File `require` under a patched hook: `_resolveFilename` alias `'alias'→'./lib/dep'` →
   `require('alias')` and `require.resolve('alias')` resolve `lib/dep.js`; `_load` returning a
   virtual module → `require('virtual')` gets it; `prototype.require`/own `module.require` see
   every `require`; a replaced `_cache` re-loads; a patched `_nodeModulePaths` prepending `extra`
   → `'extra'` (also `require.resolve(r, {paths})` and `_preloadModules`); a replaced
   `prototype.load` → its exports (`'replaced'`), also for a fresh `require('./x.mjs')`
   (`'intercepted'`); `require(esm)` calls a patched `_nodeModulePaths`. Rifty: unpatched answer.
2. `module.paths`: `module.paths.unshift(other)` (or `= [other].concat(module.paths)`), then
   `require('pkg')` with `pkg` in both → `'other'` (appending keeps `'app'`). Rifty: the file's
   chain (`'app'`).
3. `options.paths`: delivered (parity `modules/require-resolve-paths`).
4. `_compile`: its `require` follows the module, not the compiled name (`module._compile("return require('./dep')", 'alt/fake.js')` → `./dep` beside the
   module, rifty: beside `alt/fake.js`); a `new M(f)` without `paths` finds no bare package
   (`MODULE_NOT_FOUND`; rifty resolves from `f`).
   ES module text compiled over a file an `import()` holds as CommonJS (PR #1059): Node's ES module
   cache is apart from `Module._cache`, rifty keeps one record per file. An import that failed, or
   is still running the hook that compiles the text: Node gives the import's error /
   `ERR_REQUIRE_CYCLE_MODULE`, rifty runs the text; `require.cache[f].exports` replaced after the
   import: Node the imported value, rifty the replaced one. A loaded CommonJS import answers as in
   Node (parity `modules/module-compile-esm`). Fix: a load cache of its own for `import` jobs.
   A CommonJS file imported, then `delete require.cache[f]` and a `require` whose new hook emits ES
   module text: Node's `require`, `import()` and a later static import all answer the first
   `{ raw: 1 }`; rifty's `require` gives the hook's exports, `import()` the first, the static import
   fails on `default` (`_compile` in `module-binding.ts` asks the registry's `cjsNamespace`, gone with
   the deleted entry; `fileNamespaces` still holds the import).
5. `require.resolve(r)` calls a patched `_resolveFilename` with options `{}` (rifty: not called,
   row 1; on `t3/node-module-hooks`: `undefined`).
6. `syncBuiltinESMExports` visits builtins in Node's order: import `path` before `fs`, replace
   `fs.readFileSync`, give `path.join` a throwing getter, sync → `fs`'s binding already updated
   (`'mine'`); rifty visits in import order and leaves it stale.
7. Members absent in rifty: `isPreloading` (true during `-r` preloads,
   still true after a throwing `_preloadModules`), `globalPaths`/`_initPaths`,
   `_resolveLookupPaths` (Node's `_resolveFilename` calls a patched one), `prototype.load`
   (`this.filename ??=`, `this.paths ??=`, asserts `!this.loaded`); also `_debug`, `_findPath`,
   `_pathCache`, `_readPackage`, `_stat`, `findPackageJSON`.
8. Node's `_load` resolve cache (`parent.path` + request) skips a repeat patched
   `_resolveFilename`, and answers it with the first module even when another parent of the same
   directory has other `paths` (`m.paths` = `app/node_modules`, then `other/node_modules`: `app`,
   `app`; rifty `app`, `other`; PR #1059); `-r` preloads and the main entry go through `Module._load`.
9. Odd inputs to explicit calls, each a named gap in rifty: a parent `filename` that is a URL or
   number → `ERR_INVALID_ARG_TYPE` (a bare request with a URL `filename` aborts the process on a
   native assert); a `filename` behind a getter → Node reads it a path-dependent number of times
   (relative: the second read; `#` import: the third, `''` there → `MODULE_NOT_FOUND`); a patched
   `_resolveFilename` answering `42`/an object/a URL/`'node:fs'` → read as a path (`ENOENT`),
   `undefined`/`null` → `TypeError` (`toString`); answering `/x/a.ts?namespace=1` under a replaced
   `Module._extensions['.js']` → the hook gets that name, rifty reads the file first: `ENOENT`
   (`require('tsx/cjs/api').require('./a.ts', __filename)`, tsx 4.23.16); `M._cache.fs = {exports:'fake', loaded:true}` →
   `module.require('fs')` is `'fake'` (a file `require` too); `options.conditions: new
   Set(['custom'])` → the `custom` export; `_compile` on a plain object, or on a module made before
   `Module.prototype` was replaced → `ERR_INVALID_ARG_TYPE` (`mod` must be a Module). Already loud
   in rifty, Node otherwise: a bare request with no parent or a parent without `paths` →
   `MODULE_NOT_FOUND`; own `paths.filter` (Node ignores it); `_load(null)` → `TypeError`
   (`startsWith`), rifty `ERR_INVALID_ARG_TYPE`. Not detectable, so not a gap: a Proxy parent
   whose `get` trap answers `filename` differently per read (rifty reads its descriptor once).
10. `node -r ./p.cjs main.cjs` (PR #1059): a `Module.runMain` replaced by the preload starts the
   entry, called with 1 argument (rifty: not called); `module.parent` in the preload is Node's
   `internal/preload` module (rifty `undefined`; `Module._preloadModules` already builds that parent).
   `node -r '#own' e.cjs` in a package with that `imports` entry: Node exits 1 (`Cannot find module '#own'`),
   rifty loads it.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
