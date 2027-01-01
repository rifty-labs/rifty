---
area: runtime-js
status: draft
title: "`node --import <pre> <dir>`: a directory whose `package.json` is broken, or whose `main` names no file, is refused after the preloads, with another error"
created: 2027-01-01
why: "Node ends the start before the `--import` modules with `ERR_INVALID_PACKAGE_CONFIG` or `MODULE_NOT_FOUND`; rifty runs them, then says `ERR_UNSUPPORTED_DIR_IMPORT`, and a preload's `uncaughtException` listener can make that exit 0"
sources: [PR-2266, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/module-loader/resolver.ts, packages/runtime-js/src/module-loader/not-found-errors.ts]
---

## Context

Audit B24 (S4), PR #2266, 2027-01-01, Node v24.16.0 against main `92dbdeac68`. Known cases, not a full list. Probes and their
output: `reference/directory-main-before-preloads/`.

1. **Broken `package.json`.** `findMain` (`node-entry.ts`) drops every error of the search and imports the directory after the
   preloads.

   | `node --import ./pre.mjs <dir>` | Node | rifty |
   | --- | --- | --- |
   | `package.json` is `{` | `ERR_INVALID_PACKAGE_CONFIG`, no preload ran | preload, `ERR_UNSUPPORTED_DIR_IMPORT` |
   | the same, the preload listens to `uncaughtException` | exit 1, no preload ran | the listener gets it, exit 0 |
   | `exports` is `{"a":tru}` | `SyntaxError`, no preload ran | preload, `ERR_UNSUPPORTED_DIR_IMPORT` |
   | `main` is `./sub/app.js`, `sub/package.json` is `{` | preload, `ERR_INVALID_PACKAGE_CONFIG` | preload, `ERR_UNSUPPORTED_DIR_IMPORT` |
   | the preload writes `{` to a whole `sub/package.json` | preload, `ERR_INVALID_PACKAGE_CONFIG` | preload, the program runs |

   Parity `modules/directory-entry-package-config` declares these rows; it reds when one is repaired or another differs.
2. **`main` names no file, no `index`.** Node: `MODULE_NOT_FOUND`, "Cannot find module '<dir>/missing.js'. Please verify that the
   package.json has a valid "main" entry", with `path` and `requestPath`, before the `--import` modules. rifty: after them,
   `ERR_UNSUPPORTED_DIR_IMPORT`. Without `--import`, `node <dir>` and `require('./dir')` name the directory or the request, without
   the two fields. `resolveBareSpecifier` (`resolver.ts`) throws `mainNotFound` for a package found in `node_modules` alone.
3. **`main` names no file, `index` is there.** Node runs the `index` and warns with `DEP0128`; rifty runs it without the warning.
4. Beside it: a `package.json` that is a directory is none to Node, which runs the `index`; rifty: `EISDIR`, under `--import`
   `ERR_UNSUPPORTED_DIR_IMPORT`. `exports` of `{"a" 1}`: Node `ERR_INVALID_PACKAGE_CONFIG`, rifty without `--import` a `SyntaxError`.

## The repair not merged

`1a90ff6ba4`, in the history of PR #2266, repairs 1, not 2 to 4. `findMain` asks for the path alone (`resolvePath`, `realFile`)
and lets `ERR_INVALID_PACKAGE_CONFIG` and a `SyntaxError` end the start. It also repairs half of `bin-launcher-target-cwd`, item 2:
a launcher's target whose `package.json` is broken. There main runs another file if the cwd has one under the same relative name,
with nothing replaced by `-r` (`launcher.mts broken`); a target that is gone stays as it is (`gone`).

Not merged: each of three review rounds found rows where main is as Node and the repair is not, each time some where a `-r` module
had replaced a member of `Module`.

| round, commit | worse than main | then |
| --- | --- | --- |
| 1, `9c03629bf1` | `package.json` a directory, no `index`: `EISDIR` before the preloads | repaired |
| 1, `9c03629bf1` | a `Module.runMain` that calls nothing: not called, or given another path | repaired by `130b4626f5`, back in `1a90ff6ba4` |
| 2, `130b4626f5` | the search skipped under a replaced `runMain`: a wrapper that calls Node's sees what the preloads changed (6 of 48 rows), a `.bin` launcher behind one runs another file | taken back |
| 3, `1a90ff6ba4` | 11 of 45 rows, below | open |

The 45 rows, 9 `-r` modules × 5 mains: as Node main 28, the repair 32; better than main 15, worse 11:

- `Module.runMain` calls Node's with another file, or changes `process.argv[1]` first: a directory with a broken `package.json` or
  `exports` ends the start; Node and main run the other file (4 rows).
- `Module._findPath` catches the error of Node's, or always gives `false`: the `package.json`'s error in place of
  `ERR_UNSUPPORTED_DIR_IMPORT` (5 rows).
- `globalThis.SyntaxError` replaced: a main that is not there ends the start before the preloads (2 rows).

Apart from these 45, under a `runMain` that calls nothing 4 of 5 rows are worse (`uncalled.txt`): a broken `package.json` or
`exports` ends the start, `nested` and `scope/a` (`scope/a.js` beside a broken `package.json`) give it the file found.

Owner: runtime-js node entry. Trigger: a report of a real program, or the next change of `findMain`; a repair that leaves those
rows as on main has to ask the replaced `runMain` and `_findPath` in Node's order (`replaced-run-main-under-import`).
Compat: ⚠️ `process.md` row `node --import <module>`.

Dedup (2027-01-01): `package.json`, `--import`, `findMain`, `mainNotFound`, `DEP0128` in titles, `code:`, traps, declined concepts:
`bin-launcher-target-cwd` has the launcher only.

## Challenge

challenge: 2027-01-01 — none (finding capture; README §Challenge)
