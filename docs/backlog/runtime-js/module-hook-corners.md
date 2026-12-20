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

Node v24.16.0 probe, 2026-12-20 (`node app/main.js`, scratch fixture: `app/dep.js`, `app/esm.mjs`):
log `["lookup ./dep","resolve ./dep","resolve ./dep","load esm.mjs null undefined"]`, second
`m.load(f)` → `ERR_INTERNAL_ASSERTION`. Rifty observations are the PR #954 reviewers'
(Codex, Antigravity, Claude) and code reading, not re-run here:

1. A patched `Module._resolveLookupPaths` is called by Node's `_resolveFilename` (`lookup ./dep`);
   rifty's default `_resolveFilename` never calls it (silent).
2. Node's `_load` keeps a relative-resolve cache per parent dir: a repeated relative request
   skips a patched `_resolveFilename`; rifty calls it every time.
3. A replaced `Module.prototype.load` sees `this.filename === null`, `this.paths === undefined`
   in Node; rifty has set both. `require()` of an ES module calls a replaced `load` in Node
   (`load esm.mjs`); rifty's `require(esm)` path skips it.
4. `Module.prototype.load` asserts `!this.loaded` in Node; a direct `m.load()` in rifty re-runs
   the file and ignores a replaced `Module._extensions` table (`require` makes that loud).
5. `--require` preloads: Node runs them through `Module._preloadModules` (`parent.require`), so a
   `prototype.require` patched by an earlier preload sees later ones; rifty's
   `node-entry.ts` `requirePreload` calls `loader.require` (`module.isPreloading` is right).
6. Parity `modules/module-function-shape` sorts own names: non-enumerable own-key order
   (`wrap`/`wrapper`, `Module.prototype` members) is unpinned and differs from Node.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
