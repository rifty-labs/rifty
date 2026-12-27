---
area: runtime-js
status: draft
title: A package.json is read as it is now where Node keeps what it found, or did not, for the whole program
created: 2026-12-27
why: A program that writes or removes a package.json after a load looked there gets another module or format than in Node; a child without cross-origin isolation asks its owner again for each package.json that is not there.
sources: [https://github.com/rifty-labs/rifty/pull/1818]
code: [packages/runtime-js/src/module-loader/package-lookup.ts, packages/runtime-js/src/module-loader/resolver.ts]
---

## Context

Node v24.16.0 (`internal/modules/package_json_reader`) asks for each `package.json` once and keeps the answer to the end of the program, "none there" too; a broken one is asked for again. rifty keeps the text of one it found while the file is there (a `stat` each time), and never that there was none. `main` before #1818 the same, but for one row. Checked on all three, 2026-12-27.

After a first load that looked there, Node keeps its answer and rifty has the new one:

| Written or removed after the first load | Node | rifty |
|---|---|---|
| `none/package.json` with `main`, `none/index.js` required before | `index.js` | the `main` |
| the same file where a directory named `package.json` stood | `index.js` | the `main` |
| `package.json` removed, its `main` required before | the `main` | `index.js` |
| a directory put in its place | the `main` | `index.js` (before #1818 the `main`) |
| `{"type":"module"}` beside a `.js` loaded before; another `.js` there, or in a directory below | CommonJS | ES module |
| a package put into a `node_modules` that was there, after a failed `require` or `import` of it | not found | loads |
| a package put into a nearer `node_modules` that was there, after a `require` of the outer one | the outer one | the nearer one |
| a package's `package.json`, a `.js` of the package loaded before | not found | loads |
| `package.json` with `main` beside a `.js` that `require` or `import` loaded, or an extensionless file that `import` did; the directory required next, hooks or not | not found | the `main` |

The other way, a reading kept where Node has made none: a `package.json` changed or broken after a `.cjs`, `.mjs` or `.json` beside it was loaded, after `require.resolve`, a replaced `.js` handler or a filled `require.cache`: rifty has the first text, Node the new one.

`runtime.eval` runs each program in one realm: one that follows a change of a package's `main` or `type` has the first text, and `require('p')` the first file.

## Why it is not done

#1818 kept absences in three forms, and each time review found a place where rifty kept one Node had not asked for: the program then broke where `main` ran it as Node does. Keeping found files with no `stat` breaks the same way (a removed file still answers). rifty asks more than Node does and earlier: for twins, ahead of the `.js` handler, for a main before its `--import` modules, above a package with no file to load.

The price: `require('@babel/core')` 1,211 store calls, 607 with the memory, 1,733 before #1818; `import` 2,022, 1,089 and 3,156.

Parity `modules/package-json-memory` holds the places where Node has asked for nothing: a memory must keep it green.

## Where Node asks

Only these leave an answer behind:

- `require` of a `.js` or `.ts`: the default handler, for the nearest one to the file, up to `node_modules`. Not of `.cjs`, `.mjs`, `.json`, `.node`, another or no extension; not when a guest's handler took the file or `require.cache` had it; not `require.resolve`, `Module._resolveFilename`.
- `import` of a `.js`, `.ts` or extensionless file: the nearest one. Not of `.mjs`, `.cjs`, `.json`; not of a file read only for the names of a re-export.
- `require` or `require.resolve` of a bare name or `#name`: the nearest one to the asking file (`trySelf`, `imports`); then that of the package in each `node_modules` that is a directory, until a file is found, a package has `exports`, or its `main` names no file and it has no `index.js`. `import` of a bare name: the same, but the package's directory is asked for first, and the first one there ends the walk, its file there or not. An `import` that found no package asks as `require` does too, for its message. The directory rule holds for a target of `#name`, for `require` too.
- `require` of a directory: its own one. `import` of a directory asks for none.
- With `--import`, nothing for the main before those modules have run.

## Question

Can rifty ask in exactly these places (its own questions answered apart), or is the memory of worth only in a child whose store is another realm's, where the owner could answer a whole walk at once?
