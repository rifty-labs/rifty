---
area: runtime-js
status: draft
title: The shared ES module loader resolves, shapes and reports several module forms unlike Node 24
created: 2026-12-07
why: with ES module files on in the isolate guest (ADR-0557, 2026-12-07) the loader's rows against live Node v24.16.0 show silent differences (a module loads or prints where Node throws or prints otherwise) and loud ones (a throw where Node loads, or Node's error with another text)
sources: ["PR #2195 review (closed, 2026-12-31)", packages/isolate-host/tests/esm-files-rows.ts, tools/node-parity-runner/cases/modules/extensionless-file-format.case.ts, packages/isolate-host/tests/require-esm.test.ts, docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/resolver.ts, packages/runtime-js/src/module-loader/interop.ts, packages/runtime-js/src/module-loader/esm-job-preparation.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

Measured 2026-12-07 on the isolate guest (`sandbox.exec(entry)`) vs `node <entry>` v24.16.0 over the
same files; each is a pinned row of `packages/isolate-host/tests/esm-files-rows.ts` (owner this item)
or of `require-esm.test.ts`. The loader is shared (`packages/runtime-js/src/module-loader`),
so the browser hosts carry the same code path — by source, not measured there. Compat: modules.md
"ES module resolution and shapes Node differs on".

Silent (a run Node fails or prints otherwise ends without a sign here):

- `import('./dir')` and `import('./m')` (no extension) load; Node: `ERR_UNSUPPORTED_DIR_IMPORT`,
  `ERR_MODULE_NOT_FOUND` — the resolver applies CommonJS file/directory probing to `import`.
- `Object.getOwnPropertyDescriptor(require('./m.mjs'), 'default')`: a getter; Node a value — `require(esm)`
  returns a plain object with getters, not the namespace (it prints as Node's since ADR-0663).
- `Object.keys(namespace of a CommonJS module)`: `default,module.exports,b,a,__esModule`; Node sorts
  (`__esModule,a,b,default,module.exports`). Same constructor as `builtin-esm-namespace-key-order`.
- `import * as j from './x.json' with { type: 'json' }`: keys `default` and each top-level key, so
  `import { k } from` a JSON file loads; Node: `default` only (a named import is a SyntaxError).
- `import` of a `.json` under a guest's `require.extensions['.json']` gives what the hook set; Node reads
  the file itself (PR #1059 delta review).
- `import.meta.main` in `node --input-type=module -e`: `false`; Node 24.16.0 `true` (same review;
  `loader.ts` `importNodeEvalModule`, its comment says otherwise).
- `"imports": { "#js": "foo/j" }` of a package without `exports`: `require('#js')` probes suffixes and
  loads `foo/j.js` (Node `MODULE_NOT_FOUND`: a mapped target is exact); a `#name` the map lacks is
  `MODULE_NOT_FOUND`, Node `ERR_PACKAGE_IMPORT_NOT_DEFINED` (PR #1059 review r3, 2026-12-23).
- `require` inside a CommonJS `.ts` that `import` loaded asks a registered `.ts` hook (so ts-node lowers an
  `enum` there); in Node that file has no `require.extensions` and its `.ts` are stripped (PR #1208 review).
- a CommonJS `.js` or `.cjs` file rewritten between `import`'s link and its evaluation runs the new text; Node the text it
  linked (PR #1208 review).
- `process.on('uncaughtException', (e, origin) => …)` for an ES module `.ts` main whose types are refused: origin
  `uncaughtException`; Node `unhandledRejection` (PR #1208 review).
- `import()` of a loaded URL looks for its file again: deleted, `ENOENT` or `ERR_MODULE_NOT_FOUND`; its symlink led elsewhere,
  the new file's module; Node the first instance, it keeps what a specifier resolved to in a file (2026-12-26, live
  Node v24.16.0, as the next ones; PR #1720 review).
- `x.js` imported by three URLs as CommonJS, then an ES module, then CommonJS again: the third gives the second's exports;
  Node the first's (`require.cache` still has it).
- `x.js` that ran as CommonJS, rewritten to ES module text that does not parse, by a new URL: the old exports; Node `SyntaxError`.
- a typeless `.ts` that failed under `import` and was mended: `require` runs the new text; Node repeats the failure.
- `import.meta.resolve('./x')` gives `./x.js` or `./x/index.js` where that file is, Node `./x` (a path is never looked up);
  `pkg/x` and `pkg/` of a package without `exports` too, `pkg/` its `main`. The URL of a missing path is
  made of the path: `./a%2Bb.js` gives `a+b.js`, `./a//b.js` `a/b.js`, `./a.js?` `a.js` (2026-12-28, review of PR #1962).
- `import.meta.resolve('./x.js')` of a file resolved before and deleted since: `ENOENT`; Node its URL (PR #1962 review).
- `import 'p/x.js'` where the nearest `node_modules/p` lacks the file and an outer one has it: the outer one; Node stops at
  the nearest, `ERR_MODULE_NOT_FOUND` (the same review; `main` too).
- `"#dep": "p/private"` that `p` does not export, or a `p` whose `main` is missing: the text says `imported from` the asking
  file; Node names the `package.json` (the same review).
- `module.findPackageJSON`: `file:./x` goes by the base, Node by the root; `%2F` in a path is `ERR_INVALID_FILE_URL_PATH`, Node
  `ERR_INVALID_MODULE_SPECIFIER` (the same review).
- `import(import.meta.filename)` or `import.meta.resolve` of it in a file whose path has `#`, `?` or `%` names the file, as
  the entry's path does; Node reads a URL.
- a `resolve` hook's URL that ends in a bare `?` or `#` is the one without it; Node: another instance.
- a CommonJS file that threw under a static `import` runs again on `import()` of the same URL; Node keeps the failure.
- `import.meta.main` of a main with top-level `await` that a `-r` preload `require`d (`ERR_REQUIRE_ASYNC_MODULE`,
  caught) or is still importing: `true`; Node keeps the preload's job, `false` (2026-12-26, live Node v24.16.0).
- a CommonJS `.ts`/`.cts` that `import` loaded, and every file below it, `require`s through Node's ES module loader: no
  `require.cache`, `.extensions` or `.main`, `module.parent` undefined, `module.children` empty, `Require stack` of one
  file. Here it is the ordinary `require`: `a.cts` that requires `b.cjs` that misses gives `[b.cjs, a.cts]`, Node `[b.cjs]`
  (2026-12-27, live Node v24.16.0; review of PR #1820).
- a `.cts` file that `import` loaded names its frames by path; Node by `file://` URL (a `.cjs` one: path, both).
- a nameless function inside an `export default` expression (`[() => {}]`, `(0, () => {})`) reads `__slots.default` in
  its frames, Node no name; in `{ plugins: [() => {}] }` `__slots.default.plugins`, Node `Array.plugins`.
- a CommonJS file whose names were read but which never ran (`import { nope } from './b.cjs'` failed; `if (prod)
  module.exports = require('./b.cjs')`) keeps those names until its own text changes. Node keeps them in `require.cache`, so
  `delete require.cache[…]` drops them: the link failed, a file `./b.cjs` re-exports is edited, both entries are deleted,
  `import('./b.cjs?2')` has the old names here and the new ones in Node; under a hook also when `./b.cjs` itself is
  edited. The reverse with `require.extensions['.x']` registered between two imports. Under a hook, after an error or in a
  `require` cycle, a re-export may ask `load` once more or once less.
  Nor is `delete require.cache[…]` of such a file seen: the `require` after it makes a module with a parent in Node, here
  `module.parent` stays undefined and `Require stack` ends at the file (review of PR #1820).
  Root: Node puts a module in `require.cache` as it reads the names, before it runs, and keeps names and text on it; here
  such a file is not in `require.cache` and its names live beside it (`namesAhead`, `cjs-interop-authority.ts`; under
  hooks its text in `readAhead`, `hooked-loading.ts`). Until the module itself is there, more cases of this kind will turn
  up; `pnpm test:cjs-graphs` finds them (PR #1718 against main before it: about 1 graph in 1 500 without hooks and 6 with
  them lost, 580 and 560 gained).
- a CommonJS `.ts`/`.cts` with `export type` read ahead by a re-export not taken, `string` changed to `number` while `require`
  runs it, then back: `import { old }` works; Node `SyntaxError` (review of PR #1718).
- a guest's getter on `require.cache[id]` while an `import` reads a file that re-exports `id`, under a hook; then the getter is
  gone, the file edited, evicted and loaded: the names of the old text; Node the new ones (review of PR #1718).
- `require('./b.cjs')`, `delete require.cache[…]` of it, then `import('./a.cjs')` whose text is `module.exports =
  require('./b.cjs')`: `b.cjs` runs again, its values; Node does not run it, the default is `{}` and each name `undefined`
  (2026-12-27, live Node v24.16.0; `main` too).
- `import` of a `pkg/sub.js` the nearest `pkg` lacks goes on to a copy in a `node_modules` above and loads it; Node
  `ERR_MODULE_NOT_FOUND` (this and the next three: random programs against live Node v24.16.0, PR #1818, 2026-12-27; `main` too).
- `createRequire('/dir')` of a directory, no slash at the end: looks in it; Node takes it for a file's name, looks beside it.
- a link put where a directory was whose files were loaded: the link is followed; Node keeps the real path it knew (`toRealPath`).
- `Object.keys(ns)` while an export of `ns` has not run: its names; Node `ReferenceError: Cannot access 'b' before
  initialization` (2026-12-28, live Node v24.16.0; `main` too).
- `y.mjs`: `import { x } from './bar.mjs'; export { x }`, where `bar.mjs` has `export *` of `x.mjs` and of `y.mjs`: loads; Node
  `SyntaxError: Detected cycle while resolving name 'x' in './bar.mjs'` (random module graphs against live Node v24.16.0, review of
  `linked-exports.ts`, 2026-12-28; `main` too). In a circle of `export *` a disputed name may be in a namespace that has it not in
  Node, or the reverse: V8 fills a table only where a namespace is asked for, here each module's is filled. Of 4 900 random
  graphs with circles 16 differ from Node in names, values or whether the load is refused, 70 more in the name or file the error
  tells; of 4 900 without, none.
- `await using r = …; export { r }`: disposed when the module ends; V8 leaves an exported one undisposed (same day).
- under hooks, a loaded file that a directory has replaced asks from inside that directory; Node beside it (without hooks as Node).

Loud (throws where Node loads, or Node's error under another text):

- `import()` of an ES module that does not parse: `ModuleLoadError` (`SYNTAX_ERROR`, `Failed to parse ESM source for …`); Node
  `SyntaxError` (2026-12-29, live Node v24.16.0; `main` too).
- a file without a package `"type"` that runs as an ES module main and is `require`d back in its cycle or by
  itself (`createRequire(import.meta.url)`): `ERR_REQUIRE_CYCLE_MODULE`; Node answers from the main's record in
  `require.cache`. `.js` and `.ts` alike (PR #1208 review).
- an `import` miss a registered hook's extension would find has no `Did you mean to import "./x.ts"?` line
  (PR #1208 review).
- a `.mts` that `import`s a `.cts` that `require`s it back: `ERR_REQUIRE_CYCLE_MODULE`, as Node
  answers for `.mjs` and `.cjs`; for these two Node gives the unfinished module (PR #1208 review).
- a hook that leaves types in the text of an ES module main: other error text than Node's (PR #1208 review).
- an `import` specifier Node refuses as malformed (`ERR_INVALID_MODULE_SPECIFIER`) or a file URL with a trailing
  slash (`ERR_UNSUPPORTED_DIR_IMPORT`): `ERR_MODULE_NOT_FOUND` (PR #1208 review).
- a replaced `Module.prototype._compile` is not called for a main with ES module syntax and no `"type"` without a
  `require.extensions` hook; a replaced `Module._load` for no main.
- `node esm.txt` (`.md`, `.sql`, `.prompt`), ES module syntax, no hook: exit 0, nothing runs; Node
  `ERR_UNKNOWN_FILE_EXTENSION` (2026-12-26).
- a `-r` preload importing `commonjs/esm` (`"type": "commonjs"`, no extension), then a `.js` hook, then that file as
  the main: the cycle error comes before the hook; Node calls it, `ERR_REQUIRE_ESM_RACE_CONDITION`.
- `import()` evaluates on the fifth turn of the promise jobs, as Node for a module without static imports; Node adds two
  turns per level of them, so a `require` of such a module in turns 3 and 4 runs it, Node
  `ERR_REQUIRE_ESM_RACE_CONDITION`. An `import()` of a loaded
  module settles a turn early, of a CommonJS or builtin one not loaded yet four; from an ES module each three more
  (2026-12-27, live Node v24.16.0).
  Silent through it: `node -r ./hook.cjs main.js`, the hook's `.js` handler calls the default one, then starts
  `import('./plugin.mjs')` without waiting, `main.js` an ES module with more levels of static imports than the plugin: the
  main's body runs before the plugin. Started before the default one (`first*.cjs`): a plugin with more levels than the main runs before it
  (`pnpm -s test:parity repro docs/backlog/runtime-js/reference/esm-import-turns-preload-plugin`, main `7b613412fa`,
  Node v24.16.0, 2026-12-31):

      -r ./hook.cjs with-dep.js    Node  hook plugin dep consumer true         rifty  hook dep consumer false plugin
      -r ./hook.cjs with-deep.js   Node  hook plugin dep deep consumer true    rifty  hook dep deep consumer false plugin
      -r ./hook1.cjs with-deep.js  Node  hook plugin-dep plugin dep deep consumer true    rifty  hook dep deep consumer false plugin-dep plugin
      -r ./hook1.cjs with-dep.js   both  hook dep consumer false plugin-dep plugin   (hook1's plugin has a static import too)
      -r ./first1.cjs leaf.js      Node  hook consumer false plugin-dep plugin    rifty  hook plugin-dep plugin consumer true
      -r ./first.cjs with-dep.js   both  hook plugin dep consumer true
      -r ./hook.cjs leaf.js        both  hook consumer false plugin   (no static import)
      -r ./hook.cjs cjs-main.js    both  hook hook dep consumer false plugin
      -r ./flag.cjs main.mjs       both  dep consumer false fs ns     (preload's import('node:fs') sets the flag)

  Node's turn (PR #2195 review, from Node's `ModuleJob`): an `import()` instantiates after one async step per module
  of its graph (CommonJS and builtin ones too), imports in parallel, so on turn 4 + 2·h (h: depth of its static
  imports), evaluates a turn later; here an ES module's 4 and 5 for any h. Not fixed: graded S4 (the program
  races an `import()` it did not wait for). Closed PR #2195 replaced the fixed turns
  by that walk for an `import()`'s graph alone: the hook case above and the `require` race as Node, but of the small programs compared 96 of 1 655 and, in a second set, 25 of 59
  ordered as Node on main and no longer did (Chromium; the parity runner the same), five classes: the last
  program above (the PR: `consumer true`); a fallback `import()` after `require` refused a top-level `await`; a second
  `import()` over a dependency still in flight; `import()`s after a sibling's failed one; a missing export name
  beside another `import()` — each settles in another order. A prototype that counts turns the same way for CommonJS,
  builtin and loaded modules, with an "instantiated" state on the module, mended the 96 and 24 of the 25 (the missing
  name stays), but put 4 others of the 1 655 out of Node's order (two `import()`s of one CommonJS or builtin module; an
  `import()` of a module over one still in its top-level `await`) and turned one existing parity case red, at +18 % for
  300 `import()`s over a loaded graph of 1 000 modules (the PR itself +41 %);
  measured in the parity runner only, not in Chromium (PR #2195 review).
- `import(x)`, then `import()` of a module over `x`, `x` failing after its top-level `await`: the second is told first; Node
  in the order of the calls (same measurement).
- a CommonJS main imported by its own hook and by itself: the two `import()`s settle in the reverse order (PR #1708 review).
- a replaced `Module.prototype._compile` gets no text the stripper refuses (an `enum`) for a CommonJS `.ts`/`.cts` main or a
  typeless `.ts`: the refusal comes first; Node calls it with the file as written. A `require.extensions` hook does
  get it (PR #1208 review).
- `_compile` gets a CommonJS `.ts`/`.cts` text without its BOM and any text without its `#!` line; Node keeps both (PR #1208,
  #1720 reviews).
- `import(f)` in the tick of `Module.runMain(f)`, `f` a typeless `.ts` with ES module syntax: an empty namespace; Node the
  module's (`.js` as Node) (PR #1208 review).
- `require` of an ES module `.ts` that imports a name from a CommonJS `.ts` with an `import type`: works; Node `SyntaxError`, the
  lexer refuses that text (PR #1208 review).
- `import` of a dotfile named exactly `.ts`/`.mts`: stripped; Node: no extension, JavaScript (PR #1208 review).
- a query, hash or `%` behind a package's name (`pkg/m.mjs?q`, `pkg/%6d.mjs`, `#own/m.mjs?q`) or in a target of `exports` or
  `imports` (`"#x": "./m.mjs?q"`): not found; Node loads it, one instance per URL (2026-12-26; left out of ADR-0686 for the
  loader's size, 500 bytes gzip).
- an ES module that `require` refused in a cycle, then `import`ed: `ERR_REQUIRE_CYCLE_MODULE`; Node loads it.
- an ES module with a top-level `await` that `require` refused, `import()`ed, then `require`d in the same turn:
  `ERR_REQUIRE_ESM_RACE_CONDITION`; Node `ERR_REQUIRE_ASYNC_MODULE` again (PR #1720 review, 2026-12-27; `main` too).
- `node f.mjs` whose preload caught `require('./f.mjs')`'s refusal, then rewrote the file: the new text runs, without
  hooks; Node runs the text it has read (same review; `main` too).
- `format: 'commonjs'` a load hook gives a `data:` URL: the text runs; Node `MODULE_NOT_FOUND` (PR #2027 review).
- Under load hooks a module whose link failed keeps its text: the next `import()` of the URL fails again; Node asks the
  hooks once more and takes a mended source (same review; a file too).
- `require.resolve(x, { paths })` and `require(x)` keep their answers apart: with a relative `NODE_PATH` and a `chdir`
  between them the second looks anew; Node gives the first answer (same review).
- `%00` in a specifier: `ERR_MODULE_NOT_FOUND`; Node `ERR_INVALID_ARG_VALUE`.
- `import` of a `.js` whose hook compiles it to ES module text: `ERR_REQUIRE_CYCLE_MODULE` as in Node, but
  the text's body has run by then (Node: not run) (PR #1059 review).
- `exports` targets, silent where a file loads (PR #1387 review, 2026-12-24, parity runner, installed package and own name
  alike; installed: same before that PR): `"ok.js"` (no `./`), `"../up.js"`, `"./node_modules/x.js"` load (Node
  `ERR_INVALID_PACKAGE_TARGET`); `["bad","./ok.js"]` and `"./a%20b.js"` are `MODULE_NOT_FOUND` (Node
  loads `ok.js`, `a b.js`); `{"node-addons":…,"default":…}` takes `default` (Node `node-addons`);
  `exports: false` refuses (Node: as absent, so a package's own name is the installed copy).
  A request is not checked either: `pkg/./x.js` and `pkg/x.js/` through `"./*": "./*"` load, and
  `#x/` through `"#*"` (Node `ERR_INVALID_MODULE_SPECIFIER`, for `pkg/x.js/` a miss, by `import` `ERR_UNSUPPORTED_DIR_IMPORT`); `pkg/a%20b.js` is not decoded; `$&` or `$$`
  in the text `*` stands for is rewritten by `String.replace` (`substituteStar`): a miss. `resolver.ts` `resolveExported`, `resolver-profile.ts`.
- a `package.json` that is not JSON and Node reads its own way (2026-12-27), read plainly here. A fault inside a nested
  block other than a trailing comma or a hole (`{oops}`, a comment, `"a" "b"`, `"a":}`) costs Node the later members, a
  `"type"` among them, or the whole file; `{"scripts":"a":"b"},"type":"module"}` and `{}{}` it takes; a key written with an
  escape (`"\u0074ype"`) is not that key; of a key given twice each reading counts (`{"name":null,"name":"app"}` is
  refused, the first `main` stands); `"\ud800"` in `name` is refused; `"exports":"{x"` is a `SyntaxError`.
- under hooks, `import { transform }` through a CommonJS file that re-exports a native package without a WASM twin:
  `SyntaxError` of a missing export, not the gap's name. Idea: keep the gap, name it only where an absent name is asked for.
- `require(__filename)` and `createRequire(f)(f)` in a `.cjs` beside a broken `package.json`: load; Node
  `ERR_INVALID_PACKAGE_CONFIG`. `require('#x')` whose target is a package with a broken one: no ` while importing …` end.
- an ES module main `.ts` of no stated type beside broken `exports`: runs; Node: their `SyntaxError`.
- a `package.json` the program itself writes, changes or removes after a load looked there: `package-json-kept-as-node`.
- a module that has called `require` keeps that it had no `package.json` where Node does not (reviews, 2026-12-27): it asked for a
  builtin rifty has not (`trace_events`); a patched `Module.prototype.require`, `Module._load` or `_resolveFilename` answered; or
  Node had read a `package.json` there before it was removed and written again. The one written later is not seen. A getter on
  `module.filename` runs for `require` of a builtin too.
- `Module.prototype.require` replaced by one that calls `Module._load`, then put back: a module it loaded ends Node's cache of found
  files (`statCache`) for the rest of the main's body; here it stays on (PR review, 2026-12-27).
- `node -r ./x.js main.js` where `x.js` registers hooks: the main's own `require('./x.js')` does not ask them; Node asks (2026-12-27).
- a `#name` with no `imports` entry, or blocked by `null`: `MODULE_NOT_FOUND`; Node
  `ERR_PACKAGE_IMPORT_NOT_DEFINED` (`require` in a package without `imports`: `MODULE_NOT_FOUND` too).
- the `imported from …` end of `ERR_PACKAGE_PATH_NOT_EXPORTED` (PR #1393 review, 2026-12-24): absent for a
  `require('#x')` whose `imports` target is a closed subpath of an installed package (Node: the asking
  `package.json`); for the package's own closed subpath, `node -r app/x` says `<cwd>` (Node `<cwd>/`),
  `Module._preloadModules` and a parent whose `filename` is a directory say `<dir>/[module]` (Node `<cwd>/`,
  that `filename`): `module-binding.ts` `resolveModuleFilename`; `import.meta.resolve(x, parentUrl)` says the
  parent's directory (Node: its file); `createRequire('/a/../b.js')` is not normalized.
- texts: missing named export
  (absolute path, `(imported by …)`), named import the CJS lexer does not see (rifty's generic
  missing-export text instead of Node's CommonJS hint), `ERR_REQUIRE_ASYNC_MODULE` (path instead of
  Node's `Use import() instead…` text), `ERR_UNKNOWN_BUILTIN_MODULE` (`import('node:nope')`, `'node:fs?x'`) is `MODULE_NOT_FOUND`,
  `ERR_UNSUPPORTED_ESM_URL_SCHEME` (`import('nope:x')`, `'https://…'`; without hooks) is `ERR_MODULE_NOT_FOUND: Cannot find package …`,
  `ERR_REQUIRE_CYCLE_MODULE` (no `(from <parent>) A cycle
  involving require(esm) is not allowed…` tail).
- `import('http://…')` that the browser runs, not the loader (2026-12-27, #1776, no-COI toolchain, Chromium 148): in an indirect
  `eval`, in `vm.runInThisContext`'s text and in `runtime.eval`'s own text it loads the module. The request leaves for the
  network, and to the page's origin it carries the page's cookies, `HttpOnly` ones too. Node v24.16.0 requests nothing:
  `ERR_UNSUPPORTED_ESM_URL_SCHEME` (`eval`, `node -e`), `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING` (`vm` without
  `importModuleDynamically`). In a module and in `new Function` the loader has it: the line above, or a loud refusal.
- an extensionless ESM-syntax file under `"type": "commonjs"`, `import` first (PR #971 review r2,
  2026-12-20; parity `modules/extensionless-two-routes` cells `commonjs esm si`/`di`, pinned): rifty
  runs the ES module once, the import fails `ERR_REQUIRE_CYCLE_MODULE`, a later
  `require` loads it; Node runs nothing, both fail
  `ERR_REQUIRE_CYCLE_MODULE` (its CommonJS loader detects ESM and require()s the file mid-import).
- a CommonJS `node cli.foo` whose code (or another CommonJS module) runs `import('./cli.foo')`:
  loads (the main's CommonJS import job answers first);
  Node `ERR_UNKNOWN_FILE_EXTENSION`. An ES module's `import()` of it throws as in Node.
- a same-realm `worker_threads.Worker` fallback (`worker_threads.ts` `.import(script)`) takes the
  file by `import`'s rule, Node by the entry's: `w.foo` holding CommonJS plus an `import(` line is
  `ERR_UNKNOWN_FILE_EXTENSION` (Node runs it as CommonJS; reviewer's run, not reproduced here).
- `import` / `node <file>` of a dotfile named `.wasm` (Node: no extension, `"type"`'s rule):
  `NotImplementedError('module-loader.wasm-import')` (`detectKind` tests the suffix, not Node's
  `extname`); pre-existing as `wasm-import-gap.ts`.

None blocks the PR's carriers (office `.mjs` programs, pdfkit 0.21.0, pdfmake 0.3.16, nanoid 5).

## Next

Owner runtime-js. Each item: its pinned row turns red when fixed (move the pin to Node). Silent ones
first; trigger: a package or program that relies on extensionless `import` failing, on
`require(esm)`'s printed shape, or on namespace key order.
