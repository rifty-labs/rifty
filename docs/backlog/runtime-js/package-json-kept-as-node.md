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

Node v24.16.0 (`internal/modules/package_json_reader`) asks for each `package.json` once, by its path as spelled, and keeps the answer to the end of the program, "none there" too; a broken one is asked for again. rifty does so since #2166 in one place (`package-scope.ts` `readPackageJson`), its own looks apart, but not always where Node does: the three classes below. That there was none only `require` keeps: on the way to the asking package and for the `type` of a `.js` (parity `modules/package-json-kept`, `modules/require-package-json-later`). Checked against live Node, 2026-12-31.

Left: a directory a request names, a package in a `node_modules` and `import` keep no miss. After a first load that looked there, Node keeps its answer and rifty has the new one:

| Written or removed after the first load | Node | rifty |
|---|---|---|
| a package put into a `node_modules` that was there, after a failed `require` or `import` of it | not found | loads |
| a package put into a nearer `node_modules` that was there, after a `require` of the outer one | the outer one | the nearer one |
| `package.json` with `main` beside an extensionless file that `import` loaded; the directory required next, hooks or not | not found | the `main` |

The other way, a reading kept where Node has made none: a `package.json` changed or broken after a `.cjs`, `.mjs` or `.json` beside it was loaded, after `require.resolve`, a replaced `.js` handler or a filled `require.cache`: rifty has the first text, Node the new one.

Three classes where #2166 runs another module, silently, and `main` before it answered as Node (its random sequences and three reviews, 2026-12-31). None needs a broken `package.json`.

- One directory asked for by two spellings, a symlink or `/../`, its `package.json` written in between. Node keeps answers apart from files. `Module._pathCache`, hooks or not: `require.resolve('me', { paths: [dir] })` by the first path, `dir/package.json` with `name` `me` and `exports` written, the same by the second, `require('me')` in `dir`; Node: the module's own file, rifty: the installed `me`. `relativeResolveCache`, with hooks and `/../`: rifty's is by the directory normalized, Node's as spelled. Both closed by about four lines (`require-resolve.ts` asks `_pathCache`, `cjs.ts` takes `module.path` as spelled), not taken.
- `import` that Node refuses. Of a directory with a `package.json` and no `index.js`: rifty refuses too, but has read and kept the file. Not where the process runs in the importing module's directory: there Node reads it as well, for the hint in its error. Of a directory with an `index.js`, or of a file without its extension: rifty loads it, and the load keeps what it found or did not. Closed for the last two only by a refusal like Node's.
- A parse gone stale kept as the first read: rifty read the file for itself (beside a `.cjs` or `.json`, `require.resolve`), the program rewrote it, the first read Node makes takes the old text; seen once the file is removed. Closed by reading the file anew for Node's read: 5,043 store calls for `require('express')`, not 4,973 (6,024 before #2166).

`runtime.eval` runs each program in one realm: one that follows a change of a package's `main` or `type` has the first text, and `require('p')` the first file.

## Why it is not done

#1818 tried wider memories in three forms, and each time review found a place where rifty kept one Node had not asked for: the program then broke where `main` ran it as Node does. #1791 tried all ~90 ways to ask (branch `package-json-memory-full`, commit `87c505f16afb62928f6a9c2957505e185e1bbd11`, parity `package-json-asked`): 15 % more lookups saved, a dozen programs broken on the way. Keeping found files with no `stat` breaks the same way (a removed file still answers), and so does taking any loaded file for a file without a look (parity `modules/package-json-written`, `file-to-directory`). rifty asks more than Node does and earlier: for twins, ahead of the `.js` handler, for a main before its `--import` modules, above a package with no file to load.

The price: `require('@babel/core')` 882 store calls, `import` of it 1,550; with the widest memory of #1818 (on a `main` before #1791) 607 and 1,089. Reading a `package.json` with no `stat` before it saves 1 % of them (874 and 1,529): not worth its code.

Parity `modules/package-json-memory` holds the places where Node has asked for nothing: a memory must keep it green.

## Where Node asks

Only these leave an answer behind:

- `require` of a `.js` or `.ts`: the default handler, for the nearest one to the file, up to `node_modules`. Not of `.cjs`, `.mjs`, `.json`, `.node`, another or no extension; not when a guest's handler took the file or `require.cache` had it; not `require.resolve`, `Module._resolveFilename`.
- `import` of a `.js`, `.ts` or extensionless file: the nearest one. Not of `.mjs`, `.cjs`, `.json`; not of a file read only for the names of a re-export.
- `require` or `require.resolve` of a bare name or `#name`: the nearest one to the asking file (`trySelf`, `imports`); then that of the package in each `node_modules` that is a directory, until a file is found, a package has `exports`, or its `main` names no file and it has no `index.js`. `import` of a bare name: the same, but the package's directory is asked for first, and the first one there ends the walk, its file there or not. An `import` that found no package asks as `require` does too, for its message. The directory rule holds for a target of `#name`, for `require` too.
- `require` of a directory: its own one. `import` of a directory asks for none, but its error's hint does, from the cwd.
- With `--import`, nothing for the main before those modules have run.

## Question

Can rifty ask in exactly these places (its own questions answered apart), or is the memory of worth only in a child whose store is another realm's, where the owner could answer a whole walk at once?
