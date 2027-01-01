---
area: runtime-js
status: draft
title: "A `Module.runMain` a `-r` module replaced is called behind the `--import` modules, with the file found in place of the main as written"
created: 2027-01-01
why: "Node calls the replacement first, with the main as written; rifty looks for the main and runs the `--import` modules before it. 22 of 48 rows differ from Node"
sources: [PR-2266, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/main-routing.ts]
---

## Context

PR #2266 review, 2027-01-01, Node v24.16.0 against main `92dbdeac68`. Known cases, not a full list. Rows, probe, a sketch of a
repair: `reference/replaced-run-main-under-import/`.

`r.cjs`: `require('node:module').runMain = (main) => console.log('replaced', main)`; `pre.mjs` prints `pre`.

| | Node | rifty |
| --- | --- | --- |
| `node -r ./r.cjs --import ./pre.mjs f.js` | `replaced <cwd>/f.js` | `pre`, `replaced <cwd>/f.js` |
| the same, `good`, a directory whose `main` is `./app.js` | `replaced <cwd>/good` | `pre`, `replaced <cwd>/good/app.js` |
| a `runMain` that prints its argument and calls Node's, `good` | `<cwd>/good`, `pre`, the program | `pre`, `<cwd>/good/app.js`, the program |
| a `runMain` that calls `Module._load`, `f.js` | the program | `pre`, the program |

- Of the 22 rows, 6 are `bad` and `nested` under a wrapper: the error differs too (`directory-main-before-preloads`).
- A replaced `Module._findPath` is not asked when the main is looked for ahead of the `--import` modules: one that always gives
  `false` leaves Node with `ERR_UNSUPPORTED_DIR_IMPORT` for `good`, rifty with `MODULE_NOT_FOUND` for `good/a.js`
  (`reference/directory-main-before-preloads/replaced.txt`). Other forms: `node-module-builtin-module-class`, item 6.

A `.bin` launcher's target is right on this route, as the search makes it absolute; a repair that drops the search has to keep that
(`bin-launcher-target-cwd` has the launchers that go wrong).

Owner: runtime-js node entry. Trigger: next change of `findMain` or of the `--import` order, or a report of a tool that replaces
`Module.runMain` beside `--import`. Compat: ⚠️ `modules.md` row `node:module`.

Dedup (2027-01-01): `runMain`, `findMain`, `--import` in titles, `code:`, traps, declined concepts: one line each in
`main-error-turn` and `node-module-builtin-module-class` (now pointers here).

## Challenge

challenge: 2027-01-01 — none (finding capture; README §Challenge)
