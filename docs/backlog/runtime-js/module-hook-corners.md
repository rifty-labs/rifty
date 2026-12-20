---
area: runtime-js
status: draft
title: "Patched `Module` members behave as Node in their corners"
created: 2026-12-20
why: "PR #954 made `Module`'s hooks real; review found corners where rifty calls or skips a patched member differently from Node"
sources: [PR-954-cross-review-round-1]
code: [packages/runtime-js/src/builtins/module.ts, packages/runtime-js/src/module-loader/module-binding.ts, packages/runtime-js/src/module-loader/cjs.ts, packages/runtime-js/src/builtins/node-entry.ts]
---

## Context

PR #954 declared a patched `Module._nodeModulePaths` and a replaced `Module.prototype.load` loud
gaps (decision 196; parity `modules/module-function-gaps`). The rest: Node v24.16.0 probe
2026-12-20 (`app/main.js`, `app/dep.js` = `module.exports=1`; a `_resolveLookupPaths` hook,
`delete require.cache[require.resolve('./dep')]`, then `require('./dep')` twice under a
`_resolveFilename` hook) logs `["lookup ./dep","resolve ./dep","resolve ./dep"]`. Rifty
observations are the PR #954 reviewers' and code reading:

1. A patched `Module._resolveLookupPaths` is called by Node's `_resolveFilename`; rifty's never
   calls it (silent).
2. Node's `_load` keeps a resolve cache keyed by `parent.path` + request (relative and bare
   requests): a repeat skips a patched `_resolveFilename`; rifty calls it every time.
3. `Module.prototype.load` asserts `!this.loaded` in Node; a direct `m.load()` in rifty re-runs
   the file and ignores a replaced `Module._extensions` table (`require` makes that loud).
4. `--require` preloads: Node runs them through `Module._preloadModules` (`parent.require`), so a
   `prototype.require` patched by an earlier preload sees later ones; rifty's `node-entry.ts`
   `requirePreload` calls `loader.require` (`module.isPreloading` is right). Likewise the main
   entry: Node's `runMain` calls `Module._load(main, null, true)`, so a hook from `-r`
   (tsconfig-paths/register) sees it; rifty's entry never reaches a patched `_load`.
5. With `options.paths`, Node tries the parent's package self-reference first; rifty resolves
   from the `paths` bases only.
6. Parity `modules/module-function-shape` sorts own names: non-enumerable own-key order
   (`wrap`/`wrapper`, `Module.prototype` members) and function `.name`s are unpinned and differ.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
