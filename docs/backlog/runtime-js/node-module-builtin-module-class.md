---
area: runtime-js
status: draft
title: "What rifty's `Module` still answers unlike Node's"
created: 2026-11-18
why: "a file's `require` follows a replaced member of `Module` (ADR-0708); some members are absent, and a few answers of the present ones differ from Node 24.16.0"
sources: [docs/public/compat/modules.md, docs/adr/runtime-js/0708-a-replaced-member-of-module-sends-require-node-s-way.md]
code: [packages/runtime-js/src/builtins/module.ts, packages/runtime-js/src/module-loader/cjs-resolution.ts, packages/runtime-js/src/module-loader/module-binding.ts]
---

## Context

Node v24.16.0 readings (`runCase`/plain `node`, 2026-12-20 and 2026-12-27):

1. ES module text compiled over a file an `import()` holds as CommonJS (PR #1059): Node's ES module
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
2. `syncBuiltinESMExports` visits builtins in Node's order: import `path` before `fs`, replace
   `fs.readFileSync`, give `path.join` a throwing getter, sync → `fs`'s binding already updated
   (`'mine'`); rifty visits in import order and leaves it stale.
3. Absent: `_initPaths`, `_debug`, `_readPackage`, `_stat`, `findPackageJSON`. `globalPaths` is empty
   (Node: `$HOME/.node_modules`, `$HOME/.node_libraries`, `<prefix>/lib/node`).
4. A missing module two files down (`main.js` → `a.js` → `b.js` → `./nope`): Node's `requireStack` has
   `b.js`, `a.js`, `main.js`; rifty's has `b.js` alone, all three while a member is replaced.
5. `Module._resolveFilename('#none', module)` in a package without that `imports` entry:
   `ERR_PACKAGE_IMPORT_NOT_DEFINED`; rifty `MODULE_NOT_FOUND`.
6. Odd inputs: `_load(null)` → `TypeError` (`startsWith`), rifty `ERR_INVALID_ARG_TYPE`;
   `options.conditions` an array → `TypeError` (`conditions.has`), rifty takes it; a parent whose
   `filename` getter changes its answer, on a `#` request: Node reads it three times, rifty twice.
7. The main program under a replaced `_findPath`: Node asks it for the main's file (`(path, null, true)`)
   before it chooses between the loaders, so an answer `alt.mjs` starts that file in place of
   `main.mjs`; rifty asks it for a CommonJS main only. A `Module.runMain` a `-r` preload put in place
   starts behind the `--import` modules (Node: ahead of them).
8. A replaced `prototype.load` that loads nothing: Node leaves `module.loaded` `false` and `paths`
   absent; rifty's record has `true` and the paths. A replaced `_load` finds the module of an
   `import` in `Module._cache` already (Node); in rifty it is there once loaded. `module.exports` a
   wrapper assigns behind Node's `load`: the `import` still gives what the file exported, rifty the
   assigned value. The names a CommonJS file re-exports are read before it runs; rifty reads them
   behind the run for an `import()`, so a file that takes its own alias away loses them. A `_load`
   that loads nothing: Node's `import` gives `{}`, rifty what an earlier load of the file left.
9. `require` inside a CommonJS TypeScript file that `import` loaded: Node's goes past a replaced
   `_load`; rifty's by it.
10. `_findPath`'s default conditions changed in place (`conditions.add('x')`; a `Set` of the wrapper's
   own works) and a `_pathCache` entry a program writes: read by Node, not by rifty while no member
   is replaced (the conditions: never).
11. A path found on one way is not known on the other (Node: one `_pathCache`): `require.resolve('./a')`,
   then `.js` deleted from `require.extensions` and put back behind `.json`, then a wrapped `_load` →
   Node `a.js`, rifty `a.json`.
12. Under `registerHooks`: a `load` hook that throws for a re-exported file fails the `import` in Node;
   rifty skips the names and lets a replaced `_load` answer. A first hook registered inside a wrapper
   of `_load` that an `import` called: Node keeps the text it has read, rifty asks the hook.
   A file read for an `import` that did not run it (a re-export's names, a mock of `_load`), then
   edited and deleted from `require.cache`: Node's `require` reads it anew, rifty has the first text.
13. `_load(request, module)` without `isMain`: `_resolveFilename` gets `undefined`, rifty's `false`.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
