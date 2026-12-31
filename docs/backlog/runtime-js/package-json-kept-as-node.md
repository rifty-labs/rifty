---
area: runtime-js
status: draft
title: A package.json is read as it is now where Node keeps what it found, or did not, for the whole program
created: 2026-12-27
why: A program that writes or removes a package.json after a load looked there gets another module or format than in Node; a child without cross-origin isolation asks its owner again for most package.json files that are not there.
sources: [https://github.com/rifty-labs/rifty/pull/1818, https://github.com/rifty-labs/rifty/pull/1791]
code: [packages/runtime-js/src/module-loader/resolver.ts]
---

## Context

Node v24.16.0 (`internal/modules/package_json_reader`) asks for each `package.json` once and keeps the answer to the end of the program, "none there" too; a broken one is asked for again. rifty keeps the text of one it found while the file is there (a `stat` each time). That there was none it keeps in one place (#1791): on the way from a module that calls its own `require` (or `require.resolve` with no options) for a file or a package, not a builtin, to its package (parity `modules/package-json-kept`). Checked against live Node, 2026-12-27.

After a first load that looked there, Node keeps its answer and rifty has the new one:

| Written or removed after the first load | Node | rifty |
|---|---|---|
| `none/package.json` with `main`, `none/index.js` required before | `index.js` | the `main` |
| the same file where a directory named `package.json` stood | `index.js` | the `main` |
| `package.json` removed, its `main` required before | the `main` | `index.js` |
| `{"type":"module"}` beside a `.js` loaded before that required nothing but builtins; another `.js` there, or in a directory below | CommonJS | ES module |
| a package put into a `node_modules` that was there, after a failed `require` or `import` of it | not found | loads |
| a package put into a nearer `node_modules` that was there, after a `require` of the outer one | the outer one | the nearer one |
| a package's `package.json`, a `.js` of the package loaded before | not found | loads |
| `package.json` with `main` beside a `.js` that `require` or `import` loaded, or an extensionless file that `import` did; the directory required next, hooks or not | not found | the `main` |

A miss rifty forgets (2026-12-31, main `7b613412fa`, Node v24.16.0;
`pnpm -s test:parity repro docs/backlog/runtime-js/reference/package-json-written-after-first-request`): `sub/x.cjs`
asks first, then writes `sub/package.json` (`name` `me`, `exports` `./b.cjs`), then `require('me')`:

| First request in `sub/x.cjs` | Node | rifty |
|---|---|---|
| `require('#a')` (`#a` in the parent's `imports`) | installed `me` | `sub/b.cjs`, silently |
| `require.resolve('a', { paths: [__dirname] })` | installed `me` | `sub/b.cjs`, silently |
| `require(__filename)` | installed `me` | `sub/b.cjs`, silently |
| `require.resolve('#a')`, `require.resolve(__filename)`, `require.resolve('a', {})`, `module.require('../a.cjs')`, `Module._load`, `Module._resolveFilename`, `import('a')`, `import('#a')` | installed `me` | `sub/b.cjs`, silently |
| `require('#a')`, then `{"type":"module"}` written, `require('./y.js')` | CommonJS | `ReferenceError` |
| `require.resolve('a', {})` (or `{ paths }`), `module.require('../a.cjs')`, `Module._load('../a.cjs', module)` or `Module._resolveFilename('a', module)`, then `require('../a.cjs')` | installed `me` | `sub/b.cjs`, silently |
| `require('../a.cjs')`, `require.resolve('a')`, also after `#a`, `__filename` or `import('a')` | installed `me` | installed `me` |
| none | `sub/b.cjs` | `sub/b.cjs` |

A neighbour by another cause (`esm-edit.case.ts` beside it, same day; by code reading, text that parses as neither counts
as CommonJS, and the CommonJS module loaded before answers): a typeless `x.js` loaded as CommonJS by
`import('./x.js?1')`, rewritten to `export default {`, by `?2`, mended, by `?2` and `?3`: Node
`ran 1 | SyntaxError | ran 2 | ran 2`, rifty `ran 1 | ran 1 | ran 1 | ran 2`, silently (an ES module first: the failure
comes, as `ModuleLoadError`); bullet "`x.js` that ran as CommonJS…" of `esm-loader-node-divergences`.

Not fixed: graded S3 (the program writes a `package.json` into a running module's directory). Closed #2166 and a
second, narrower branch kept the miss after `#a`, `paths` and `__filename` (rows `imports`, `resolve-paths`, `self`, `type`
of the repro as Node), but in random request sequences against Node (186 258 steps, with and without hooks, parity
runner) each lost answers `main` gave as Node: #2166 9 steps, the second 108 (it mended 1 155). A whole
fix needs Node's resolver memory: misses by the path as spelled, a parse found before the file was removed.

The other way, a reading kept where Node has made none: a `package.json` changed or broken after a `.cjs`, `.mjs` or `.json` beside it was loaded, after `require.resolve`, a replaced `.js` handler or a filled `require.cache`: rifty has the first text, Node the new one.

`runtime.eval` runs each program in one realm: one that follows a change of a package's `main` or `type` has the first text, and `require('p')` the first file.

## Why it is not done

#1818 tried wider memories in three forms, and each time review found a place where rifty kept one Node had not asked for: the program then broke where `main` ran it as Node does. #1791 tried all ~90 ways to ask (branch `package-json-memory-full`, commit `87c505f16afb62928f6a9c2957505e185e1bbd11`, parity `package-json-asked`): 15 % more lookups saved, a dozen programs broken on the way. Keeping found files with no `stat` breaks the same way (a removed file still answers), and so does taking any loaded file for a file without a look (parity `modules/package-json-written`, `file-to-directory`). rifty asks more than Node does and earlier: for twins, ahead of the `.js` handler, for a main before its `--import` modules, above a package with no file to load.

The price: `require('@babel/core')` 882 store calls, `import` of it 1,550; with the widest memory of #1818 (on a `main` before #1791) 607 and 1,089. Reading a `package.json` with no `stat` before it saves 1 % of them (874 and 1,529): not worth its code.

Parity `modules/package-json-memory` holds the places where Node has asked for nothing: a memory must keep it green.

## Where Node asks

Only these leave an answer behind:

- `require` of a `.js` or `.ts`: the default handler, for the nearest one to the file, up to `node_modules`. Not of `.cjs`, `.mjs`, `.json`, `.node`, another or no extension; not when a guest's handler took the file or `require.cache` had it; not `require.resolve`, `Module._resolveFilename`.
- `import` of a `.js`, `.ts` or extensionless file: the nearest one. Not of `.mjs`, `.cjs`, `.json`; not of a file read only for the names of a re-export.
- `require` or `require.resolve` of anything but a builtin, a path too: the nearest one to the asking file (`trySelf`, `imports`); of a bare name then that of the package in each `node_modules` that is a directory, until a file is found, a package has `exports`, or its `main` names no file and it has no `index.js`. `import` of a bare name: the same, but the package's directory is asked for first, and the first one there ends the walk, its file there or not. An `import` that found no package asks as `require` does too, for its message. The directory rule holds for a target of `#name`, for `require` too.
- `require` of a directory: its own one. `import` of a directory asks for none.
- With `--import`, nothing for the main before those modules have run.

## Question

Can rifty ask in exactly these places (its own questions answered apart), or is the memory of worth only in a child whose store is another realm's, where the owner could answer a whole walk at once?
