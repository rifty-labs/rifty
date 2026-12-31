---
area: runtime-js
status: draft
title: "A `node_modules/.bin` launcher file runs another file: its target is looked for from the cwd under `--import` or a replaced `Module` member"
created: 2026-12-31
why: "`findMain` hands the launcher's relative target on as written; `Module._load`, a replaced `Module.runMain` and the `--import` route find it from the cwd: `../w/cli.js` runs `<cwd>/../w/cli.js` where there is one, else `MODULE_NOT_FOUND`"
user_story: As a developer whose host keeps the project on per-file OPFS, I want an installed command to run its own package under `-r` instrumentation, but today it fails or runs a file of the same relative name beside my cwd
sources: [PR-2196, docs/public/compat/package-tooling.md]
code: [packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/module-loader/loader.ts, packages/npm-client/src/linker.ts]
---

## Context

PR #2196 review (F13), 2026-12-31. npm-client writes `node_modules/.bin/<name>` as a file `import('../<pkg>/<bin>')` only on
per-file OPFS (`opfs.files.symlink`: SDK `initBackend()` or worker boot without storage); elsewhere it is npm's link, and the
main is the link's absolute path. Matrix, scripts, counts: `reference/bin-launcher-target-cwd/`.

1. **Another file runs.** 72 of 660 rows on main, exit 0. Launcher `import('../w/cli.js')`, cwd `/proj`, a preload that replaces
   `Module._load` and calls Node's: Node v24.16.0 runs `/proj/node_modules/w/cli.js`, rifty `/w/cli.js`. Without such a file:
   `MODULE_NOT_FOUND`, the command does not run. The same under a replaced `Module.runMain` or `Module._resolveFilename`.
2. **`--import`, target gone or its `package.json` broken:** Node `ERR_MODULE_NOT_FOUND` / `ERR_INVALID_PACKAGE_CONFIG`; rifty
   swallows that in `findMain` and imports the relative name from the cwd, another file where there is one.
3. **A written `Module.wrapper` / `Module.wrap`** is not applied to a launcher's typeless target that reads as an ES module
   (`const module = 1`, `export`): Node compiles it by the wrapper. A main given by its absolute path is (PR #2196); the launcher
   is left out there since `Module._load` would meet 1. CommonJS and `.mjs` targets are as in Node.

Measured on the same matrix, not decided: the target made absolute from the launcher in `findMain` gives 186 rows better than
main, 3 worse, no other file run. Tried in PR #2196 and dropped: the target resolved by the loader in `findMain` before the
preload's members see it. A preload that decides itself what to run (its own `runMain`, `_load`, `_resolveFilename`) then fails
for a target that is gone, where Node and main run it; `import`'s rules also find `index.mjs` and `cli.mjs`, Node's do not.

Owner: runtime-js node entry. Trigger: next change of `findMain` or of the main's route, or a report from a per-file OPFS host.
Compat: ⚠️ `package-tooling.md` row "`.bin` entries written by `npm install`"; `modules.md` row `node:module`.

Dedup (2026-12-31): «launcher», «bin-launcher», `findMain`, `parseBinLauncherTarget` in titles, `code:`, traps, declined
concepts: `bin-link-interpreter-line` covers the `#!` line of a link's target only.

## Challenge

challenge: 2026-12-31 — none (finding capture; README §Challenge)
