---
area: runtime-js
status: draft
title: "A `Module.runMain` a `-r` module replaced is called behind the `--import` modules, with the file found in place of the main as written"
created: 2027-01-01
why: "Node calls the replacement with the main as written; only its own `runMain`, if called, looks for the main and runs the `--import` modules. rifty does both first: 22 of 48 rows differ from Node on main"
sources: [PR-2266, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/main-routing.ts]
---

## Context

PR #2266 review, 2027-01-01, Node v24.16.0. Rows, probe, a sketch of a repair: `reference/replaced-run-main-under-import/`.

`r.cjs`: `require('node:module').runMain = (main) => console.log('replaced', main)`; `quiet.mjs`: `export {}`.
`node -r ./r.cjs --import ./quiet.mjs <dir>`:

| `<dir>/package.json` | Node | main `92dbdeac68` | PR #2266 |
| --- | --- | --- | --- |
| `{` (`bad`) | `replaced <cwd>/bad`, 0 | as Node | `ERR_INVALID_PACKAGE_CONFIG`, 1; the replacement is not called |
| `{"main":"./sub/app.js"}`, `sub/package.json` is `{` (`nested`) | `replaced <cwd>/nested`, 0 | as Node | `replaced <cwd>/nested/sub/app.js`, 0 |
| `{"main":"./app.js"}` (`good`) | `replaced <cwd>/good`, 0 | `replaced <cwd>/good/app.js`, 0 | as main |

1. **Worse than main since PR #2266: `bad` (loud) and `nested` (silent, the argument only).** `nested` now differs as `good` did
   already. Declared in `cases/modules/directory-entry-package-config.case.ts` (`nodeDeclared`): a repair reds it. With a preload
   that prints, main differed from Node on both too (item 2).
2. **On main: the `--import` modules run first**, whether or not the replacement calls Node's `runMain`. Node: behind the
   replacement's own code, or not at all where it calls nothing or `Module._load`.

A `.bin` launcher's target is right on this route, since the search makes it absolute; a repair that drops the search has to keep
that (`bin-launcher-target-cwd` is the same loss without `--import`).

Owner: runtime-js node entry. Trigger: next change of `findMain` or of the `--import` order, or a report of a tool that replaces
`Module.runMain` beside `--import`. Compat: ⚠️ `modules.md` row `node:module`.

Dedup (2027-01-01): `runMain`, `findMain`, `--import` in titles, `code:`, traps, declined concepts: one line each in
`main-error-turn` and `node-module-builtin-module-class` (now pointers here).

## Challenge

challenge: 2027-01-01 — none (finding capture; README §Challenge)
